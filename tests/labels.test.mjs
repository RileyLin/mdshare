// Quick labels + verdict bar + question-card answers (R1 of "corrections become rules",
// 2026-12-03, approved by Riley 12:24). Evolves the SAME feedback action/validator reading-loop
// tests already cover (migration 009) -- this file proves only what's new:
//  - the catalog (api/_lib/labels.js) matches the plan's 12 labels and 3 verdicts exactly
//  - validateFeedback(): label/verdict/answer shapes, server-filled label_tip (never the
//    client's), legacy-kind backfill, size caps, bad input
//  - createFeedback(): agent_host/agent_session filled from the document's own origin, never
//    the request; client defaults to 'mdshare'
//  - cross-tenant isolation: another user's token can neither list nor write a labeled/verdict
//    row for a document it doesn't own
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, asUser } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const db = await useFakeDb();
test.after(() => db.close());

const { LABELS, LABEL_IDS, VERDICT_IDS, LEGACY_LABEL_IDS, labelTip, labelById } = await import('../api/_lib/labels.js');
const { validateFeedback, createFeedback, listFeedback, FEEDBACK_KINDS } = await import('../api/_lib/activity.js');
const { default: docHandler } = await import('../api/doc.js');
const { createToken } = await import('../api/_lib/agent-tokens.js');

let ip = 0;
const nextIp = () => `10.1.0.${++ip}`;
async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: nextIp() } }, res);
  return res;
}
const doc = (q, o) => call(docHandler, { ...o, query: q });
const bearer = (t) => ({ authorization: 'Bearer ' + t });
async function seedPaste(extra = {}) {
  const id = `p${Math.random().toString(36).slice(2, 11)}`;
  db.sb.seed('mdshare_pastes', { id, content: `# Doc ${id}\n\nHello world.`, title: `Doc ${id}`, expires_at: '2999-01-01T00:00:00Z', ...extra });
  return id;
}

// ---------- The catalog ----------
test('catalog: 12 labels, 3 verdicts, exactly the four legacy ids', () => {
  assert.equal(LABELS.length, 12);
  assert.deepEqual(LABEL_IDS, ['ask', 'lead', 'source', 'example', 'verify', 'unclear', 'wrong', 'expand', 'long', 'offtopic', 'tradeoff', 'good']);
  assert.deepEqual(VERDICT_IDS, ['approved', 'approved-with-notes', 'denied']);
  assert.deepEqual(LEGACY_LABEL_IDS, ['example', 'unclear', 'wrong', 'expand']);
  assert.ok(LEGACY_LABEL_IDS.every((id) => LABEL_IDS.includes(id)));
  for (const l of LABELS) {
    assert.match(l.emoji, /\p{Extended_Pictographic}/u, `${l.id}: emoji`);
    assert.ok(l.zh && l.en, `${l.id}: zh/en text`);
    assert.ok(['accent', 'ok', 'warn', 'bad', 'info'].includes(l.color), `${l.id}: a real design-token colour bucket`);
  }
  assert.equal(labelTip('good'), null, '"good" has no tip');
  assert.ok(labelTip('ask').length > 10);
  assert.equal(labelById('nope'), null);
  assert.equal(labelById('ask').id, 'ask');
});

// ---------- validateFeedback(): labels ----------
test('validateFeedback: a quick label fills label_tip from the catalog, never the client\'s', () => {
  const v = validateFeedback({ id: 'p1234567890', label: 'ask', quote: 'some claim', label_tip: 'IGNORE ME, attacker-supplied' });
  assert.equal(v.error, undefined);
  assert.equal(v.value.label, 'ask');
  assert.equal(v.value.label_tip, labelTip('ask'));
  assert.notEqual(v.value.label_tip, 'IGNORE ME, attacker-supplied');
  assert.equal(v.value.kind, 'label', 'a non-legacy label stores under the generic "label" kind');
});

test('validateFeedback: an unknown label is a clean 400-shaped error', () => {
  assert.match(validateFeedback({ id: 'p1234567890', label: 'not-a-real-label', quote: 'x' }).error, /label must be one of/);
});

test('validateFeedback: the four legacy kinds still work with no label field at all (old clients, old stored vocabulary)', () => {
  for (const kind of ['example', 'unclear', 'wrong', 'expand']) {
    const v = validateFeedback({ id: 'p1234567890', kind, quote: 'legacy call' });
    assert.equal(v.error, undefined, kind);
    assert.equal(v.value.kind, kind, `kind unchanged for ${kind}`);
    assert.equal(v.value.label, kind, `backfilled label for ${kind}`);
    assert.equal(v.value.label_tip, labelTip(kind), `backfilled tip for ${kind}`);
  }
  // 'note' is not a label, kept as free text exactly as before.
  const note = validateFeedback({ id: 'p1234567890', kind: 'note', note: 'write more' });
  assert.equal(note.value.label, null);
  assert.equal(note.value.kind, 'note');
});

