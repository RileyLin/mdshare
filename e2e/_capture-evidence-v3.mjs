// e2e/_capture-evidence-v3.mjs — Evidence capture for reading-modes v3 (2026-12-02 layout fix):
// settled screenshots + a real-speed graph-open mp4, across 3 fixture documents of different
// shapes (flat / wide / deep-ish — see FIXTURES below), at 1280 and 390, plus the phone
// full-screen map. Reuses the same e2e infra (fake Supabase, fake OpenAI, local server) as
// e2e/run.mjs and the same approach e2e/_capture-evidence-v2.mjs used (seed a real document,
// generate once for real, then overwrite the cached row with a hand-built concepts payload so
// every screenshot shows an exact, known tree shape) — never touches a real network or a real
// OpenAI key.
import { ensureNoProxyEnv } from './_proxy-guard.mjs';
await ensureNoProxyEnv();

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { startFakeSupabase } from './fake-supabase.mjs';
import { startFakeOpenAI } from './fake-openai.mjs';
import { startServer } from './server.mjs';
import { FIXTURES, fixtureConceptRows } from './_reading-modes-fixtures.mjs';

const EVIDENCE = path.resolve('/home/node/.openclaw/workspace/projects/mdshare/reading-modes-2026-12-01/v3');
const SHOTS = path.join(EVIDENCE, 'shots');
const VIDEO = path.join(EVIDENCE, 'video');
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(VIDEO, { recursive: true });
const FFMPEG = '/home/node/.openclaw/tools/bin/ffmpeg';

// ---------- 3 fixtures of different shapes (per the task brief) -- moved to the shared
// e2e/_reading-modes-fixtures.mjs during the v3b follow-up (2026-12-02) so e2e/run.mjs's own
// automated assertions use the exact same flat/wide/deep shapes as this evidence capture,
// instead of a second, driftable copy. ----------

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
    Object.assign(row, {
      concepts: fixtureConceptRows(fx),
      quiz: [],
      events: [],
      schema_version: 2,
    });
    docs[fx.name] = doc;
    console.log(`seeded ${fx.name}: ${doc.id} (${fx.concepts.length} concepts)`);
  }

  const overlapReport = {};

  // ---------- Settled screenshots per fixture: 1280 (desktop panel) + 390 (collapsed + full
  // screen map) ----------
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
      await page.waitForTimeout(2000); // settled, no mid-transition ghosting
      await page.screenshot({ path: path.join(SHOTS, `graph-${fx.name}-1280.png`) });

      // No-overlap / no-horizontal-scroll proof, captured alongside the screenshot (same numbers
      // the e2e assertions check — see e2e/run.mjs's new reading-modes assertions).
      const report = await page.evaluate(() => {
        const stage = document.getElementById('rm-stage');
        const sb = stage.getBoundingClientRect();
        const nodes = Array.from(stage.querySelectorAll('.rm-node')).map((n) => n.getBoundingClientRect());
        const labels = Array.from(stage.querySelectorAll('svg text.rm-link-label')).map((t) => t.getBoundingClientRect());
        const paths = Array.from(stage.querySelectorAll('svg path.rm-link'));
        const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        let nodeOverlaps = 0;
        for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) if (overlaps(nodes[i], nodes[j])) nodeOverlaps++;
        let labelOverNode = 0;
        for (const l of labels) for (const n of nodes) if (overlaps(l, n)) labelOverNode++;
        const maxEdgeLen = Math.max(0, ...paths.map((p) => p.getTotalLength()));
        const panelDiag = Math.hypot(sb.width, sb.height);
        return {
          nodeCount: nodes.length,
          nodeOverlaps,
          labelOverNode,
          maxEdgeLen: Math.round(maxEdgeLen),
          panelDiag: Math.round(panelDiag),
          hScroll: document.documentElement.scrollWidth - innerWidth,
        };
      });
      overlapReport[`${fx.name}-1280`] = report;
      await context.close();
    }

    // 390px phone: collapsed peek, then full-screen map.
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
      await page.screenshot({ path: path.join(SHOTS, `graph-${fx.name}-390-fullscreen.png`) });

      const report = await page.evaluate(() => {
        const stage = document.getElementById('rm-stage');
        const nodes = Array.from(stage.querySelectorAll('.rm-node')).map((n) => n.getBoundingClientRect());
        const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        let nodeOverlaps = 0;
        for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) if (overlaps(nodes[i], nodes[j])) nodeOverlaps++;
        return { nodeCount: nodes.length, nodeOverlaps, hScroll: document.documentElement.scrollWidth - innerWidth };
      });
      overlapReport[`${fx.name}-390-fullscreen`] = report;
      await context.close();
    }
  }

  fs.writeFileSync(path.join(EVIDENCE, 'layout-proof.json'), JSON.stringify(overlapReport, null, 2));
  console.log(JSON.stringify(overlapReport, null, 2));
  console.log('screenshots done');

  // ---------- Real-speed video: entering concept-graph mode (FLIP choreography), FLAT fixture ----------
  {
    const doc = docs.flat;
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, recordVideo: { dir: VIDEO, size: { width: 1280, height: 900 } } });
    await login(context);
    const page = await context.newPage();
    await page.goto(`${srv.url}/v/${doc.id}`, { waitUntil: 'load' });
    await page.waitForSelector('#content h1', { timeout: 5000 });
    await page.evaluate(() => scrollTo(0, 200));
    await page.waitForTimeout(400);
    await enterMode(page, '概念图');
    await page.waitForTimeout(1600);
    const video = page.video();
    await context.close();
    const savedPath = await video.path();
    const webm = path.join(VIDEO, 'graph-open-realtime.webm');
    fs.renameSync(savedPath, webm);
    const mp4 = path.join(VIDEO, 'graph-open-realtime.mp4');
    execFileSync(FFMPEG, ['-y', '-i', webm, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4], { stdio: 'inherit' });
    console.log('graph-open-realtime.mp4 saved');
  }

  await browser.close();
  await srv.close();
  await sb.close();
  await openai.close();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
