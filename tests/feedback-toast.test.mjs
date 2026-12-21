// tests/feedback-toast.test.mjs — "Kit 改好了" toast (Riley, 2026-12-21, "做法 1 + 做法 2"). The pure helpers
// behind three of its parts, loaded from public/assets/loop.js in a node vm (it exports them before its
// owner-page check):
//   R2  a reply to a quote selected ACROSS TABLE CELLS goes right after the table (the 2026-12-21 note had no
//       receipt on the page at all, only in the panel);
//   R3  the new version lands on the first block it added or changed, in the section the feedback named
//       (it used to pulse only the heading, a screen above the added table on a phone);
//   R4  Kit's own token ("kit-openclaw (reading loop)") signs as "Kit".
// The browser behaviour (placement, toast, countdown, landing) is proven in e2e/feedback-toast.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

// api/_lib/activity.js pulls in session.js, which refuses to load without a signing secret.
process.env.MDSHARE_HMAC_SECRET = process.env.MDSHARE_HMAC_SECRET || 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || 'test-service-key';
const { agentDisplayName } = await import('../api/_lib/activity.js');

const SRC = readFileSync(new URL('../public/assets/loop.js', import.meta.url), 'utf8');
function load(src) {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.window.MDShareLoopHelpers;
}
const H = load(SRC); // values it returns come from the vm's realm: copy arrays with Array.from before deepEqual
const squeeze = (s) => String(s).replace(/\s+/g, '');
const collapse = (s) => String(s).replace(/\s+/g, ' ').trim();

// Shaped like the 2026-12-21 production note (synthetic text; the repo is public): the selection started inside
// the header cell "缩写" and ran across every row of a 3-column table; context.before ends in the table
// tools' text, context.after starts with the bullets under the table.
const QUOTE = '写 全称 白话 LRU Least Recently Used 最久没用过的先扔掉，最近用过的留着 LFU Least Frequently Used 用得最少的先扔掉，常用的留着 FIFO First In First Out 先进来的先扔掉，不管用得多不多 TTL Time To Live 每条数据到点就过期，不管还有没有人在用';
const CONTEXT = {
  heading: '2. 淘汰策略：缓存满了先扔谁',
  before: '内存一满就开始淘汰。 怎么说： “我们每条数据平均 2KB，一百万条大约 2GB。你们这台机器能分给缓存多少内存？” #2. 淘汰策略：缓存满了先扔谁 TableCards⤢ ExpandCopy 缩',
  after: '默认配置： 大多数缓存默认用 LRU，内存占到八成就开始淘汰。 线上会出的事： 一次批量扫描会把热数据全挤出去。',
};
const ROWS = [['缩写', '全称', '白话'], ['LRU', 'Least Recently Used', '最久没用过的先扔掉，最近用过的留着'], ['LFU', 'Least Frequently Used', '用得最少的先扔掉，常用的留着'], ['FIFO', 'First In First Out', '先进来的先扔掉，不管用得多不多'], ['TTL', 'Time To Live', '每条数据到点就过期，不管还有没有人在用']];
// #content's text nodes in order, the way marked + render.js lay them out: the heading (with its "#" anchor),
// the table tools, the table (a "\n" text node between cells when `sep` is set), then the bullets.
function contentText(sep, rows = ROWS) {
  const out = ['“我们每条数据平均 2KB，一百万条大约 2GB。你们这台机器能分给缓存多少内存？”', '\n', '#', '2. 淘汰策略：缓存满了先扔谁', '\n', 'Table', 'Cards', '⤢ Expand', 'Copy', sep];
  rows.forEach((r) => { r.forEach((c) => out.push(c, sep)); out.push(sep); });
  out.push('默认配置：', ' 大多数缓存默认用 LRU，内存占到八成就开始淘汰。', '\n', '线上会出的事：', ' 一次批量扫描会把热数据全挤出去。');
  return out.join('');
}

test('R2: a quote across table cells is found in the table text (whitespace-collapsed), from inside the first header cell to the end of the last row', () => {
  const raw = contentText('\n');
  const loc = H.locateQuote(raw, QUOTE, CONTEXT);
  assert.equal(loc.via, 'quote');
  assert.equal(collapse(raw.slice(loc.start, loc.end)), QUOTE);
  assert.equal(raw[loc.start], '写', 'starts at the second character of the header cell "缩写"');
  assert.ok(raw.slice(0, loc.start).endsWith('缩'));
  assert.ok(raw.slice(loc.end).trimStart().startsWith('默认配置'), 'ends where the bullets begin');
});

