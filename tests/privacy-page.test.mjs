// tests/privacy-page.test.mjs
//
// /privacy (2026-12-04, "if a privacy page is easy, just do it"). Two checks:
//   1. The route is wired as a static page in vercel.json, same pattern as /guide and /agents
//      (no new api/*.js function — the Hobby plan's 12-function cap is already full).
//   2. A coverage guard, cheap per the task brief: every owner-scoped data category this app
//      actually writes to a user-content table (see PRIVACY-2026-12-04/REPORT.md for the
//      file:line evidence behind each one) must be mentioned, in BOTH languages, on the privacy
//      page. A future migration that adds a genuinely new category of owner-scoped data (not
//      just a new column on an already-covered one) should add a line here too — on purpose,
//      this test does not special-case the app's actual table list, so it can't silently stay
//      green forever; it only proves the privacy page's own claimed categories are present.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('vercel.json routes /privacy to a static page, the same pattern as /guide and /agents (no new api/*.js function)', () => {
  const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
  const privacy = (vercel.rewrites || []).find((r) => r.source === '/privacy');
  assert.ok(privacy, '/privacy is not declared in vercel.json rewrites');
  assert.equal(privacy.destination, '/privacy.html');
  assert.doesNotMatch(privacy.destination, /^\/api\//, '/privacy must not point at a serverless function (12-function Hobby cap is full)');
});

// [category name, what the English page must mention, what the Chinese page must mention]
const CATEGORIES = [
  ['documents and their version history', /\bdocuments?\b/i, /文档/],
  ['diagrams (including Archify)', /\bdiagrams?\b/i, /图表/],
  ['collections and topics', /\bcollections?\b.*\btopics?\b|\btopics?\b.*\bcollections?\b/is, /合集/],
  ['feedback, answers, verdicts and drafts', /\bfeedback\b/i, /反馈/],
  ['drafts specifically (unsubmitted annotation state)', /\bdrafts?\b/i, /草稿/],
  ['saved skins and per-document style settings', /\bskins?\b/i, /皮肤/],
  ['reading-mode results (concept map / quiz)', /\bquiz\b/i, /测验/],
  ['search embeddings (a non-readable numeric helper)', /\bembedding/i, /向量/],
  ['read receipts (scroll depth, active seconds)', /\bscroll(ed)?\b/i, /滚动/],
  ['agent tokens, stored hashed', /\btoken/i, /token/],
  ['account email/password handling', /\bpassword\b/i, /密码/],
  ['usage counters and error logs', /\bquota|usage counters?|error log/i, /计数器|错误日志/],
  ['where it is stored (Vercel + Supabase)', /\bVercel\b/, /Vercel/],
  ['who can see it (scopes, private by default)', /\bscopes?\b/i, /权限范围|范围/],
  ['what goes to AI model providers (OpenAI)', /\bOpenAI\b/, /OpenAI/],
  ['no ads / no third-party trackers', /\bads?\b.*\btrackers?\b|\btrackers?\b.*\bads?\b/is, /广告.*追踪|追踪.*广告/s],
  ['export and deletion', /\bexport\b.*\bdelet/is, /导出.*删除/s],
  ['a last-updated date', /last updated/i, /最后更新/],
];

test('public/privacy.en.md and public/privacy.zh.md both mention every owner-scoped data category the privacy page claims to cover', () => {
  const en = readFileSync(join(root, 'public/privacy.en.md'), 'utf8');
  const zh = readFileSync(join(root, 'public/privacy.zh.md'), 'utf8');
  for (const [name, enRe, zhRe] of CATEGORIES) {
    assert.match(en, enRe, `public/privacy.en.md is missing "${name}" (expected to match ${enRe})`);
    assert.match(zh, zhRe, `public/privacy.zh.md is missing "${name}" (expected to match ${zhRe})`);
  }
});

test('the home page footer and the Settings page both link to /privacy', () => {
  const index = readFileSync(join(root, 'public/index.html'), 'utf8');
  assert.match(index, /site-footer[\s\S]*href="\/privacy"/, 'public/index.html site-footer should link to /privacy');
  const dashboard = readFileSync(join(root, 'api/dashboard.js'), 'utf8');
  assert.match(dashboard, /href="\/privacy"/, 'api/dashboard.js Settings view should link to /privacy');
});

test('public/privacy.html fetches both language files client-side and never invents a contact email (uses the GitHub link already on the site)', () => {
  const html = readFileSync(join(root, 'public/privacy.html'), 'utf8');
  assert.match(html, /\/privacy\.en\.md/);
  assert.match(html, /\/privacy\.zh\.md/);
  const en = readFileSync(join(root, 'public/privacy.en.md'), 'utf8');
  assert.doesNotMatch(en, /[\w.+-]+@[\w-]+\.[\w.-]+/, 'privacy.en.md should not contain an invented email address');
  assert.match(en, /github\.com\/RileyLin\/mdshare/, 'export/deletion should point at the real GitHub repo already linked elsewhere on the site');
});
