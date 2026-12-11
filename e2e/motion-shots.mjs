#!/usr/bin/env node
// e2e/motion-shots.mjs — look at every :::motion block of a Markdown file the way a reader sees it:
// screenshots of each block at a given width / shell / skin / theme, optionally a Playwright screen
// recording of the page while each block plays, and the facts the e2e feature asserts (state, size,
// first-frame time, transferred bytes of the island).
//
//   node e2e/motion-shots.mjs <file.md> --out <dir> [--widths 390,1280] [--shell press|classic] [--skin warm|...]
//        [--theme light|dark] [--psset ink|oil] [--reduced] [--video] [--throttle] [--image file.webp|png]  (served as media:imgMOT0001 for a metaphor block)
//
// --throttle: CDP "slow phone" profile (4x CPU slowdown, 1.6 Mbps down / 750 kbps up, 150 ms RTT) for the
// time-to-first-frame / transferred-size numbers.
import { ensureNoProxyEnv } from './_proxy-guard.mjs';
await ensureNoProxyEnv();

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startFakeSupabase } from './fake-supabase.mjs';
import { startServer } from './server.mjs';

const OWNER_PASSWORD = 'e2e-test-password';
const E2E_DIR = path.resolve(new URL('.', import.meta.url).pathname);
const args = { _: [] };
{ const a = process.argv.slice(2); for (let i = 0; i < a.length; i++) { if (a[i].startsWith('--')) { const k = a[i].slice(2); const n = a[i + 1]; if (n !== undefined && !n.startsWith('--')) { args[k] = n; i++; } else args[k] = true; } else args._.push(a[i]); } }
const file = args._[0];
if (!file || !fs.existsSync(file)) { console.error('Usage: node e2e/motion-shots.mjs <file.md> --out <dir> [--widths 390,1280] [--shell press|classic] [--skin X] [--theme light|dark] [--reduced] [--video] [--throttle]'); process.exit(2); }
let markdown = fs.readFileSync(file, 'utf8');
if (args.skin && !/^---[ \t]*\r?\n/.test(markdown)) markdown = `---\nskin: ${args.skin}\n---\n${markdown}`;
const outDir = path.resolve(String(args.out || path.join(process.env.TMPDIR || '/tmp', 'mdshare-motion-shots')));
fs.mkdirSync(outDir, { recursive: true });
const widths = String(args.widths || '390,1280').split(',').map((w) => parseInt(w, 10));
const tag = [args.shell || 'press', args.psset === 'oil' ? 'oils' : '', args.skin || '', args.theme || 'light', args.reduced ? 'reduced' : ''].filter(Boolean).join('-');

