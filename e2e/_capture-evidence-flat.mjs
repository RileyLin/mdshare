// e2e/_capture-evidence-flat.mjs -- Evidence capture for the flat-star concept-map bug
// (2026-12-02, Riley's real doc NR3YjbN19O): on desktop the concept map squeezed to the right
// side of the panel, with the first node overlapping the one under it. Trigger shape: 7
// concepts, ALL top-level (parent=null, no children) -- the document root plus 7 leaves in one
// column (maxDepth===1 in layoutGraph, reading-modes.js -- a different code path than WIDE/DEEP,
// which both have a real depth-2 column). Renders FLATSTAR (7 leaves, the real shape),
// MANYFLAT (11 leaves, stress) and MIXED (3 parents, 0/1/5 children) at 1280x800, 1440x900,
// 1920x1080 (desktop) and 390x844 (phone full-screen takeover), screenshots each, and dumps the
// same geometry (overlap count, panel-width used by the node bounding box, min label font size,
// horizontal overflow) the new e2e assertions (e2e/run.mjs) check automatically.
import { ensureNoProxyEnv } from './_proxy-guard.mjs';
await ensureNoProxyEnv();

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startFakeSupabase } from './fake-supabase.mjs';
import { startFakeOpenAI } from './fake-openai.mjs';
import { startServer } from './server.mjs';
import { FLATSTAR, MANYFLAT, MIXED, fixtureConceptRows } from './_reading-modes-fixtures.mjs';

const EVIDENCE = path.resolve('/home/node/.openclaw/workspace/projects/mdshare/reading-modes-2026-12-01/flat');
const SHOTS = path.join(EVIDENCE, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const SUFFIX = process.argv[2] || 'before'; // 'before' (old/buggy code) or 'after' (fixed code)

const VIEWPORTS = [
  { name: '1280x800', width: 1280, height: 800, phone: false },
  { name: '1440x900', width: 1440, height: 900, phone: false },
  { name: '1920x1080', width: 1920, height: 1080, phone: false },
  { name: '390x844', width: 390, height: 844, phone: true },
];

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
    return r.json();
  }
  async function generateNow(docId) {
    await fetch(`${srv.url}/api/doc?action=structuregenerate`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: `${OWNER_COOKIE.name}=${OWNER_COOKIE.value}` }, body: JSON.stringify({ id: docId }) });
  }
  async function enterMode(page, label) {
    await page.click('#modes-pill');
    await page.waitForSelector('#modes-menu.show', { timeout: 3000 });
    await page.locator('#modes-menu button', { hasText: label }).click();
  }

  async function measure(page) {
    return page.evaluate(() => {
      const body = document.getElementById('rm-panel-body');
      const bodyRect = body.getBoundingClientRect();
      const nodeEls = Array.from(document.querySelectorAll('#rm-stage .rm-node'));
      const nodeBoxes = nodeEls.map((n) => n.getBoundingClientRect());
      const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      let nodeOverlaps = 0;
      const overlapPairs = [];
      for (let i = 0; i < nodeBoxes.length; i++) {
        for (let j = i + 1; j < nodeBoxes.length; j++) {
          if (overlaps(nodeBoxes[i], nodeBoxes[j])) { nodeOverlaps++; overlapPairs.push([nodeEls[i].id, nodeEls[j].id]); }
        }
      }
      const minX = Math.min(...nodeBoxes.map((b) => b.left));
      const maxX = Math.max(...nodeBoxes.map((b) => b.right));
      const bboxWidth = maxX - minX;
      const widthPct = bodyRect.width ? (bboxWidth / bodyRect.width) * 100 : 0;
      const labelFontSizes = Array.from(document.querySelectorAll('#rm-stage .rm-node .bub .label')).map((el) => parseFloat(getComputedStyle(el).fontSize));
      const minFontSize = labelFontSizes.length ? Math.min(...labelFontSizes) : null;
      const hScroll = document.documentElement.scrollWidth - innerWidth;
      return {
        nodeCount: nodeBoxes.length, nodeOverlaps, overlapPairs,
        bodyRect: { left: Math.round(bodyRect.left), right: Math.round(bodyRect.right), width: Math.round(bodyRect.width) },
        bbox: { minX: Math.round(minX), maxX: Math.round(maxX), width: Math.round(bboxWidth) },
        widthPct: Math.round(widthPct * 10) / 10,
        minFontSize, hScroll,
      };
    });
  }

  async function capture(fixture, viewport) {
    const doc = await seed(fixture.body);
    await generateNow(doc.id);
    const row = sb.tables.mdshare_doc_structure.find((r) => r.id === doc.id);
    Object.assign(row, { concepts: fixtureConceptRows(fixture), quiz: [], events: fixture.events || [], schema_version: 2 });

    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, reducedMotion: 'reduce' });
    await login(context);
    const page = await context.newPage();
    await page.goto(`${srv.url}/v/${doc.id}`, { waitUntil: 'load' });
    await page.waitForSelector('#content h1', { timeout: 5000 });
    await enterMode(page, '概念图');
    if (viewport.phone) {
      await page.waitForSelector('#rm-graph-panel', { timeout: 8000 });
      await page.click('#rm-graph-panel .rm-peek');
      await page.waitForFunction(() => document.querySelector('#rm-graph-panel')?.classList.contains('fullscreen'), { timeout: 3000 });
    }
    await page.waitForSelector('#rm-graph-panel .rm-node.root.ready', { timeout: 10000 });
    await page.waitForTimeout(500);

    const outName = `graph-${fixture.name}-${viewport.name}-${SUFFIX}.png`;
    const outPath = path.join(SHOTS, outName);
    await page.screenshot({ path: outPath });

    const m = await measure(page);
    console.log(`[${SUFFIX}] ${fixture.name} @ ${viewport.name}:`, JSON.stringify(m));
    console.log(`  screenshot: ${outPath}`);
    await context.close();
    return { fixture: fixture.name, viewport: viewport.name, ...m, screenshot: outPath };
  }

  const results = [];
  for (const fixture of [FLATSTAR, MANYFLAT, MIXED]) {
    for (const viewport of VIEWPORTS) {
      results.push(await capture(fixture, viewport));
    }
  }

  fs.writeFileSync(path.join(SHOTS, `results-${SUFFIX}.json`), JSON.stringify(results, null, 2));

  await browser.close();
  await srv.close();
  await sb.close();
  await openai.close();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
