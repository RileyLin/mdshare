// /terms (launch-2026-12-11 P2): a short, plain terms-of-use page in English and 中文, a static page like /privacy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

test('vercel.json routes /terms to a static page (no new api/*.js function) and /report into api/render.js', () => {
  const rw = JSON.parse(read('vercel.json')).rewrites;
  const terms = rw.find((r) => r.source === '/terms');
  assert.equal(terms && terms.destination, '/terms.html');
  const report = rw.find((r) => r.source === '/report');
  assert.equal(report && report.destination, '/api/render?kind=report');
});

// [what the page must cover, English, Chinese]
const COVERS = [
  ['what is not allowed', /## What isn.t allowed/, /## 哪些不允许/],
  ['illegal content', /\bIllegal content\b/, /违法内容/],
  ['phishing and malware', /\bPhishing, malware\b/, /钓鱼、恶意软件/],
  ['harassment', /\bHarassment\b/, /骚扰/],
  ['spam', /\bSpam\b/, /垃圾信息/],
  ['we can remove content', /We can remove content/, /我们可以删除内容/],
  ['we can disable accounts', /We can disable accounts/, /我们可以停用账号/],
  ['the Report link', /"Report" link/, /“Report”链接/],
  ['no warranty', /## No warranty/, /## 不做担保/],
  ['contact', /## Contact/, /## 联系方式/],
  ['a last-updated date', /## Last updated/, /## 最后更新/],
];

test('terms.en.md and terms.zh.md both cover what is not allowed, removal, account disabling, no warranty and contact', () => {
  const en = read('public/terms.en.md'), zh = read('public/terms.zh.md');
  for (const [name, enRe, zhRe] of COVERS) {
    assert.match(en, enRe, `terms.en.md is missing "${name}"`);
    assert.match(zh, zhRe, `terms.zh.md is missing "${name}"`);
  }
  assert.doesNotMatch(en, /[\w.+-]+@[\w-]+\.[\w.-]+/, 'no invented email address');
  assert.match(en, /github\.com\/RileyLin\/mdshare/);
  assert.ok(en.split(/\s+/).length < 700, 'short: under 700 words');
});

test('terms.html fetches both language files and the footers link Terms next to Privacy', () => {
  const html = read('public/terms.html');
  assert.match(html, /\/terms\.en\.md/); assert.match(html, /\/terms\.zh\.md/);
  assert.doesNotMatch(html, /<script[^>]+src="https?:/, 'no third-party script');
  assert.match(read('public/index.html'), /<a href="\/privacy">Privacy<\/a><a href="\/terms">Terms<\/a>/, 'home footer: Terms right after Privacy');
  assert.match(read('api/dashboard.js'), /href="\/terms"/, 'Settings links to /terms');
  assert.match(read('public/privacy.html'), /href="\/terms"/);
  assert.match(read('public/terms.html'), /href="\/privacy"/);
  assert.match(read('api/_lib/abuse.js'), /<a href="\/terms">Terms<\/a>\$\{report\}/, 'every document footer links Terms');
});

test('the privacy page says what a report stores, in both languages', () => {
  assert.match(read('public/privacy.en.md'), /Abuse reports about public pages[\s\S]*keyed-hash[\s\S]*never the address/);
  assert.match(read('public/privacy.zh.md'), /对公开页面的举报[\s\S]*哈希值/);
});
