#!/usr/bin/env node
// Local-only screenshot/recording script for the real Inbox (/inbox, migration 018), proving the
// v0 build against realistic (invented) fixture data -- not the proto-inbox static mock. Starts
// the same fake Supabase + local server harness e2e/run.mjs uses, seeds documents shaped like
// Riley's real agents/jobs (invented Chinese titles; no production data is read or touched),
// signs in as the owner directly (no network), and shoots /inbox at 1280/390 x light/dark, plus a
// short phone recording of the main interactions (expand archived, filter, mark done).
//
// Usage: node scripts/inbox-v0-shots.mjs
// Output: inbox-v0-2026-12-01/shots/*.png, inbox-v0-2026-12-01/phone.webm (+ .mp4 via ffmpeg,
// done separately -- see REPORT.md).
import path from 'node:path';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { ensureNoProxyEnv } from '../e2e/_proxy-guard.mjs';
await ensureNoProxyEnv();
import { startFakeSupabase } from '../e2e/fake-supabase.mjs';
import { startServer } from '../e2e/server.mjs';

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const OUT = path.join(ROOT, '..', 'inbox-v0-2026-12-01', 'shots');
fs.mkdirSync(OUT, { recursive: true });

process.env.MDSHARE_PASSWORD = 'shots-password';
process.env.MDSHARE_HMAC_SECRET = 'shots-hmac-secret-not-real';

function seedFixtures(sb) {
  const now = Date.now();
  const iso = (h) => new Date(now - h * 3600000).toISOString();
  const FAR = '2999-01-01T00:00:00Z';
  const doc = (extra) => sb.seed('mdshare_pastes', { content: '# x\n\n正文', expires_at: FAR, ...extra });

  // 等你看 · 新 (within 48h, never opened)
  doc({ id: 'p_morning', title: '今日晨报：三条要点 + 今天该做的事', created_at: iso(1), origin: 'agent:main:cron:morning-brief', doc_kind: 'brief' });
  doc({ id: 'p_zhai', title: '中文 AI 日报：GLM-4.6 发布，Kimi K2.5 跑分', created_at: iso(4), origin: 'agent:scout:cron:chinese-ai-daily-digest', doc_kind: 'brief' });
  doc({ id: 'p_premkt', title: '开盘前简报：三条消息，两个要留意的名字', created_at: iso(6), origin: 'agent:trader:cron:investment-premarket-brief', doc_kind: 'brief' });
  doc({ id: 'p_territory', title: 'Territory Intel：本周三个值得跟进的客户信号', created_at: iso(9), origin: 'agent:scout:cron:territory-intel-daily', doc_kind: 'report' });
  doc({ id: 'p_gtm', title: 'GTM indie-hacker brief：这周 Reddit 上有效的三条打法', created_at: iso(14), origin: 'agent:ops:cron:gtm-indie-hacker-brief', doc_kind: 'brief' });
  doc({ id: 'p_wave', title: 'OpenClaw Wave Intel：社区这周在用的新 skill', created_at: iso(20), origin: 'agent:scout:cron:openclaw-wave-intel', doc_kind: 'report' });
  doc({ id: 'p_tg', title: '关于明天面试的几个思路（Telegram 群里问的）', created_at: iso(3), origin: 'agent:main:telegram:group:-5096572127' });

  // 等你看 · 旧、未读 (>48h)
  doc({ id: 'p_glm', title: 'GLM / Z.ai 深度学习笔记：这周看的三篇论文', created_at: iso(90), origin: 'agent:ops:cron:glm-zai-daily-study', doc_kind: 'study' });
  doc({ id: 'p_overnight', title: '隔夜调研：三个值得试的产品方向', created_at: iso(140), origin: 'agent:scout:cron:overnight-idea-research', doc_kind: 'research' });

  // 等你看 · 看了一半
  doc({ id: 'p_nightly', title: '夜间学习简报：今天 agent 学到的三条经验', created_at: iso(30), origin: 'agent:ops:cron:nightly-learning-brief', doc_kind: 'brief' });
  sb.seed('mdshare_reads', { doc_id: 'p_nightly', open_count: 1, max_scroll: 42 });

  // 你提了意见、在改
  doc({ id: 'p_content', title: '内容改写计划：下周三篇文章的大纲', created_at: iso(26), origin: 'agent:ops:cron:content-repurposer', doc_kind: 'report' });
  sb.seed('mdshare_reads', { doc_id: 'p_content', open_count: 2, max_scroll: 100 });
  sb.seed('mdshare_feedback', { id: 'fb_content1', doc_id: 'p_content', kind: 'expand', note: '第二段展开一下，别人看不懂', status: 'open', created_at: iso(24) });

  doc({ id: 'p_budget', title: '12 月家庭预算方案', created_at: iso(50), origin: 'agent:main:main' });
  sb.seed('mdshare_reads', { doc_id: 'p_budget', open_count: 1, max_scroll: 80 });
  sb.seed('mdshare_feedback', { id: 'fb_budget1', doc_id: 'p_budget', kind: 'wrong', note: '第二项数字和去年对不上', status: 'open', created_at: iso(48) });

  // 已改好 (v2, unopened)
  doc({ id: 'p_salary_v1', title: '工资谈判话术草稿', created_at: iso(70), origin: 'agent:main:main' });
  doc({ id: 'p_salary_v2', title: '工资谈判话术（已按你说的改完）', created_at: iso(5), parent_id: 'p_salary_v1', root_id: 'p_salary_v1', version_no: 2, origin: 'agent:main:main' });
  doc({ id: 'p_herdr_v1', title: 'Herdr 竞品分析：UGC 皮肤生态', created_at: iso(80), origin: 'agent:ops:subagent:overnight-idea-research' });
  doc({ id: 'p_herdr_v2', title: 'Herdr 竞品分析（补充了定价部分）', created_at: iso(10), parent_id: 'p_herdr_v1', root_id: 'p_herdr_v1', version_no: 2, origin: 'agent:ops:subagent:overnight-idea-research', doc_kind: 'research' });

  // 已读 / 归档 (inferred: fully read, no open feedback)
  doc({ id: 'p_q4', title: 'Q4 OKR 复盘', created_at: iso(200), origin: 'agent:main:main' });
  sb.seed('mdshare_reads', { doc_id: 'p_q4', open_count: 3, max_scroll: 100 });
  doc({ id: 'p_oura', title: 'Oura 睡眠数据月度总结', created_at: iso(240), origin: 'agent:ops:cron:nightly-learning-brief' });
  sb.seed('mdshare_reads', { doc_id: 'p_oura', open_count: 2, max_scroll: 100 });

  // 已读 / 归档 (explicit "mark done")
  doc({ id: 'p_done1', title: '周报自动化 Agent 设计', created_at: iso(300), origin: 'agent:main:cron:morning-brief' });
  sb.seed('mdshare_reads', { doc_id: 'p_done1', open_count: 1, max_scroll: 20, archived_at: iso(100) });
}

