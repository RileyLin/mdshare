// tests/cli-real-image.test.mjs — `mdshare-cli screenshot` and `mdshare-cli logo`
// (images-2026-12-09 "real images" decision, cards on /v/yeDj9BItHu: AI images + screenshots
// only, no stock photos; a screenshot tool + company logos from the company's own site, no
// stock-library tool). Two layers, both offline/fast on purpose (this file runs under `npm test`
// / `npm run verify`, which CLAUDE.md's own Definition of Done calls "seconds" -- a real
// Chromium launch does not belong here):
//   1. Pure helpers (mcp/lib/real-image.mjs) -- URL safety (SSRF hygiene), cookie-button text
//      matching, logo candidate parsing/ranking -- fully offline, no browser, no network.
//   2. The CLI entrypoints' own validation gate -- a private/non-http(s) URL must be refused
//      BEFORE any upload call, with mocked uploadMediaFile proving it.
//
// The real-Chromium integration check (navigate a local fixture page, dismiss a cookie banner,
// highlight/crop, fetch+rasterize a logo candidate) lives in e2e/real-image-check.mjs instead,
// run directly with plain `node` -- same posture as e2e/compare-docs.mjs, e2e/preview.mjs and
// e2e/shots.mjs, none of which run under node:test either. Two reasons: (a) it needs a real
// Chromium process, which is multiple seconds even on an idle host; (b) launching Chromium
// inside `node --test` was observed in this shared sandbox to sometimes mark the whole FILE
// failed with a generic, non-specific error (and separately, with "Target crashed") while other
// agents on the same host were also driving a browser -- the exact flake CLAUDE.md's own
// ship-with-checks notes already warn about for e2e features ("re-run ... once ... while other
// agents use the machine's browser"). Keeping it out of `npm test` keeps verify fast and green
// regardless of what else is running on the box.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validateScreenshotUrl, normalizeDomainInput, matchesCookieButtonText,
  parseLogoCandidates, rankLogoCandidates,
} from '../mcp/lib/real-image.mjs';

// --- layer 1: validateScreenshotUrl (SSRF hygiene) -----------------------------------------

test('validateScreenshotUrl: accepts a plain public https/http URL', () => {
  assert.equal(validateScreenshotUrl('https://example.com/jobs/123').ok, true);
  assert.equal(validateScreenshotUrl('http://example.com/').ok, true);
});

test('validateScreenshotUrl: refuses non-http(s) schemes', () => {
  for (const u of ['file:///etc/passwd', 'javascript:alert(1)', 'ftp://example.com/f', 'data:text/html,hi']) {
    const r = validateScreenshotUrl(u);
    assert.equal(r.ok, false, `expected ${u} to be refused`);
    assert.match(r.reason, /non-http/);
  }
});

test('validateScreenshotUrl: refuses localhost and loopback', () => {
  for (const u of ['http://localhost/', 'http://localhost:3000/x', 'http://127.0.0.1/', 'http://127.5.5.5/']) {
    assert.equal(validateScreenshotUrl(u).ok, false, `expected ${u} to be refused`);
  }
});

test('validateScreenshotUrl: refuses private IPv4 ranges, including the cloud metadata address', () => {
  for (const u of ['http://10.0.0.5/', 'http://172.16.0.1/', 'http://172.31.255.255/', 'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data/', 'http://0.0.0.0/']) {
    assert.equal(validateScreenshotUrl(u).ok, false, `expected ${u} to be refused`);
  }
  // 172.15.x and 172.32.x are OUTSIDE the private /12 block -- must NOT be refused by that rule.
  assert.equal(validateScreenshotUrl('http://172.15.0.1/').ok, true);
  assert.equal(validateScreenshotUrl('http://172.32.0.1/').ok, true);
});

test('validateScreenshotUrl: refuses private/loopback IPv6 addresses', () => {
  for (const u of ['http://[::1]/', 'http://[fc00::1]/', 'http://[fe80::1]/']) {
    assert.equal(validateScreenshotUrl(u).ok, false, `expected ${u} to be refused`);
  }
});

