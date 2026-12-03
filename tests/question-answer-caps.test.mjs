// L3/M5 (adversarial review fixes, 2026-12-03): the server (api/_lib/activity.js) and the two
// client-side scripts that must agree with it (public/assets/question-cards.js's UI-side tick
// cap, public/assets/question-blocks.js's choice-label cap) each keep their OWN copy of the same
// number, because question-cards.js/question-blocks.js are plain non-module browser scripts with
// no build step to import a shared constant from. A docs-drift-style test, not a full invariant
// (scripts/check-invariants.mjs scans api/**/public/assets/** source shape, not cross-file
// numeric agreement) -- reads each file's source as text and asserts the literals match.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const activitySrc = readFileSync(new URL('../api/_lib/activity.js', import.meta.url), 'utf8');
const cardsSrc = readFileSync(new URL('../public/assets/question-cards.js', import.meta.url), 'utf8');
const blocksSrc = readFileSync(new URL('../public/assets/question-blocks.js', import.meta.url), 'utf8');

function literalNumber(src, varName) {
  const m = src.match(new RegExp(`\\bvar\\s+${varName}\\s*=\\s*(\\d+)|\\bconst\\s+${varName}\\s*=\\s*(\\d+)`));
  assert.ok(m, `${varName} not found as a plain numeric literal`);
  return Number(m[1] || m[2]);
}

test('MAX_ANSWER_CHOICES: the server (api/_lib/activity.js) and the client-side tick cap (question-cards.js) agree', () => {
  const server = literalNumber(activitySrc, 'MAX_ANSWER_CHOICES');
  const client = literalNumber(cardsSrc, 'MAX_ANSWER_CHOICES');
  assert.equal(client, server, `question-cards.js's MAX_ANSWER_CHOICES (${client}) must match api/_lib/activity.js's exported MAX_ANSWER_CHOICES (${server})`);
});

test('MAX_CHOICE_LABEL_CHARS: the server\'s clip() cap and the parser\'s own choice-label cap (question-blocks.js) agree', () => {
  const server = literalNumber(activitySrc, 'MAX_CHOICE_LABEL_CHARS');
  const client = literalNumber(blocksSrc, 'MAX_CHOICE_LABEL_CHARS');
  assert.equal(client, server, `question-blocks.js's MAX_CHOICE_LABEL_CHARS (${client}) must match api/_lib/activity.js's exported MAX_CHOICE_LABEL_CHARS (${server})`);
});

test('MAX_ANSWER_QUOTE_CHARS (server) does not exceed MAX_QUESTION_PROMPT_CHARS (client, question-blocks.js) -- the stored quote is never longer than a prompt could ever be', () => {
  const server = literalNumber(activitySrc, 'MAX_ANSWER_QUOTE_CHARS');
  const client = literalNumber(blocksSrc, 'MAX_QUESTION_PROMPT_CHARS');
  assert.equal(server, client, `api/_lib/activity.js's MAX_ANSWER_QUOTE_CHARS (${server}) should match question-blocks.js's MAX_QUESTION_PROMPT_CHARS (${client}) -- the quote IS the (capped) prompt`);
});