async function shoot(browser, base, cookieHeader, { name, width, height, theme }) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
  const [cookieName, cookieVal] = cookieHeader.split('=');
  await context.addCookies([{ name: cookieName, value: decodeURIComponent(cookieVal), url: base }]);
  const page = await context.newPage();
  await page.addInitScript((t) => { try { localStorage.setItem('mdshare-theme', t); } catch (e) { /* ignore */ } }, theme);
  await page.goto(`${base}/inbox`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#list-waiting .inbox-item, #list-waiting .empty-note', { timeout: 8000 });
  await page.click('.inbox-group[data-state="archived"] .group-head');
  await page.waitForTimeout(400);
  // A plain fullPage screenshot would re-render the sticky header at every scroll chunk it
  // stitches together; instead resize the viewport to the page's real content height so the
  // whole page fits in one frame with no scrolling (and so no duplicated sticky header).
  // eslint-disable-next-line no-undef -- `document` runs inside the browser via page.evaluate().
  const contentHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width, height: Math.min(6000, contentHeight + 24) });
  await page.waitForTimeout(150);
  const file = path.join(OUT, `inbox-${name}-${theme}.png`);
  await page.screenshot({ path: file });
  console.log('wrote', file);
  await context.close();
}

async function record(browser, base, cookieHeader) {
  const videoDir = path.join(OUT, '..');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, recordVideo: { dir: videoDir, size: { width: 390, height: 844 } } });
  const [cookieName, cookieVal] = cookieHeader.split('=');
  await context.addCookies([{ name: cookieName, value: decodeURIComponent(cookieVal), url: base }]);
  const page = await context.newPage();
  await page.goto(`${base}/inbox`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#list-waiting .inbox-item, #list-waiting .empty-note', { timeout: 8000 });
  await page.waitForTimeout(600);
  await page.click('#agent-filter button[data-v="scout"]');
  await page.waitForTimeout(900);
  await page.click('#agent-filter button[data-v=""]');
  await page.waitForTimeout(600);
  await page.click('.inbox-group[data-state="archived"] .group-head');
  await page.waitForTimeout(900);
  const doneBtn = await page.$('.inbox-item[data-state="waiting"] [data-act="done"]');
  if (doneBtn) { await doneBtn.click(); await page.waitForTimeout(1200); }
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
    for (const theme of ['light', 'dark']) {
      await shoot(browser, srv.url, cookie, { name: 'desktop', width: 1280, height: 1400, theme });
      await shoot(browser, srv.url, cookie, { name: 'phone', width: 390, height: 1400, theme });
    }
    await record(browser, srv.url, cookie);
  } finally {
    await browser.close();
    await srv.close();
    await sb.close();
  }
}

await main();