test('R2: cells with no whitespace between them in the HTML still match (all whitespace removed on the second pass)', () => {
  const raw = contentText('');
  assert.equal(raw.indexOf('白话 LRU'), -1, 'the fixture really has no space at the cell boundary');
  const loc = H.locateQuote(raw, QUOTE, CONTEXT);
  assert.equal(loc.via, 'quote');
  assert.equal(squeeze(raw.slice(loc.start, loc.end)), squeeze(QUOTE));
});

test('R2: a quote the page no longer holds falls back to context.after (searched after context.before), then context.before', () => {
  const edited = ROWS.map((r) => r.map((c) => c.replace('最久没用过的先扔掉', '最久不用的先扔')));
  const raw = contentText('\n', edited);
  assert.equal(H.findIn(raw, QUOTE), null);
  const loc = H.locateQuote(raw, QUOTE, CONTEXT);
  assert.equal(loc.via, 'after');
  assert.equal(raw.slice(loc.start, loc.end), '用', 'the last character before context.after: the end of the last table row');
  // context.before ends in the table tools' text ("…ExpandCopy 缩"), so it lands at the header cell.
  const onlyBefore = H.locateQuote(raw, QUOTE, { before: CONTEXT.before });
  assert.equal(onlyBefore.via, 'before');
  assert.equal(raw.slice(onlyBefore.start, onlyBefore.start + 1), '写');
  assert.equal(H.locateQuote(raw, QUOTE, {}), null);
  assert.equal(H.locateQuote(raw, QUOTE, { after: 'xyz' }), null, 'a context shorter than 6 characters is never used');
});

// Element stand-ins: blockFor reads only tagName, className and parentElement.
const el = (tagName, className, parentElement) => ({ tagName, className: className || '', parentElement: parentElement || null });

test('R2: blockFor never returns a cell: a table part gives its .table-block (else .table-wrap, else the table)', () => {
  const root = el('DIV', 'prose');
  const block = el('DIV', 'table-block is-wide', root), wrap = el('DIV', 'table-wrap rowhead text-heavy', block);
  const table = el('TABLE', '', wrap), tbody = el('TBODY', '', table), tr = el('TR', '', tbody), td = el('TD', 'nowrap', tr), b = el('STRONG', '', td);
  for (const e of [b, td, tr, tbody, table, wrap]) assert.equal(H.blockFor(e, root, true), block);
  assert.equal(H.blockFor(block, root, true), block);
  const bareWrap = el('DIV', 'table-wrap', root), t2 = el('TABLE', '', bareWrap), td2 = el('TD', '', el('TR', '', t2));
  assert.equal(H.blockFor(td2, root, true), bareWrap);
  const t3 = el('TABLE', '', root), td3 = el('TD', '', el('TR', '', t3));
  assert.equal(H.blockFor(td3, root, true), t3);
  // a table inside a list item is still the table, not the list
  const ul = el('UL', '', root), li = el('LI', '', ul), tb4 = el('DIV', 'table-block', li), td4 = el('TD', '', el('TR', '', el('TABLE', '', el('DIV', 'table-wrap', tb4))));
  assert.equal(H.blockFor(td4, root, true), tb4);
});

test('R2/R3: lists, paragraphs, code, directive boxes', () => {
  const root = el('DIV', 'prose');
  const ul = el('UL', 'md-keys', root), li = el('LI', '', ul), lead = el('B', 'k', li);
  const inner = el('UL', '', li), li2 = el('LI', '', inner);
  assert.equal(H.blockFor(lead, root, true), ul, 'a receipt goes after the whole list');
  assert.equal(H.blockFor(li2, root, true), ul, 'after the OUTERMOST list');
  assert.equal(H.blockFor(lead, root, false), li, 'landing pulses the item itself');
  assert.equal(H.blockFor(ul, root, true), ul);
  const callout = el('DIV', 'md-callout note', root), p = el('P', '', callout), strong = el('STRONG', '', p);
  assert.equal(H.blockFor(strong, root, true), p);
  assert.equal(H.blockFor(callout, root, true), callout, 'a quote across two paragraphs of a box: the box');
  const cb = el('DIV', 'code-block', root), pre = el('PRE', '', cb), code = el('CODE', 'language-js', pre);
  assert.equal(H.blockFor(code, root, true), cb);
  const cmp = el('DIV', 'md-compare', root), col = el('DIV', 'md-col', cmp), p2 = el('P', '', col);
  assert.equal(H.blockFor(p2, root, true), cmp, 'a grid of cards is one block');
  const q = el('DIV', 'md-question', root), btn = el('BUTTON', 'mq-choice', q);
  assert.equal(H.blockFor(btn, root, true), q);
  const h3 = el('H3', '', root), a = el('A', 'anchor', h3);
  assert.equal(H.blockFor(a, root, false), h3);
  assert.equal(H.blockFor(root, root, true), null);
  assert.equal(H.blockFor(null, root, true), null);
});

