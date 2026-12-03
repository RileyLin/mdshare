// tests/question-blocks.test.mjs — public/assets/question-blocks.js: the ported Plannotator
// `:::question` grammar subset. Loaded via the same tiny-vm technique
// tests/render-merge-style.test.mjs uses for render.js (pure, no DOM touches needed for parsing).
//
// Key-parity expectations below were computed by running Plannotator's OWN hash8()/
// normalizeQuestionText()/questionKey() (copy-pasted verbatim from
// /home/node/scratch/plannotator/packages/core/question-block.ts, commit 05d1429, no edits) as a
// throwaway script with `node` (v24's built-in TS type-stripping runs a bare .ts file directly —
// no bun, no transpile step needed):
//   node /home/node/scratch/qkey-check.ts   // 5 English samples
//   node /home/node/scratch/qkey-check2.ts  // zh + whitespace/case/punctuation robustness
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(join(ROOT, 'public', 'assets', 'question-blocks.js'), 'utf8');

function load(src) {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.window.MDShareQuestionBlocks;
}
const Q = load(SRC);
// Values built inside the vm sandbox are cross-realm (their Array/Object differ from this
// file's), which makes assert.deepEqual report "same structure but not reference-equal" even
// when the data matches. A JSON round trip normalizes to this realm's plain Array/Object before
// any deepEqual/deepStrictEqual below.
const plain = (v) => JSON.parse(JSON.stringify(v));

// ============================================================================
// questionKey parity with Plannotator's own hash8/normalizeQuestionText, byte for byte.
// ============================================================================
test('questionKey matches Plannotator\u2019s own FNV-1a hash8 for 5+ sample prompts (computed by running their unmodified TS via node)', () => {
  const cases = [
    ['single', 'Where should losing conflict versions be kept?', 'q-534f084b'],
    ['multi', 'Which integrations should ship first?', 'q-d5764f95'],
    ['text', 'What should the free plan include?', 'q-8374bd0f'],
    ['single', 'A plan or B plan? Recommended A', 'q-ec78137a'],
    ['multi', "Pick any you'd like \u2014 Pagefind, Algolia, or a custom index?", 'q-b3b1da0a'],
    ['single', '\u5148\u8c08\u6210\u672c\u8fd8\u662f\u5148\u8c08\u6027\u80fd\uff1f', 'q-8e7e1c85'],
    ['single', '  Which  database   should we use?!  ', 'q-5ca0ee11'],
    ['multi', 'WHICH DATABASE SHOULD WE USE', 'q-2e9992a4'],
  ];
  for (const [kind, prompt, expected] of cases) {
    assert.equal(Q.questionKey(kind, prompt), expected, `questionKey(${kind}, ${JSON.stringify(prompt)})`);
  }
});

test('normalizeQuestionText strips emphasis/code marks, collapses whitespace, trims trailing punctuation, folds case', () => {
  assert.equal(Q.normalizeQuestionText('  **Foo**  `bar`!!  '), 'foo bar');
  assert.equal(Q.normalizeQuestionText('Ship it.'), 'ship it');
});

// ============================================================================
// Grammar: kinds, choices, settled, Recommended:, Pros:/Cons:.
// ============================================================================
test(':::question (pick one): prompt, choices, settled is false, key is stable', () => {
  const body = [
    'Where should we keep the losing edit?',
    '',
    'Context sentence about the tradeoff.',
    '',
    '- [ ] Nowhere \u2014 silent loss',
    '- [ ] Local only, purged after 30 days \u2014 cheap',
    '- [ ] Server-side per user \u2014 needs retention',
    '',
    'Recommended: Local only, purged after 30 days',
  ].join('\n');
  const q = Q.parseQuestionBlock('question', body);
  assert.ok(q);
  assert.equal(q.kind, 'single');
  assert.equal(q.prompt, 'Where should we keep the losing edit?');
  assert.ok(q.context.includes('Context sentence'));
  assert.equal(q.choices.length, 3);
  assert.ok(q.choices.every((c) => c.settled === false));
  assert.equal(q.choices[1].recommended, true);
  assert.equal(q.choices[0].recommended, false);
  assert.equal(q.key, Q.questionKey('single', q.prompt));
});