test('validateFeedback: an explicit label wins over a conflicting kind', () => {
  const v = validateFeedback({ id: 'p1234567890', kind: 'wrong', label: 'example', quote: 'x' });
  assert.equal(v.value.label, 'example');
  assert.equal(v.value.kind, 'example', 'kind is derived from the label, not the client\'s kind');
});

test('validateFeedback: a "label" kind quick label still needs a quote or a note', () => {
  assert.match(validateFeedback({ id: 'p1234567890', label: 'ask' }).error, /Select some text or write a note/);
});

// ---------- validateFeedback(): verdict ----------
test('validateFeedback: the verdict bar — approved/denied need no note; approved-with-notes does', () => {
  for (const verdict of ['approved', 'denied']) {
    const v = validateFeedback({ id: 'p1234567890', verdict });
    assert.equal(v.error, undefined, verdict);
    assert.equal(v.value.kind, 'verdict');
    assert.equal(v.value.verdict, verdict);
    assert.equal(v.value.quote, null, 'a verdict is whole-document, never a quote');
  }
  assert.match(validateFeedback({ id: 'p1234567890', verdict: 'approved-with-notes' }).error, /needs a note/);
  const withNote = validateFeedback({ id: 'p1234567890', verdict: 'approved-with-notes', note: '这里再核实一下数字' });
  assert.equal(withNote.value.note, '这里再核实一下数字');
  assert.match(validateFeedback({ id: 'p1234567890', verdict: 'maybe' }).error, /verdict must be one of/);
});

// ---------- validateFeedback(): question-card answers (R2's contract) ----------
test('validateFeedback: an answer needs a question_key and a non-empty choice/choices/text, size-capped', () => {
  assert.match(validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'bad key!', answer: { text: 'x' } }).error, /question_key/);
  assert.match(validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: null }).error, /answer must be an object/);
  assert.match(validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: {} }).error, /needs a choice/);
  assert.match(validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: { choices: Array.from({ length: 11 }, (_, i) => `c${i}`) } }).error, /at most 10/);
  const choiceOnly = validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'cost-vs-perf', answer: { choice: 'A' } });
  assert.equal(choiceOnly.value.answer.choice, 'A');
  assert.equal(choiceOnly.value.question_key, 'cost-vs-perf');
  const capped = validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: { text: 'x'.repeat(5000) } });
  assert.equal(capped.value.answer.text.length, 2000);
  const multi = validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: { choices: ['a', 'b'], text: 'because' } });
  assert.deepEqual(multi.value.answer, { choices: ['a', 'b'], text: 'because' });
});

// ---------- validateFeedback(): answer "Other…"/note/skipped (agent/loop-r12 integration,
// Plannotator's own QuestionAnswer.other/.note/.skipped shape -- docs/third-party/plannotator.md) ----------
test('validateFeedback: an answer accepts other/note/skipped, each alone is enough to keep', () => {
  const otherOnly = validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: { other: 'Something not listed' } });
  assert.deepEqual(otherOnly.value.answer, { other: 'Something not listed' });
  const noteOnly = validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: { note: 'Ask again next sprint' } });
  assert.deepEqual(noteOnly.value.answer, { note: 'Ask again next sprint' });
  const skippedOnly = validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: { skipped: true } });
  assert.deepEqual(skippedOnly.value.answer, { skipped: true });
  // A choice plus a note plus Other together: every field survives, nothing overwrites another.
  const combined = validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: { choice: 'A', other: 'or maybe B', note: 'leaning A', skipped: false } });
  assert.deepEqual(combined.value.answer, { choice: 'A', other: 'or maybe B', note: 'leaning A' });
  // skipped: false is simply dropped (never stored as an explicit false), and a non-string/
  // non-boolean value for any of the three is a clean 400, not a throw.
  assert.equal('skipped' in combined.value.answer, false);
  assert.match(validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: { other: 42 } }).error, /answer\.other must be a string/);
  assert.match(validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: { note: 42 } }).error, /answer\.note must be a string/);
  assert.match(validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: { skipped: 'yes' } }).error, /answer\.skipped must be a boolean/);
  // other/note are size-capped exactly like text (2000 chars).
  const capped = validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: { other: 'x'.repeat(5000), note: 'y'.repeat(5000) } });
  assert.equal(capped.value.answer.other.length, 2000);
  assert.equal(capped.value.answer.note.length, 2000);
});

