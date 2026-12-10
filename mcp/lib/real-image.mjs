// mcp/lib/real-image.mjs — shared PURE helpers for `mdshare-cli screenshot` and `mdshare-cli
// logo` (images-2026-12-09, real/real.zh.md + the "real images" decision cards on
// /v/yeDj9BItHu: use ONLY AI images + screenshots, no stock photos; add a screenshot tool and
// company logos taken from the company's own site, no third-party logo API).
//
// Everything here is network-free and browser-free on purpose, so it can be unit-tested without
// Playwright or a live fetch: URL safety (SSRF hygiene, since these commands run ON THE HOST and
// fetch whatever an agent hands them), cookie-banner button matching, and logo candidate
// parsing/ranking from already-fetched HTML text. The two CLI entrypoints (mcp/bin/mdshare-
// real.mjs) own all the Playwright/network plumbing and call into this file for the actual
// decisions, same split mcp/lib/image-styles.mjs already has from mcp/bin/mdshare-image.mjs.
import { isIP } from 'node:net';

// --- URL safety (SSRF hygiene) -------------------------------------------------------------
//
// This runs on the host and will navigate a real browser to whatever URL an agent passes, so it
// refuses anything that isn't a plain public http(s) page BEFORE a single network call happens:
// non-http(s) schemes (file:, data:, javascript:, etc.), localhost/loopback, the three private
// IPv4 ranges, IPv4 link-local (which also covers the cloud metadata address 169.254.169.254),
// 0.0.0.0, and the IPv6 equivalents. This is a literal-IP/hostname check, not a DNS-resolving
// one — a hostname that only resolves to a private IP at request time (DNS rebinding) is NOT
// caught here; that would need resolving the name before navigation, which the CLI entrypoint
// does separately (see mdshare-real.mjs's assertPublicHost) because it needs node:dns and isn't
// something a pure/offline unit test can exercise without a fake resolver.
const BLOCKED_HOSTNAMES = new Set(['localhost', '0.0.0.0', 'metadata.google.internal']);
const PRIVATE_HOSTNAME_SUFFIXES = ['.local', '.internal'];

function isPrivateIpv4(host) {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true; // malformed -- refuse, don't guess
  const [a, b] = parts;
  if (a === 127) return true; // loopback
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 169 && b === 254) return true; // link-local, incl. cloud metadata (169.254.169.254)
  if (a === 0) return true;
  return false;
}

function isPrivateIpv6(host) {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === '::1' || h === '::') return true;
  if (h.startsWith('fc') || h.startsWith('fd')) return true; // fc00::/7 (unique local)
  if (h.startsWith('fe8') || h.startsWith('fe9') || h.startsWith('fea') || h.startsWith('feb')) return true; // fe80::/10
  const mapped = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]);
  return false;
}

/**
 * Validates a URL an agent wants screenshotted or scraped for a logo. Returns
 * `{ ok: true, url: URL }` for an acceptable public http(s) URL, or `{ ok: false, reason }`.
 */
export function validateScreenshotUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, reason: 'no URL given' };
  let u;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: `not a valid URL: ${raw}` };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, reason: `refusing a non-http(s) URL (${u.protocol.replace(/:$/, '')})` };
  }
  if (u.username || u.password) {
    return { ok: false, reason: 'refusing a URL with embedded credentials' };
  }
  const host = u.hostname.toLowerCase();
  if (!host) return { ok: false, reason: 'URL has no hostname' };
  if (BLOCKED_HOSTNAMES.has(host)) return { ok: false, reason: `refusing a localhost/private hostname: ${host}` };
  if (PRIVATE_HOSTNAME_SUFFIXES.some((s) => host.endsWith(s))) {
    return { ok: false, reason: `refusing a private-looking hostname: ${host}` };
  }
  const bracketless = host.replace(/^\[|\]$/g, '');
  const ipVersion = isIP(bracketless);
  if (ipVersion === 4 && isPrivateIpv4(bracketless)) {
    return { ok: false, reason: `refusing a private/loopback/link-local IPv4 address: ${host}` };
  }
  if (ipVersion === 6 && isPrivateIpv6(bracketless)) {
    return { ok: false, reason: `refusing a private/loopback/link-local IPv6 address: ${host}` };
  }
  return { ok: true, url: u };
}

