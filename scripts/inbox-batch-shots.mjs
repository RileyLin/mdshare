#!/usr/bin/env node
// Local-only screenshot/recording script for the Inbox's batch-clean build (select mode, the
// 整理 one-tap cleanups, bulk archive + undo toast; owner request 2026-12-01: "there should be a
// batch clean option in the inbox itself"). Same harness as scripts/inbox-v0-shots.mjs: the fake
// Supabase + local server e2e/run.mjs uses, invented fixture data shaped like v0's own shots, no
// production data read or touched.
//
// Usage: node scripts/inbox-batch-shots.mjs
// Output: inbox-batch-2026-12-01/shots/*.png, inbox-batch-2026-12-01/phone.webm (+ .mp4 via
// ffmpeg, done separately -- see REPORT.md).
import path from 'node:path';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { ensureNoProxyEnv } from '../e2e/_proxy-guard.mjs';
await ensureNoProxyEnv();
import { startFakeSupabase } from '../e2e/fake-supabase.mjs';
import { startServer } from '../e2e/server.mjs';

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const OUT = path.join(ROOT, '..', 'inbox-batch-2026-12-01', 'shots');
fs.mkdirSync(OUT, { recursive: true });

process.env.MDSHARE_PASSWORD = 'shots-password';
process.env.MDSHARE_HMAC_SECRET = 'shots-hmac-secret-not-real';

function seedFixtures(sb) {
  const now = Date.now();
  const iso = (h) => new Date(now - h * 3600000).toISOString();
  const FAR = '2999-01-01T00:00:00Z';
  const doc = (extra) => sb.seed('mdshare_pastes', { content: '# x\n\n正文', expires_at: FAR, ...extra });

  // 等你看 · 新鲜的几条
  doc({ id: 'p_morning', title: '今日晨报：三条要点 + 今天该做的事', created_at: iso(1), origin: 'agent:main:cron:morning-brief', doc_kind: 'brief' });
  doc({ id: 'p_premkt', title: '开盘前简报：三条消息，两个要留意的名字', created_at: iso(3), origin: 'agent:trader:cron:investment-premarket-brief', doc_kind: 'brief' });
  doc({ id: 'p_tg', title: '关于明天面试的几个思路（Telegram 群里问的）', created_at: iso(5), origin: 'agent:main:telegram:group:-5096572127' });

  // 等你看 · 7-14 天前的旧简报 (the 整理 menu's targets)
  doc({ id: 'p_zhai', title: '中文 AI 日报：GLM-4.6 发布，Kimi K2.5 跑分', created_at: iso(9 * 24), origin: 'agent:scout:cron:chinese-ai-daily-digest', doc_kind: 'brief' });
  doc({ id: 'p_territory', title: 'Territory Intel：上周三个值得跟进的客户信号', created_at: iso(10 * 24), origin: 'agent:scout:cron:territory-intel-daily', doc_kind: 'report' });
  doc({ id: 'p_gtm', title: 'GTM indie-hacker brief：上周 Reddit 上有效的三条打法', created_at: iso(8 * 24), origin: 'agent:ops:cron:gtm-indie-hacker-brief', doc_kind: 'brief' });
  doc({ id: 'p_wave', title: 'OpenClaw Wave Intel：社区上周在用的新 skill', created_at: iso(15 * 24), origin: 'agent:scout:cron:openclaw-wave-intel', doc_kind: 'report' });
  doc({ id: 'p_overnight', title: '隔夜调研：三个值得试的产品方向', created_at: iso(13 * 24), origin: 'agent:scout:cron:overnight-idea-research', doc_kind: 'research' });

  // 等你看 · 没有来源标记的 (整理 "其他" 规则的目标)
  doc({ id: 'p_stray1', title: '手动贴的一份旧笔记', created_at: iso(40) });
  doc({ id: 'p_stray2', title: '从别处粘过来的草稿，没走 agent 发布', created_at: iso(70) });

  // 等你看 · 看了一半
  doc({ id: 'p_nightly', title: '夜间学习简报：今天 agent 学到的三条经验', created_at: iso(30), origin: 'agent:ops:cron:nightly-learning-brief', doc_kind: 'brief' });
  sb.seed('mdshare_reads', { doc_id: 'p_nightly', open_count: 1, max_scroll: 42 });

  // 你提了意见、在改
  doc({ id: 'p_content', title: '内容改写计划：下周三篇文章的大纲', created_at: iso(26), origin: 'agent:ops:cron:content-repurposer', doc_kind: 'report' });
  sb.seed('mdshare_reads', { doc_id: 'p_content', open_count: 2, max_scroll: 100 });
  sb.seed('mdshare_feedback', { id: 'fb_content1', doc_id: 'p_content', kind: 'expand', note: '第二段展开一下，别人看不懂', status: 'open', created_at: iso(24) });

  // 已改好 (v2, unopened)
  doc({ id: 'p_salary_v1', title: '工资谈判话术草稿', created_at: iso(70), origin: 'agent:main:main' });
  doc({ id: 'p_salary_v2', title: '工资谈判话术（已按你说的改完）', created_at: iso(5), parent_id: 'p_salary_v1', root_id: 'p_salary_v1', version_no: 2, origin: 'agent:main:main' });

  // 已读 / 归档 (inferred + explicit)
  doc({ id: 'p_q4', title: 'Q4 OKR 复盘', created_at: iso(200), origin: 'agent:main:main' });
  sb.seed('mdshare_reads', { doc_id: 'p_q4', open_count: 3, max_scroll: 100 });
  doc({ id: 'p_done1', title: '周报自动化 Agent 设计', created_at: iso(300), origin: 'agent:main:cron:morning-brief' });
  sb.seed('mdshare_reads', { doc_id: 'p_done1', open_count: 1, max_scroll: 20, archived_at: iso(100) });
}

