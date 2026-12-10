#!/usr/bin/env node
// mcp/bin/mdshare-real.mjs — `mdshare-cli screenshot <url> [...]` and `mdshare-cli logo <domain>
// [...]` (images-2026-12-09 "real images" decision, cards on /v/yeDj9BItHu): a REAL thing (a
// company, a product, a job post, a chart someone actually published) gets a screenshot or the
// company's own logo, captioned with the source and the capture date — never an AI-generated
// illustration and never a stock photo. See public/agents.md's image guidance for the
// real-vs-idea split this pair of commands exists to serve.
//
// Own file, own copy of parseArgs() etc. (same "no cross-file coupling between CLI entrypoints"
// convention mdshare-image.mjs's own header comment states) — a broken/missing Playwright
// install must never break any OTHER command in mdshare-cli.mjs, and a change to the image-
// generation command must never risk breaking this one by sharing code with it.
//
// Both commands drive the SAME Playwright Chromium already used for `mdshare-cli diagram`
// (playwright-core, a devDependency only — see mdshare-image.mjs's own header for why this
// package carries no runtime deps). Proxy handling matches the confirmed-working pattern in
// /home/node/shot1.mjs: build a `{ server, username, password }` object from HTTPS_PROXY/
// https_proxy (decoding the URL-encoded credentials), launch with `ignoreHTTPSErrors: true` --
// this sandbox's egress proxy terminates TLS for arbitrary external hosts, so a plain launch
// without it fails every real-site navigation with a certificate error.
//
// SSRF hygiene: both commands run ON THE HOST and will navigate a real browser wherever an agent
// points them, so every URL is checked by mcp/lib/real-image.mjs's validateScreenshotUrl() (non-
// http(s) schemes, localhost, private/loopback/link-local IPs) BEFORE any network call, and the
// resolved hostname is checked again via DNS (assertPublicHost below) right before navigation,
// since a hostname can resolve to a private address even when the string itself looks public
// (DNS rebinding) -- the literal-string check alone cannot catch that.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { lookup as dnsLookup } from 'node:dns/promises';
import {
  validateScreenshotUrl, normalizeDomainInput, COOKIE_BANNER_SELECTORS, matchesCookieButtonText,
  parseLogoCandidates, rankLogoCandidates,
} from '../lib/real-image.mjs';

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; }
      else flags[key] = true;
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function captureDate() {
  return new Date().toISOString().slice(0, 10);
}

function proxyFromEnv() {
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (!raw) return undefined;
  let u;
  try { u = new URL(raw); } catch { return undefined; }
  const proxy = { server: `${u.protocol}//${u.host}` };
  if (u.username) proxy.username = decodeURIComponent(u.username);
  if (u.password) proxy.password = decodeURIComponent(u.password);
  return proxy;
}

const PRIVATE_IPV4_RE = /^(127\.|10\.|0\.)|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\.|^192\.168\./;
function isPrivateResolvedAddress(address, family) {
  if (family === 4) return PRIVATE_IPV4_RE.test(address);
  const a = address.toLowerCase();
  return a === '::1' || a.startsWith('fc') || a.startsWith('fd') || a.startsWith('fe8') || a.startsWith('fe9') || a.startsWith('fea') || a.startsWith('feb');
}

/**
 * Re-checks a URL's hostname by actually resolving it, right before navigation — catches a
 * public-looking hostname that resolves to a private/loopback address (DNS rebinding), which
 * validateScreenshotUrl's literal-string check cannot see. Throws on anything private; silently
 * allows anything that fails to resolve to a literal IP AND isn't a plain hostname lookup issue
 * to surface as Playwright's own clear navigation error instead of masking it here.
 */
async function assertPublicHost(url) {
  const hostname = new URL(url).hostname;
  let result;
  try { result = await dnsLookup(hostname, { all: true }); } catch { return; } // let navigation itself report a DNS failure
  for (const { address, family } of result) {
    if (isPrivateResolvedAddress(address, family)) {
      throw new Error(`refusing ${hostname}: it resolves to a private/loopback address (${address})`);
    }
  }
}