/** `mdshare-cli logo <domain>` accepts a bare domain or a full URL; normalize to an https URL. */
export function normalizeDomainInput(domain) {
  if (typeof domain !== 'string' || !domain.trim()) return null;
  const trimmed = domain.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}/`;
}

// --- Cookie-banner dismissal (best effort) -------------------------------------------------
//
// Two layers: a short list of real-world consent-management-platform selectors (checked first,
// cheap and exact), then a text-pattern fallback that matches whatever visible button text a
// bespoke banner used. Both are pure/offline so the matching logic itself is unit-testable; the
// CLI entrypoint does the actual page.locator()/click() work and treats failure as a no-op (a
// page with no cookie banner, or one this doesn't recognize, is screenshotted as-is).
export const COOKIE_BANNER_SELECTORS = [
  '#onetrust-accept-btn-handler',
  '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
  '.cc-accept',
  '.cc-allow',
  '.cc-dismiss',
  '[data-testid="cookie-policy-manage-dialog-accept-button"]',
  '[data-testid="uc-accept-all-button"]',
  '#didomi-notice-agree-button',
  'button[aria-label="Accept all cookies"]',
  'button[aria-label="Accept cookies"]',
  'button[aria-label="Accept all"]',
];

const COOKIE_BUTTON_TEXT_PATTERNS = [
  /^accept\s*all(\s*cookies)?$/i,
  /^accept\s*cookies$/i,
  /^i\s*accept$/i,
  /^i\s*agree$/i,
  /^agree(\s*and\s*close)?$/i,
  /^allow\s*all(\s*cookies)?$/i,
  /^got\s*it$/i,
  /^ok,?\s*got\s*it$/i,
  /^understood$/i,
  /^continue$/i,
  /同意/,
  /我接受/,
  /知道了/,
  /^好的$/,
];

/** True when `text` (a button's visible label) reads as a cookie-consent "accept" action. */
export function matchesCookieButtonText(text) {
  if (typeof text !== 'string') return false;
  const t = text.trim();
  if (!t || t.length > 40) return false; // a real accept button is short; a long sentence is not one
  return COOKIE_BUTTON_TEXT_PATTERNS.some((re) => re.test(t));
}

// --- Logo candidate extraction + ranking ---------------------------------------------------
//
// Parsed straight out of already-fetched HTML text with small regexes (no DOM/JSDOM dependency
// — this package has zero runtime deps, same posture as mdshare-image.mjs) so this stays fully
// testable with hand-written HTML fixtures and no browser. The CLI entrypoint fetches the HTML
// (through the browser's own proxy-aware request context) and calls parseLogoCandidates(), then
// downloads/rasterizes candidates in rankLogoCandidates() order until one actually loads.
function attr(tag, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = tag.match(re);
  if (!m) return null;
  return m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
}

function resolveUrl(href, baseUrl) {
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return null;
  }
}

function parseSizes(sizesAttr) {
  if (!sizesAttr || /any/i.test(sizesAttr)) return { w: null, h: null };
  const m = sizesAttr.match(/(\d+)\s*x\s*(\d+)/i);
  return m ? { w: Number(m[1]), h: Number(m[2]) } : { w: null, h: null };
}

function isSvgUrl(u) {
  return /\.svg(\?|#|$)/i.test(u || '');
}

function scoreIconCandidate({ isAppleTouch, w, h, isSvg }) {
  let score = isAppleTouch ? 50 : 20;
  if (w && h) {
    const squareness = 1 - Math.abs(w - h) / Math.max(w, h); // 1 = perfectly square, 0 = very oblong
    score += (Math.min(w, h) / 10) * Math.max(squareness, 0);
  } else if (isSvg) {
    score += 15; // a vector scales perfectly; treat as a generously-sized square by default
  }
  return score;
}

/**
 * Extracts logo/icon candidates from a page's HTML: apple-touch-icon and icon <link>s (ranked by
 * declared size and square-ness), an og:image <meta> as a fallback, <img> tags inside <header>
 * whose class/id/alt mentions "logo", and inline <svg> markup inside <header> near the word
 * "logo". Returns `{ url?, svgText?, kind, width, height, isSvg, score }[]`, UNSORTED (call
 * rankLogoCandidates to sort).
 */
export function parseLogoCandidates(html, baseUrl) {
  const candidates = [];
  if (typeof html !== 'string') return candidates;

  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const rel = (attr(tag, 'rel') || '').toLowerCase();
    if (!/\b(apple-touch-icon(-precomposed)?|icon|shortcut icon)\b/.test(rel)) continue;
    const href = attr(tag, 'href');
    if (!href) continue;
    const url = resolveUrl(href, baseUrl);
    if (!url) continue;
    const isAppleTouch = rel.includes('apple-touch-icon');
    const { w, h } = parseSizes(attr(tag, 'sizes'));
    const isSvg = isSvgUrl(url) || (attr(tag, 'type') || '').toLowerCase() === 'image/svg+xml';
    candidates.push({
      url, kind: isAppleTouch ? 'apple-touch-icon' : 'icon', width: w, height: h, isSvg,
      score: scoreIconCandidate({ isAppleTouch, w, h, isSvg }),
    });
  }

  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const prop = (attr(tag, 'property') || attr(tag, 'name') || '').toLowerCase();
    if (prop !== 'og:image' && prop !== 'og:image:url') continue;
    const content = attr(tag, 'content');
    if (!content) continue;
    const url = resolveUrl(content, baseUrl);
    if (!url) continue;
    candidates.push({ url, kind: 'og:image', width: null, height: null, isSvg: isSvgUrl(url), score: 10 });
  }

  const headerMatch = html.match(/<header\b[^>]*>[\s\S]*?<\/header>/i);
  if (headerMatch) {
    const headerHtml = headerMatch[0];
    for (const m of headerHtml.matchAll(/<img\b[^>]*>/gi)) {
      const tag = m[0];
      const hint = `${attr(tag, 'class') || ''} ${attr(tag, 'id') || ''} ${attr(tag, 'alt') || ''}`.toLowerCase();
      if (!hint.includes('logo')) continue;
      const src = attr(tag, 'src');
      if (!src) continue;
      const url = resolveUrl(src, baseUrl);
      if (!url) continue;
      candidates.push({ url, kind: 'header-img-logo', width: null, height: null, isSvg: isSvgUrl(url), score: 35 });
    }
    for (const m of headerHtml.matchAll(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi)) {
      const svgText = m[0];
      const start = Math.max(0, m.index - 200);
      const context = headerHtml.slice(start, m.index + svgText.length).toLowerCase();
      if (!context.includes('logo')) continue;
      candidates.push({ svgText, kind: 'inline-svg-logo', width: null, height: null, isSvg: true, score: 40 });
    }
  }

  // Last-resort convention paths browsers discover without an explicit <link> — tried only if
  // nothing above loads successfully (see rankLogoCandidates's ordering: these score low).
  const origin = (() => { try { return new URL(baseUrl).origin; } catch { return null; } })();
  if (origin) {
    candidates.push({ url: `${origin}/apple-touch-icon.png`, kind: 'default-apple-touch-icon', width: null, height: null, isSvg: false, score: 25 });
    candidates.push({ url: `${origin}/favicon.ico`, kind: 'default-favicon', width: null, height: null, isSvg: false, score: 5 });
  }

  return candidates;
}

/** Sorts candidates best-first: largest/most-square icon wins, favicon.ico/og:image are last. */
export function rankLogoCandidates(candidates) {
  return [...candidates].sort((a, b) => b.score - a.score);
}