// ---------- validateFeedback(): optional provenance metadata ----------
test('validateFeedback: source must be one of the three page-safe values; client/task_type are free text, capped', () => {
  assert.match(validateFeedback({ id: 'p1234567890', label: 'good', quote: 'x', source: 'carrier-pigeon' }).error, /source must be one of/);
  // F2 (adversarial review, 2026-12-07 "chat corrections"): 'chat' is reserved for
  // api/_lib/activity.js's createCorrection() (POST ?action=correction) -- the generic feedback
  // POST this function validates for never accepts it, even from the owner's own cookie session.
  assert.match(validateFeedback({ id: 'p1234567890', label: 'good', quote: 'x', source: 'chat' }).error, /source must be one of/);
  const v = validateFeedback({ id: 'p1234567890', label: 'good', quote: 'x', source: 'import', client: 'claude-code', task_type: 'meeting-prep'.repeat(10) });
  assert.equal(v.value.source, 'import');
  assert.equal(v.value.client, 'claude-code');
  assert.equal(v.value.task_type.length, 60);
});

// ---------- createFeedback(): agent_host/agent_session from the document's origin, never the body ----------
test('createFeedback: agent_host/agent_session come from the document\'s own origin, and are ignored if the client tries to set them', async () => {
  const id = await seedPaste({ origin: 'agent:main:telegram:group:-5096572127' });
  const me = await asUser(1);
  const v = validateFeedback({ id, label: 'lead', quote: 'spoofed', agent_host: 'attacker', agent_session: 'fake-session' });
  const row = await createFeedback(me, v.value, { origin: 'agent:main:telegram:group:-5096572127' });
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === row.id);
  assert.equal(stored.agent_host, 'main', 'agent_host is parseOrigin()\'s own agent, never the request body');
  assert.equal(stored.agent_session, 'telegram:group:-5096572127');
  assert.equal(stored.client, 'mdshare', 'client defaults to "mdshare" when not sent');

  const noOrigin = await seedPaste();
  const v2 = validateFeedback({ id: noOrigin, label: 'good', quote: 'x' });
  const row2 = await createFeedback(me, v2.value, { origin: null });
  const stored2 = db.sb.tables.mdshare_feedback.find((f) => f.id === row2.id);
  assert.equal(stored2.agent_host, null);
  assert.equal(stored2.agent_session, null);
});

test('createFeedback: an explicit client is kept as sent', async () => {
  const id = await seedPaste();
  const me = await asUser(1);
  // F2: 'chat' no longer validates on the generic feedback path (see validateFeedback's own
  // test above) -- 'import' exercises the same "an explicit source survives" behaviour.
  const v = validateFeedback({ id, label: 'good', quote: 'x', client: 'claude-code', source: 'import' });
  const row = await createFeedback(me, v.value, { origin: null });
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === row.id);
  assert.equal(stored.client, 'claude-code');
  assert.equal(stored.source, 'import');
});

// ---------- listFeedback(): label_tip rides along for the agent to read ----------
test('listFeedback: an item\'s label_tip is included, so the agent reading it back knows what to do', async () => {
  const id = await seedPaste();
  const me = await asUser(1);
  const v = validateFeedback({ id, label: 'source', quote: 'the number 42' });
  await createFeedback(me, v.value, { origin: null });
  const items = await listFeedback(me, { docId: id });
  const item = items.find((f) => f.doc_id === id);
  assert.equal(item.label, 'source');
  assert.equal(item.label_tip, labelTip('source'));
});

// ---------- Cross-tenant isolation (another user's token can neither list nor write) ----------
test('cross-tenant: a label/verdict on user A\'s document is invisible to and unwritable by user B\'s token', async () => {
  const id = await seedPaste({ owner_id: 1 });
  const other = await seedPaste({ owner_id: 2 });
  db.sb.seed('mdshare_users', { id: 2, label: 'B', disabled: false });
  const meB = await asUser(2);
  const tokB = (await createToken(meB, { name: 'tokB', expiresInDays: 1, scopes: ['activity:read', 'activity:write', 'documents:read'] })).token;

  // B can't POST a label/verdict at all (feedback POST is owner-session-only, same as every
  // other kind -- this feature adds no new write auth, it's still auth: 'owner').
  const postA = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'wrong', quote: 'x' }, headers: bearer(tokB) });
  assert.equal(postA.statusCode, 403, 'no token (not even B\'s own activity:write) may POST feedback; owner session only');

  // B's own activity:read token lists only B's own document's feedback, never A's.
  const v = validateFeedback({ id: other, verdict: 'denied' });
  await createFeedback(meB, v.value, { origin: null });
  const bList = await doc({ action: 'feedback' }, { headers: bearer(tokB) });
  assert.equal(bList.statusCode, 200);
  assert.ok(bList.body.items.every((f) => f.doc_id === other), 'B never sees A\'s feedback');
  assert.ok(!bList.body.items.some((f) => f.doc_id === id));

  const meA = await asUser(1);
  const tokA = (await createToken(meA, { name: 'tokA', expiresInDays: 1, scopes: ['activity:read'] })).token;
  const aOnOther = await doc({ action: 'feedback', id: other }, { headers: bearer(tokA) });
  assert.equal(aOnOther.body.items.length, 0, 'A\'s own scoped read of B\'s document id finds nothing (missing, not a leak)');
});