const sb = await startFakeSupabase({});
const srv = await startServer({ root: path.resolve(path.join(E2E_DIR, '..')), supabaseUrl: sb.url });
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined, headless: true, args: ['--no-sandbox'] });
const report = { file: path.resolve(file), tag, widths: [] };
try {
  const login = await fetch(`${srv.url}/api/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: OWNER_PASSWORD }) });
  const sc = login.headers.get('set-cookie') || '';
  const cookie = { name: sc.slice(0, sc.indexOf('=')), value: sc.slice(sc.indexOf('=') + 1, sc.indexOf(';')), url: srv.url };
  const created = await (await fetch(`${srv.url}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markdown }) })).json();
  if (args.image) {
    const buf = fs.readFileSync(path.resolve(String(args.image))); const ext = path.extname(String(args.image)).slice(1).toLowerCase();
    const mime = ext === 'webp' ? 'image/webp' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/png';
    sb.seed('mdshare_media', { id: 'imgMOT0001', owner_id: 1, doc_id: created.id, storage_path: `u/imgMOT0001.${ext}`, mime, bytes: buf.length, status: 'ready', finalized_at: new Date().toISOString() });
    sb.storage.put(`u/imgMOT0001.${ext}`, buf, mime);
  }
  for (const width of widths) {
    const ctxOpts = { viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: args.reduced ? 'reduce' : 'no-preference', colorScheme: args.theme === 'dark' ? 'dark' : 'light', ignoreHTTPSErrors: true };
    if (args.video) ctxOpts.recordVideo = { dir: path.join(outDir, `video-${width}-${tag}`), size: { width: Math.min(width, 800), height: Math.round(Math.min(width, 800) * (width < 600 ? 844 / width : 900 / width)) } };
    const context = await browser.newContext(ctxOpts);
    await context.route(/^https:\/\//, (r) => (/^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(r.request().url()) ? r.fulfill({ status: 200, body: '' }) : r.abort()));
    await context.addCookies([cookie]);
    await context.addInitScript(({ shell, theme, ps }) => { try { if (shell) localStorage.setItem('mds_shell', shell); if (theme) localStorage.setItem('mdshare-theme', theme); if (ps) localStorage.setItem('mds_ps_set', ps); } catch (e) { /* ignore */ } }, { shell: args.shell || 'press', theme: args.theme || 'light', ps: args.psset || '' });
    const page = await context.newPage();
    const jsErrors = [];
    page.on('pageerror', (e) => jsErrors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) jsErrors.push(`console: ${m.text()}`); });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    const sizes = new Map();
    cdp.on('Network.responseReceived', (e) => sizes.set(e.requestId, { url: e.response.url, status: e.response.status }));
    cdp.on('Network.loadingFinished', (e) => { const s = sizes.get(e.requestId); if (s) s.encoded = e.encodedDataLength; });
    if (args.throttle) {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
    }
    await page.goto(`${srv.url}/v/${created.id}?as=reader`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll('#content mdshare-motion, #content .md-dir[data-dir="motion"]').length > 0, null, { timeout: 15000 }).catch(() => {});
    const count = await page.evaluate(() => document.querySelectorAll('#content mdshare-motion').length);
    const blocks = [];
    for (let i = 0; i < count; i++) {
      const el = page.locator('#content mdshare-motion').nth(i);
      await el.scrollIntoViewIfNeeded();
      await el.evaluate((n) => n.scrollIntoView({ block: 'center' }));
      await page.waitForFunction((i) => { const n = document.querySelectorAll('#content mdshare-motion')[i]; const s = n && n.getAttribute('data-state'); return s && s !== 'loading'; }, i, { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(args.reduced ? 400 : 900);
      const mid = path.join(outDir, `${path.basename(file, '.md')}-${width}-${tag}-${i + 1}-mid.png`);
      await el.screenshot({ path: mid });
      if (!args.reduced) {
        await page.waitForFunction((i) => { const n = document.querySelectorAll('#content mdshare-motion')[i]; return n && /ended|error/.test(n.getAttribute('data-state') || ''); }, i, { timeout: 45000 }).catch(() => {});
        await page.waitForTimeout(300);
      }
      const end = path.join(outDir, `${path.basename(file, '.md')}-${width}-${tag}-${i + 1}-end.png`);
      await el.screenshot({ path: end });
      blocks.push(await el.evaluate((n) => ({ template: n.getAttribute('data-template'), state: n.getAttribute('data-state'), ttff: n.getAttribute('data-ttff'), box: (() => { const r = n.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })() })));
    }
    const island = [...sizes.values()].filter((s) => /motion-island/.test(s.url));
    const facts = await page.evaluate(() => ({ overflowPx: document.documentElement.scrollWidth - innerWidth }));
    report.widths.push({ width, count, blocks, jsErrors, overflowPx: facts.overflowPx, island: island.map((s) => ({ url: s.url.replace(/^https?:\/\/[^/]+/, ''), status: s.status, transferredBytes: s.encoded })) });
    await context.close();
  }
} finally { await browser.close(); await srv.close(); await sb.close(); }
console.log(JSON.stringify(report, null, 2));
