// Draft/submit flow (R3 "corrections become rules", 2026-12-03). Riley's real feedback after
// answering 14 question cards one by one: "我没有 submit button … 怎么感觉没有 plannotator 酷" (no
// submit button; feels less cool than Plannotator). This file proves the server half of the fix:
//  - `draft: true` is opt-in only -- a caller that never sends it keeps today's exact behavior
//    (status 'open' immediately); the interactive page UI always sends it.
//  - a draft is invisible to any non-cookie caller (an agent token), with or without an explicit
//    `status=draft` -- "agents only ever see submitted feedback."
//  - POST {submit:true, doc} flips every draft of THIS owner's, for THIS doc, to 'open' in one
//    request -- never another document's drafts, never another owner's.
//  - delete/edit only ever touch a still-draft row.
//  - L1 (review fix, 2026-12-03): a submit landing between a write's own SELECT and PATCH never
//    silently loses one side -- repeated with the owner's own calls, via a `global.fetch` hook
//    that lands the SAME-doc submit exactly once, between the targeted SELECT and its PATCH.
//  - the pre-026 fallback: a draft write still 200s and saves straight to 'open' against a
//    strict fake Supabase that enforces the OLD status CHECK (open|resolved|dismissed) -- proven
//    with a mutation that the fallback is load-bearing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { useFakeDb, responseRecorder, asUser } from './_fakedb.mjs';
import { startFakeSupabase } from '../e2e/fake-supabase.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const db = await useFakeDb();
test.after(() => db.close());

const { default: docHandler } = await import('../api/doc.js');
const { createToken } = await import('../api/_lib/agent-tokens.js');
const { signUserSession } = await import('../api/_lib/session.js');

let ip = 0;
const nextIp = () => `10.2.0.${++ip}`;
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
const OWNER_COOKIE = `mdshare_auth=${encodeURIComponent(signUserSession(1, Math.floor(Date.now() / 1000) + 3600))}`;

test('draft:true saves status "draft"; a plain POST with no draft flag still saves "open" (zero change for existing callers)', async () => {
  const id = await seedPaste();
  const r1 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'claim one', draft: true }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r1.statusCode, 200, JSON.stringify(r1.body));
  assert.equal(r1.body.feedback.status, 'draft');
  const r2 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'claim two' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r2.statusCode, 200, JSON.stringify(r2.body));
  assert.equal(r2.body.feedback.status, 'open', 'no draft flag at all -- unchanged, immediate open');
});

test('L4 (adversarial review fix, 2026-12-03): `draft` must be checked by strict identity (=== true), not truthiness -- a string like "no" never drafts', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'x', draft: 'no' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(r.body.feedback.status, 'open', 'L4: `draft: "no"` is a truthy non-empty string -- `!!b.draft` would wrongly draft it; only `=== true` must');
  const r2 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'y', draft: 1 }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r2.body.feedback.status, 'open', 'L4: `draft: 1` is truthy too -- still never drafts');
});

test('mutation proof (L4, draft-truthy): with `!!b.draft` instead of `=== true`, `draft: "no"` wrongly drafts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-l4-truthy-mut-'));
  cpSync(join(process.cwd(), 'api'), join(dir, 'api'), { recursive: true });
  try {
    const file = join(dir, 'api/_lib/activity.js');
    const src = readFileSync(file, 'utf8');
    const needle = 'draft: b.draft === true';
    assert.ok(src.includes(needle), "validateFeedback's own strict draft check must exist, verbatim, to mutate");
    const mutated = src.replace(needle, 'draft: !!b.draft /* MUTATED: L4 draft-truthy */');
    assert.notEqual(mutated, src);
    writeFileSync(file, mutated);

    const id = await seedPaste();
    const { default: mutHandler } = await import(`${join(dir, 'api/doc.js')}?c=${Date.now()}-${Math.random()}`);
    const r = await call(mutHandler, { query: { action: 'feedback' }, method: 'POST', body: { id, label: 'ask', quote: 'x', draft: 'no' }, headers: { cookie: OWNER_COOKIE } });
    assert.equal(r.statusCode, 200, JSON.stringify(r.body));
    assert.equal(r.body.feedback.status, 'draft', 'mutation proof: WITHOUT the strict ===true check, the truthy string "no" wrongly drafts');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a draft answer (:::question) is also draft until submit, and a non-draft legacy kind is unaffected', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'q1', answer: { choice: 'A' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.feedback.status, 'draft');
  const rv = await doc({ action: 'feedback' }, { method: 'POST', body: { id, verdict: 'approved', draft: true }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(rv.statusCode, 200);
  assert.equal(rv.body.feedback.status, 'draft');
});

test('GET for the owner (cookie) sees drafts by default; an agent token (activity:read) never sees them, even asking for status=draft explicitly', async () => {
  const id = await seedPaste();
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'x', draft: true }, headers: { cookie: OWNER_COOKIE } });
  const owner = await doc({ action: 'feedback', id }, { headers: { cookie: OWNER_COOKIE } });
  assert.equal(owner.body.items.length, 1, 'the owner sees their own draft');

  const me = await asUser(1);
  const tok = (await createToken(me, { name: 'r3-draft', expiresInDays: 1, scopes: ['activity:read'] })).token;
  const asAgentDefault = await doc({ action: 'feedback', id }, { headers: bearer(tok) });
  assert.equal(asAgentDefault.statusCode, 200);
  assert.equal(asAgentDefault.body.items.length, 0, 'an agent token never sees a draft, even with no status filter at all');

  const asAgentDraft = await doc({ action: 'feedback', id, status: 'draft' }, { headers: bearer(tok) });
  assert.equal(asAgentDraft.statusCode, 403, 'an agent token cannot even ask for status=draft');
});