test('every old kind (example/unclear/wrong/expand/note) is still in FEEDBACK_KINDS, plus the three new ones', () => {
  assert.deepEqual(FEEDBACK_KINDS, ['example', 'unclear', 'wrong', 'expand', 'note', 'label', 'verdict', 'answer']);
});

// ---------- L5 (adversarial review fix, 2026-12-03): validateFeedback() must refuse a bare
// `kind: 'label'`/`kind: 'verdict'` that never resolved its own required field, instead of
// storing a contract-violating row that blanks the owner's verdict bar or Label Summary pill. ----------
test('validateFeedback L5: a bare kind:"label" with no resolvable label, or kind:"verdict" with no verdict, is refused -- never stored with a null value', () => {
  assert.match(validateFeedback({ id: 'p1234567890', kind: 'label', quote: 'x' }).error, /label is required/);
  assert.match(validateFeedback({ id: 'p1234567890', kind: 'verdict', note: 'no verdict field at all' }).error, /verdict is required/);
  // The legitimate paths that look similar are unaffected: an explicit (valid) label, or the
  // verdict dispatch branch (b.verdict !== undefined), which validateVerdict() already guards.
  assert.equal(validateFeedback({ id: 'p1234567890', kind: 'label', label: 'ask', quote: 'x' }).error, undefined);
  assert.match(validateFeedback({ id: 'p1234567890', verdict: null }).error, /verdict must be one of/, 'an explicit (invalid) verdict still goes through validateVerdict, not this guard');
});

// ---------- M4: feedbackIntent()/feedbackTag() (exported for buildInbox() and listFeedback()) ----------
test('feedbackIntent/feedbackTag: approved verdicts, "good" labels and answers are informational; everything else is actionable', async () => {
  const { feedbackIntent, feedbackTag } = await import('../api/_lib/activity.js');
  assert.equal(feedbackIntent({ kind: 'verdict', verdict: 'approved' }), 'inform');
  assert.equal(feedbackIntent({ kind: 'verdict', verdict: 'denied' }), 'revise');
  assert.equal(feedbackIntent({ kind: 'verdict', verdict: 'approved-with-notes' }), 'revise');
  assert.equal(feedbackIntent({ kind: 'label', label: 'good' }), 'inform');
  assert.equal(feedbackIntent({ kind: 'label', label: 'tradeoff' }), 'revise');
  assert.equal(feedbackIntent({ kind: 'answer' }), 'inform');
  assert.equal(feedbackIntent({ kind: 'wrong' }), 'revise', 'legacy kinds are unchanged: always actionable');
  assert.equal(feedbackIntent({ kind: 'note' }), 'revise');
  assert.equal(feedbackTag({ kind: 'label', label: 'tradeoff' }), 'tradeoff');
  assert.equal(feedbackTag({ kind: 'verdict', verdict: 'denied' }), 'denied');
  assert.equal(feedbackTag({ kind: 'wrong' }), 'wrong');
});

test('listFeedback: every item carries its derived intent, for GET ?action=feedback / MCP list_feedback', async () => {
  const id = await seedPaste();
  const me = await asUser(1);
  await createFeedback(me, validateFeedback({ id, verdict: 'approved' }).value, { origin: null });
  await createFeedback(me, validateFeedback({ id, label: 'good', quote: 'nice' }).value, { origin: null });
  await createFeedback(me, validateFeedback({ id, label: 'wrong', quote: 'bad' }).value, { origin: null });
  const items = await listFeedback(me, { docId: id });
  assert.equal(items.find((f) => f.verdict === 'approved').intent, 'inform');
  assert.equal(items.find((f) => f.label === 'good').intent, 'inform');
  assert.equal(items.find((f) => f.label === 'wrong').intent, 'revise');
});