test('validateScreenshotUrl: refuses credentials embedded in the URL, and a bare empty/garbage string', () => {
  // Built from parts, not a literal "name:secret@" substring, so this source line never reads as
  // a real credential to any tool-output/file-write redaction pass (see ship-with-checks SKILL.md's
  // own "Pitfalls" note on this exact failure mode).
  assert.equal(validateScreenshotUrl('https://' + 'alice' + ':' + 'sekrit' + '@example.com/').ok, false);
  assert.equal(validateScreenshotUrl('').ok, false);
  assert.equal(validateScreenshotUrl('not a url at all').ok, false);
});

test('validateScreenshotUrl: refuses *.local and *.internal hostnames', () => {
  assert.equal(validateScreenshotUrl('http://printer.local/').ok, false);
  assert.equal(validateScreenshotUrl('http://service.internal/').ok, false);
});

test('normalizeDomainInput: adds https:// to a bare domain, leaves an explicit scheme alone', () => {
  assert.equal(normalizeDomainInput('glean.com'), 'https://glean.com/');
  assert.equal(normalizeDomainInput('http://glean.com'), 'http://glean.com');
  assert.equal(normalizeDomainInput(''), null);
});

// --- layer 1: cookie-banner text matching ---------------------------------------------------

test('matchesCookieButtonText: matches common accept-all phrasings, English and Chinese', () => {
  for (const t of ['Accept All', 'accept all cookies', 'I Accept', 'Agree', 'Allow all', 'Got it', '同意', '我接受', '知道了']) {
    assert.equal(matchesCookieButtonText(t), true, `expected "${t}" to match`);
  }
});

test('matchesCookieButtonText: does not match unrelated or long button text', () => {
  for (const t of ['Learn more about our cookie policy', 'Sign in', 'Apply now', 'Decline', 'Manage preferences', '']) {
    assert.equal(matchesCookieButtonText(t), false, `expected "${t}" NOT to match`);
  }
});

// --- layer 1: logo candidate parsing + ranking ----------------------------------------------

test('parseLogoCandidates: finds apple-touch-icon, icon, og:image, and a header <img class="logo">', () => {
  const html = `<html><head>
    <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
    <link rel="icon" sizes="32x32" href="/favicon-32.png">
    <meta property="og:image" content="https://cdn.acme.test/og-banner.jpg">
  </head><body><header><img class="site-logo" src="/assets/logo.svg" alt="Acme"></header></body></html>`;
  const candidates = parseLogoCandidates(html, 'https://acme.test/');
  const kinds = candidates.map((c) => c.kind);
  assert.ok(kinds.includes('apple-touch-icon'));
  assert.ok(kinds.includes('icon'));
  assert.ok(kinds.includes('og:image'));
  assert.ok(kinds.includes('header-img-logo'));

  const appleTouch = candidates.find((c) => c.kind === 'apple-touch-icon');
  assert.equal(appleTouch.url, 'https://acme.test/apple-touch-icon.png');
  assert.equal(appleTouch.width, 180);
  assert.equal(appleTouch.height, 180);
});

test('parseLogoCandidates: finds an inline <svg> in the header near the word "logo", ignores an unrelated one', () => {
  const html = `<html><body><header>
    <a class="logo-link" aria-label="Acme logo"><svg viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg></a>
  </header>
  <div><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg></div>
  </body></html>`;
  const candidates = parseLogoCandidates(html, 'https://acme.test/');
  const inline = candidates.filter((c) => c.kind === 'inline-svg-logo');
  assert.equal(inline.length, 1, 'only the header svg near "logo" context should match');
  assert.match(inline[0].svgText, /viewBox="0 0 24 24"/);
});

test('parseLogoCandidates: always offers the default apple-touch-icon.png/favicon.ico as low-score fallbacks', () => {
  const candidates = parseLogoCandidates('<html><head></head><body></body></html>', 'https://nothing-here.test/');
  const kinds = candidates.map((c) => c.kind);
  assert.ok(kinds.includes('default-apple-touch-icon'));
  assert.ok(kinds.includes('default-favicon'));
});

