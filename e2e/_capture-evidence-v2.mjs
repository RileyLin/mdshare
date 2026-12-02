// e2e/_capture-evidence-v2.mjs — Evidence capture for reading-modes v2 (2026-12-01 v2 pass):
// settled screenshots (2 skins x 2 widths: graph + timeline), real-speed videos of graph entry,
// phone full-screen map open/close, and timeline scrub. Reuses the same e2e infra (fake Supabase,
// fake OpenAI, local server) as e2e/run.mjs; never touches a real network or a real OpenAI key.
import { ensureNoProxyEnv } from './_proxy-guard.mjs';
await ensureNoProxyEnv();

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startFakeSupabase } from './fake-supabase.mjs';
import { startFakeOpenAI } from './fake-openai.mjs';
import { startServer } from './server.mjs';

const EVIDENCE = path.resolve('/home/node/.openclaw/workspace/projects/mdshare/reading-modes-2026-12-01/v2');
const SHOTS = path.join(EVIDENCE, 'shots');
const VIDEO = path.join(EVIDENCE, 'video');
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(VIDEO, { recursive: true });

const BODY = `# AI 推理成本下降的驱动因素

:::summary 一句话结论
过去两年，同等能力的大模型推理价格下降了约 40 倍，硬件、算法、竞争三条曲线叠加的结果。
:::

## 硬件

专用推理芯片带来的单位算力成本下降，是最直接、最容易量化的一条曲线。显存带宽和批处理调度也在持续进步，这部分文字足够长，用来确认扩取能找到这个小节自己的真实内容，不是一句口号。

## 算法

量化、蒸馏、稀疏化这些技术让"同等能力所需要的计算量"本身在下降。量化把权重从16位浮点压缩到8位甚至4位整数，蒸馏用大模型教小模型。这两条曲线都比硬件曲线更陡。

## 竞争

开源模型的出现让"价格"第一次变成一个可以被公开对比的指标，这倒逼商用模型厂商把价格下调当作常规竞争手段。垂直场景专用模型也在分流通用大模型的部分需求。

${Array.from({ length: 20 }, () => '这是一段用来拉长正文的填充文字，让页面足够长以便测试滚动和高亮。').join('\n\n')}
`;

