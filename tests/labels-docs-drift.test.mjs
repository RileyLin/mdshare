// Docs drift (R1 of "corrections become rules", 2026-12-03): public/llms.txt is the one place
// agents learn the label catalog and the verdict ids; a code change to api/_lib/labels.js that
// isn't mirrored in prose would leave agents reading stale instructions. This pins every label's
// id/emoji/zh/en and every verdict's id/zh/en as a required substring of llms.txt, so adding,
// renaming or removing a label fails this test until the doc is updated to match.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LABELS, VERDICTS, LEGACY_LABEL_IDS } from '../api/_lib/labels.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const llms = readFileSync(join(ROOT, 'public', 'llms.txt'), 'utf8').replace(/\s+/g, ' ');
const guide = readFileSync(join(ROOT, 'public', 'guide.md'), 'utf8').replace(/\s+/g, ' ');

test('llms.txt names every label: id, emoji, zh and en text', () => {
  for (const l of LABELS) {
    assert.ok(llms.includes(l.id), `llms.txt is missing the label id "${l.id}"`);
    assert.ok(llms.includes(l.emoji), `llms.txt is missing the emoji for "${l.id}" (${l.emoji})`);
    assert.ok(llms.includes(l.zh), `llms.txt is missing the zh text for "${l.id}" (${l.zh})`);
    assert.ok(llms.includes(l.en.replace(/'/g, "'")), `llms.txt is missing the en text for "${l.id}" (${l.en})`);
  }
});

test('llms.txt names every verdict and the FEEDBACK_KINDS it stores under', () => {
  for (const v of VERDICTS) {
    assert.ok(llms.includes(v.id), `llms.txt is missing the verdict id "${v.id}"`);
    assert.ok(llms.includes(v.zh), `llms.txt is missing the verdict zh text "${v.zh}"`);
  }
  for (const kind of ['label', 'verdict', 'answer']) assert.ok(llms.includes(kind), `llms.txt must document the new "${kind}" feedback kind`);
  assert.deepEqual(LEGACY_LABEL_IDS, ['example', 'unclear', 'wrong', 'expand'], 'the legacy-kind list this test (and validateFeedback) assumes');
});

test('llms.txt documents label_tip, and that the server (never the client) fills it', () => {
  assert.match(llms, /label_tip/);
  assert.match(llms, /server|filled/i);
});

test('guide.md (the human-facing page) shows every label emoji', () => {
  for (const l of LABELS) assert.ok(guide.includes(l.emoji), `guide.md is missing the "${l.id}" emoji (${l.emoji})`);
  for (const v of VERDICTS) assert.ok(guide.includes(v.zh), `guide.md is missing the verdict "${v.zh}"`);
});

test('the generated client asset never carries label_tip text (server-only, never echoed to the client)', () => {
  const generated = readFileSync(join(ROOT, 'public', 'assets', 'labels.generated.js'), 'utf8');
  for (const l of LABELS) if (l.tip) assert.ok(!generated.includes(l.tip), `labels.generated.js must not ship the "${l.id}" tip text`);
});
