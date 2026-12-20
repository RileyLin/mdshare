// P5 fix batch B (N1, B16, N2, N3, B19): the server- and file-level guards. The browser behaviour of
// N1/B16/N3 is proven in e2e/p5-fixes-b.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintMarkdown } from '../api/_lib/lint.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(read('public/assets/question-blocks.js'), sandbox);
const QB = sandbox.window.MDShareQuestionBlocks;
const IMG = '![x](https://example.com/x.png)\n\n';
const codes = (md) => lintMarkdown(md).warnings.map((w) => w.rule);

test('N2: a :::question with options and no prompt line is a warning (it renders as a plain list)', () => {
  const md = `# T\n\n${IMG}:::question\n- [ ] Ship Monday\n- [ ] Ship Friday\n:::\n`;
  const r = lintMarkdown(md);
  const w = r.warnings.find((x) => x.rule === 'question-no-prompt');
  assert.ok(w, JSON.stringify(r.warnings));
  assert.equal(w.severity, 'warn');
  assert.equal(r.ok, false);
  assert.match(w.message, /options but no prompt line/);
  assert.match(w.message, /plain list/);
  assert.equal(w.line, 5);
});

test('N2: the rule agrees with the renderer for every shape (a card renders exactly when the rule is quiet)', () => {
  const bodies = {
    'question': [
      'Which day?\n- [ ] Monday\n- [ ] Friday',
      '- [ ] Monday\n- [ ] Friday',
      '- Monday\n- Friday',
      'Which day?\n- Monday\n- Friday',
      '## Which day?\n- [ ] Monday\n    Pros: calm\n- [ ] Friday',
      '- [ ] Monday\n  indented note under the option\n- [ ] Friday',
      'Intent: decision\nRecommended: Monday\n- [ ] Monday\n- [ ] Friday',
      'Recommended: Monday\n- [ ] Monday\n- [ ] Friday',
      '',
      'Just a sentence',
    ],
    'question-multi': ['Which?\n- [ ] a\n- [ ] b', '- [x] a\n- [ ] b'],
    'question-text': ['What should change?', '- a bullet is a prompt here', 'Intent: decision', ''],
  };
  for (const [kind, list] of Object.entries(bodies)) {
    for (const body of list) {
      const renders = QB.parseQuestionBlock(kind, body) !== null;
      const warns = codes(`# T\n\n${IMG}:::${kind}\n${body}\n:::\n`).includes('question-no-prompt');
      assert.equal(warns, !renders, `${kind} ${JSON.stringify(body)}: renders=${renders} warns=${warns}`);
    }
  }
});

test('N2: an unclosed :::question and two blocks in a row are each checked', () => {
  assert.ok(codes(`# T\n\n${IMG}:::question\n- [ ] a\n- [ ] b\n`).includes('question-no-prompt'));
  const two = lintMarkdown(`# T\n\n${IMG}:::question\nA?\n- [ ] a\n:::\n\n:::question\n- [ ] b\n:::\n`).warnings.filter((w) => w.rule === 'question-no-prompt');
  assert.equal(two.length, 1);
  assert.equal(two[0].line, 10);
});

test('N1/N3: the CSS keeps the Library title visible on narrow screens, and the toast fits its text', () => {
  const css = read('public/assets/mdshare.css');
  assert.match(css, /@media \(max-width: 860px\) \{[^@]*\.lib-row \.side \{ grid-column: 3; grid-row: 2; flex-wrap: wrap;/);
  assert.match(css, /\.toast \{[^}]*width: max-content; max-width: calc\(100vw - 32px\)/);
  // visual fit D5: the top placement is now the FALLBACK (`.toast-top`), set by placeToast() only when an open question card keeps its controls where the toast would rest (above the dock); otherwise it rests above the dock
  assert.match(css, /@media \(max-width: 640px\) \{ body:has\(#mdock:not\(\[hidden\]\)\) \.toast\.toast-top \{ bottom: auto; top: calc\(64px/);
  const app = read('public/assets/app.js');
  assert.match(app, /\.md-question button, \.md-question input, \.md-question textarea, \.md-question \.mq-choice, \.mq-other-text, \.mq-note-btn/, 'the controls that send the toast to the top');
  assert.match(app, /if \(hit\) t\.classList\.add\('toast-top'\)/);
});

test('B16: the Continue pill treats the press-shell kicker as something it must not cover', () => {
  const js = read('public/assets/app.js');
  assert.match(js, /RESUME_AVOID = 'h1, \.ps-kicker, \.ps-esc, \.ps-col \.app-header'/);
  assert.match(js, /if \(covered\(\)\) \{ live\.remove\(\); return; \}/);
});

test('B19: /agents tells an OpenClaw user to pass a token file, never the token on the command line', () => {
  const agents = read('public/agents.md');
  const lines = agents.split('\n').filter((l) => /openclaw mcp add/.test(l));
  assert.ok(lines.length >= 1);
  for (const l of lines) {
    assert.doesNotMatch(l, /MDSHARE_AGENT_TOKEN=/, `a token value on an argument: ${l}`);
    assert.match(l, /--env MDSHARE_AGENT_TOKEN_FILE=\$HOME\/\.mdshare\/token/);
  }
  assert.match(agents, /never\*\* a chat message, a\s+committed file, or a bare CLI argument/);
  // the MCP server really reads that variable, and `openclaw mcp doctor` only flags env keys ending in token/secret/key
  assert.match(read('mcp/src/tools.ts'), /process\.env\.MDSHARE_AGENT_TOKEN_FILE/);
  assert.ok(!/(?:^|[_-])(api[_-]?key|authorization|bearer|password|secret|token)$/i.test('MDSHARE_AGENT_TOKEN_FILE'));
});

test('N2 mutation proof: without the close-time call the no-prompt card passes silently; with a prompt-always-found parser it passes too', async () => {
  const SRC = read('api/_lib/lint.js');
  const load = async (src) => {
    const dir = mkdtempSync(join(tmpdir(), 'mdshare-p5b-mut-'));
    const file = join(dir, 'lint.mjs');
    writeFileSync(file, src);
    try { return await import(`${file}?c=${Date.now()}-${Math.random()}`); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const md = `# T\n\n${IMG}:::question\n- [ ] a\n- [ ] b\n:::\n`;
  const CALL = '      if (directive && QUESTION_WORDS.includes(directive.name)) checkBlockShape(directive, add);\n';
  assert.equal(SRC.split(CALL).length - 1, 1, 'the close-time question check must exist exactly once to mutate');
  const noCall = await load(SRC.replace(CALL, ''));
  assert.ok(!noCall.lintMarkdown(md).warnings.some((w) => w.rule === 'question-no-prompt'));
  const RET = '    return true;\n  }\n  return false;\n}';
  assert.equal(SRC.split(RET).length - 1, 1, 'the parser mirror must exist exactly once to mutate');
  const always = await load(SRC.replace(RET, '    return true;\n  }\n  return true;\n}'));
  assert.ok(!always.lintMarkdown(md).warnings.some((w) => w.rule === 'question-no-prompt'));
  assert.ok(lintMarkdown(md).warnings.some((w) => w.rule === 'question-no-prompt'));
});

test('release check: a goto interrupted by the monkey\'s last navigation is retried once, any other goto error still fails', () => {
  const src = read('e2e/release-check.mjs');
  assert.match(src, /catch \(e\) \{\n {4}if \(!\/interrupted by another navigation\/\.test\(e\.message\)\) throw e;\n {4}await page\.waitForLoadState\('load'/);
  assert.equal((src.match(/interrupted by another navigation/g) || []).length, 2, 'one in the comment, one in the check');
});