test(':::question-multi (pick any): several Recommended: names, multi-select', () => {
  const body = [
    'Which integrations should ship first?',
    '',
    '- [ ] Pagefind \u2014 static, no server',
    '- [ ] Algolia \u2014 hosted, paid',
    '- [ ] Custom index \u2014 most control',
    '',
    'Recommended: Pagefind and Algolia',
  ].join('\n');
  const q = Q.parseQuestionBlock('question-multi', body);
  assert.equal(q.kind, 'multi');
  assert.deepEqual(plain(q.choices.filter((c) => c.recommended).map((c) => c.label)), ['Pagefind', 'Algolia']);
});

test(':::question-text (free text): no choices, a kind=text key', () => {
  const q = Q.parseQuestionBlock('question-text', 'What should the free plan include?\n\nOpen-ended.');
  assert.equal(q.kind, 'text');
  assert.equal(q.choices.length, 0);
  assert.equal(q.key, Q.questionKey('text', 'What should the free plan include?'));
});

test('- [x] marks a choice settled (the agent\u2019s own echo of an earlier decision)', () => {
  const body = ['Ship Friday or Monday?', '', '- [x] Friday \u2014 already announced', '- [ ] Monday \u2014 safer'].join('\n');
  const q = Q.parseQuestionBlock('question', body);
  assert.equal(q.choices[0].settled, true);
  assert.equal(q.choices[1].settled, false);
  assert.equal(Q.questionStatus(q, null), 'settled');
});

test('plain-bullet choices (no task-list items) become the choices', () => {
  const body = ['Pick a name.', '', '- Nova', '- Atlas \u2014 sounds heavier'].join('\n');
  const q = Q.parseQuestionBlock('question', body);
  assert.equal(q.choices.length, 2);
  assert.equal(q.choices[1].description, 'sounds heavier');
});

test('Pros:/Cons:/Trade-off: lines under a choice become choice.pros/choice.cons', () => {
  const body = [
    'Which cache?',
    '',
    '- [ ] Redis',
    '  Pros: fast; battle-tested',
    '  Cons: another service to run',
    '- [ ] SQLite',
    '  Trade-off: simplest; weaker under write load',
  ].join('\n');
  const q = Q.parseQuestionBlock('question', body);
  assert.deepEqual(plain(q.choices[0].pros), ['fast', 'battle-tested']);
  assert.deepEqual(plain(q.choices[0].cons), ['another service to run']);
  assert.deepEqual(plain(q.choices[1].cons), ['simplest', 'weaker under write load']);
});

test('a recommended marker in a label, with no Recommended: line, marks that one choice and strips the marker', () => {
  const body = ['Pick one.', '', '- [ ] Fast path (Recommended)', '- [ ] Slow path'].join('\n');
  const q = Q.parseQuestionBlock('question', body);
  assert.equal(q.choices[0].label, 'Fast path');
  assert.equal(q.choices[0].recommended, true);
  assert.equal(q.recommendedMarker, true);
});

test('Recommended: text that names no choice becomes suggestedText, not a crash', () => {
  const body = ['Pick one.', '', '- [ ] A', '- [ ] B', '', 'Recommended: C (not a listed choice)'].join('\n');
  const q = Q.parseQuestionBlock('question', body);
  assert.ok(q.choices.every((c) => !c.recommended));
  assert.equal(q.suggestedText, 'C (not a listed choice)');
});

test('numbered-choices rule (cheap subset): no bullets/task-list at all + Recommended: names one numbered item', () => {
  const body = [
    'Which approach?',
    '',
    '1. **Jobs queue**: durable, slower',
    '2. **Direct call**: simple, fragile under load',
    '',
    'Recommended: Jobs queue',
  ].join('\n');
  const q = Q.parseQuestionBlock('question', body);
  assert.equal(q.choices.length, 2);
  assert.ok(q.choices[0].label.indexOf('Jobs queue') !== -1);
  assert.equal(q.choices[0].recommended, true);
});