// The same shape as the real revision: section 2 has the table and three bullets; the new version adds a
// paragraph and a trade-off table after the bullets.
const OLD = [
  '# 缓存演示', '', '## 二、必须懂的概念', '', '### 1. 容量：放多少条，占多少内存', '', '每条数据平均占 2KB，一百万条大约 2GB。', '',
  '### 2. 淘汰策略：缓存满了先扔谁', '',
  '| 缩写 | 全称 | 白话 |', '|---|---|---|', '| LRU | Least Recently Used | 最久没用过的先扔掉，最近用过的留着 |', '| LFU | Least Frequently Used | 用得最少的先扔掉，常用的留着 |', '',
  '- **默认配置：** 大多数缓存默认用 LRU。', '- **线上会出的事：** 一次批量扫描会把热数据挤出去。', '- **怎么说：** “你们的缓存是按 LRU 还是 LFU 淘汰？”', '',
  '### 3. 过期时间：多久算旧', '', '数据在缓存里放得越久，越可能跟数据库里的不一样。', '',
].join('\n');
const ADDED = ['**四种策略的取舍。** 拿书架打比方：LRU 像把最久没翻过的书收进箱子。', '', '| 策略 | 得到什么 | 付出什么 |', '|---|---|---|', '| **LRU**（最近最少用） | 实现简单 | 怕批量扫描 |', ''];
const NEW = OLD.replace('“你们的缓存是按 LRU 还是 LFU 淘汰？”\n\n', '“你们的缓存是按 LRU 还是 LFU 淘汰？”\n\n' + ADDED.join('\n') + '\n');
const lineOf = (md, s) => md.split('\n').findIndex((l) => l.includes(s));

test('R3: the first added block in the named section (the paragraph after the bullets), with text probes from its changed lines', () => {
  assert.notEqual(NEW, OLD);
  const t = H.firstChangedBlock(OLD, NEW, CONTEXT.heading, H.diff);
  assert.equal(t.inSection, true);
  assert.equal(t.start, lineOf(NEW, '四种策略的取舍'));
  assert.equal(t.end, t.start + 1);
  assert.ok(t.probes[0].startsWith('四种策略的取舍。拿书架打比方'), t.probes[0]);
  assert.ok(t.probes.every((p) => !/\s|\*|\|/.test(p) && p.length <= 24));
});

test('R3: the named section wins over an earlier change elsewhere; no heading (or an unknown one) takes the first change', () => {
  const both = NEW.replace('每条数据平均占 2KB，一百万条大约 2GB。', '每条数据平均占 2KB，一百万条大约 2GB，还要给索引留空间。');
  const inSec = H.firstChangedBlock(OLD, both, CONTEXT.heading, H.diff);
  assert.equal(inSec.start, lineOf(both, '四种策略的取舍'));
  for (const h of [null, '', '7. 不存在的一节']) {
    const t = H.firstChangedBlock(OLD, both, h, H.diff);
    assert.equal(t.inSection, false);
    assert.equal(t.start, lineOf(both, '还要给索引留空间'));
  }
});

test('R3: a changed table row picks the table; a removed bullet picks the list it was removed from', () => {
  const row = OLD.replace('用得最少的先扔掉，常用的留着', '用得最少的先扔掉，常用的留着，最怕刚变热的新数据');
  const t = H.firstChangedBlock(OLD, row, CONTEXT.heading, H.diff);
  assert.equal(t.start, lineOf(row, '| 缩写 |'));
  assert.equal(t.probes[0], 'LFULeastFrequentlyUsed用得', 'the changed row, pipes and spaces dropped, first 24 characters');
  const removed = OLD.replace('- **线上会出的事：** 一次批量扫描会把热数据挤出去。\n', '');
  const d = H.firstChangedBlock(OLD, removed, CONTEXT.heading, H.diff);
  assert.equal(d.start, lineOf(removed, '默认配置'));
  assert.equal(d.end, lineOf(removed, '怎么说') + 1);
  const tail = H.firstChangedBlock(OLD, OLD.replace('\n数据在缓存里放得越久，越可能跟数据库里的不一样。\n', '\n'), null, H.diff);
  assert.ok(tail, 'a block removed at the very end still names the last block');
});