async function launchBrowser() {
  const { chromium } = await import('playwright-core');
  return chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
    headless: true,
    args: ['--no-sandbox'],
    proxy: proxyFromEnv(),
  });
}

/** Best-effort cookie-banner dismissal; never throws, returns whether it clicked anything. */
async function dismissCookieBanner(page) {
  for (const sel of COOKIE_BANNER_SELECTORS) {
    try {
      const el = page.locator(sel).first();
      if ((await el.count()) === 0) continue;
      if (!(await el.isVisible({ timeout: 500 }))) continue;
      await el.click({ timeout: 1500 });
      await page.waitForTimeout(300);
      return true;
    } catch { /* best effort -- try the next selector */ }
  }
  try {
    const buttons = await page.locator('button, a[role="button"], input[type="submit"], input[type="button"]').all();
    for (const btn of buttons.slice(0, 50)) {
      let text = '';
      try { text = (await btn.innerText({ timeout: 300 })).trim(); } catch { continue; }
      if (!matchesCookieButtonText(text)) continue;
      try {
        if (!(await btn.isVisible({ timeout: 300 }))) continue;
        await btn.click({ timeout: 1500 });
        await page.waitForTimeout(300);
        return true;
      } catch { /* best effort */ }
    }
  } catch { /* best effort -- page may have no interactive elements at all */ }
  return false;
}

/** Finds the element to draw a highlight box around: tries `spec` as a CSS selector first, then as visible text. */
async function resolveHighlightTarget(page, spec) {
  try {
    const bySelector = page.locator(spec).first();
    if ((await bySelector.count()) > 0) return bySelector;
  } catch { /* not a valid selector -- fall through to text */ }
  try {
    const byText = page.getByText(spec, { exact: false }).first();
    if ((await byText.count()) > 0) return byText;
  } catch { /* no match either way */ }
  return null;
}

async function drawHighlightBox(page, locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) return false;
  await page.evaluate(({ x, y, width, height }) => {
    const div = document.createElement('div');
    div.setAttribute('data-mdshare-highlight', '1');
    div.style.position = 'fixed';
    div.style.left = `${x - 4}px`;
    div.style.top = `${y - 4}px`;
    div.style.width = `${width + 8}px`;
    div.style.height = `${height + 8}px`;
    div.style.border = '3px solid #e8622c';
    div.style.borderRadius = '6px';
    div.style.boxShadow = '0 0 0 3px rgba(232,98,44,0.25)';
    div.style.zIndex = '2147483647';
    div.style.pointerEvents = 'none';
    document.body.appendChild(div);
  }, box);
  return true;
}

/**
 * Core capture logic, exported separately from the CLI entrypoint so an integration test can
 * drive it directly against a local fixture server without going through validateScreenshotUrl's
 * public-URL-only gate (the fixture server listens on 127.0.0.1, which that gate correctly
 * refuses for any real invocation). `runScreenshotCli` below is the only path a real CLI call
 * takes, and it always validates first.
 */
export async function captureScreenshotCore(browser, { url, selector, highlight, width = 1280, full = false }) {
  const height = width <= 480 ? 844 : 800;
  const page = await browser.newPage({ viewport: { width, height }, ignoreHTTPSErrors: true });
  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 });
    await page.waitForTimeout(500);
    const dismissed = await dismissCookieBanner(page);

    let highlighted = false;
    if (highlight) {
      const target = await resolveHighlightTarget(page, highlight);
      if (target) highlighted = await drawHighlightBox(page, target);
    }

    let buffer;
    if (selector) {
      const el = page.locator(selector).first();
      await el.scrollIntoViewIfNeeded();
      buffer = await el.screenshot();
    } else if (full) {
      buffer = await page.screenshot({ fullPage: true });
    } else {
      buffer = await page.screenshot();
    }
    const title = await page.title().catch(() => '');
    return { buffer, dismissedCookieBanner: dismissed, highlighted, title };
  } finally {
    await page.close();
  }
}