test('numbered-choices rule does NOT fire when plain bullets are already present (bullets win, as before the rule existed)', () => {
  const body = [
    'Which approach?',
    '',
    '- Jobs queue',
    '- Direct call',
    '',
    '1. Step one',
    '2. Step two',
    '',
    'Recommended: Jobs queue',
  ].join('\n');
  const q = Q.parseQuestionBlock('question', body);
  assert.deepEqual(plain(q.choices.map((c) => c.label)), ['Jobs queue', 'Direct call']);
});

// ============================================================================
// Fail-closed fallback: never throw, never crash the page.
// ============================================================================
test('an unknown directive kind returns null (the caller falls back to a plain callout)', () => {
  assert.equal(Q.parseQuestionBlock('note', 'Where should we keep it?\n\n- [ ] A\n- [ ] B'), null);
});

test('a block with no prompt at all (every line is a choice) returns null', () => {
  assert.equal(Q.parseQuestionBlock('question', '- [ ] A\n- [ ] B'), null);
});

test('an empty body returns null, not a throw', () => {
  assert.equal(Q.parseQuestionBlock('question', ''), null);
  assert.equal(Q.parseQuestionBlock('question', null), null);
  assert.equal(Q.parseQuestionBlock('question', undefined), null);
});

test('malformed/weird input never throws', () => {
  const weird = ['\u2028\u2029 line separators', '- [z] not x or space', '  '.repeat(500), '#'.repeat(10) + ' heading-looking prompt?'];
  for (const body of weird) {
    assert.doesNotThrow(() => Q.parseQuestionBlock('question', body));
    assert.doesNotThrow(() => Q.parseQuestionBlock('question-multi', body));
    assert.doesNotThrow(() => Q.parseQuestionBlock('question-text', body));
  }
});

// ============================================================================
// XSS safety: the parser itself does no HTML rendering (render.js is responsible for escaping
// everything it embeds — tests/question-cards-render.test.mjs covers that layer), but the parser
// must still pass raw script-like text through UNCHANGED (never interpret it), so the renderer's
// escaping has the real text to escape, not something already mangled.
// ============================================================================
test('a prompt/choice containing HTML-looking text passes through as plain text, untouched', () => {
  const body = ['Ship <script>alert(1)</script> now?', '', '- [ ] <img src=x onerror=alert(1)> Yes', '- [ ] No'].join('\n');
  const q = Q.parseQuestionBlock('question', body);
  assert.equal(q.prompt, 'Ship <script>alert(1)</script> now?');
  assert.equal(q.choices[0].label, '<img src=x onerror=alert(1)> Yes');
});

// ============================================================================
// QuestionAnswer: fail-closed validator.
// ============================================================================
test('parseQuestionAnswer accepts a well-formed answer and rejects everything malformed', () => {
  const good = { v: 1, key: 'q-534f084b', kind: 'single', prompt: 'x', selected: ['Local only'] };
  assert.deepEqual(plain(Q.parseQuestionAnswer(good)), good);
  assert.equal(Q.parseQuestionAnswer(null), null);
  assert.equal(Q.parseQuestionAnswer({ ...good, v: 2 }), null);
  assert.equal(Q.parseQuestionAnswer({ ...good, key: 'not-a-key' }), null);
  assert.equal(Q.parseQuestionAnswer({ ...good, kind: 'nope' }), null);
  assert.equal(Q.parseQuestionAnswer({ ...good, selected: [1, 2] }), null);
  assert.equal(Q.parseQuestionAnswer({ ...good, other: 5 }), null);
  assert.equal(Q.parseQuestionAnswer([good]), null);
});

test('isQuestionAnswered / questionStatus read an answer the same way Plannotator does', () => {
  const q = { choices: [{ settled: true }] };
  assert.equal(Q.questionStatus(q, null), 'settled');
  assert.equal(Q.questionStatus(q, { selected: [], skipped: true }), 'skipped');
  assert.equal(Q.questionStatus(q, { selected: ['A'] }), 'answered');
  assert.equal(Q.isQuestionAnswered({ selected: [], other: '  ' }), false);
  assert.equal(Q.isQuestionAnswered({ selected: [], other: 'x' }), true);
});
