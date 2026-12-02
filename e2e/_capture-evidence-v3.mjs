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

const EVIDENCE = path.resolve('/home/node/.openclaw/workspace/projects/mdshare/reading-modes-2026-12-01/v3');
const SHOTS = path.join(EVIDENCE, 'shots');
const VIDEO = path.join(EVIDENCE, 'video');
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(VIDEO, { recursive: true });
const FFMPEG = '/home/node/.openclaw/tools/bin/ffmpeg';

function fill(n) {
  return Array.from({ length: n }, () => '这是一段用来拉长正文的填充文字，让页面足够长以便测试滚动和高亮。').join('\n\n');
}

// ---------- 3 fixtures of different shapes (per the task brief) ----------

// FLAT: 3 top-level sections, zero children — the exact shape of the owner-reviewed screenshot
// that started this pass (reading-modes-2026-12-01/v2/shots/graph-warm-1280.png).
const FLAT = {
  name: 'flat',
  body: `# AI 推理成本下降的驱动因素

## 硬件

专用推理芯片带来的单位算力成本下降，是最直接、最容易量化的一条曲线。显存带宽和批处理调度都在持续进步。

## 算法

量化、蒸馏、稀疏化这些技术让"同等能力所需要的计算量"本身在下降。这两条曲线都比硬件曲线更陡。

## 策略

开源模型的出现让"价格"第一次变成一个可以被公开对比的指标，这倒逼商用模型厂商把价格下调当作常规竞争手段。

${fill(16)}
`,
  concepts: [
    { label: '硬件', summary: '专用芯片让单位算力成本更便宜', relation: '', anchor: '硬件', parent: null },
    { label: '算法', summary: '量化和蒸馏降低计算量', relation: '', anchor: '算法', parent: null },
    { label: '策略', summary: '开源让价格可以被公开比较', relation: '', anchor: '策略', parent: null },
  ],
};