function usageScreenshot() {
  return [
    'usage: mdshare-cli screenshot <url> [--selector CSS] [--highlight "CSS or text"]',
    '           [--width 1280|390] [--full] [--doc ID] [--alt "..."]',
    '',
    '  --selector  crop the screenshot to this CSS-selected element (and auto-scroll to it).',
    '  --highlight draw an orange highlight box around a CSS selector OR matched visible text.',
    '  --width     viewport width in px (default 1280; use 390 for a phone-shaped capture).',
    '  --full      capture the full scrollable page instead of just the viewport.',
    '  --doc       attach the upload to an existing paste id.',
    '  --alt       alt text for the uploaded image (default: a generic description of the URL).',
    '',
    'For a REAL thing (a company, product, job post, published chart): screenshot it. Never use',
    'this (or any tool) to fabricate a stock photo -- see public/agents.md\'s image guidance.',
  ].join('\n');
}

export async function runScreenshotCli(argv, deps) {
  const { uploadMediaFile } = deps;
  const [, ...rest] = argv; // argv[0] is 'screenshot'
  const { positional, flags } = parseArgs(rest);
  const rawUrl = positional[0];
  if (!rawUrl) { process.stderr.write(usageScreenshot() + '\n'); process.exitCode = 1; return; }

  const validated = validateScreenshotUrl(rawUrl);
  if (!validated.ok) {
    process.stderr.write(`refusing to screenshot: ${validated.reason}\n`);
    process.exitCode = 1;
    return;
  }
  try {
    await assertPublicHost(validated.url.toString());
  } catch (e) {
    process.stderr.write(`refusing to screenshot: ${e.message}\n`);
    process.exitCode = 1;
    return;
  }

  const width = flags.width === '390' || flags.width === 390 ? 390 : 1280;
  const selector = typeof flags.selector === 'string' ? flags.selector : null;
  const highlight = typeof flags.highlight === 'string' ? flags.highlight : null;
  const full = Boolean(flags.full);

  let browser;
  let result;
  try {
    browser = await launchBrowser();
    result = await captureScreenshotCore(browser, { url: validated.url.toString(), selector, highlight, width, full });
  } catch (e) {
    process.stderr.write(`screenshot failed: ${e.message}\n`);
    process.exitCode = 1;
    return;
  } finally {
    if (browser) { try { await browser.close(); } catch { /* best effort */ } }
  }

  const cacheDir = join(homedir(), '.mdshare', 'image-cache');
  mkdirSync(cacheDir, { recursive: true });
  const localPath = join(cacheDir, `shot-${Date.now()}.png`);
  writeFileSync(localPath, result.buffer);

  const alt = typeof flags.alt === 'string' ? flags.alt : (result.title ? `Screenshot of ${result.title}` : `Screenshot of ${validated.url.hostname}`);
  const docId = typeof flags.doc === 'string' ? flags.doc : null;
  let uploaded;
  try {
    uploaded = await uploadMediaFile(localPath, { docId, flags: { ...flags, alt } });
  } catch (e) {
    process.stderr.write(`captured the screenshot but upload failed: ${e.message}\nIt is saved locally at ${localPath} -- run \`mdshare-cli upload ${localPath}\` directly once fixed.\n`);
    process.exitCode = 1;
    return;
  }

  const markdown = uploaded.markdown.includes('![') ? uploaded.markdown : `![${alt}](media:${uploaded.id})`;
  process.stdout.write(`${markdown}\n*Source: ${validated.url.toString()} \u00b7 captured ${captureDate()}*\n`);
}

function usageLogo() {
  return [
    'usage: mdshare-cli logo <domain> [--doc ID]',
    '',
    '  Fetches the company\'s own logo from its site (apple-touch-icon, <link rel="icon">, an',
    '  og:image fallback, or an SVG logo found in the page header), picks the largest square-ish',
    '  one, uploads it, and prints the ![alt](media:ID) snippet. No third-party logo API, no',
    '  signup -- see public/agents.md\'s image guidance.',
  ].join('\n');
}

export async function fetchHtml(browser, url) {
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const html = await page.content();
    const finalUrl = page.url();
    return { html, finalUrl };
  } finally {
    await page.close();
  }
}