const EVENTS_PAYLOAD = {
  concepts: [
    { label: '硬件', summary: '专用芯片让单位算力成本更便宜', relation: '', quote: '专用推理芯片带来的单位算力成本下降', anchorIndex: 0, parentIndex: -1 },
    { label: '算法', summary: '量化和蒸馏降低计算量', relation: '', quote: '量化、蒸馏、稀疏化这些技术', anchorIndex: 1, parentIndex: -1 },
    { label: '竞争', summary: '开源让价格可以被公开比较', relation: '', quote: '开源模型的出现让价格第一次变成可以被公开对比的指标', anchorIndex: 2, parentIndex: -1 },
    { label: '量化', summary: '权重压缩到更低精度', relation: '是一种', quote: '量化把权重从16位浮点压缩到8位甚至4位整数', anchorIndex: 1, parentIndex: 1 },
    { label: '蒸馏', summary: '用大模型教小模型', relation: '是一种', quote: '蒸馏用大模型教小模型', anchorIndex: 1, parentIndex: 1 },
  ],
  quiz: [
    { q: '推理成本下降的主要驱动因素之一是什么？', options: ['硬件', '天气', '运气', '广告'], correct: 0, explanation: '硬件曲线最直接。', anchorIndex: 0 },
    { q: '量化做了什么？', options: ['压缩权重精度', '增加参数', '删除数据', '改变语言'], correct: 0, explanation: '量化压缩精度。', anchorIndex: 1 },
    { q: '竞争层面的驱动因素是什么？', options: ['开源让价格可比', '下雨', '放假', '巧合'], correct: 0, explanation: '开源是价格的隐性天花板。', anchorIndex: 2 },
    { q: '这篇文档没有提到哪个因素？', options: ['天气', '硬件', '算法', '竞争'], correct: 0, explanation: '天气与推理成本无关。', anchorIndex: -1 },
    { q: '开源权重模型带来什么影响？', options: ['让成本可被验证', '让模型更慢', '增加价格', '无影响'], correct: 0, explanation: '任何人都可以跟自己跑的成本对比。', anchorIndex: 2 },
  ],
  events: [
    { date: '第一阶段 · 2023', title: '硬件红利', gist: '专用推理芯片让单位算力成本开始下降', anchorIndex: 0 },
    { date: '第二阶段 · 2024上半年', title: '算法迭代', gist: '量化和蒸馏让所需计算量本身下降', anchorIndex: 1 },
    { date: '第三阶段 · 2024下半年', title: '开源博弈', gist: '开源模型让价格第一次可以被公开比较', anchorIndex: 2 },
  ],
};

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

  // Force the canned reply to include our events payload by matching on the 竞争 heading text
  // the real fake-openai.mjs reading-mode branch already special-cases (see e2e/fake-openai.mjs);
  // simplest: monkey-patch via a dedicated marker so this script's own content always gets
  // EVENTS_PAYLOAD regardless of which branch fake-openai.mjs picks for this exact body.
  const doc = await seed(BODY);
  await generateNow(doc.id);
  // Overwrite the generated row directly with the richer payload above (keeps the real
  // generate -> cache -> render path exercised once, then gives evidence capture full control of
  // the exact concepts/quiz/events shown in every screenshot).
  const row = sb.tables.mdshare_doc_structure.find((r) => r.id === doc.id);
  Object.assign(row, { concepts: EVENTS_PAYLOAD.concepts.map((c, i) => ({ id: `c${i}`, label: c.label, summary: c.summary, relation: c.relation, quote: c.quote, anchor: c.anchorIndex >= 0 ? ['硬件', '算法', '竞争'][c.anchorIndex] : null, parent: c.parentIndex >= 0 ? `c${c.parentIndex}` : null })), quiz: EVENTS_PAYLOAD.quiz, events: EVENTS_PAYLOAD.events.map((e) => ({ date: e.date, title: e.title, gist: e.gist, anchor: ['硬件', '算法', '竞争'][e.anchorIndex] })), schema_version: 2 });

  // ---------- Settled screenshots: 1280 + 390, warm + editorial, graph + timeline ----------
  for (const skin of ['warm', 'editorial']) {
    for (const vp of [{ w: 1280, h: 900, tag: '1280' }, { w: 390, h: 844, tag: '390' }]) {
      const context = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, reducedMotion: 'reduce' });
      await login(context);
      const page = await context.newPage();
      if (skin !== 'warm') await page.addInitScript((s) => localStorage.setItem('mdshare-skin', s), skin);
      await page.goto(`${srv.url}/v/${doc.id}`, { waitUntil: 'load' });
      await page.waitForSelector('#content h1', { timeout: 5000 });

      await enterMode(page, '概念图');
      if (vp.tag === '390') { await page.click('#rm-graph-panel .rm-peek'); await page.waitForTimeout(100); }
      await page.waitForSelector('#rm-graph-panel .rm-node.root.ready', { timeout: 10000 });
      await page.evaluate(() => scrollTo(0, 260)); // put a real current-section pulse + ring progress in frame
      await page.waitForTimeout(2000); // settled, no mid-transition ghosting
      await page.screenshot({ path: path.join(SHOTS, `graph-${skin}-${vp.tag}.png`) });

      // Hover preview on one node (desktop only — no synthetic hover on a touch viewport).
      if (vp.tag === '1280') {
        await page.hover('#rm-stage .rm-node:not(.root)');
        await page.waitForSelector('.rm-quote-tip.show', { timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(400);
        await page.screenshot({ path: path.join(SHOTS, `graph-hover-${skin}-${vp.tag}.png`) });
        await page.mouse.move(5, 5);
      }

      await page.click('#modes-pill');
      await page.waitForSelector('#modes-menu.show', { timeout: 3000 });
      await page.locator('#modes-menu button', { hasText: '正常阅读' }).click();
      await page.waitForTimeout(300);

      await enterMode(page, '时间线');
      if (vp.tag === '390') { await page.click('#rm-timeline-panel .rm-peek'); await page.waitForTimeout(100); }
      await page.waitForSelector('#rm-tl-rail .rm-tl-event.in', { timeout: 8000 });
      await page.waitForTimeout(1500);
      await page.screenshot({ path: path.join(SHOTS, `timeline-${skin}-${vp.tag}.png`) });

      await context.close();
    }
  }
  console.log('screenshots done');

  // ---------- Real-speed video: entering concept-graph mode (FLIP choreography) ----------
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, recordVideo: { dir: VIDEO, size: { width: 1280, height: 900 } } });
    await login(context);
    const page = await context.newPage();
    await page.goto(`${srv.url}/v/${doc.id}`, { waitUntil: 'load' });
    await page.waitForSelector('#content h1', { timeout: 5000 });
    await page.evaluate(() => scrollTo(0, 200));
    await page.waitForTimeout(400);
    await enterMode(page, '概念图');
    await page.waitForTimeout(1400);
    const video = page.video();
    await context.close();
    const savedPath = await video.path();
    fs.renameSync(savedPath, path.join(VIDEO, 'graph-enter-realtime.webm'));
    console.log('graph-enter video saved');
  }

  // ---------- Real-speed video: phone full-screen map open -> tap node -> smooth close ----------
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, recordVideo: { dir: VIDEO, size: { width: 390, height: 844 } } });
    await login(context);
    const page = await context.newPage();
    await page.goto(`${srv.url}/v/${doc.id}`, { waitUntil: 'load' });
    await page.waitForSelector('#content h1', { timeout: 5000 });
    await enterMode(page, '概念图');
    await page.waitForSelector('#rm-graph-panel', { timeout: 8000 });
    await page.waitForTimeout(500);
    await page.click('#rm-graph-panel .rm-peek');
    await page.waitForSelector('#rm-graph-panel .rm-node.root.ready', { timeout: 8000 });
    await page.waitForTimeout(900);
    await page.click('#rm-stage .rm-node:not(.root)');
    await page.waitForTimeout(1200);
    const video = page.video();
    await context.close();
    const savedPath = await video.path();
    fs.renameSync(savedPath, path.join(VIDEO, 'phone-fullscreen-map.webm'));
    console.log('phone-fullscreen-map video saved');
  }

  // ---------- Real-speed video: timeline scrub (tap event -> jump; scroll -> marker follows) ----------
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, recordVideo: { dir: VIDEO, size: { width: 1280, height: 900 } } });
    await login(context);
    const page = await context.newPage();
    await page.goto(`${srv.url}/v/${doc.id}`, { waitUntil: 'load' });
    await page.waitForSelector('#content h1', { timeout: 5000 });
    await enterMode(page, '时间线');
    await page.waitForSelector('#rm-tl-rail .rm-tl-event.in', { timeout: 8000 });
    await page.waitForTimeout(500);
    await page.locator('.rm-tl-event').nth(2).click();
    await page.waitForTimeout(1200);
    await page.evaluate(() => { const hs = document.querySelectorAll('#content h2[id]'); if (hs[0]) hs[0].scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    await page.waitForTimeout(1200);
    const video = page.video();
    await context.close();
    const savedPath = await video.path();
    fs.renameSync(savedPath, path.join(VIDEO, 'timeline-scrub.webm'));
    console.log('timeline-scrub video saved');
  }

  await browser.close();
  await srv.close();
  await sb.close();
  await openai.close();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
