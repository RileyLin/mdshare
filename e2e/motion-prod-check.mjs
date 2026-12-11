#!/usr/bin/env node
// e2e/motion-prod-check.mjs: after a deploy, check `:::motion` on the LIVE site: the player file's real transferred size,
// the publish receipt's motion warnings, and (when the anonymous reader can open the paste) the blocks playing, with the
// throttled phone profile for time-to-first-frame.   node e2e/motion-prod-check.mjs [--site URL] [--out file.json]
import { ensureNoProxyEnv } from './_proxy-guard.mjs';
await ensureNoProxyEnv();
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright-core';

const E2E_DIR = path.resolve(new URL('.', import.meta.url).pathname);
const arg = (k, d) => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : d);
const SITE = arg('site', 'https://mdshare-rileylins-projects.vercel.app').replace(/\/$/, '');
const outFile = arg('out', '');
const md = fs.readFileSync(path.join(E2E_DIR, 'fixtures', 'motion.md'), 'utf8').replace(/:::motion metaphor[\s\S]*?\n:::\n\n/, '');
const report = { site: SITE, checkedAt: new Date().toISOString() };

const health = await (await fetch(`${SITE}/api/health`)).json();
report.health = { commit: health.commit || health.sha || null, ok: health.ok ?? null };
const head = await fetch(`${SITE}/vendor/motion-island-1.js`, { headers: { 'accept-encoding': 'br' } });
const body = Buffer.from(await head.arrayBuffer());
report.island = { status: head.status, contentEncoding: head.headers.get('content-encoding'), cacheControl: head.headers.get('cache-control'), decodedBytes: body.length };
// transferred size = what the wire carried (curl reports the encoded bytes)
const curl = spawnSync('curl', ['-s', '-H', 'accept-encoding: br', '-o', '/dev/null', '-w', '%{size_download} %{content_type}', `${SITE}/vendor/motion-island-1.js`], { encoding: 'utf8' });
report.island.transferredBytes = Number((curl.stdout || '').split(' ')[0]) || null;

const created = await fetch(`${SITE}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markdown: md }) });
const cj = await created.json().catch(() => ({}));
report.publish = { status: created.status, id: cj.id || null, motionWarnings: ((cj.checks || {}).warnings || []).filter((w) => /^motion-/.test(w.rule)).map((w) => `${w.rule}: ${w.message.slice(0, 90)}`) };

if (cj.id) {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined, headless: true, args: ['--no-sandbox'] });
  try {
    report.view = [];
    for (const [width, throttle] of [[390, false], [1280, false], [390, true]]) {
      const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600 });
      const page = await context.newPage(); const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      const cdp = await context.newCDPSession(page); await cdp.send('Network.enable');
      const sizes = new Map();
      cdp.on('Network.responseReceived', (e) => sizes.set(e.requestId, { url: e.response.url }));
      cdp.on('Network.loadingFinished', (e) => { const s = sizes.get(e.requestId); if (s) s.bytes = e.encodedDataLength; });
      if (throttle) { await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 }); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 }); }
      const resp = await page.goto(`${SITE}/v/${cj.id}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(3000);
      const n = await page.locator('#content mdshare-motion').count();
      const blocks = [];
      for (let i = 0; i < n; i++) {
        await page.evaluate((i) => document.querySelectorAll('#content mdshare-motion')[i].scrollIntoView({ block: 'center' }), i);
        await page.waitForFunction((i) => { const s = document.querySelectorAll('#content mdshare-motion')[i].getAttribute('data-state'); return s && s !== 'loading'; }, i, { timeout: 40000 }).catch(() => {});
        await page.waitForTimeout(800);
        blocks.push(await page.evaluate((i) => { const b = document.querySelectorAll('#content mdshare-motion')[i]; return { template: b.getAttribute('data-template'), state: b.getAttribute('data-state'), ttff: b.getAttribute('data-ttff') }; }, i));
      }
      const island = [...sizes.values()].filter((s) => /motion-island/.test(s.url));
      report.view.push({ width, throttled: throttle, httpStatus: resp && resp.status(), blocks: n, states: blocks, jsErrors: errs.slice(0, 3), islandTransferred: island.map((s) => s.bytes) });
      await context.close();
    }
  } finally { await browser.close(); }
}
console.log(JSON.stringify(report, null, 2));
if (outFile) fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