/** Renders an already-fetched logo candidate (an image URL, or inline SVG markup) to a PNG buffer by letting Chromium decode/draw it, so every source format (svg/ico/png/webp) ends in the same uploadable PNG shape. Returns null if the candidate never loads (timeout, 404, wrong type). */
export async function rasterizeLogoCandidate(browser, candidate) {
  const page = await browser.newPage({ viewport: { width: 512, height: 512 }, ignoreHTTPSErrors: true });
  try {
    if (candidate.svgText) {
      await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${candidate.svgText}</body></html>`);
      const handle = await page.$('svg');
      if (!handle) return null;
      return await handle.screenshot({ omitBackground: true });
    }
    await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent;display:flex"><img id="mdshareLogoCandidate" src="${candidate.url}" style="display:block" /></body></html>`);
    const handle = await page.$('#mdshareLogoCandidate');
    if (!handle) return null;
    try {
      await page.waitForFunction((el) => el.complete && el.naturalWidth > 0, handle, { timeout: 12000 });
    } catch {
      return null; // image never finished loading (404, wrong mime, timeout) -- try the next candidate
    }
    return await handle.screenshot({ omitBackground: true });
  } catch {
    return null;
  } finally {
    await page.close();
  }
}

export async function runLogoCli(argv, deps) {
  const { uploadMediaFile } = deps;
  const [, ...rest] = argv; // argv[0] is 'logo'
  const { positional, flags } = parseArgs(rest);
  const domainInput = positional[0];
  if (!domainInput) { process.stderr.write(usageLogo() + '\n'); process.exitCode = 1; return; }

  const normalized = normalizeDomainInput(domainInput);
  const validated = normalized ? validateScreenshotUrl(normalized) : { ok: false, reason: 'empty domain' };
  if (!validated.ok) {
    process.stderr.write(`refusing: ${validated.reason}\n`);
    process.exitCode = 1;
    return;
  }
  try {
    await assertPublicHost(validated.url.toString());
  } catch (e) {
    process.stderr.write(`refusing: ${e.message}\n`);
    process.exitCode = 1;
    return;
  }

  let browser;
  try {
    browser = await launchBrowser();
    const { html, finalUrl } = await fetchHtml(browser, validated.url.toString());
    const candidates = rankLogoCandidates(parseLogoCandidates(html, finalUrl));
    if (!candidates.length) {
      process.stderr.write(`no logo/icon candidates found on ${finalUrl}\n`);
      process.exitCode = 1;
      return;
    }
    let buffer = null;
    let picked = null;
    for (const candidate of candidates) {
      buffer = await rasterizeLogoCandidate(browser, candidate);
      if (buffer) { picked = candidate; break; }
    }
    if (!buffer) {
      process.stderr.write(`found ${candidates.length} candidate icon(s) on ${finalUrl} but none loaded successfully\n`);
      process.exitCode = 1;
      return;
    }

    const cacheDir = join(homedir(), '.mdshare', 'image-cache');
    mkdirSync(cacheDir, { recursive: true });
    const localPath = join(cacheDir, `logo-${Date.now()}.png`);
    writeFileSync(localPath, buffer);

    const hostname = validated.url.hostname;
    const alt = `${hostname} logo`;
    const docId = typeof flags.doc === 'string' ? flags.doc : null;
    let uploaded;
    try {
      uploaded = await uploadMediaFile(localPath, { docId, flags: { ...flags, alt } });
    } catch (e) {
      process.stderr.write(`fetched the logo (${picked.kind}) but upload failed: ${e.message}\nIt is saved locally at ${localPath}.\n`);
      process.exitCode = 1;
      return;
    }
    const markdown = uploaded.markdown.includes('![') ? uploaded.markdown : `![${alt}](media:${uploaded.id})`;
    process.stderr.write(`picked ${picked.kind} candidate from ${finalUrl}\n`);
    process.stdout.write(`${markdown}\n`);
  } catch (e) {
    process.stderr.write(`logo fetch failed: ${e.message}\n`);
    process.exitCode = 1;
  } finally {
    if (browser) { try { await browser.close(); } catch { /* best effort */ } }
  }
}