// WIDE: 6 top-level sections, each with 2-3 children — the stress case the v2 layout's zig-zag
// band approach broke hardest on (many siblings, several multi-child groups at once).
const WIDE_HEADINGS = ['市场', '用户', '产品', '技术', '组织', '财务'];
const WIDE = {
  name: 'wide',
  body: `# 一份产品决策框架

${WIDE_HEADINGS.map((h) => `## ${h}\n\n这一节讨论${h}相关的关键判断依据，内容足够长，用来确认这个小节能被正确识别为一段真实的中文正文内容。`).join('\n\n')}

${fill(16)}
`,
  concepts: [
    { label: '市场', summary: '渗透率、格局和扩张空间', relation: '', anchor: '市场', parent: null },
    { label: '用户', summary: '留存和付费转化', relation: '', anchor: '用户', parent: null },
    { label: '产品', summary: '核心功能和差异化', relation: '', anchor: '产品', parent: null },
    { label: '技术', summary: '架构和性能的取舍', relation: '', anchor: '技术', parent: null },
    { label: '组织', summary: '招聘、协作和文化', relation: '', anchor: '组织', parent: null },
    { label: '财务', summary: '现金流和毛利率', relation: '', anchor: '财务', parent: null },
    { label: '渗透率', summary: '目标市场的真实占有率', relation: '衡量', anchor: '市场', parent: '市场' },
    { label: '竞争格局', summary: '谁是真正的对手', relation: '塑造', anchor: '市场', parent: '市场' },
    { label: '区域扩张', summary: '下一个增长区域', relation: '扩展', anchor: '市场', parent: '市场' },
    { label: '留存', summary: '用户是否持续回来', relation: '度量', anchor: '用户', parent: '用户' },
    { label: '付费转化', summary: '免费到付费的比例', relation: '度量', anchor: '用户', parent: '用户' },
    { label: '核心功能', summary: '不可替代的那一个功能', relation: '支撑', anchor: '产品', parent: '产品' },
    { label: '易用性', summary: '新用户能否马上上手', relation: '影响', anchor: '产品', parent: '产品' },
    { label: '差异化', summary: '为什么选你不选别人', relation: '决定', anchor: '产品', parent: '产品' },
    { label: '架构', summary: '能不能撑住十倍增长', relation: '决定', anchor: '技术', parent: '技术' },
    { label: '性能', summary: '响应速度是否够快', relation: '影响', anchor: '技术', parent: '技术' },
    { label: '招聘', summary: '关键岗位能否招到人', relation: '制约', anchor: '组织', parent: '组织' },
    { label: '协作', summary: '团队之间如何配合', relation: '影响', anchor: '组织', parent: '组织' },
    { label: '文化', summary: '什么行为被真正鼓励', relation: '塑造', anchor: '组织', parent: '组织' },
    { label: '现金流', summary: '还能撑多少个月', relation: '决定', anchor: '财务', parent: '财务' },
    { label: '毛利率', summary: '每一单真的赚钱吗', relation: '反映', anchor: '财务', parent: '财务' },
  ],
};

// DEEP: 5 top-level sections, uneven children (one group with 4 children — a dense single-parent
// fan-out) — 16 concepts total, a different shape again (lopsided, not evenly wide).
const DEEP_HEADINGS = ['假设', '数据', '模型', '验证', '结论'];
const DEEP = {
  name: 'deep',
  body: `# 一次实验复盘

${DEEP_HEADINGS.map((h) => `## ${h}\n\n这一节记录${h}阶段的具体做法和发现，内容足够长，用来确认这个小节能被正确识别为一段真实的中文正文内容。`).join('\n\n')}

${fill(16)}
`,
  concepts: [
    { label: '假设', summary: '实验开始前的四个前提', relation: '', anchor: '假设', parent: null },
    { label: '数据', summary: '数据从哪来、怎么清洗', relation: '', anchor: '数据', parent: null },
    { label: '模型', summary: '结构和训练方式', relation: '', anchor: '模型', parent: null },
    { label: '验证', summary: '指标和对照组设计', relation: '', anchor: '验证', parent: null },
    { label: '结论', summary: '这次实验的局限性', relation: '', anchor: '结论', parent: null },
    { label: '前提一', summary: '用户行为短期内稳定', relation: '假设', anchor: '假设', parent: '假设' },
    { label: '前提二', summary: '样本能代表真实流量', relation: '假设', anchor: '假设', parent: '假设' },
    { label: '前提三', summary: '外部环境没有突变', relation: '假设', anchor: '假设', parent: '假设' },
    { label: '前提四', summary: '指标口径前后一致', relation: '假设', anchor: '假设', parent: '假设' },
    { label: '来源', summary: '数据从哪些系统采集', relation: '属于', anchor: '数据', parent: '数据' },
    { label: '清洗', summary: '怎么处理缺失和异常值', relation: '属于', anchor: '数据', parent: '数据' },
    { label: '结构', summary: '用了什么样的模型结构', relation: '属于', anchor: '模型', parent: '模型' },
    { label: '训练', summary: '训练数据和超参数', relation: '属于', anchor: '模型', parent: '模型' },
    { label: '指标', summary: '用什么指标判断成败', relation: '属于', anchor: '验证', parent: '验证' },
    { label: '对照组', summary: '对照组是怎么选的', relation: '属于', anchor: '验证', parent: '验证' },
    { label: '局限性', summary: '这次结论不能推广到哪里', relation: '属于', anchor: '结论', parent: '结论' },
  ],
};

const FIXTURES = [FLAT, WIDE, DEEP];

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
      concepts: fx.concepts.map((c, i) => ({ id: `c${i}`, label: c.label, summary: c.summary, relation: c.relation, quote: '', anchor: c.anchor, parent: c.parent ? `c${fx.concepts.findIndex((p) => p.label === c.parent && !p.parent)}` : null })),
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