test('submit flips every draft of this doc to open, in one request, and only this doc', async () => {
  const id = await seedPaste();
  const other = await seedPaste();
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'a', draft: true }, headers: { cookie: OWNER_COOKIE } });
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'lead', quote: 'b', draft: true }, headers: { cookie: OWNER_COOKIE } });
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, verdict: 'approved-with-notes', note: 'ok but', draft: true }, headers: { cookie: OWNER_COOKIE } });
  await doc({ action: 'feedback' }, { method: 'POST', body: { id: other, label: 'ask', quote: 'z', draft: true }, headers: { cookie: OWNER_COOKIE } });

  const sub = await doc({ action: 'feedback' }, { method: 'POST', body: { submit: true, doc: id }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(sub.statusCode, 200, JSON.stringify(sub.body));
  assert.equal(sub.body.submitted, 3);

  const afterId = await doc({ action: 'feedback', id }, { headers: { cookie: OWNER_COOKIE } });
  assert.ok(afterId.body.items.every((f) => f.status === 'open'), 'every item of the submitted doc is now open');

  const afterOther = await doc({ action: 'feedback', id: other }, { headers: { cookie: OWNER_COOKIE } });
  assert.ok(afterOther.body.items.every((f) => f.status === 'draft'), 'the OTHER document\'s draft is untouched by this submit');

  const me = await asUser(1);
  const tok = (await createToken(me, { name: 'r3-submit', expiresInDays: 1, scopes: ['activity:read'] })).token;
  const asAgent = await doc({ action: 'feedback', id }, { headers: bearer(tok) });
  assert.equal(asAgent.body.items.length, 3, 'now that it is submitted, the agent token sees all 3');
});

test('L4 (adversarial review fix, 2026-12-03, submit-reopens-sent): a resolved item on the doc stays resolved after a submit -- submit only ever touches drafts', async () => {
  const id = await seedPaste();
  const r1 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'note', note: 'already handled' }, headers: { cookie: OWNER_COOKIE } });
  const resolvedId = r1.body.feedback.id;
  const me = await asUser(1);
  const resolveTok = (await createToken(me, { name: 'r3-resolve-l4', expiresInDays: 1, scopes: ['activity:write'] })).token;
  const resolveRes = await doc({ action: 'resolve' }, { method: 'POST', body: { id: resolvedId, status: 'resolved' }, headers: bearer(resolveTok) });
  assert.equal(resolveRes.statusCode, 200, JSON.stringify(resolveRes.body));

  await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'a new draft', draft: true }, headers: { cookie: OWNER_COOKIE } });
  const sub = await doc({ action: 'feedback' }, { method: 'POST', body: { submit: true, doc: id }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(sub.statusCode, 200, JSON.stringify(sub.body));
  assert.equal(sub.body.submitted, 1, 'L4: only the ONE actual draft is submitted, never the already-resolved item');

  const after = await doc({ action: 'feedback', id }, { headers: { cookie: OWNER_COOKIE } });
  const resolvedRow = after.body.items.find((f) => f.id === resolvedId);
  assert.equal(resolvedRow.status, 'resolved', 'L4: the resolved item stays resolved -- a submit must never send it back to Kit as open');
});