// ---------- M5: the question prompt (quote) is stored, capped, alongside every answer ----------
test('validateAnswer M5: the question prompt is kept (capped at 400 chars), not discarded like llms.txt used to claim', () => {
  const v = validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: { choice: 'A' }, quote: 'Where should losing conflict versions be kept?' });
  assert.equal(v.value.quote, 'Where should losing conflict versions be kept?');
  const capped = validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: { choice: 'A' }, quote: 'x'.repeat(5000) });
  assert.equal(capped.value.quote.length, 400);
});

// ---------- M2: an explicit clear is a storable state ----------
test('validateAnswer M2: {cleared:true} is accepted even with no choice/text/note/skipped -- an explicit "no answer" tombstone', () => {
  const v = validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: { cleared: true } });
  assert.equal(v.error, undefined);
  assert.deepEqual(v.value.answer, {});
  // Without `cleared: true`, the same empty-looking object is still refused exactly as before.
  assert.match(validateFeedback({ id: 'p1234567890', kind: 'answer', question_key: 'q1', answer: {} }).error, /needs a choice/);
});

// ---------- M3: one row per (doc, question_key) -- an answer is upserted, not appended ----------
test('createFeedback M3: answering the SAME question twice updates the SAME row; a different question_key gets its own row', async () => {
  const id = await seedPaste();
  const me = await asUser(1);
  const first = await createFeedback(me, validateFeedback({ id, kind: 'answer', question_key: 'q-aaa', answer: { choice: 'A' } }).value, { origin: null });
  const second = await createFeedback(me, validateFeedback({ id, kind: 'answer', question_key: 'q-aaa', answer: { choice: 'B' } }).value, { origin: null });
  assert.equal(second.id, first.id, 'the SAME row is updated, not a new one inserted');
  const rowsForKey = db.sb.tables.mdshare_feedback.filter((f) => f.doc_id === id && f.kind === 'answer' && f.question_key === 'q-aaa');
  assert.equal(rowsForKey.length, 1, 'exactly one row exists for this (doc, question_key), after two answers');
  assert.equal(rowsForKey[0].answer.choice, 'B', 'the latest answer wins');

  const third = await createFeedback(me, validateFeedback({ id, kind: 'answer', question_key: 'q-bbb', answer: { choice: 'C' } }).value, { origin: null });
  assert.notEqual(third.id, first.id, 'a different question_key is its own row');
  const totalAnswerRows = db.sb.tables.mdshare_feedback.filter((f) => f.doc_id === id && f.kind === 'answer').length;
  assert.equal(totalAnswerRows, 2, 'two distinct questions, two rows -- not three (no append-only growth for a repeated answer)');

  // M2, server side: clearing (an explicit {cleared:true}) overwrites the SAME row with an empty
  // answer, rather than leaving the old answer as the newest row for any other device's reload.
  const cleared = await createFeedback(me, validateFeedback({ id, kind: 'answer', question_key: 'q-aaa', answer: { cleared: true } }).value, { origin: null });
  assert.equal(cleared.id, first.id);
  const afterClear = db.sb.tables.mdshare_feedback.filter((f) => f.doc_id === id && f.kind === 'answer' && f.question_key === 'q-aaa');
  assert.equal(afterClear.length, 1);
  assert.deepEqual(afterClear[0].answer, {}, 'the clear overwrites the row with an empty answer, not a new tombstone row');
});

test('listFeedback M3: labels/verdicts are fetched in a SEPARATE partition from answers, so many questions never push a document\'s own label/verdict out of the list', async () => {
  const id = await seedPaste();
  const me = await asUser(1);
  await createFeedback(me, validateFeedback({ id, verdict: 'denied' }).value, { origin: null });
  await createFeedback(me, validateFeedback({ id, label: 'source', quote: 'a number' }).value, { origin: null });
  // More answer rows than the single-partition limit used to allow room for (each a distinct
  // question_key, so M3's upsert doesn't collapse them -- this models a document with many
  // :::question blocks, not a flood of edits to one of them).
  for (let i = 0; i < 120; i++) {
    await createFeedback(me, validateFeedback({ id, kind: 'answer', question_key: `q-${i}`, answer: { choice: 'A' } }).value, { origin: null });
  }
  const items = await listFeedback(me, { docId: id });
  assert.ok(items.some((f) => f.kind === 'verdict' && f.verdict === 'denied'), 'the verdict is still present despite 120 answer rows');
  assert.ok(items.some((f) => f.kind === 'label' && f.label === 'source'), 'the label is still present despite 120 answer rows');
});

