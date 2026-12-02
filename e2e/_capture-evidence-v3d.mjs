// e2e/_capture-evidence-v3d.mjs — Evidence capture for the v3d follow-up (2026-12-02): owner
// review of reading-modes-2026-12-01/v3/shots/graph-wide-1280-v3c.png found the ROOT node
// ('一份产品决策框架') sitting bottom-left with its last line clipped by the panel bottom, once
// `reserveBottomForPills` (v3c) clamps `.rm-panel-body`'s own height for the floating pills on a
// short (1280x800) viewport. This script re-runs the WIDE and DEEP fixtures
// (e2e/_reading-modes-fixtures.mjs) at 1280x800 after the fit-to-panel fix (reading-modes.js's
// `applyGraphFit`), writing two settled screenshots (`graph-wide-1280-v3d.png`,
// `graph-deep-1280-v3d.png`) alongside the existing v3/v3b/v3c shots (never overwriting them).
import { ensureNoProxyEnv } from './_proxy-guard.mjs';
await ensureNoProxyEnv();

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startFakeSupabase } from './fake-supabase.mjs';
import { startFakeOpenAI } from './fake-openai.mjs';
import { startServer } from './server.mjs';
import { WIDE, DEEP, fixtureConceptRows } from './_reading-modes-fixtures.mjs';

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

  async function capture(fixture, outName) {
    const doc = await seed(fixture.body);
    await generateNow(doc.id);
    const row = sb.tables.mdshare_doc_structure.find((r) => r.id === doc.id);
    Object.assign(row, { concepts: fixtureConceptRows(fixture), quiz: [], events: fixture.events || [], schema_version: 2 });
    console.log(`seeded ${fixture.name}: ${doc.id} (${fixture.concepts.length} concepts)`);

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await login(context);
    const page = await context.newPage();
    await page.goto(`${srv.url}/v/${doc.id}`, { waitUntil: 'load' });
    await page.waitForSelector('#content h1', { timeout: 5000 });
    await enterMode(page, '概念图');
    await page.waitForSelector('#rm-graph-panel .rm-node.root.ready', { timeout: 10000 });
    await page.waitForTimeout(600); // let the settle-physics finish before the screenshot (same pause the v3/v3b/v3c scripts use)

    const outPath = path.join(SHOTS, outName);
    await page.screenshot({ path: outPath });

    const r = await page.evaluate(() => {
      const body = document.getElementById('rm-panel-body');
      const root = document.getElementById('rm-n-root');
      const bodyRect = body.getBoundingClientRect();
      const rootRect = root.getBoundingClientRect();
      const rootVisible = rootRect.top >= bodyRect.top - 1 && rootRect.bottom <= bodyRect.bottom + 1;
      const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const nodeBoxes = Array.from(document.querySelectorAll('#rm-stage .rm-node')).map((n) => n.getBoundingClientRect());
      let nodeOverlaps = 0;
      for (let i = 0; i < nodeBoxes.length; i++) for (let j = i + 1; j < nodeBoxes.length; j++) if (overlaps(nodeBoxes[i], nodeBoxes[j])) nodeOverlaps++;
      return {
        nodeCount: nodeBoxes.length, nodeOverlaps,
        rootVisible, bodyRect: { top: bodyRect.top, bottom: bodyRect.bottom }, rootRect: { top: rootRect.top, bottom: rootRect.bottom },
        hScroll: document.documentElement.scrollWidth - innerWidth,
      };
    });
    console.log(`v3d ${fixture.name} @1280x800:`, JSON.stringify(r));
    console.log(`screenshot written: ${outPath}`);
    await context.close();
  }

  await capture(WIDE, 'graph-wide-1280-v3d.png');
  await capture(DEEP, 'graph-deep-1280-v3d.png');

  await browser.close();
  await srv.close();
  await sb.close();
  await openai.close();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