test('mutation proof (L4, submit-reopens-sent): without `&status=eq.draft` on submitFeedback\'s PATCH filter, every resolved/dismissed item on the doc goes back to Kit as open', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-l4-submit-mut-'));
  cpSync(join(process.cwd(), 'api'), join(dir, 'api'), { recursive: true });
  try {
    const file = join(dir, 'api/_lib/activity.js');
    const src = readFileSync(file, 'utf8');
    const needle = "const rows = await activityWrite('mdshare_feedback', me, 'PATCH', `doc_id=eq.${encodeURIComponent(docId)}&status=eq.draft`, { status: 'open' });";
    assert.ok(src.includes(needle), "submitFeedback's own status=eq.draft filter must exist, verbatim, to mutate");
    const mutated = src.replace(needle, "const rows = await activityWrite('mdshare_feedback', me, 'PATCH', `doc_id=eq.${encodeURIComponent(docId)}`, { status: 'open' }); // MUTATED: L4 submit-reopens-sent");
    assert.notEqual(mutated, src);
    writeFileSync(file, mutated);

    const id = await seedPaste();
    const { default: mutHandler } = await import(`${join(dir, 'api/doc.js')}?c=${Date.now()}-${Math.random()}`);
    const r1 = await call(mutHandler, { query: { action: 'feedback' }, method: 'POST', body: { id, kind: 'note', note: 'already handled' }, headers: { cookie: OWNER_COOKIE } });
    const resolvedId = r1.body.feedback.id;
    const me = await asUser(1);
    const resolveTok = (await createToken(me, { name: 'r3-resolve-l4-mut', expiresInDays: 1, scopes: ['activity:write'] })).token;
    const resolveRes = await call(mutHandler, { query: { action: 'resolve' }, method: 'POST', body: { id: resolvedId, status: 'resolved' }, headers: bearer(resolveTok) });
    assert.equal(resolveRes.statusCode, 200, JSON.stringify(resolveRes.body));

    await call(mutHandler, { query: { action: 'feedback' }, method: 'POST', body: { id, label: 'ask', quote: 'a new draft', draft: true }, headers: { cookie: OWNER_COOKIE } });
    const sub = await call(mutHandler, { query: { action: 'feedback' }, method: 'POST', body: { submit: true, doc: id }, headers: { cookie: OWNER_COOKIE } });
    assert.equal(sub.statusCode, 200, JSON.stringify(sub.body));
    assert.equal(sub.body.submitted, 2, 'mutation proof: WITHOUT the draft-only filter, the already-resolved item is counted as "submitted" too');

    const after = await call(mutHandler, { query: { action: 'feedback', id }, headers: { cookie: OWNER_COOKIE } });
    const resolvedRow = after.body.items.find((f) => f.id === resolvedId);
    assert.equal(resolvedRow.status, 'open', 'mutation proof: WITHOUT the filter, an already-resolved item is wrongly reopened as "open" and goes back to Kit');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('submit never touches another owner\'s drafts for the SAME document id namespace (cross-tenant isolation)', async () => {
  const idA = await seedPaste();
  db.sb.seed('mdshare_users', { id: 2, label: 'bob' });
  const idB = (() => { const pid = `p${Math.random().toString(36).slice(2, 11)}`; db.sb.seed('mdshare_pastes', { id: pid, owner_id: 2, content: '# b\n\nhi', title: 'b', expires_at: '2999-01-01T00:00:00Z' }); return pid; })();
  await doc({ action: 'feedback' }, { method: 'POST', body: { id: idA, label: 'ask', quote: 'a', draft: true }, headers: { cookie: OWNER_COOKIE } });
  const bobCookie = `mdshare_auth=${encodeURIComponent(signUserSession(2, Math.floor(Date.now() / 1000) + 3600))}`;
  await doc({ action: 'feedback' }, { method: 'POST', body: { id: idB, label: 'ask', quote: 'b', draft: true }, headers: { cookie: bobCookie } });

  // Bob tries to submit using document A's id (not his document, and these are owner 1's drafts).
  const bobSubmit = await doc({ action: 'feedback' }, { method: 'POST', body: { submit: true, doc: idA }, headers: { cookie: bobCookie } });
  assert.equal(bobSubmit.statusCode, 200);
  assert.equal(bobSubmit.body.submitted, 0, 'bob has no drafts on doc A -- patchOwned scopes by owner_id, not just doc_id');

  const stillDraft = await doc({ action: 'feedback', id: idA }, { headers: { cookie: OWNER_COOKIE } });
  assert.equal(stillDraft.body.items[0].status, 'draft', 'owner 1\'s draft is untouched by owner 2\'s submit call');
  const bobsOwn = await doc({ action: 'feedback', id: idB }, { headers: { cookie: bobCookie } });
  assert.equal(bobsOwn.body.items[0].status, 'draft', 'bob\'s own draft on his own document is untouched too');
});

test('delete only ever removes a still-draft row; a submitted one refuses', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'note', note: 'to delete', draft: true }, headers: { cookie: OWNER_COOKIE } });
  const fbId = r.body.feedback.id;
  const del1 = await doc({ action: 'feedback' }, { method: 'POST', body: { deleteDraft: true, ids: [fbId] }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(del1.statusCode, 200);
  assert.deepEqual(del1.body.deleted, [fbId]);
  const after = await doc({ action: 'feedback', id }, { headers: { cookie: OWNER_COOKIE } });
  assert.equal(after.body.items.length, 0);

  const r2 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'note', note: 'sent already' }, headers: { cookie: OWNER_COOKIE } });
  const openId = r2.body.feedback.id;
  const del2 = await doc({ action: 'feedback' }, { method: 'POST', body: { deleteDraft: true, ids: [openId] }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(del2.statusCode, 200);
  assert.deepEqual(del2.body.deleted, [], 'an already-open row is never deletable this way -- the filter itself excludes it, so nothing changes');
  const stillThere = await doc({ action: 'feedback', id }, { headers: { cookie: OWNER_COOKIE } });
  assert.ok(stillThere.body.items.some((f) => f.id === openId), 'the open row is still there');
});

