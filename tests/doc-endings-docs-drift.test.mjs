// tests/doc-endings-docs-drift.test.mjs — F6 (adversarial review, 2026-12-06):
// `public/guide.md` was not updated when "dynamic document endings" shipped, and its own line
// "At the end of the document, a verdict bar lets you say 可以 / 可以但… / 不行 for the whole
// thing" became false for every document that isn't `ask: decide` -- CLAUDE.md's own rule
// ("Authoring syntax for agents lives in public/llms.txt (models) and public/guide.md (humans);
// change both with the renderer") was broken. This pins that guide.md documents `ask:`, the
// `:::verdict` marker and `Intent:`, and that the old unconditional verdict-bar claim is now
// qualified, the same docs-drift-style check tests/labels-docs-drift.test.mjs already uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const guide = readFileSync(join(ROOT, 'public', 'guide.md'), 'utf8');
const llms = readFileSync(join(ROOT, 'public', 'llms.txt'), 'utf8');

test('guide.md documents the ask: frontmatter key and its four built-in endings', () => {
  assert.match(guide, /ask:\s*decide/);
  assert.match(guide, /ask:\s*review/);
  assert.match(guide, /ask:\s*learn/);
  assert.match(guide, /ask:\s*fyi/);
  assert.match(guide, /Document endings/);
});

test('guide.md documents the bare :::verdict marker', () => {
  assert.match(guide, /:::verdict/);
});

test('guide.md documents the optional Intent: line on a question block', () => {
  assert.match(guide, /Intent:/);
});

test('guide.md no longer unconditionally claims every document ends with the verdict bar (F6: line 455\u2019s own bug)', () => {
  const claim = /At the end of the document, a verdict bar lets you say/;
  assert.match(guide, claim, 'the sentence itself should still exist (fixed, not removed)');
  const m = claim.exec(guide);
  const after = guide.slice(m.index, m.index + 400);
  assert.match(after, /ask: decide|only on a document that actually asked for a decision/, `the claim must be qualified by ask: decide / the :::verdict marker, not stated as universal (got: ${JSON.stringify(after)})`);
});

test('llms.txt documents card_intent (not verdict) as the field an answer\u2019s declared Intent lands on', () => {
  assert.match(llms, /card_intent/);
});
