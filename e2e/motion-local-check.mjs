#!/usr/bin/env node
// e2e/motion-local-check.mjs: `npx mdshare render` of a document with :::motion blocks, opened over file:// with the
// network cut: the player is inlined (only because the document uses the block), the blocks play offline, a document
// without the block carries none of it, and the bad-data block shows its readable fallback.
//   node e2e/motion-local-check.mjs [--out dir]
import { ensureNoProxyEnv } from './_proxy-guard.mjs';
await ensureNoProxyEnv();
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { runLocalCli } from '../mcp/bin/local-render.mjs';

const E2E_DIR = path.resolve(new URL('.', import.meta.url).pathname);
const out = path.resolve(process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : path.join(process.env.TMPDIR || '/tmp', 'mdshare-motion-local'));
fs.mkdirSync(out, { recursive: true });
const withMotion = path.join(out, 'motion.html'); const without = path.join(out, 'plain.html');
await runLocalCli(['render', path.join(E2E_DIR, 'fixtures', 'motion.md'), '-o', withMotion]);
await runLocalCli(['render', path.join(E2E_DIR, 'fixtures', 'blocks.md'), '-o', without]);
const sizes = { withMotion: fs.statSync(withMotion).size, without: fs.statSync(without).size };
const report = { ok: true, sizes, checks: [] };
const check = (cond, msg) => { report.checks.push({ pass: !!cond, msg }); if (!cond) report.ok = false; };
check(!/acknowledgeRemotionLicense/.test(fs.readFileSync(without, 'utf8')), 'a document without :::motion carries no player');
check(/acknowledgeRemotionLicense/.test(fs.readFileSync(withMotion, 'utf8')), 'a document with :::motion inlines the player');

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined, headless: true, args: ['--no-sandbox'] });
try {
  for (const width of [390, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, reducedMotion: 'no-preference' });
    const page = await context.newPage();
    const net = []; const errs = [];
    page.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) net.push(r.url()); });
    page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(pathToFileURL(withMotion).href);
    await page.waitForSelector('mdshare-motion', { state: 'attached', timeout: 10000 });
    const n = await page.locator('mdshare-motion').count();
    check(n === 6, `${width}px: 6 blocks upgraded (${n})`);
    for (let i = 0; i < 6; i++) {
      await page.evaluate((i) => document.querySelectorAll('mdshare-motion')[i].scrollIntoView({ block: 'center' }), i);
      await page.waitForFunction((i) => /playing|static|error/.test(document.querySelectorAll('mdshare-motion')[i].getAttribute('data-state') || ''), i, { timeout: 15000 }).catch(() => {});
      const s = await page.evaluate((i) => { const b = document.querySelectorAll('mdshare-motion')[i]; return { t: b.getAttribute('data-template'), state: b.getAttribute('data-state'), svg: !!b.querySelector('svg'), cap: (b.querySelector('.mds-motion-caption') || {}).textContent }; }, i);
      if (i < 4) check(s.state === 'playing' && s.svg, `${width}px ${s.t}: plays offline (state ${s.state})`);
      if (i === 5) check(s.state === 'error', `${width}px bad data: readable fallback (state ${s.state})`);
      check(!!s.cap, `${width}px ${s.t}: caption present`);
    }
    check(net.length === 0, `${width}px: zero network requests (${net.slice(0, 3)})`);
    check(errs.length === 0, `${width}px: no JS errors (${errs.slice(0, 2)})`);
    await context.close();
  }
} finally { await browser.close(); }
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.ok ? 0 : 1;