test('L2 (adversarial review fix, 2026-12-03): editing an answer draft\'s note in the panel writes into answer.note (not the row\'s unused top-level note column)', async () => {
  const id = await seedPaste();
  const r1 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'q1', answer: { choice: 'A' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
  const fbId = r1.body.feedback.id;
  const editRes = await doc({ action: 'feedback' }, { method: 'POST', body: { editId: fbId, note: 'only if it is cheap' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(editRes.statusCode, 200, JSON.stringify(editRes.body));
  assert.equal(editRes.body.feedback.note, null, "L2: the row's own top-level note column is untouched (always null for an answer -- upsertAnswerFeedback's own PATCH keeps resending it)");
  assert.equal(editRes.body.feedback.answer.note, 'only if it is cheap', "L2: the panel's note is written into answer.note instead -- the SAME field the card's own composeAnswer()/persist() reads and writes, so it survives the card's own next edit");
  assert.equal(editRes.body.feedback.answer.choice, 'A', "the edit does not disturb the answer's own content");

  const cleared = await doc({ action: 'feedback' }, { method: 'POST', body: { editId: fbId, note: '' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(cleared.statusCode, 200, JSON.stringify(cleared.body));
  assert.ok(!('note' in (cleared.body.feedback.answer || {})), 'an empty edit clears answer.note outright, the same way a top-level note edit clears to null');
});

test('mutation proof (L2): without the kind:\'answer\' routing, editDraftFeedback writes an answer\'s note into the unused top-level column, where the card\'s own next write erases it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-l2-mut-'));
  cpSync(join(process.cwd(), 'api'), join(dir, 'api'), { recursive: true });
  try {
    const file = join(dir, 'api/_lib/activity.js');
    const src = readFileSync(file, 'utf8');
    const mutated = src.replace(
      "  let patch;\n  if (existing[0].kind === 'answer') {\n    const nextAnswer = { ...(existing[0].answer || {}) };\n    if (clipped) nextAnswer.note = clipped; else delete nextAnswer.note;\n    patch = { answer: nextAnswer };\n  } else {\n    patch = { note: clipped || null };\n  }",
      '  const patch = { note: clipped || null }; // MUTATED: L2\'s kind:\'answer\' routing removed',
    );
    assert.notEqual(mutated, src, "L2's own routing block must exist to mutate");
    writeFileSync(file, mutated);

    const id = await seedPaste();
    const { default: mutHandler } = await import(`${join(dir, 'api/doc.js')}?c=${Date.now()}-${Math.random()}`);
    const r1 = await call(mutHandler, { query: { action: 'feedback' }, method: 'POST', body: { id, kind: 'answer', question_key: 'q1', answer: { choice: 'A' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
    const fbId = r1.body.feedback.id;
    const editRes = await call(mutHandler, { query: { action: 'feedback' }, method: 'POST', body: { editId: fbId, note: 'only if it is cheap' }, headers: { cookie: OWNER_COOKIE } });
    assert.equal(editRes.statusCode, 200, JSON.stringify(editRes.body));
    assert.equal(editRes.body.feedback.note, 'only if it is cheap', "mutation proof: WITHOUT the routing, the panel's note lands on the row's own unused top-level column instead");

    // The card's own next edit (upsertAnswerFeedback always resends `note: row.note`, null for an
    // answer) silently erases it -- exactly L2's bug.
    const r2 = await call(mutHandler, { query: { action: 'feedback' }, method: 'POST', body: { id, kind: 'answer', question_key: 'q1', answer: { choice: 'B' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
    assert.equal(r2.body.feedback.note, null, "mutation proof: the panel's edit is now gone -- erased by the card's own next write, exactly L2's bug");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('edit only ever changes a still-draft row\'s note; a submitted one refuses', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'x', note: 'first', draft: true }, headers: { cookie: OWNER_COOKIE } });
  const fbId = r.body.feedback.id;
  const edit1 = await doc({ action: 'feedback' }, { method: 'POST', body: { editId: fbId, note: 'edited' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(edit1.statusCode, 200, JSON.stringify(edit1.body));
  assert.equal(edit1.body.feedback.note, 'edited');

  const r2 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'note', note: 'sent' }, headers: { cookie: OWNER_COOKIE } });
  const openId = r2.body.feedback.id;
  const edit2 = await doc({ action: 'feedback' }, { method: 'POST', body: { editId: openId, note: 'nope' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(edit2.statusCode, 400, 'an already-submitted row refuses an edit');
});

test('M1 (adversarial review fix, 2026-12-03): editing an answer ALWAYS reopens it as a fresh draft -- whether it was already draft, open, or resolved', async () => {
  const id = await seedPaste();
  // Still a draft: stays a draft (unchanged from before this fix).
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'q1', answer: { choice: 'A' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
  const r2 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'q1', answer: { choice: 'B' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r2.body.feedback.status, 'draft', 'still draft after a second edit, before any submit');

  // M1: already OPEN (submitted, but Kit hasn't acted on it yet) -- an edit now reopens it as a
  // fresh draft instead of silently staying 'open' with no way for the owner to review/resubmit
  // it (the contract violation half of M1: Kit would otherwise see every debounced keystroke on
  // an already-open answer with no submit step at all).
  const id2 = await seedPaste();
  await doc({ action: 'feedback' }, { method: 'POST', body: { id: id2, kind: 'answer', question_key: 'q1', answer: { choice: 'A' } }, headers: { cookie: OWNER_COOKIE } });
  const r3 = await doc({ action: 'feedback' }, { method: 'POST', body: { id: id2, kind: 'answer', question_key: 'q1', answer: { choice: 'B' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r3.body.feedback.status, 'draft', 'M1: editing an already-OPEN answer reopens it as a draft, so it goes through the submit bar again');

  // M1: already RESOLVED (Kit acted on it) -- the "lost-change" bug: before this fix, the row
  // kept status 'resolved' while silently taking the owner's new answer AND clearing
  // resolved_at/resolved_in (an inconsistent row, neither truly resolved nor visible to the
  // watcher again) -- the correction was lost for good. Now it reopens as a draft, the SAME
  // path every other correction already goes through.
  const id3 = await seedPaste();
  const r3a = await doc({ action: 'feedback' }, { method: 'POST', body: { id: id3, kind: 'answer', question_key: 'q1', answer: { choice: 'A' } }, headers: { cookie: OWNER_COOKIE } });
  const fbId3 = r3a.body.feedback.id;
  const me = await asUser(1);
  const resolveTok = (await createToken(me, { name: 'r3-resolve', expiresInDays: 1, scopes: ['activity:write'] })).token;
  const resolveRes = await doc({ action: 'resolve' }, { method: 'POST', body: { id: fbId3, status: 'resolved' }, headers: bearer(resolveTok) });
  assert.equal(resolveRes.statusCode, 200, JSON.stringify(resolveRes.body));
  const r3b = await doc({ action: 'feedback' }, { method: 'POST', body: { id: id3, kind: 'answer', question_key: 'q1', answer: { choice: 'B' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r3b.statusCode, 200, JSON.stringify(r3b.body));
  assert.equal(r3b.body.feedback.status, 'draft', 'M1: editing an already-RESOLVED answer reopens it as a draft -- the correction is never silently lost');
  assert.equal(r3b.body.feedback.resolved_at, null, 'a reopened draft is no longer marked resolved');
  assert.deepEqual(r3b.body.feedback.answer, { choice: 'B' }, 'the new answer content is what actually gets stored');
});

// ============================================================================
// L1 (adversarial review fix, 2026-12-03): two check-then-write races -- a submit landing
// between a write's own SELECT and its PATCH used to let one side silently clobber the other,
// with no PostgREST error either side could see (upsertAnswerFeedback()/editDraftFeedback()).
// `raceSubmitBetween()` hooks `global.fetch` to run the owner's own submit exactly once, right
// after a matched SELECT resolves but before its caller's PATCH fires -- the same one-round-trip
// window the review's own harness (race.mjs) lands its hook in, just driven through this file's
// real HTTP doc() calls instead of a separate script.
// ============================================================================
async function raceSubmitBetween(matchSelect, submitDocId) {
  const origFetch = global.fetch;
  let armed = true;
  global.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    if (armed && (opts.method || 'GET') === 'GET' && matchSelect(u.search)) {
      armed = false;
      const res = await origFetch(url, opts);
      const sub = await doc({ action: 'feedback' }, { method: 'POST', body: { submit: true, doc: submitDocId }, headers: { cookie: OWNER_COOKIE } });
      assert.equal(sub.statusCode, 200, `the race's own submit must itself succeed (${JSON.stringify(sub.body)})`);
      return res;
    }
    return origFetch(url, opts);
  };
  return () => { global.fetch = origFetch; };
}

test('L1 (race B): a submit landing between editDraftFeedback\'s SELECT and PATCH refuses the edit, instead of silently rewriting an already-sent item\'s note', async () => {
  const id = await seedPaste();
  const r1 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'note', note: 'first', draft: true }, headers: { cookie: OWNER_COOKIE } });
  const fbId = r1.body.feedback.id;

  const restore = await raceSubmitBetween((q) => q.includes(`id=eq.${fbId}`) && q.includes('select=id,kind,answer'), id);
  let editRes;
  try {
    editRes = await doc({ action: 'feedback' }, { method: 'POST', body: { editId: fbId, note: 'EDITED AFTER SEND' }, headers: { cookie: OWNER_COOKIE } });
  } finally {
    restore();
  }
  assert.equal(editRes.statusCode, 400, `L1: the edit refuses once the submit (landing in between) already flipped the row off 'draft' -- the review's race B (${JSON.stringify(editRes.body)})`);
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === fbId);
  assert.equal(stored.status, 'open', "the race's own submit effect stands");
  assert.equal(stored.note, 'first', 'L1: the note is NOT silently rewritten after send');
});

test('L1 (race A): a submit landing between upsertAnswerFeedback\'s SELECT and PATCH forces a re-read + retry, not a stale blind overwrite', async () => {
  const id = await seedPaste();
  const r1 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'qrace', answer: { choice: 'A' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
  const fbId = r1.body.feedback.id;

  const restore = await raceSubmitBetween((q) => q.includes('kind=eq.answer') && q.includes('question_key=eq.qrace') && q.includes('select=id,status'), id);
  let r2;
  try {
    r2 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'qrace', answer: { choice: 'B' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
  } finally {
    restore();
  }
  assert.equal(r2.statusCode, 200, JSON.stringify(r2 && r2.body));
  const selects = db.calls.filter((c) => c.method === 'GET' && c.query.includes('kind=eq.answer') && c.query.includes('question_key=eq.qrace'));
  assert.equal(selects.length, 3, `L1: exactly 3 SELECTs total -- r1's own existing-row lookup (1), then r2's FIRST lookup (1) whose PATCH's observed-status filter goes stale (the race's submit already moved it) and returns 0 rows, forcing a re-SELECT + retry (1 more) (saw ${selects.length})`);
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === fbId);
  assert.equal(stored.status, 'draft', 'the retried write still lands on the correct, CURRENT final state (M1: an edit always reopens a draft)');
  assert.deepEqual(stored.answer, { choice: 'B' }, "the retried write carries the owner's actual latest answer, not a stale one");
});

test('mutation proof (L1, race B): without the `&status=eq.draft` filter on editDraftFeedback\'s PATCH, the SAME race silently edits an already-sent item', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-l1b-mut-'));
  cpSync(join(process.cwd(), 'api'), join(dir, 'api'), { recursive: true });
  try {
    const file = join(dir, 'api/_lib/activity.js');
    const src = readFileSync(file, 'utf8');
    const mutated = src.replace(
      "const rows = await activityWrite('mdshare_feedback', me, 'PATCH', `id=eq.${encodeURIComponent(id)}&status=eq.draft`, patch);\n  if (!rows.length) return { error: 'Not found, or not an editable draft' };",
      "const rows = await activityWrite('mdshare_feedback', me, 'PATCH', `id=eq.${encodeURIComponent(id)}`, patch); // MUTATED: L1's status=eq.draft filter removed\n  if (!rows.length) return { error: 'Not found, or not an editable draft' };",
    );
    assert.notEqual(mutated, src, "L1's own status=eq.draft filter line must exist to mutate");
    writeFileSync(file, mutated);

    const id = await seedPaste();
    const { default: mutHandler } = await import(`${join(dir, 'api/doc.js')}?c=${Date.now()}-${Math.random()}`);
    const r1 = await call(mutHandler, { query: { action: 'feedback' }, method: 'POST', body: { id, kind: 'note', note: 'first', draft: true }, headers: { cookie: OWNER_COOKIE } });
    assert.equal(r1.statusCode, 200, JSON.stringify(r1.body));
    const fbId = r1.body.feedback.id;

    const restore = await raceSubmitBetween((q) => q.includes(`id=eq.${fbId}`) && q.includes('select=id,kind,answer'), id);
    let editRes;
    try {
      editRes = await call(mutHandler, { query: { action: 'feedback' }, method: 'POST', body: { editId: fbId, note: 'EDITED AFTER SEND' }, headers: { cookie: OWNER_COOKIE } });
    } finally {
      restore();
    }
    assert.equal(editRes.statusCode, 200, 'mutation proof: WITHOUT the status=eq.draft filter, the race\'s stale PATCH silently succeeds');
    const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === fbId);
    assert.equal(stored.note, 'EDITED AFTER SEND', "mutation proof: an already-SENT item's note was rewritten, undetected -- exactly L1's race B");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('mutation proof (L1): without the observed-status PATCH filter, upsertAnswerFeedback never retries under the SAME race (one SELECT, no re-read)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-l1-mut-'));
  cpSync(join(process.cwd(), 'api'), join(dir, 'api'), { recursive: true });
  try {
    const file = join(dir, 'api/_lib/activity.js');
    const src = readFileSync(file, 'utf8');
    const mutated = src.replace(
      "const patchFilter = `id=eq.${encodeURIComponent(existing[0].id)}&status=eq.${encodeURIComponent(existing[0].status)}`;",
      'const patchFilter = `id=eq.${encodeURIComponent(existing[0].id)}`; // MUTATED: L1\'s observed-status filter removed',
    );
    assert.notEqual(mutated, src, "L1's own patchFilter line must exist to mutate");
    writeFileSync(file, mutated);

    const id = await seedPaste();
    const r1 = await call((await import(`${join(dir, 'api/doc.js')}?c=${Date.now()}-${Math.random()}`)).default, { query: { action: 'feedback' }, method: 'POST', body: { id, kind: 'answer', question_key: 'qmut', answer: { choice: 'A' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
    assert.equal(r1.statusCode, 200, JSON.stringify(r1.body));
    const fbId = r1.body.feedback.id;

    const restore = await raceSubmitBetween((q) => q.includes('kind=eq.answer') && q.includes('question_key=eq.qmut') && q.includes('select=id,status'), id);
    let r2;
    try {
      const { default: mutHandler } = await import(`${join(dir, 'api/doc.js')}?c=${Date.now()}-${Math.random()}`);
      r2 = await call(mutHandler, { query: { action: 'feedback' }, method: 'POST', body: { id, kind: 'answer', question_key: 'qmut', answer: { choice: 'B' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
    } finally {
      restore();
    }
    assert.equal(r2.statusCode, 200, JSON.stringify(r2 && r2.body));
    const selects = db.calls.filter((c) => c.method === 'GET' && c.query.includes('kind=eq.answer') && c.query.includes('question_key=eq.qmut'));
    assert.equal(selects.length, 2, `mutation proof: WITHOUT the observed-status filter, the stale PATCH always matches (id=eq. alone), so there is never a 0-row retry -- r1's own lookup (1) + r2's single attempt (1), no retry (saw ${selects.length})`);
    assert.equal(db.sb.tables.mdshare_feedback.find((f) => f.id === fbId).status, 'draft');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// Pre-026 fallback: a strict fake Supabase that enforces the OLD status CHECK (open|resolved|
// dismissed) -- a draft write must still 200, saving straight to 'open'.
// ============================================================================

const PRE_026_OPTS = { checks: { mdshare_feedback: { status: ['open', 'resolved', 'dismissed'] } } };

test('pre-026 fallback: a draft write against the OLD status CHECK still 200s and saves straight to "open"', async () => {
  const strictDb = await useFakeDb(PRE_026_OPTS);
  try {
    const id = `p${Math.random().toString(36).slice(2, 11)}`;
    strictDb.sb.seed('mdshare_pastes', { id, content: '# x\n\nhi', title: 'x', expires_at: '2999-01-01T00:00:00Z' });
    const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'claim', draft: true }, headers: { cookie: OWNER_COOKIE } });
    assert.equal(r.statusCode, 200, JSON.stringify(r.body));
    assert.notEqual(r.statusCode, 500);
    const stored = strictDb.sb.tables.mdshare_feedback.find((f) => f.id === r.body.feedback.id);
    assert.equal(stored.status, 'open', '"draft" violates the OLD CHECK, so it degrades to "open" -- today\'s exact behavior');
    assert.equal(stored.label, 'ask', 'the rest of the row (label itself, already a valid column/kind here) is NOT needlessly discarded');
  } finally {
    await strictDb.close();
  }
});

test('H1: pre-026 fallback keeps kind (label/verdict/answer), not folded to "note" -- 025\'s columns/widened kind check already exist in this exact production state (025 applied, 026 not)', async () => {
  const strictDb = await useFakeDb(PRE_026_OPTS);
  try {
    const { feedbackIntent } = await import('../api/_lib/activity.js');
    const id = `p${Math.random().toString(36).slice(2, 11)}`;
    strictDb.sb.seed('mdshare_pastes', { id, content: '# x\n\nhi', title: 'x', expires_at: '2999-01-01T00:00:00Z' });

    // A label draft: status still degrades to 'open' (the real 026-pending fallback), but kind
    // is NOT folded to 'note' -- the OLD kind CHECK isn't the one in force here (025 widened it).
    const rLabel = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'claim', draft: true }, headers: { cookie: OWNER_COOKIE } });
    assert.equal(rLabel.statusCode, 200, JSON.stringify(rLabel.body));
    const storedLabel = strictDb.sb.tables.mdshare_feedback.find((f) => f.id === rLabel.body.feedback.id);
    assert.equal(storedLabel.status, 'open', 'the status half of the fallback still applies (026 not applied)');
    assert.equal(storedLabel.kind, 'label', "H1: kind is NOT folded to 'note' -- 025's widened kind CHECK already accepts 'label'");
    assert.equal(storedLabel.label, 'ask');

    // An approved verdict draft: kind stays 'verdict', and ITS intent is "inform", not "revise" --
    // only possible once feedbackIntent() ever sees kind:'verdict' again (M4's own derivation).
    const rVerdict = await doc({ action: 'feedback' }, { method: 'POST', body: { id, verdict: 'approved', draft: true }, headers: { cookie: OWNER_COOKIE } });
    assert.equal(rVerdict.statusCode, 200, JSON.stringify(rVerdict.body));
    const storedVerdict = strictDb.sb.tables.mdshare_feedback.find((f) => f.id === rVerdict.body.feedback.id);
    assert.equal(storedVerdict.kind, 'verdict', "H1: an approval keeps kind 'verdict', the verdict itself is kept");
    assert.equal(storedVerdict.verdict, 'approved');
    assert.equal(feedbackIntent(storedVerdict), 'inform', 'H1: an approval is intent "inform", not "revise"');

    // One row per question, even here: a second draft for the SAME question_key PATCHes the
    // SAME row (upsertAnswerFeedback's own `kind=eq.answer&question_key=eq...` lookup only finds
    // it again because kind survived the FIRST write as 'answer', not 'note').
    await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'q1', answer: { choice: 'A' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
    const rAnswer2 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'q1', answer: { choice: 'B' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
    assert.equal(rAnswer2.statusCode, 200, JSON.stringify(rAnswer2.body));
    const answerRows = strictDb.sb.tables.mdshare_feedback.filter((f) => f.doc_id === id && f.question_key === 'q1');
    assert.equal(answerRows.length, 1, 'H1: one row per question, even pre-026');
    assert.equal(answerRows[0].kind, 'answer', "H1: kind is NOT folded to 'note' for the answer row either");
    assert.deepEqual(answerRows[0].answer, { choice: 'B' });
  } finally {
    await strictDb.close();
  }
});

test('mutation proof: without H1\'s strippedCols guard, kind is wrongly folded to "note" even in the exact 025-applied/026-pending state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-h1-mut-'));
  cpSync(join(process.cwd(), 'api'), join(dir, 'api'), { recursive: true });
  try {
    const file = join(dir, 'api/_lib/activity.js');
    const src = readFileSync(file, 'utf8');
    const mutated = src.replace(
      "if (strippedCols?.length && ['label', 'verdict', 'answer'].includes(out.kind)) {",
      "if (['label', 'verdict', 'answer'].includes(out.kind)) { // MUTATED: H1's strippedCols guard removed",
    );
    assert.notEqual(mutated, src, 'the H1 guard must exist to mutate');
    writeFileSync(file, mutated);

    const sb2 = await startFakeSupabase(PRE_026_OPTS);
    const prevFetch = global.fetch;
    const prevUrl = process.env.SUPABASE_URL;
    process.env.SUPABASE_URL = sb2.url;
    global.fetch = (url, opts = {}) => new Promise((resolve, reject) => {
      const u = new URL(String(url));
      const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: opts.method || 'GET', headers: opts.headers || {} }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, text: async () => text, json: async () => JSON.parse(text || 'null') });
        });
      });
      req.on('error', reject);
      if (opts.body) req.write(opts.body);
      req.end();
    });
    try {
      const { default: mutHandler } = await import(`${join(dir, 'api/doc.js')}?c=${Date.now()}-${Math.random()}`);
      const id = `pmuth1${Math.random().toString(36).slice(2, 9)}`;
      sb2.seed('mdshare_pastes', { id, content: '# x\n\nhi', title: 'x', expires_at: '2999-01-01T00:00:00Z' });
      const res = responseRecorder();
      await mutHandler({ method: 'POST', query: { action: 'feedback' }, body: { id, label: 'ask', quote: 'claim', draft: true }, headers: { host: 'localhost:3000', cookie: OWNER_COOKIE }, socket: { remoteAddress: '10.9.3.2' } }, res);
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      const stored = sb2.tables.mdshare_feedback.find((f) => f.id === res.body.feedback.id);
      assert.equal(stored.kind, 'note', "mutation proof: WITHOUT the guard, kind is wrongly folded to 'note' even though 025's columns/kind check already accept 'label' here -- exactly H1's bug");
    } finally {
      global.fetch = prevFetch;
      process.env.SUPABASE_URL = prevUrl;
      await sb2.close();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('mutation proof: without the status half of degradeFeedbackRow, the SAME draft write against the OLD status CHECK fails (never 200)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-draft-mut-'));
  cpSync(join(process.cwd(), 'api'), join(dir, 'api'), { recursive: true });
  try {
    const file = join(dir, 'api/_lib/activity.js');
    const src = readFileSync(file, 'utf8');
    const mutated = src.replace(
      "  if (out.status === 'draft') { out.status = 'open'; changed = true; }\n",
      '', // MUTATED: the status fallback never fires
    );
    assert.notEqual(mutated, src, 'the status fallback line must exist to mutate');
    writeFileSync(file, mutated);

    const sb2 = await startFakeSupabase(PRE_026_OPTS);
    const prevFetch = global.fetch;
    const prevUrl = process.env.SUPABASE_URL;
    process.env.SUPABASE_URL = sb2.url;
    global.fetch = (url, opts = {}) => new Promise((resolve, reject) => {
      const u = new URL(String(url));
      const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: opts.method || 'GET', headers: opts.headers || {} }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, text: async () => text, json: async () => JSON.parse(text || 'null') });
        });
      });
      req.on('error', reject);
      if (opts.body) req.write(opts.body);
      req.end();
    });
    try {
      const { default: mutHandler } = await import(`${join(dir, 'api/doc.js')}?c=${Date.now()}-${Math.random()}`);
      const id = `pmut${Math.random().toString(36).slice(2, 9)}`;
      sb2.seed('mdshare_pastes', { id, content: '# x\n\nhi', title: 'x', expires_at: '2999-01-01T00:00:00Z' });
      const res = responseRecorder();
      await mutHandler({ method: 'POST', query: { action: 'feedback' }, body: { id, label: 'ask', quote: 'claim', draft: true }, headers: { host: 'localhost:3000', cookie: OWNER_COOKIE }, socket: { remoteAddress: '10.9.3.1' } }, res);
      assert.notEqual(res.statusCode, 200, 'without the status fallback, "draft" still violates the OLD CHECK and must 500, not degrade');
      assert.equal(res.statusCode, 500);
    } finally {
      global.fetch = prevFetch;
      process.env.SUPABASE_URL = prevUrl;
      await sb2.close();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