async function settle(page) { await page.waitForTimeout(2000); }

async function shoot(browser, base, cookieHeader, { name, width, height }, fn) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
  const [cookieName, cookieVal] = cookieHeader.split('=');
  await context.addCookies([{ name: cookieName, value: decodeURIComponent(cookieVal), url: base }]);
  const page = await context.newPage();
  await page.addInitScript(() => { try { localStorage.setItem('mdshare-theme', 'light'); } catch (e) { /* ignore */ } });
  await page.goto(`${base}/inbox`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#list-waiting .inbox-item, #list-waiting .empty-note', { timeout: 8000 });
  if (fn) await fn(page);
  await settle(page);
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  console.log('wrote', file);
  await context.close();
}

async function record(browser, base, cookieHeader) {
  const videoDir = path.join(OUT, '..');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', recordVideo: { dir: videoDir, size: { width: 390, height: 844 } } });
  const [cookieName, cookieVal] = cookieHeader.split('=');
  await context.addCookies([{ name: cookieName, value: decodeURIComponent(cookieVal), url: base }]);
  const page = await context.newPage();
  await page.goto(`${base}/inbox`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#list-waiting .inbox-item, #list-waiting .empty-note', { timeout: 8000 });
  await page.waitForTimeout(800);

  // 选择 -> check two rows -> sticky bar -> 归档 -> toast with undo -> click 撤销.
  await page.click('#btn-select-mode');
  await page.waitForTimeout(500);
  await page.check('.inbox-item[data-id="p_zhai"] .item-check');
  await page.waitForTimeout(400);
  await page.check('.inbox-item[data-id="p_territory"] .item-check');
  await page.waitForTimeout(700);
  await page.click('#btn-bulk-archive');
  // eslint-disable-next-line no-undef -- runs inside the browser via page.waitForFunction().
  await page.waitForFunction(() => document.getElementById('toast').classList.contains('show'), null, { timeout: 3000 });
  await page.waitForTimeout(1400);
  await page.click('#toast .act');
  // eslint-disable-next-line no-undef -- runs inside the browser via page.waitForFunction().
  await page.waitForFunction(() => document.getElementById('toast').textContent.includes('已撤销'), null, { timeout: 3000 });
  await page.waitForTimeout(1200);

  const video = page.video();
  await context.close();
  const savedPath = video ? await video.path() : null;
  if (savedPath) {
    const dest = path.join(videoDir, 'phone.webm');
    fs.renameSync(savedPath, dest);
    console.log('wrote', dest);
  }
}

async function main() {
  const sb = await startFakeSupabase({});
  seedFixtures(sb);
  const srv = await startServer({ root: ROOT, supabaseUrl: sb.url });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined, headless: true, args: ['--no-sandbox'] });
  try {
    const { signUserSession } = await import('../api/_lib/session.js');
    const cookie = `mdshare_auth=${encodeURIComponent(signUserSession(1, Math.floor(Date.now() / 1000) + 3600))}`;
    const reseed = () => { sb.reset(); seedFixtures(sb); };

    // 1. Select mode: two rows checked, the sticky bulk bar shows the count. Desktop + phone.
    reseed();
    await shoot(browser, srv.url, cookie, { name: 'select-mode-1280', width: 1280, height: 1400 }, async (page) => {
      await page.click('#btn-select-mode');
      await page.waitForTimeout(300);
      await page.check('.inbox-item[data-id="p_zhai"] .item-check');
      await page.check('.inbox-item[data-id="p_territory"] .item-check');
    });
    reseed();
    await shoot(browser, srv.url, cookie, { name: 'select-mode-390', width: 390, height: 844 }, async (page) => {
      await page.click('#btn-select-mode');
      await page.waitForTimeout(300);
      await page.check('.inbox-item[data-id="p_zhai"] .item-check');
      await page.check('.inbox-item[data-id="p_territory"] .item-check');
    });

    // 2. 整理 menu open, "7 天前的" rule's confirm step showing its live count.
    reseed();
    await shoot(browser, srv.url, cookie, { name: 'tidy-menu-1280', width: 1280, height: 1400 }, async (page) => {
      await page.click('#btn-tidy');
      await page.waitForSelector('#tidy-menu.open', { timeout: 3000 });
      await page.click('#tidy-menu .menu-item[data-rule="older7"]');
      // eslint-disable-next-line no-undef -- runs inside the browser via page.waitForFunction().
      await page.waitForFunction(() => document.getElementById('tidy-confirm-text').textContent !== '计算中…', null, { timeout: 3000 });
    });
    reseed();
    await shoot(browser, srv.url, cookie, { name: 'tidy-menu-390', width: 390, height: 844 }, async (page) => {
      await page.click('#btn-tidy');
      await page.waitForSelector('#tidy-menu.open', { timeout: 3000 });
      await page.click('#tidy-menu .menu-item[data-rule="other"]');
      // eslint-disable-next-line no-undef -- runs inside the browser via page.waitForFunction().
      await page.waitForFunction(() => document.getElementById('tidy-confirm-text').textContent !== '计算中…', null, { timeout: 3000 });
    });

    // 3. Toast with undo, right after a bulk archive (a real write -- reseed before AND after so
    //    it never contaminates a later shot). Desktop + phone.
    reseed();
    await shoot(browser, srv.url, cookie, { name: 'toast-undo-1280', width: 1280, height: 1400 }, async (page) => {
      await page.click('#btn-select-mode');
      await page.check('.inbox-item[data-id="p_zhai"] .item-check');
      await page.check('.inbox-item[data-id="p_territory"] .item-check');
      await page.click('#btn-bulk-archive');
      // eslint-disable-next-line no-undef -- runs inside the browser via page.waitForFunction().
      await page.waitForFunction(() => document.getElementById('toast').classList.contains('show'), null, { timeout: 3000 });
    });
    reseed();
    await shoot(browser, srv.url, cookie, { name: 'toast-undo-390', width: 390, height: 844 }, async (page) => {
      await page.click('#btn-select-mode');
      await page.check('.inbox-item[data-id="p_zhai"] .item-check');
      await page.check('.inbox-item[data-id="p_territory"] .item-check');
      await page.click('#btn-bulk-archive');
      // eslint-disable-next-line no-undef -- runs inside the browser via page.waitForFunction().
      await page.waitForFunction(() => document.getElementById('toast').classList.contains('show'), null, { timeout: 3000 });
    });

    reseed();
    await record(browser, srv.url, cookie);
  } finally {
    await browser.close();
    await srv.close();
    await sb.close();
  }
}

await main();