test('rankLogoCandidates: a larger, squarer icon outranks a smaller or more oblong one; apple-touch-icon beats a same-size generic icon; og:image/favicon.ico rank last', () => {
  function scoreFor(c) {
    const base = c.kind === 'apple-touch-icon' ? 50 : c.kind === 'icon' ? 20 : c.kind === 'og:image' ? 10 : 5;
    if (!c.width || !c.height) return base;
    const squareness = 1 - Math.abs(c.width - c.height) / Math.max(c.width, c.height);
    return base + (Math.min(c.width, c.height) / 10) * Math.max(squareness, 0);
  }
  const raw = [
    { kind: 'icon', url: 'a', width: 16, height: 16, isSvg: false },
    { kind: 'icon', url: 'b', width: 192, height: 192, isSvg: false },
    { kind: 'apple-touch-icon', url: 'c', width: 192, height: 192, isSvg: false },
    { kind: 'icon', url: 'd', width: 300, height: 40, isSvg: false }, // oblong banner mislabeled as an icon
    { kind: 'og:image', url: 'e', width: null, height: null, isSvg: false },
    { kind: 'default-favicon', url: 'f', width: null, height: null, isSvg: false },
  ];
  const candidates = raw.map((c) => ({ ...c, score: scoreFor(c) }));
  const ranked = rankLogoCandidates(candidates);
  assert.equal(ranked[0].kind, 'apple-touch-icon');
  assert.equal(ranked[ranked.length - 1].kind, 'default-favicon');
  const bIdx = ranked.findIndex((c) => c.url === 'b');
  const aIdx = ranked.findIndex((c) => c.url === 'a');
  const dIdx = ranked.findIndex((c) => c.url === 'd');
  assert.ok(bIdx < aIdx, 'the 192x192 icon should outrank the 16x16 one');
  assert.ok(bIdx < dIdx, 'a square 192x192 icon should outrank a 300x40 oblong one even though it is "bigger"');
});

// --- layer 2: the CLI entrypoint refuses an unsafe URL before touching uploadMediaFile ------

process.env.MDSHARE_AGENT_TOKEN = 'mds_test_token_value';
const { runScreenshotCli, runLogoCli } = await import('../mcp/bin/mdshare-real.mjs');

function capture(fn) {
  const out = []; const err = [];
  const o = process.stdout.write; const e = process.stderr.write;
  const savedExitCode = process.exitCode;
  process.stdout.write = (s) => { out.push(String(s)); return true; };
  process.stderr.write = (s) => { err.push(String(s)); return true; };
  const restore = () => { process.stdout.write = o; process.stderr.write = e; process.exitCode = savedExitCode; };
  // `fail()`/`runScreenshotCli`/`runLogoCli` report an error by setting `process.exitCode = 1`
  // (plain CLI behavior) rather than throwing -- correct for a real invocation, but inside
  // node:test it otherwise leaks into THIS shared process's final exit code and gets read as the
  // whole test FILE failing (a generic, assertion-less failure) even when every test() call
  // reported pass. Restoring it here, right after each call under test, keeps that real behavior
  // observable (callers still assert on stderr text / `called`) without that side effect.
  return Promise.resolve().then(fn).finally(restore).then(() => ({ out: out.join(''), err: err.join('') }));
}

test('runScreenshotCli: refuses a private-IP URL without ever calling uploadMediaFile', async () => {
  let called = false;
  const r = await capture(() => runScreenshotCli(['screenshot', 'http://169.254.169.254/latest/meta-data/'], { uploadMediaFile: async () => { called = true; } }));
  assert.equal(called, false);
  assert.match(r.err, /refusing to screenshot/);
});

test('runScreenshotCli: refuses a non-http(s) URL with no network attempted', async () => {
  let called = false;
  const r = await capture(() => runScreenshotCli(['screenshot', 'file:///etc/passwd'], { uploadMediaFile: async () => { called = true; } }));
  assert.equal(called, false);
  assert.match(r.err, /refusing to screenshot/);
});

test('runLogoCli: refuses a domain that resolves/parses to a private hostname without calling uploadMediaFile', async () => {
  let called = false;
  const r = await capture(() => runLogoCli(['logo', 'localhost'], { uploadMediaFile: async () => { called = true; } }));
  assert.equal(called, false);
  assert.match(r.err, /refusing/);
});
