// e2e/_capture-evidence-v3b.mjs — Evidence capture for the v3b follow-up (2026-12-02): owner
// review of v3's shots (reading-modes-2026-12-01/v3/shots/graph-wide-1280.png and
// graph-deep-390-fullscreen.png) found leaf-node titles clipped to "渗透…"/"竞争…"/"前提…" and the
// floating ✨ 换个读法 pill covering bottom nodes on the phone full-screen map. This script re-runs
// the exact same 3 fixtures (flat/wide/deep, from the shared e2e/_reading-modes-fixtures.mjs) at
// 1280 and 390-fullscreen after the fix, writing NEW files with a `-v3b` suffix alongside the
// original v3 shots (never overwriting them, so the before/after stays comparable) plus a
// standalone layout-proof-v3b.json. Does not re-record the v3 video (not part of this follow-up).
import { ensureNoProxyEnv } from './_proxy-guard.mjs';
await ensureNoProxyEnv();

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startFakeSupabase } from './fake-supabase.mjs';
import { startFakeOpenAI } from './fake-openai.mjs';
import { startServer } from './server.mjs';
import { FIXTURES, fixtureConceptRows } from './_reading-modes-fixtures.mjs';

const EVIDENCE = path.resolve('/home/node/.openclaw/workspace/projects/mdshare/reading-modes-2026-12-01/v3');
const SHOTS = path.join(EVIDENCE, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

async function main() {
  const sb = await startFakeSupabase({});
  const openai = await startFakeOpenAI({});
  process.env.OPENAI_BASE_URL = openai.url;
  process.env.OPENAI_API_KEY = 'evidence-key';
  const srv = await startServer({ supabaseUrl: sb.url, root: process.cwd() });
  const browser = await chromium.launch({ args: ['--no-sandbox'] });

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

  const docs = {};
  for (const fx of FIXTURES) {
    const doc = await seed(fx.body);
    await generateNow(doc.id);
    const row = sb.tables.mdshare_doc_structure.find((r) => r.id === doc.id);
    Object.assign(row, { concepts: fixtureConceptRows(fx), quiz: [], events: [], schema_version: 2 });
    docs[fx.name] = doc;
    console.log(`seeded ${fx.name}: ${doc.id} (${fx.concepts.length} concepts)`);
  }

  const report = {};

  // Same per-node title-clip + pill-overlap + overlap checks as e2e/run.mjs's own automated
  // assertions (kept in sync by eye, not by import, since this script also needs to produce a
  // screenshot alongside each check) -- see that file's `labelClipReport`/`pillOverlapsAnyNode`.
  for (const fx of FIXTURES) {
    const doc = docs[fx.name];

    // 1280px desktop panel.
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
      await login(context);
      const page = await context.newPage();
      await page.goto(`${srv.url}/v/${doc.id}`, { waitUntil: 'load' });
      await page.waitForSelector('#content h1', { timeout: 5000 });
      await enterMode(page, '概念图');
      await page.waitForSelector('#rm-graph-panel .rm-node.root.ready', { timeout: 10000 });
      await page.waitForTimeout(2000);
      await page.screenshot({ path: path.join(SHOTS, `graph-${fx.name}-1280-v3b.png`) });

      const r = await page.evaluate(() => {
        const stage = document.getElementById('rm-stage');
        const nodes = Array.from(stage.querySelectorAll('.rm-node')).map((n) => n.getBoundingClientRect());
        const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        let nodeOverlaps = 0;
        for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) if (overlaps(nodes[i], nodes[j])) nodeOverlaps++;
        const labels = Array.from(stage.querySelectorAll('.rm-node .bub .label'));
        const clipped = labels.filter((el) => {
          const text = (el.textContent || '').trim();
          return text.length <= 12 && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
        }).map((el) => el.textContent.trim());
        return { nodeCount: nodes.length, nodeOverlaps, clipped, hScroll: document.documentElement.scrollWidth - innerWidth };
      });
      report[`${fx.name}-1280`] = r;
      await context.close();
    }

    // 390px phone: full-screen map + pill-overlap check.
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
      await login(context);
      const page = await context.newPage();
      await page.goto(`${srv.url}/v/${doc.id}`, { waitUntil: 'load' });
      await page.waitForSelector('#content h1', { timeout: 5000 });
      await enterMode(page, '概念图');
      await page.waitForSelector('#rm-graph-panel', { timeout: 8000 });
      await page.click('#rm-graph-panel .rm-peek');
      await page.waitForSelector('#rm-graph-panel .rm-node.root.ready', { timeout: 10000 });
      await page.waitForTimeout(2000);
      await page.screenshot({ path: path.join(SHOTS, `graph-${fx.name}-390-fullscreen-v3b.png`) });

      const r = await page.evaluate(() => {
        const stage = document.getElementById('rm-stage');
        const nodes = Array.from(stage.querySelectorAll('.rm-node')).map((n) => n.getBoundingClientRect());
        const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        let nodeOverlaps = 0;
        for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) if (overlaps(nodes[i], nodes[j])) nodeOverlaps++;
        const labels = Array.from(stage.querySelectorAll('.rm-node .bub .label'));
        const clipped = labels.filter((el) => {
          const text = (el.textContent || '').trim();
          return text.length <= 12 && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
        }).map((el) => el.textContent.trim());
        const pill = document.getElementById('modes-pill');
        const pillBox = pill ? pill.getBoundingClientRect() : null;
        const pillVisible = !!(pillBox && pillBox.width > 0 && pillBox.height > 0 && getComputedStyle(pill).display !== 'none');
        const pillOverlapsNode = pillVisible && nodes.some((n) => overlaps(pillBox, n));
        return { nodeCount: nodes.length, nodeOverlaps, clipped, pillVisible, pillOverlapsNode, hScroll: document.documentElement.scrollWidth - innerWidth };
      });
      report[`${fx.name}-390-fullscreen`] = r;
      await context.close();
    }
  }

  fs.writeFileSync(path.join(EVIDENCE, 'layout-proof-v3b.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.log('v3b screenshots done');

  await browser.close();
  await srv.close();
  await sb.close();
  await openai.close();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
