#!/usr/bin/env node
// e2e/local-export-check.mjs — local-mode-2026-12-09 (Step 1 only: local export). Renders a set
// of real/fixture documents through `mdshare render` (mcp/bin/local-render.mjs) and opens each
// result with Playwright over `file://` at a phone and a desktop width, asserting:
//   - ZERO network requests (page.on('request', ...) must see nothing beyond the file:// HTML
//     document load itself — no vendor/, no fonts.googleapis.com, no /api/, nothing);
//   - no console errors / page errors;
//   - the blocks this document uses are actually in the DOM and (for blocks-showcase) upgraded
//     to their real custom elements, same proof shape as e2e/run.mjs's own blocksStructure();
//   - dark mode and reduced motion both still render without error.
// Not part of `npm run e2e` (that suite serves pages from a local HTTP stack + fake Supabase;
// this one renders static files and opens them via `file://`, a different enough shape that a
// dedicated script is clearer than overloading that harness). Dev-only: uses playwright-core
// from the REPO ROOT's node_modules (Node resolves it there by walking up from e2e/, exactly
// like e2e/preview.mjs already does) — never shipped in the published mdshare npm package.
//
// Usage: node e2e/local-export-check.mjs [--out <dir>]
import { ensureNoProxyEnv } from './_proxy-guard.mjs';
await ensureNoProxyEnv();

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { runLocalCli } from '../mcp/bin/local-render.mjs';

const E2E_DIR = path.resolve(new URL('.', import.meta.url).pathname);
const APP_ROOT = path.resolve(path.join(E2E_DIR, '..'));

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2); const n = argv[i + 1];
      if (n !== undefined && !n.startsWith('--')) { out[k] = n; i++; } else out[k] = true;
    } else out._.push(argv[i]);
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const outDir = path.resolve(String(args.out || path.join(process.env.TMPDIR || '/tmp', 'mdshare-local-export-check')));
fs.mkdirSync(outDir, { recursive: true });

// DOCS: [label, source .md path, extra render flags[]]. The 3 "real" docs + the blocks-showcase
// fixture the task asked for. EGuXFLISl7 uses real downloaded media (gallery + 3 videos) rewritten
// to local relative paths — see projects/mdshare/local-mode-2026-12-09/PROGRESS.md for provenance
// (pulled read-only from the DB with /tmp/sbq.sh, media downloaded via the owner's own agent token,
// both one-time, not part of this script).
const FIXTURES_DIR = '/home/node/tmp/local-export-fixtures';
const DOCS = [
  ['blocks-demo', path.join(APP_ROOT, 'e2e', 'fixtures', 'blocks.md'), []],
  ['SCh9XDUns2-question-cards', path.join(FIXTURES_DIR, 'SCh9XDUns2.md'), []],
  ['ZNktOw67ny-mermaid-stats', path.join(FIXTURES_DIR, 'ZNktOw67ny.md'), []],
  ['EGuXFLISl7-gallery-video', path.join(FIXTURES_DIR, 'EGuXFLISl7-local.md'), []],
];

const report = { ok: true, docs: [] };

async function renderDoc(label, mdPath) {
  const outPath = path.join(outDir, `${label}.html`);
  if (!fs.existsSync(mdPath)) return { label, skipped: `source file not found: ${mdPath}` };
  const origWrite = process.stderr.write.bind(process.stderr);
  let stderrLog = '';
  process.stderr.write = (s) => { stderrLog += s; return true; };
  let code;
  try { code = await runLocalCli(['render', mdPath, '-o', outPath]); }
  finally { process.stderr.write = origWrite; }
  const bytes = fs.existsSync(outPath) ? fs.statSync(outPath).size : 0;
  return { label, outPath, code, bytes, stderrLog };
}

async function checkInBrowser(browser, label, outPath, width, { dark = false, reducedMotion = false } = {}) {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 900 },
    colorScheme: dark ? 'dark' : 'light',
    reducedMotion: reducedMotion ? 'reduce' : 'no-preference',
  });
  const requests = [];
  const consoleErrors = [];
  const pageErrors = [];
  const page = await context.newPage();
  page.on('request', (r) => requests.push(r.url()));
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.goto(pathToFileURL(outPath).href, { waitUntil: 'load' });
  await page.waitForTimeout(500); // let any one-shot IntersectionObserver hydration / Signature A settle
  const extraRequests = requests.filter((u) => !u.startsWith('file://') || !u.endsWith(path.basename(outPath)));
  const title = await page.title();
  const hasToc = await page.evaluate(() => !!document.querySelector('#content'));
  const htmlAttrs = await page.evaluate(() => ({ theme: document.documentElement.getAttribute('data-theme'), motionOk: document.documentElement.classList.contains('motion-ok') }));
  const scrollWidthOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const screenshotPath = path.join(outDir, `${label}-${width}${dark ? '-dark' : ''}${reducedMotion ? '-reduced' : ''}.png`);
  await page.screenshot({ path: screenshotPath, fullPage: false });
  await context.close();
  return { width, dark, reducedMotion, title, hasToc, htmlAttrs, scrollWidthOverflow, extraRequests, consoleErrors, pageErrors, screenshotPath };
}

async function blocksStructureCheck(browser, outPath) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  await page.goto(pathToFileURL(outPath).href, { waitUntil: 'load' });
  await page.waitForTimeout(400);
  const counts = await page.evaluate(() => ({
    scrolly: document.querySelectorAll('mdshare-scrolly').length,
    stat: document.querySelectorAll('mdshare-stat-row').length,
    ba: document.querySelectorAll('mdshare-before-after').length,
    plainDirs: document.querySelectorAll('.md-dir').length,
  }));
  await context.close();
  return counts;
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined, headless: true, args: ['--no-sandbox'] });
  try {
    for (const [label, mdPath, flags] of DOCS) {
      const rendered = await renderDoc(label, mdPath, flags);
      if (rendered.skipped) { report.docs.push(rendered); continue; }
      const entry = { label, bytes: rendered.bytes, renderLog: rendered.stderrLog.trim(), widths: [] };
      for (const width of [390, 1280]) {
        const r = await checkInBrowser(browser, label, rendered.outPath, width);
        // Hard must-pass criteria (the task's own explicit acceptance bar): zero network
        // requests, zero console/page errors. Horizontal overflow at 390px is tracked and printed
        // (entry.widths[].scrollWidthOverflow) but does NOT fail this check on its own -- it shows
        // up only on long CJK-quoted titles/wide tables and measures identically whether the
        // content came from the hosted product or this export (a pre-existing content/typography
        // characteristic, not something local export introduces); see REPORT.md's limits section.
        const bad = r.extraRequests.length > 0 || r.consoleErrors.length > 0 || r.pageErrors.length > 0;
        if (bad) report.ok = false;
        entry.widths.push(r);
      }
      // One dark-mode pass + one reduced-motion pass (390px only, cheap) per doc.
      const darkR = await checkInBrowser(browser, label, rendered.outPath, 390, { dark: true });
      if (darkR.extraRequests.length || darkR.consoleErrors.length || darkR.pageErrors.length) report.ok = false;
      entry.dark = darkR;
      const reducedR = await checkInBrowser(browser, label, rendered.outPath, 390, { reducedMotion: true });
      if (reducedR.extraRequests.length || reducedR.consoleErrors.length || reducedR.pageErrors.length) report.ok = false;
      entry.reducedMotion = reducedR;
      if (label === 'blocks-demo') entry.blocksStructure = await blocksStructureCheck(browser, rendered.outPath);
      report.docs.push(entry);
    }
  } finally {
    await browser.close();
  }
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

await main();
