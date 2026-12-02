// Evidence capture for reading-modes-2026-12-01: settled screenshots (2 skins x 2 widths, both
// modes) + real-speed and 4x slow-mo video of the concept-graph entry transition. Reuses the same
// e2e infra (fake Supabase, fake OpenAI, local server) as e2e/run.mjs; never touches a real
// network or a real OpenAI key.
import { ensureNoProxyEnv } from './_proxy-guard.mjs';
await ensureNoProxyEnv();

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startFakeSupabase } from './fake-supabase.mjs';
import { startFakeOpenAI } from './fake-openai.mjs';
import { startServer } from './server.mjs';

const EVIDENCE = path.resolve('/home/node/.openclaw/workspace/projects/mdshare/reading-modes-2026-12-01');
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

${Array.from({ length: 5 }, () => '这是一段用来拉长正文的填充文字，让页面足够长以便测试滚动和高亮。').join('\n\n')}
`;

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
  async function enterGraphMode(page) {
    await page.click('#modes-pill');
    await page.waitForSelector('#modes-menu.show', { timeout: 3000 });
    await page.locator('#modes-menu button', { hasText: '概念图' }).click();
    await page.waitForSelector('#rm-graph-panel .rm-node.root.ready', { timeout: 10000 });
  }
  async function enterQuizMode(page) {
    await page.click('#modes-pill');
    await page.waitForSelector('#modes-menu.show', { timeout: 3000 });
    await page.locator('#modes-menu button', { hasText: '考考我' }).click();
    await page.waitForSelector('.rm-quiz-card.in', { timeout: 8000 });
  }

  const doc = await seed(BODY);

  // ---------- Settled screenshots: 1280 + 390, warm + editorial, both modes ----------
  for (const skin of ['warm', 'editorial']) {
    for (const vp of [{ w: 1280, h: 900, tag: '1280' }, { w: 390, h: 844, tag: '390' }]) {
      const context = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, reducedMotion: 'reduce' });
      await login(context);
      const page = await context.newPage();
      if (skin !== 'warm') await page.addInitScript((s) => localStorage.setItem('mdshare-skin', s), skin);
      await page.goto(`${srv.url}/v/${doc.id}`, { waitUntil: 'load' });
      await page.waitForSelector('#content h1', { timeout: 5000 });

      await enterGraphMode(page);
      if (vp.tag === '390') await page.click('.rm-pull-tab').catch(() => {});
      await page.waitForTimeout(2000); // settled, no mid-transition ghosting
      await page.screenshot({ path: path.join(SHOTS, `graph-${skin}-${vp.tag}.png`) });

      await page.click('#modes-pill');
      await page.waitForSelector('#modes-menu.show', { timeout: 3000 });
      await page.locator('#modes-menu button', { hasText: '正常阅读' }).click();
      await page.waitForTimeout(300);
      await enterQuizMode(page);
      await page.waitForTimeout(2000);
      await page.screenshot({ path: path.join(SHOTS, `quiz-${skin}-${vp.tag}.png`) });

      // Answer every question to settle on the finished summary (also captured).
      const total = await page.locator('.rm-quiz-card').count();
      for (let i = 0; i < total; i++) await page.locator('.rm-quiz-card').nth(i).locator('.opt').nth(0).click();
      await page.waitForSelector('#rm-quiz-done.in', { timeout: 5000 });
      await page.waitForTimeout(2000);
      await page.screenshot({ path: path.join(SHOTS, `quiz-done-${skin}-${vp.tag}.png`), fullPage: vp.tag === '390' });

      await context.close();
    }
  }
  console.log('screenshots done');

  // ---------- Real-speed video of entering concept-graph mode ----------
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, recordVideo: { dir: VIDEO, size: { width: 1280, height: 900 } } });
    await login(context);
    const page = await context.newPage();
    await page.goto(`${srv.url}/v/${doc.id}`, { waitUntil: 'load' });
    await page.waitForSelector('#content h1', { timeout: 5000 });
    await page.evaluate(() => scrollTo(0, 200)); // put a heading in view for the fly-in
    await page.waitForTimeout(400);
    await enterGraphMode(page);
    await page.waitForTimeout(1200);
    const video = page.video();
    await context.close();
    const savedPath = await video.path();
    fs.renameSync(savedPath, path.join(VIDEO, 'a-enter-graph-realtime.webm'));
    console.log('real-speed video saved');
  }

  // ---------- Slow-motion capture: same transition, but the page's own JS clock is slowed so the
  // 520ms fly animation plays out over many real seconds, giving a real 4x-slow-mo source (not a
  // post-hoc video filter that would just interpolate frames that were never drawn). ----------
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, recordVideo: { dir: VIDEO, size: { width: 1280, height: 900 } } });
    await login(context);
    const page = await context.newPage();
    await page.goto(`${srv.url}/v/${doc.id}`, { waitUntil: 'load' });
    await page.waitForSelector('#content h1', { timeout: 5000 });
    await page.evaluate(() => scrollTo(0, 200));
    await page.waitForTimeout(400);
    await page.addStyleTag({ content: '.rm-flying{transition-duration:4s !important;} ' });
    await page.evaluate(() => {
      const realAnimate = Element.prototype.animate;
      Element.prototype.animate = function (keyframes, opts) {
        if (opts && typeof opts === 'object') opts = { ...opts, duration: (opts.duration || 300) * 6, delay: (opts.delay || 0) * 6 };
        return realAnimate.call(this, keyframes, opts);
      };
    });
    await enterGraphMode(page);
    await page.waitForTimeout(4500);
    const video = page.video();
    await context.close();
    const savedPath = await video.path();
    fs.renameSync(savedPath, path.join(VIDEO, 'a-enter-graph-slowsource.webm'));
    console.log('slow-source video saved');
  }

  await browser.close();
  await srv.close();
  await sb.close();
  await openai.close();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
