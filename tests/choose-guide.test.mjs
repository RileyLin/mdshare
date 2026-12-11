// tests/choose-guide.test.mjs (choose-guide-2026-12-11): the "which block?" table is one source (api/_lib/choose.js) that
// the four docs embed verbatim and `mdshare doctor` reads. Covers: docs drift, the advisor (a firing and a must-not-fire
// case for every rule) and the CLI command.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
const { CHOOSE_ROWS, CHOOSE_HEADER, CHOOSE_INTRO, chooseTable, chooseSection, adviseBlocks } = await import('../api/_lib/choose.js');
const { lintMarkdown, tableCells, DIRECTIVES } = await import('../api/_lib/lint.js');
const { buildContract } = await import('../api/_lib/contract.js');
const ROOT = new URL('..', import.meta.url).pathname;
const read = (n) => readFileSync(join(ROOT, 'public', n), 'utf8');

// ---- docs drift ----
for (const name of ['agents.md', 'llms.txt', 'guide.md']) {
  test(`${name} embeds the generated "Which block?" section verbatim (fix: node scripts/sync-choose-docs.mjs)`, () => {
    assert.ok(read(name).includes(chooseSection()), `${name} is missing or has a stale copy of chooseSection()`);
    assert.equal(read(name).split('\n## Which block?\n').length, 2, 'exactly one section');
  });
}
test('choose.md carries the same table and intro (fix: node scripts/sync-choose-docs.mjs) and explains the doctor', () => {
  const t = read('choose.md');
  assert.ok(t.startsWith('# Which block?\n\n'));
  assert.ok(t.includes(chooseTable()));
  assert.ok(t.includes(CHOOSE_INTRO.replace(' The same table lives at [/choose.md](/choose.md).', '')));
  assert.match(t, /mdshare-cli doctor/);
});
test('the ordered questions in the intro agree with the table: the first-question block is the question row', () => {
  assert.match(CHOOSE_INTRO, /1\. Do you need the reader's call or answer\? Use `:::question`/);
  assert.match(CHOOSE_ROWS[1][1], /^`:::question`/);
});
test('get_style_contract points at /choose.md and the contract stays under the cap', () => {
  const c = buildContract();
  assert.match(c.chooseBlock, /\/choose\.md/);
  const size = JSON.stringify(c, null, 2).length;
  assert.ok(size < 19000, `get_style_contract is ${size} characters; the cap is 19000 (MCP 20000): put detail in /choose.md`);
});
test('the table is well formed: 4 cells per row, no stray pipes, and lint accepts it', () => {
  assert.equal(CHOOSE_HEADER.length, 4);
  for (const r of CHOOSE_ROWS) { assert.equal(r.length, 4); for (const c of r) assert.ok(c.trim() && !c.includes('|') && !c.includes('\n'), c); }
  for (const line of chooseTable().split('\n')) assert.equal(tableCells(line).length, 4, line);
  assert.deepEqual(lintMarkdown(`# T\n\n${chooseTable()}\n`).warnings.filter((w) => w.severity === 'warn'), []);
});
test('every :::block the table names is a block the renderer knows', () => {
  const known = new Set([...DIRECTIVES, 'question', 'question-multi', 'question-text']);
  const named = new Set();
  for (const r of CHOOSE_ROWS) for (const m of r.join(' ').matchAll(/:::([a-z][a-z-]*)/g)) named.add(m[1]);
  assert.ok(named.size >= 10);
  for (const n of named) assert.ok(known.has(n), `:::${n} is in the table but is not a known block`);
});

// ---- advisor ----
const rules = (md) => adviseBlocks(md).map((s) => s.rule);
const T = '# T\n\n';

test('decision-prose fires on a prose question and on Option lines; not when a :::question exists, not on a statement', () => {
  assert.deepEqual(rules(`${T}Which option should we pick for storage?\n`), ['decision-prose']);
  assert.deepEqual(rules(`${T}Option A: local\n\nOption B: server\n`), ['decision-prose']);
  assert.deepEqual(rules(`${T}Which option should we pick: Fly.io, Railway or Lambda v2.0?\n`), ['decision-prose'], 'dots in names do not hide the question');
  assert.deepEqual(rules(`${T}Which option should we pick?\n\n:::question\nWhere?\n\n- [ ] a\n- [ ] b\n:::\n`), []);
  assert.deepEqual(rules(`${T}Which option won is explained below.\n`), []);
  assert.deepEqual(rules(`${T}\`\`\`\nWhich option should we pick?\n\`\`\`\n`), [], 'inside a fence is not prose');
});
test('steps-prose fires on 3 sequence lines; not on 2, not when :::steps is used', () => {
  assert.deepEqual(rules(`${T}First, install it.\n\nThen, run it.\n\nFinally, check it.\n`), ['steps-prose']);
  assert.deepEqual(rules(`${T}First, install it.\n\nThen, run it.\n`), []);
  assert.deepEqual(rules(`${T}:::steps reveal\n1. **A** x\n:::\n\nFirst, a.\nThen, b.\nFinally, c.\n`), []);
});
test('arrow-chain fires on 4 stages in a line; not on 3, in a table, in code, or when a diagram exists', () => {
  assert.deepEqual(rules(`${T}Request -> Auth -> Cache -> Model\n`), ['arrow-chain']);
  assert.deepEqual(rules(`${T}Request → Auth → Cache → Model → Reply\n`), ['arrow-chain']);
  assert.deepEqual(rules(`${T}Request -> Auth -> Cache\n`), []);
  assert.deepEqual(rules(`${T}| a | b |\n|---|---|\n| A -> B -> C -> D | x |\n`), []);
  assert.deepEqual(rules(`${T}Use \`a -> b -> c -> d\` as the notation.\n`), []);
  assert.deepEqual(rules(`${T}\`\`\`mermaid\nflowchart LR\n  A --> B\n  B --> C\n  C --> D\n\`\`\`\n\nA -> B -> C -> D\n`), []);
});
test('stats-list fires on 3 figure-led bullets; not on 2, not on plain numbered steps, not when :::stats exists', () => {
  assert.deepEqual(rules(`${T}- $1.2M revenue\n- 47% growth\n- 3x faster\n`), ['stats-list']);
  assert.deepEqual(rules(`${T}- $1.2M revenue\n- 47% growth\n`), []);
  assert.deepEqual(rules(`${T}- 3 files changed\n- 5 tests added\n- 2 bugs fixed\n`), [], 'bare counts are not headline numbers');
  assert.deepEqual(rules(`${T}1. 10% of users\n2. 20% of users\n3. 30% of users\n`), [], 'ordered lists are not stat rows');
  assert.deepEqual(rules(`${T}:::stats\n$1 | a\n$2 | b\n:::\n\n- $1.2M x\n- 47% y\n- 3x z\n`), []);
});
test('before-after-prose fires on Before/After lines or headings; not without both, not inside the block', () => {
  assert.deepEqual(rules(`${T}Before: slow.\n\nAfter: fast.\n`), ['before-after-prose']);
  assert.deepEqual(rules(`${T}### Before\n\nx\n\n### After\n\ny\n`), ['before-after-prose']);
  assert.deepEqual(rules(`${T}Before: slow.\n`), []);
  assert.deepEqual(rules(`${T}:::before-after\n### Before\nx\n### After\ny\n:::\n`), []);
});
test('before-after-prose also reads Old/New labels; needs both', () => {
  assert.deepEqual(rules(`${T}## Old implementation\n\n\`\`\`py\nx\n\`\`\`\n\n## New implementation\n\n\`\`\`py\ny\n\`\`\`\n`), ['before-after-prose']);
  assert.deepEqual(rules(`${T}## New features\n\ntext\n`), []);
  assert.deepEqual(rules(`${T}## Old versions are unsupported\n\ntext\n\n## Newest release notes\n\ntext\n`), []);
});
test('numbered-stages fires on 4+ numbered headings with no diagram; not on 3, not with a diagram or :::steps', () => {
  const four = '### 1. Ingest\nx\n\n### 2. Validate\nx\n\n### 3. Dedupe\nx\n\n### 4. Load\nx\n';
  assert.deepEqual(rules(`${T}${four}`), ['numbered-stages']);
  assert.deepEqual(rules(`${T}### 1. Ingest\nx\n\n### 2. Validate\nx\n\n### 3. Dedupe\nx\n`), []);
  assert.deepEqual(rules(`${T}\`\`\`mermaid\nflowchart LR\n  A --> B\n  B --> C\n  C --> D\n\`\`\`\n\n${four}`), []);
  assert.deepEqual(rules(`${T}:::steps reveal\n1. **a** x\n:::\n\n${four}`), []);
});
test('timeline-prose fires on 3 dated lines; not on 2, not under :::steps', () => {
  assert.deepEqual(rules(`${T}- 2026-12-01: kickoff\n- 2026-12-05: build\n- 2026-12-09: ship\n`), ['timeline-prose']);
  assert.deepEqual(rules(`${T}- 2026-12-01: kickoff\n- 2026-12-05: build\n`), []);
  assert.deepEqual(rules(`${T}:::steps\n- [x] **2026-12-01**: kickoff\n- [ ] **2026-12-05**: build\n- [ ] **2026-12-09**: ship\n:::\n`), []);
});
test('shell-prose fires on 2 "$ cmd" lines outside a fence; not inside a fence', () => {
  assert.deepEqual(rules(`${T}$ npm ci\n$ npm test\n`), ['shell-prose']);
  assert.deepEqual(rules(`${T}\`\`\`bash\n$ npm ci\n$ npm test\n\`\`\`\n`), []);
});
test('image-run fires on 3 images in a row; not on 2, not inside :::gallery', () => {
  assert.deepEqual(rules(`${T}![a](media:aaa)\n\n![b](media:bbb)\n\n![c](media:ccc)\n`), ['image-run']);
  assert.deepEqual(rules(`${T}![a](media:aaa)\n\n![b](media:bbb)\n`), []);
  assert.deepEqual(rules(`${T}:::gallery\n![a](media:aaa)\n![b](media:bbb)\n![c](media:ccc)\n:::\n`), []);
});
test('callout-prose fires on a bare "Warning:" paragraph; not on a callout', () => {
  assert.deepEqual(rules(`${T}**Warning**: this deletes data.\n`), ['callout-prose']);
  assert.deepEqual(rules(`${T}> [!WARNING]\n> this deletes data.\n`), []);
});
test('no-summary fires on a long doc without a TL;DR; not on a short one or one with a summary', () => {
  const long = Array.from({ length: 450 }, (_, i) => `word${i}`).join(' ');
  assert.deepEqual(rules(`${T}## Body\n\n${long.slice(0, 700)}\n\n${long.slice(700, 1400)}\n\n${long.slice(1400)}\n`).filter((r) => r === 'no-summary'), ['no-summary']);
  assert.deepEqual(rules(`${T}## Body\n\nshort\n`), []);
  assert.deepEqual(rules(`${T}## TL;DR\n\nx\n\n## Body\n\n${long.slice(0, 700)}\n\n${long.slice(700, 1400)}\n\n${long.slice(1400)}\n`).filter((r) => r === 'no-summary'), []);
});
test('wall-of-text fires on one huge paragraph; not on the same text split in paragraphs', () => {
  const big = `${'sentence here. '.repeat(120)}`;
  assert.ok(rules(`${T}## TL;DR\n\nx\n\n${big}\n`).includes('wall-of-text'));
  assert.deepEqual(rules(`${T}## TL;DR\n\nx\n\n${big.slice(0, 600)}\n\n${big.slice(600, 1200)}\n`), []);
});

test('wall-of-text is about paragraphs: a long list or a run of headings is not one', () => {
  const item = (i) => `- item ${i}: ${'detail words here '.repeat(8)}`;
  assert.deepEqual(rules(`${T}## TL;DR\n\nx\n\n${Array.from({ length: 30 }, (_, i) => item(i)).join('\n')}\n`), []);
});

test('mermaid-as-block fires on ":::mermaid" (not a block), not on a fenced mermaid diagram', () => {
  assert.deepEqual(rules(`${T}:::mermaid\nflowchart LR\n  A --> B\n:::\n`), ['mermaid-as-block']);
  assert.deepEqual(rules(`${T}\`\`\`mermaid\nflowchart LR\n  A --> B\n  B --> C\n  C --> D\n\`\`\`\n`), []);
});

test('wrong-block rules: gallery-single, stats-single, tabs-single, compare-before-after, mermaid-trivial/huge, callout-overuse', () => {
  assert.deepEqual(rules(`${T}:::gallery\n![a](media:aaa)\n:::\n`), ['gallery-single']);
  assert.deepEqual(rules(`${T}:::gallery\n![a](media:aaa)\n![b](media:bbb)\n:::\n`), []);
  assert.deepEqual(rules(`${T}:::stats\n$1M | revenue\n:::\n`), ['stats-single']);
  assert.deepEqual(rules(`${T}:::stats\n$1M | revenue\n3x | faster\n:::\n`), []);
  assert.deepEqual(rules(`${T}:::tabs\n### a\nx\n:::\n`), ['tabs-single']);
  assert.deepEqual(rules(`${T}:::tabs\n### a\nx\n### b\ny\n:::\n`), []);
  assert.deepEqual(rules(`${T}:::compare\n### Before\n![old](media:aaa)\n### After\n![new](media:bbb)\n:::\n`), ['compare-before-after']);
  assert.deepEqual(rules(`${T}:::compare\n### Before\n- slow\n### After\n- fast\n:::\n`), [], 'text-only compare is fine');
  assert.deepEqual(rules(`${T}\`\`\`mermaid\nflowchart LR\n  A --> B\n\`\`\`\n`), ['mermaid-trivial']);
  assert.deepEqual(rules(`${T}\`\`\`mermaid\nflowchart LR\n  A --> B\n  B --> C\n  C --> D\n\`\`\`\n`), []);
  const huge = Array.from({ length: 19 }, (_, i) => `  N${i} --> N${i + 1}`).join('\n');
  assert.deepEqual(rules(`${T}\`\`\`mermaid\nflowchart LR\n${huge}\n\`\`\`\n`), ['mermaid-huge']);
  assert.deepEqual(rules(`${T}\`\`\`mermaid\nsequenceDiagram\n  A->>B: hi\n\`\`\`\n`), [], 'only flowcharts are judged for size');
  assert.deepEqual(rules(`${T}> [!NOTE]\n> a\n\n> [!TIP]\n> b\n\n> [!WARNING]\n> c\n\n> [!CAUTION]\n> d\n`), ['callout-overuse']);
});

test('a well-built document gets no suggestions; output is sorted by line and capped', () => {
  const good = `---\nlang: en\n---\n# Plan\n\n## TL;DR\n\nShip Friday.\n\n:::stats\n$1M | revenue\n3x | faster\n:::\n\n:::question\nShip Friday or Monday?\n\n- [ ] Friday\n- [ ] Monday\n\nRecommended: Friday\n:::\n\n\`\`\`mermaid\nflowchart LR\n  A --> B\n  B --> C\n  C --> D\n\`\`\`\n\nThe reasoning is a few sentences of ordinary prose. It needs no block.\n`;
  assert.deepEqual(adviseBlocks(good), []);
  const lines = adviseBlocks(`${T}$ a\n$ b\n\nWarning: x\n\nWhich one should we pick?\n`).map((s) => s.line);
  assert.deepEqual(lines, [...lines].sort((a, b) => a - b));
  assert.deepEqual(adviseBlocks(''), []);
  assert.deepEqual(adviseBlocks(undefined), []);
});

// ---- CLI ----
let runLocalCli;
before(async () => {
  execFileSync(process.execPath, [join(ROOT, 'mcp/scripts/build-local-assets.mjs')], { stdio: 'ignore' });
  ({ runLocalCli } = await import('../mcp/bin/local-render.mjs'));
});
async function doctor(md, ...flags) {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-doctor-'));
  const f = join(dir, 'd.md');
  writeFileSync(f, md);
  const chunks = [];
  const orig = process.stdout.write.bind(process.stdout);
  const savedExit = process.exitCode;
  process.stdout.write = (s) => { chunks.push(String(s)); return true; };
  let code;
  try { code = await runLocalCli(['doctor', f, ...flags]); } finally { process.stdout.write = orig; process.exitCode = savedExit; }
  return { code, out: chunks.join('') };
}
test('doctor: prints suggestions with line, use and why, and exits 0 (advice only)', async () => {
  const r = await doctor(`${T}Which option should we pick?\n\nFirst, a.\nThen, b.\nFinally, c.\n`);
  assert.equal(r.code, 0);
  assert.match(r.out, /2 block suggestion\(s\)/);
  assert.match(r.out, /\[suggest\] line 3 decision-prose/);
  assert.match(r.out, /use: :::question/);
  assert.match(r.out, /why: /);
  assert.match(r.out, /\/choose\.md/);
});
test('doctor --json returns { ok, checks, suggestions }; --strict exits 1 on a suggestion, 0 on a clean doc', async () => {
  const j = await doctor(`${T}$ a\n$ b\n`, '--json');
  const parsed = JSON.parse(j.out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.suggestions[0].rule, 'shell-prose');
  assert.ok(parsed.checks.stats);
  assert.equal((await doctor(`${T}$ a\n$ b\n`, '--strict')).code, 1);
  const clean = await doctor(`${T}Just prose.\n\n![x](media:aaa)\n`, '--strict');
  assert.equal(clean.code, 0);
  assert.match(clean.out, /no block suggestions/);
});
test('doctor also reports the publish problems lint finds', async () => {
  const r = await doctor(`${T}:::tabs\n### a\nx\n`);
  assert.match(r.out, /1 publish problem/);
  assert.match(r.out, /unclosed-block/);
});
test('doctor with no file prints the usage', async () => {
  const orig = process.stderr.write.bind(process.stderr);
  let err = '';
  process.stderr.write = (s) => { err += s; return true; };
  let code;
  try { code = await runLocalCli(['doctor']); } finally { process.stderr.write = orig; }
  assert.equal(code, 1);
  assert.match(err, /usage: mdshare doctor/);
});
