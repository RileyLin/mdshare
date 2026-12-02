// e2e/_capture-evidence-v3c.mjs — Evidence capture for the v3c follow-up (2026-12-02): owner
// review of reading-modes-2026-12-01/v3/shots/graph-wide-1280-v3b.png found the floating
// 阅读模式/✨换个读法 pills (bottom-right) overlapping the bottom nodes of the DESKTOP concept-map
// side panel (not the phone full-screen takeover v3b already fixed). This script re-runs the
// exact WIDE fixture (e2e/_reading-modes-fixtures.mjs) at 1280x900 after the fix
// (reading-modes.js's reserveBottomForPills()), writing a single settled screenshot
// `graph-wide-1280-v3c.png` alongside the existing v3/v3b shots (never overwriting them).
import { ensureNoProxyEnv } from './_proxy-guard.mjs';
await ensureNoProxyEnv();

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startFakeSupabase } from './fake-supabase.mjs';
import { startFakeOpenAI } from './fake-openai.mjs';
import { startServer } from './server.mjs';
import { WIDE, fixtureConceptRows } from './_reading-modes-fixtures.mjs';

const EVIDENCE = path.resolve('/home/node/.openclaw/workspace/projects/mdshare/reading-modes-2026-12-01/v3');
const SHOTS = path.join(EVIDENCE, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

async function main() {
  const sb = await startFakeSupabase({});
  const openai = await startFakeOpenAI({});
  process.env.OPENAI_BASE_URL = openai.url;
  process.env.OPENAI_API_KEY = 'evidence-key';
  const srv = await startServer({ supabaseUrl: sb.url, root: process.cwd() });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });

  const loginRes = await fetch(`${srv.url}/api/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'e2e-test-password' }) });
  const setCookie = loginRes.headers.get('set-cookie');
  const [cookieName, ...cookieRest] = setCookie.split(';')[0].split('=');
  const OWNER_COOKIE = { name: cookieName, value: cookieRest.join('=') };

  async function login(context) {
    await context.addCookies([{ name: OWNER_COOKIE.name, value: OWNER_COOKIE.value, url: srv.url }]);
  }
  async function seed(markdown) {
    const r = await fetch(`${srv.url}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markdown }) });
    const doc = await r.json();
    await fetch(`${srv.url}/api/pin`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: doc.id, kind: 'paste', is_public: true }) });
    return doc;
  }
  async function generateNow(docId) {
    await fetch(`${srv.url}/api/doc?action=structuregenerate`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: `${OWNER_COOKIE.name}=${OWNER_COOKIE.value}` }, body: JSON.stringify({ id: docId }) });
  }
  async function enterMode(page, label) {
    await page.click('#modes-pill');
    await page.waitForSelector('#modes-menu.show', { timeout: 3000 });
    await page.locator('#modes-menu button', { hasText: label }).click();
  }

  const doc = await seed(WIDE.body);
  await generateNow(doc.id);
  const row = sb.tables.mdshare_doc_structure.find((r) => r.id === doc.id);
  Object.assign(row, { concepts: fixtureConceptRows(WIDE), quiz: [], events: WIDE.events || [], schema_version: 2 });
  console.log(`seeded wide: ${doc.id} (${WIDE.concepts.length} concepts)`);

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  await login(context);
  const page = await context.newPage();
  await page.goto(`${srv.url}/v/${doc.id}`, { waitUntil: 'load' });
  await page.waitForSelector('#content h1', { timeout: 5000 });
  await enterMode(page, '概念图');
  await page.waitForSelector('#rm-graph-panel .rm-node.root.ready', { timeout: 10000 });
  await page.waitForTimeout(600); // let the settle-physics finish before the screenshot (same pause the v3/v3b scripts use)

  const outPath = path.join(SHOTS, 'graph-wide-1280-v3c.png');
  await page.screenshot({ path: outPath });

  const r = await page.evaluate(() => {
    const stage = document.getElementById('rm-stage');
    const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const clipBoxOf = (el) => {
      let rect = el.getBoundingClientRect();
      let box = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
      let anc = el.parentElement;
      while (anc && box.left < box.right && box.top < box.bottom) {
        const cs = getComputedStyle(anc);
        if (['auto', 'hidden', 'scroll'].includes(cs.overflowY) || ['auto', 'hidden', 'scroll'].includes(cs.overflowX)) {
          const ar = anc.getBoundingClientRect();
          box = { left: Math.max(box.left, ar.left), top: Math.max(box.top, ar.top), right: Math.min(box.right, ar.right), bottom: Math.min(box.bottom, ar.bottom) };
        }
        anc = anc.parentElement;
      }
      return box;
    };
    const nodeBoxes = Array.from(stage.querySelectorAll('.rm-node')).map((n) => n.getBoundingClientRect());
    let nodeOverlaps = 0;
    for (let i = 0; i < nodeBoxes.length; i++) for (let j = i + 1; j < nodeBoxes.length; j++) if (overlaps(nodeBoxes[i], nodeBoxes[j])) nodeOverlaps++;
    const pills = ['modes-pill', 'restyle-pill'].map((id) => document.getElementById(id)).filter((el) => el && getComputedStyle(el).display !== 'none');
    const pillBoxes = pills.map((el) => el.getBoundingClientRect());
    const visibleNodeBoxes = Array.from(stage.querySelectorAll('.rm-node')).map(clipBoxOf).filter((b) => b.right > b.left && b.bottom > b.top);
    const pillOverlapsNode = pillBoxes.some((p) => visibleNodeBoxes.some((n) => overlaps(p, n)));
    return { nodeCount: nodeBoxes.length, nodeOverlaps, pillCount: pillBoxes.length, pillOverlapsNode, hScroll: document.documentElement.scrollWidth - innerWidth };
  });
  console.log('v3c wide @1280x900:', JSON.stringify(r));
  console.log(`screenshot written: ${outPath}`);

  await context.close();
  await browser.close();
  await srv.close();
  await sb.close();
  await openai.close();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
