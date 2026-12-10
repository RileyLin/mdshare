#!/usr/bin/env node
// e2e/real-image-check.mjs — standalone, plain-`node` integration check for `mdshare-cli
// screenshot`/`mdshare-cli logo`'s core Playwright logic (images-2026-12-09 "real images"
// decision, cards on /v/yeDj9BItHu), run against LOCAL FIXTURE PAGES only (a node:http server
// on 127.0.0.1, no external network) -- same posture as this directory's other standalone tools
// (compare-docs.mjs, preview.mjs, shots.mjs): run directly with `node e2e/real-image-check.mjs`,
// NOT wired into `npm test`/`npm run verify` (those must stay "seconds", CLAUDE.md's own
// Definition of Done) and NOT part of `npm run e2e`'s single fake-Supabase+app harness (this
// checks a generic external-site screenshot/logo tool, not the mdshare app itself).
//
// Why a real Chromium belongs here and not in tests/cli-real-image.test.mjs: launching a browser
// inside `node --test` was observed in this shared sandbox to sometimes mark the whole test FILE
// failed with a generic error, or with "Target crashed", while OTHER agents on the same host
// were also driving a browser at the same time -- the exact flake CLAUDE.md's ship-with-checks
// notes already name for e2e features. This script still proves the real behavior end to end
// (cookie-banner dismissal, highlight box, element crop, logo candidate fetch+rasterize); just
// run it manually (or from a CI step with its own retry) rather than as part of the blocking gate.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import {
  captureScreenshotCore, fetchHtml, rasterizeLogoCandidate,
} from '../mcp/bin/mdshare-real.mjs';
import { parseLogoCandidates, rankLogoCandidates } from '../mcp/lib/real-image.mjs';

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixtures', 'media');

let passed = 0;
let failed = 0;
function ok(cond, label) {
  if (cond) { passed += 1; console.log(`  ok   - ${label}`); }
  else { failed += 1; console.error(`  FAIL - ${label}`); }
}

function startFixtureServer(routes) {
  const server = http.createServer((req, res) => {
    const route = routes[req.url];
    if (!route) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': route.type });
    res.end(route.body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

async function checkCookieBannerAndHighlight(browser) {
  const html = `<!doctype html><html><body style="margin:0">
    <div id="cookie-banner" style="position:fixed;top:0;left:0;right:0;background:#222;padding:12px;color:#fff">
      This site uses cookies. <button id="accept">Accept All</button>
    </div>
    <script>document.getElementById('accept').addEventListener('click', () => { document.getElementById('cookie-banner').remove(); });</script>
    <h1 id="headline">Senior Engineer, Requirements and quals</h1>
    <p>Some body copy that is not the heading.</p>
  </body></html>`;
  const { server, port } = await startFixtureServer({ '/': { type: 'text/html', body: html } });
  try {
    const result = await captureScreenshotCore(browser, { url: `http://127.0.0.1:${port}/`, highlight: 'Requirements and quals', width: 1280 });
    ok(result.dismissedCookieBanner === true, 'captureScreenshotCore dismissed the cookie banner');
    ok(result.highlighted === true, 'captureScreenshotCore found and highlighted the matched text');
    ok(result.buffer.slice(0, 8).toString('hex') === '89504e470d0a1a0a', 'output is a real PNG');
    ok(result.buffer.length > 500, 'screenshot buffer is not tiny/empty');
  } finally {
    server.close();
  }
}

async function checkSelectorCrop(browser) {
  const html = '<!doctype html><html><body style="margin:0"><div style="height:2000px;background:white">tall page</div><div id="target" style="width:200px;height:100px;background:red">target box</div></body></html>';
  const { server, port } = await startFixtureServer({ '/': { type: 'text/html', body: html } });
  try {
    const result = await captureScreenshotCore(browser, { url: `http://127.0.0.1:${port}/`, selector: '#target', width: 1280 });
    ok(result.buffer.slice(0, 8).toString('hex') === '89504e470d0a1a0a', 'cropped output is a real PNG');
    ok(result.buffer.length > 50 && result.buffer.length < 20000, '--selector crops to a small PNG, not the full 1280-wide page');
  } finally {
    server.close();
  }
}

async function checkLogoFetchAndRasterize(browser) {
  const iconBytes = readFileSync(join(FIXTURE_DIR, 'tiny.png'));
  const html = '<html><head><link rel="apple-touch-icon" sizes="180x180" href="/icon.png"></head><body><h1>Acme</h1></body></html>';
  const { server, port } = await startFixtureServer({
    '/': { type: 'text/html', body: html },
    '/icon.png': { type: 'image/png', body: iconBytes },
  });
  try {
    const { html: fetchedHtml, finalUrl } = await fetchHtml(browser, `http://127.0.0.1:${port}/`);
    const candidates = rankLogoCandidates(parseLogoCandidates(fetchedHtml, finalUrl));
    const appleTouch = candidates.find((c) => c.kind === 'apple-touch-icon');
    ok(Boolean(appleTouch), 'the declared apple-touch-icon link was found');
    ok(appleTouch && appleTouch.url === `http://127.0.0.1:${port}/icon.png`, 'the candidate URL resolved correctly against the fixture base');

    const buffer = appleTouch ? await rasterizeLogoCandidate(browser, appleTouch) : null;
    ok(Boolean(buffer), 'the apple-touch-icon candidate loaded and rasterized');
    ok(Boolean(buffer) && buffer.slice(0, 8).toString('hex') === '89504e470d0a1a0a', 'rasterized logo output is a real PNG');
  } finally {
    server.close();
  }
}

async function checkInlineSvgLogo(browser) {
  const candidate = { kind: 'inline-svg-logo', svgText: '<svg viewBox="0 0 24 24" width="24" height="24"><rect width="24" height="24" fill="#e8622c"/></svg>' };
  const buffer = await rasterizeLogoCandidate(browser, candidate);
  ok(Boolean(buffer), 'an inline SVG candidate rasterizes without any network fetch');
  ok(Boolean(buffer) && buffer.slice(0, 8).toString('hex') === '89504e470d0a1a0a', 'inline-SVG rasterized output is a real PNG');
}

async function checkFailedCandidateReturnsNull(browser) {
  const buffer = await rasterizeLogoCandidate(browser, { kind: 'icon', url: 'http://127.0.0.1:1/does-not-exist.png' });
  ok(buffer === null, 'a candidate that never loads returns null instead of throwing (so the CLI can fall through to the next one)');
}

async function main() {
  console.log('e2e/real-image-check.mjs: local-fixture integration checks for screenshot/logo (no external network)');
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined, headless: true, args: ['--no-sandbox'] });
  try {
    console.log('captureScreenshotCore: cookie banner + highlight');
    await checkCookieBannerAndHighlight(browser);
    console.log('captureScreenshotCore: --selector crop');
    await checkSelectorCrop(browser);
    console.log('fetchHtml + rasterizeLogoCandidate: apple-touch-icon');
    await checkLogoFetchAndRasterize(browser);
    console.log('rasterizeLogoCandidate: inline SVG');
    await checkInlineSvgLogo(browser);
    console.log('rasterizeLogoCandidate: failed candidate returns null');
    await checkFailedCandidateReturnsNull(browser);
  } finally {
    await browser.close();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error('real-image-check crashed:', e);
  process.exitCode = 1;
});