test('R3: frontmatter-only and blank-line-only changes are no change; a heading-only document has no probe', () => {
  const fm = (ask) => `---\nask: ${ask}\n---\n# 标题\n\n正文第一段。\n`;
  assert.equal(H.firstChangedBlock(fm('review'), fm('decide'), null, H.diff), null);
  assert.equal(H.firstChangedBlock('# 标题\n\n正文。\n', '# 标题\n\n\n\n正文。\n', null, H.diff), null);
  assert.equal(H.firstChangedBlock('# 标题\n', '# 标题\n\n## 新\n', null, H.diff), null, 'a one-character heading gives no usable probe');
  assert.deepEqual(Array.from(H.firstChangedBlock('# 标题\n', '# 标题\n\n## 新的一节\n', null, H.diff).probes), ['新的一节']);
  // a removed frontmatter line is not a deletion in the body
  assert.equal(H.firstChangedBlock('---\nask: decide\nskin: press\n---\n# 标题\n\n正文。\n', '---\nask: decide\n---\n# 标题\n\n正文。\n', null, H.diff), null);
});

test('R3: mdBlocks keeps a fenced code block and a ::: directive whole, headings alone, frontmatter out', () => {
  const md = ['---', 'title: x', '---', '# T', '', 'para one', 'still one', '', '```js', 'a = 1', '', 'b = 2', '```', '', ':::note 标题', '第一段', '', '第二段', ':::', '## H', 'after heading'].join('\n');
  const L = md.split('\n');
  const blocks = Array.from(H.mdBlocks(L), (b) => [b.start, b.end, b.heading]); // arrays from the vm realm compare by structure only
  assert.deepEqual(blocks, [[3, 4, 1], [5, 7, 0], [8, 13, 0], [14, 19, 0], [19, 20, 2], [20, 21, 0]]);
});

test('R3: plainText drops Markdown syntax so a probe matches the rendered text', () => {
  assert.equal(H.plainText('- **默认配置：** 大多数缓存默认用 LRU。'), '默认配置： 大多数缓存默认用 LRU。');
  assert.equal(H.plainText('| **LRU**（最近最少用） | 得到 `x` |'), 'LRU（最近最少用） 得到 x');
  assert.equal(H.plainText('|---|:--:|---|'), '');
  assert.equal(H.plainText('见 [文档](https://example.com/a) 和 ![图](x.png)'), '见 文档 和');
  assert.equal(H.plainText('### 2. 淘汰策略'), '2. 淘汰策略');
  assert.equal(H.plainText('1. 第一步 <b>粗</b>'), '第一步 粗');
  assert.equal(H.plainText('> 引用 \\*星号\\* snake_case'), '引用 *星号* snake_case', 'an escaped character renders as itself; a single _ stays');
  assert.equal(H.plainText('```js'), '');
  assert.equal(H.plainText(':::note 标题'), '');
});

test('R3 reuses the "What changed" diff: the helper export is the same LCS diff the overlay renders', () => {
  const ops = H.diff(['a', 'b', 'c'], ['a', 'x', 'c']);
  assert.deepEqual(ops.map((o) => o[0]).join(''), ' -+ ');
  assert.equal((SRC.match(/function diff\(/g) || []).length, 1, 'one diff engine in loop.js');
});

test('R4: Kit\'s own agent names show as "Kit"; other names (and "Kitchen…") keep theirs', () => {
  for (const n of ['kit-openclaw (reading loop)', 'Kit', 'kit', 'KIT', 'kit_bot', 'Kit 2', '  kit-openclaw  ']) assert.equal(agentDisplayName(n), 'Kit', n);
  for (const n of ['Claude Code', 'Kitchen helper', 'kitbot', 'Scout', 'e2e-live-fb-write', 'my kit']) assert.equal(agentDisplayName(n), n, n);
  for (const n of [null, undefined, '', '   ', 42]) assert.equal(agentDisplayName(n), null);
});
