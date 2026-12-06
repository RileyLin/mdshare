// Inbox v0 (migration 018, 2026-12-01): state derivation (api/_lib/activity.js buildInbox()/
// parseOrigin()), the inbox/done actions' auth matrix, cross-user isolation, and the "mark done"
// write path (api/_lib/activity.js markDone()). See inbox-v0-2026-12-01/REPORT.md for the rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, asUser } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const db = await useFakeDb();
test.after(() => db.close());

const { default: authHandler } = await import('../api/auth.js');
const { default: docHandler } = await import('../api/doc.js');
const { default: shareHandler } = await import('../api/share.js');
const { createToken } = await import('../api/_lib/agent-tokens.js');
const { parseOrigin } = await import('../api/_lib/activity.js');

let ip = 0;
const nextIp = () => `10.0.1.${++ip}`;
async function ownerCookie(password = 'test-password') {
  const res = responseRecorder();
  await authHandler({ method: 'POST', body: { password }, headers: {}, socket: { remoteAddress: '127.0.0.9' } }, res);
  assert.equal(res.statusCode, 200);
  return res.headers['set-cookie'].split(';')[0];
}
const COOKIE = await ownerCookie();
const tok = async (scopes) => (await createToken(await asUser(1), { name: `t-${Math.random()}`, expiresInDays: 1, scopes })).token;
const bearer = (t) => ({ authorization: `Bearer ${t}` });

async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: nextIp() } }, res);
  return res;
}
const doc = (q, o) => call(docHandler, { ...o, query: q });
async function seedPaste(extra = {}) {
  const id = `p${Math.random().toString(36).slice(2, 11)}`;
  db.sb.seed('mdshare_pastes', { id, content: `# Doc ${id}\n\nHello world.`, title: `Doc ${id}`, expires_at: '2999-01-01T00:00:00Z', ...extra });
  return id;
}

// ---------- parseOrigin ----------
test('parseOrigin: the documented convention, plus graceful fallbacks', () => {
  assert.deepEqual(parseOrigin('agent:scout:cron:territory-intel-daily'), {
    agent: 'scout', agentLabel: 'Scout', source: 'cron', job: 'cron:territory-intel-daily', jobLabel: 'Territory intel', raw: 'agent:scout:cron:territory-intel-daily',
  });
  const tg = parseOrigin('agent:main:telegram:group:-5096572127');
  assert.equal(tg.agent, 'main');
  assert.equal(tg.agentLabel, 'Kit');
  assert.equal(tg.source, 'telegram');
  assert.equal(tg.job, 'telegram:group:-5096572127');
  const main = parseOrigin('agent:main:main');
  assert.equal(main.source, 'main');
  assert.equal(main.jobLabel, 'Main chat');
  const sub = parseOrigin('agent:ops:subagent:nightly-learning-brief');
  assert.equal(sub.source, 'subagent');
  assert.match(sub.jobLabel, /Subagent/);
  // Unknown agent id: title-cased fallback label, no crash.
  const unknown = parseOrigin('agent:newagent:cron:some-job');
  assert.equal(unknown.agentLabel, 'Newagent');
  assert.equal(unknown.jobLabel, 'Some Job');
  // Older / non-conforming shapes and absence: source "other", no agent, no throw.
  assert.deepEqual(parseOrigin('cron:4160fa7c-abc'), { agent: null, agentLabel: null, source: 'other', job: 'other:cron:4160fa7c-abc', jobLabel: 'cron:4160fa7c-abc', raw: 'cron:4160fa7c-abc' });
  assert.deepEqual(parseOrigin(null), { agent: null, agentLabel: null, source: 'other', job: null, jobLabel: null, raw: null });
  assert.deepEqual(parseOrigin(''), { agent: null, agentLabel: null, source: 'other', job: null, jobLabel: null, raw: null });
  assert.deepEqual(parseOrigin(42), { agent: null, agentLabel: null, source: 'other', job: null, jobLabel: null, raw: null });
});

// ---------- state derivation ----------
test('inbox: state derivation covers every edge case from the proposal', async () => {
  const t = await tok(['activity:read']);

  // 1. No reads at all -> waiting, and "new" within 48h.
  const waitingNew = await seedPaste({ created_at: new Date().toISOString(), origin: 'agent:scout:cron:territory-intel-daily' });
  // 2. Old (>48h), never opened -> waiting, but not "new".
  const waitingOld = await seedPaste({ created_at: new Date(Date.now() - 72 * 3600000).toISOString(), origin: 'agent:main:telegram:group:-1' });
  // 3. Partial read (max_scroll < 80) -> waiting.
  const waitingPartial = await seedPaste({ origin: 'agent:main:main' });
  db.sb.seed('mdshare_reads', { doc_id: waitingPartial, open_count: 1, max_scroll: 35 });
  // 4. Fully read, no feedback -> archived (inferred).
  const archivedInferred = await seedPaste({ origin: 'agent:ops:subagent:x' });
  db.sb.seed('mdshare_reads', { doc_id: archivedInferred, open_count: 2, max_scroll: 100 });
  // 5. Fully read but open feedback on this exact head -> revising (feedback wins over "read").
  const revising = await seedPaste({ origin: 'agent:main:telegram:dm:42' });
  db.sb.seed('mdshare_reads', { doc_id: revising, open_count: 1, max_scroll: 100 });
  db.sb.seed('mdshare_feedback', { id: `fb_${revising}`, doc_id: revising, kind: 'unclear', status: 'open', quote: 'x' });
  // 6. A v2 that was never opened -> revised, even though its (resolved) parent feedback existed.
  const v1 = await seedPaste({ origin: 'agent:main:main' });
  const v2 = await seedPaste({ origin: 'agent:main:main', parent_id: v1, root_id: v1, version_no: 2, created_at: new Date(Date.now() + 1000).toISOString() });
  // 7. Resolved feedback that still points at an OLDER version than the head must not resurface
  //    "revising" for the head: only open feedback on the head's own id counts (see proposal's
  //    "Kit forgot to resolve" caveat -- this is the inverse: feedback that *is* resolved).
  db.sb.seed('mdshare_feedback', { id: `fb_${v1}x`, doc_id: v1, kind: 'wrong', status: 'resolved', resolved_in: v2 });
  // 8. Explicit "mark done" wins over the inferred archived/waiting rules, and over a stale read.
  const doneExplicit = await seedPaste({ origin: 'agent:trader:cron:investment-premarket-brief' });
  db.sb.seed('mdshare_reads', { doc_id: doneExplicit, open_count: 0, max_scroll: 0, archived_at: new Date().toISOString() });
  // 9. An expired, unpinned version must never appear at all.
  await seedPaste({ expires_at: '2000-01-01T00:00:00Z', pinned: false });
  // 10. No origin at all: still shows up, just with no agent/job.
  const noOrigin = await seedPaste({});

  const r = await doc({ action: 'inbox' }, { headers: bearer(t) });
  assert.equal(r.statusCode, 200);
  const byId = (id) => [...r.body.groups.waiting, ...r.body.groups.revising, ...r.body.groups.revised, ...r.body.groups.archived].find((x) => x.id === id);

  assert.equal(byId(waitingNew).state, 'waiting');
  assert.equal(byId(waitingNew).isNew, true, 'created within 48h and never opened is "new"');
  assert.equal(byId(waitingOld).state, 'waiting');
  assert.equal(byId(waitingOld).isNew, false, 'older than 48h is still waiting, just not "new"');
  assert.equal(byId(waitingPartial).state, 'waiting', 'max_scroll 35 (<80) is still waiting');
  assert.equal(byId(archivedInferred).state, 'archived');
  assert.equal(byId(archivedInferred).done, false, 'inferred archive is not the same as an explicit done');
  assert.equal(byId(revising).state, 'revising', 'open feedback on the head wins even though it was fully read');
  assert.equal(byId(revising).openFeedbackKind, 'unclear');
  assert.equal(byId(v1), undefined, 'an older version in a live family is never its own inbox item');
  assert.equal(byId(v2).state, 'revised', 'a newer, unopened version is "revised" even with resolved feedback on its parent');
  assert.equal(byId(v2).versionNo, 2);
  assert.equal(byId(doneExplicit).state, 'archived');
  assert.equal(byId(doneExplicit).done, true, 'an explicit mark-done is reported as done, unlike an inferred archive');
  assert.equal(byId(noOrigin).agent, null);
  assert.equal(byId(noOrigin).state, 'waiting');

  // Agent/job filter keys and friendly labels are present and usable for client-side filtering.
  const scoutItem = byId(waitingNew);
  assert.equal(scoutItem.agent, 'scout');
  assert.equal(scoutItem.agentLabel, 'Scout');
  assert.equal(scoutItem.job, 'cron:territory-intel-daily');
  assert.equal(scoutItem.jobLabel, 'Territory intel');
  assert.ok(r.body.agents.includes('scout') && r.body.agents.includes('main') && r.body.agents.includes('ops') && r.body.agents.includes('trader'));
  assert.ok(r.body.jobs.includes('cron:territory-intel-daily'));

  // Digest: per-agent counts across the three active states, excluding archived.
  const scoutDigest = r.body.digest.find((d) => d.agent === 'scout');
  assert.equal(scoutDigest.waiting, 1);
  assert.equal(scoutDigest.revising, 0);
  assert.equal(scoutDigest.revised, 0);
  const mainDigest = r.body.digest.find((d) => d.agent === 'main');
  assert.ok(mainDigest.waiting >= 1 && mainDigest.revising >= 1 && mainDigest.revised >= 1, 'main has items across all three active states');
});

// ---------- M4 (adversarial review fix, 2026-12-03): an approval, a thumbs-up label and a
// reader's answer must never make a document look like it "needs revision" -- only a
// genuinely actionable row (a correction, a denial, an "approved, with notes" verdict) may put
// a document in the 'revising' group. ----------
test('inbox M4: approving a document, a thumbs-up label, or an answer never put it in "revising" -- only an actionable kind does', async () => {
  const approved = await seedPaste({ origin: 'agent:main:main' });
  db.sb.seed('mdshare_feedback', { id: `fb_${approved}a`, doc_id: approved, kind: 'verdict', verdict: 'approved', status: 'open' });

  const goodLabel = await seedPaste({ origin: 'agent:main:main' });
  db.sb.seed('mdshare_feedback', { id: `fb_${goodLabel}a`, doc_id: goodLabel, kind: 'label', label: 'good', status: 'open', quote: 'nice' });

  const answered = await seedPaste({ origin: 'agent:main:main' });
  db.sb.seed('mdshare_feedback', { id: `fb_${answered}a`, doc_id: answered, kind: 'answer', question_key: 'q-1', answer: { choice: 'A' }, status: 'open' });

  const denied = await seedPaste({ origin: 'agent:main:main' });
  db.sb.seed('mdshare_feedback', { id: `fb_${denied}a`, doc_id: denied, kind: 'verdict', verdict: 'denied', status: 'open' });

  const approvedWithNotes = await seedPaste({ origin: 'agent:main:main' });
  db.sb.seed('mdshare_feedback', { id: `fb_${approvedWithNotes}a`, doc_id: approvedWithNotes, kind: 'verdict', verdict: 'approved-with-notes', note: 'fix the title', status: 'open' });

  const tradeoffLabel = await seedPaste({ origin: 'agent:main:main' });
  db.sb.seed('mdshare_feedback', { id: `fb_${tradeoffLabel}a`, doc_id: tradeoffLabel, kind: 'label', label: 'tradeoff', status: 'open', quote: 'x' });

  const r = await doc({ action: 'inbox' }, { headers: { cookie: COOKIE } });
  assert.equal(r.statusCode, 200);
  const byId = (id) => [...r.body.groups.waiting, ...r.body.groups.revising, ...r.body.groups.revised, ...r.body.groups.archived].find((x) => x.id === id);

  assert.notEqual(byId(approved).state, 'revising', 'an approved verdict is informational, not a to-do');
  assert.notEqual(byId(goodLabel).state, 'revising', 'a 👍 label is informational, not a to-do');
  assert.notEqual(byId(answered).state, 'revising', 'a reader\'s answer is "input received", not a to-do');

  assert.equal(byId(denied).state, 'revising', 'a denied verdict still means "please revise"');
  assert.equal(byId(denied).openFeedbackKind, 'denied', 'the specific verdict, not the bare word "verdict" (the review\'s exact finding)');
  assert.equal(byId(approvedWithNotes).state, 'revising', '"approved, with notes" still means "please revise"');
  assert.equal(byId(approvedWithNotes).openFeedbackKind, 'approved-with-notes');
  assert.equal(byId(tradeoffLabel).state, 'revising', 'any label other than "good" is still actionable');
  assert.equal(byId(tradeoffLabel).openFeedbackKind, 'tradeoff', 'the specific label id, not the bare word "label"');
});

// ---------- L4 (adversarial review fix, 2026-12-03): a DRAFT answer/label/verdict must never put
// a document in "revising" -- the owner hasn't submitted it yet, so Kit hasn't seen it either.
// buildInbox()'s own feedback query is scoped to `status=eq.open` specifically (not
// `status=in.(open,draft)`), which already excludes drafts; this pins that so a future change
// can't quietly widen it back (the review's own named mutant, `inbox-counts-drafts`, SURVIVED
// verify/e2e with no test at all catching it). ----------
test('inbox L4: a document with only a DRAFT note (not yet submitted) is "waiting", never "revising"', async () => {
  const draftOnly = await seedPaste({ origin: 'agent:main:main' });
  db.sb.seed('mdshare_feedback', { id: `fb_${draftOnly}a`, doc_id: draftOnly, kind: 'note', note: 'fix the title', status: 'draft' });

  const r = await doc({ action: 'inbox' }, { headers: { cookie: COOKIE } });
  assert.equal(r.statusCode, 200);
  const byId = (id) => [...r.body.groups.waiting, ...r.body.groups.revising, ...r.body.groups.revised, ...r.body.groups.archived].find((x) => x.id === id);
  assert.equal(byId(draftOnly).state, 'waiting', 'L4: a draft is not yet real feedback -- it must never move a document into "revising"');
  assert.equal(byId(draftOnly).openFeedbackKind, null, 'no open/actionable feedback at all is reported for a draft-only document');
});

test('mutation proof (L4, inbox-counts-drafts): without the `status=eq.open` scope, a DRAFT note wrongly moves a document into "revising"', async () => {
  const { readFileSync, writeFileSync, mkdtempSync, rmSync, cpSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-l4-inbox-mut-'));
  cpSync(join(process.cwd(), 'api'), join(dir, 'api'), { recursive: true });
  try {
    const file = join(dir, 'api/_lib/activity.js');
    const src = readFileSync(file, 'utf8');
    const needle = "`doc_id=in.${inList(ids)}&status=eq.open&select=doc_id,kind,label,verdict,card_intent,answer&order=created_at.desc`,\n      `doc_id=in.${inList(ids)}&status=eq.open&select=doc_id,kind&order=created_at.desc`,";
    assert.ok(src.includes(needle), "buildInbox's own status=eq.open feedback query must exist, verbatim, to mutate");
    const replacement = "`doc_id=in.${inList(ids)}&status=in.(open,draft)&select=doc_id,kind,label,verdict,card_intent,answer&order=created_at.desc`,\n      `doc_id=in.${inList(ids)}&status=in.(open,draft)&select=doc_id,kind&order=created_at.desc`, // MUTATED: L4 inbox-counts-drafts";
    const mutated = src.replace(needle, replacement);
    assert.notEqual(mutated, src);
    writeFileSync(file, mutated);

    const { default: mutHandler } = await import(`${join(dir, 'api/doc.js')}?c=${Date.now()}-${Math.random()}`);
    const draftOnly = await seedPaste({ origin: 'agent:main:main' });
    db.sb.seed('mdshare_feedback', { id: `fb_${draftOnly}amut`, doc_id: draftOnly, kind: 'note', note: 'fix the title', status: 'draft' });
    const r = await call(mutHandler, { query: { action: 'inbox' }, headers: { cookie: COOKIE } });
    assert.equal(r.statusCode, 200, JSON.stringify(r.body));
    const byId = (id) => [...r.body.groups.waiting, ...r.body.groups.revising, ...r.body.groups.revised, ...r.body.groups.archived].find((x) => x.id === id);
    assert.equal(byId(draftOnly).state, 'revising', 'mutation proof: WITHOUT the open-only scope, a draft the owner never submitted wrongly looks like a to-do -- exactly the named mutant');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('inbox: no reads/feedback at all is not an error (every head defaults to waiting)', async () => {
  const id = await seedPaste({ origin: 'agent:main:cron:morning-brief' });
  const r = await doc({ action: 'inbox' }, { headers: { cookie: COOKIE } });
  assert.equal(r.statusCode, 200);
  const item = r.body.groups.waiting.find((x) => x.id === id);
  assert.ok(item, 'a brand-new document with no read/feedback rows at all is "waiting"');
  assert.equal(item.kind, null);
});

test('inbox: the doc_kind chip round-trips through POST /api/share', async () => {
  const t = await tok(['documents:write']);
  const create = await call(shareHandler, { method: 'POST', body: { markdown: '# Report\n\nbody', kind: 'report' }, headers: bearer(t) });
  assert.equal(create.body.kind, 'report');
  const anon = await call(shareHandler, { method: 'POST', body: { markdown: '# x', kind: 'report' } });
  assert.equal(anon.body.kind, undefined, 'kind is stored only for a trusted creator, like origin');
  assert.equal(db.sb.tables.mdshare_pastes.find((p) => p.id === anon.body.id).doc_kind, null);
  const bad = await call(shareHandler, { method: 'POST', body: { markdown: '# x', kind: 'not-a-kind' }, headers: bearer(t) });
  assert.equal(bad.statusCode, 400);
  const r = await doc({ action: 'inbox' }, { headers: { cookie: COOKIE } });
  const item = [...r.body.groups.waiting].find((x) => x.id === create.body.id);
  assert.equal(item.kind, 'report');
});

// ---------- auth matrix ----------
test('inbox/done auth matrix: owner and activity:read may list; only the owner may mark done', async () => {
  const id = await seedPaste({ origin: 'agent:main:main' });
  const actRead = await tok(['activity:read']);
  const actWrite = await tok(['activity:write']);
  const docsRead = await tok(['documents:read']);
  const legacy = await tok(undefined);

  assert.equal((await doc({ action: 'inbox' }, {})).statusCode, 401, 'anonymous: 401');
  assert.equal((await doc({ action: 'inbox' }, { headers: bearer(legacy) })).statusCode, 403, 'a legacy token has no scopes: 403');
  assert.equal((await doc({ action: 'inbox' }, { headers: bearer(docsRead) })).statusCode, 403, 'documents:read alone is not activity:read: 403');
  assert.equal((await doc({ action: 'inbox' }, { headers: bearer(actRead) })).statusCode, 200, 'activity:read may list');
  assert.equal((await doc({ action: 'inbox' }, { headers: { cookie: COOKIE } })).statusCode, 200, 'the owner session may list');

  assert.equal((await doc({ action: 'done' }, { method: 'POST', body: { id } })).statusCode, 401, 'anonymous may not mark done');
  assert.equal((await doc({ action: 'done' }, { method: 'POST', body: { id }, headers: bearer(actRead) })).statusCode, 403, 'activity:read may list but not mark done');
  assert.equal((await doc({ action: 'done' }, { method: 'POST', body: { id }, headers: bearer(actWrite) })).statusCode, 403, 'activity:write (feedback-resolve scope) is not enough either -- done is owner-only');
  const ownerDone = await doc({ action: 'done' }, { method: 'POST', body: { id }, headers: { cookie: COOKIE } });
  assert.equal(ownerDone.statusCode, 200);
  assert.equal(ownerDone.body.done, true);
  assert.equal((await doc({ action: 'done' }, { method: 'POST', body: { id: 'zzzzzzzzz0' }, headers: { cookie: COOKIE } })).statusCode, 404, 'a missing id is a 404');
});

// ---------- cross-user isolation ----------
test('inbox: another user\'s documents never appear, and done never touches another user\'s row', async () => {
  const { userCookie } = await import('./_fakedb.mjs');
  db.sb.seed('mdshare_users', { id: 2, label: 'userB', entry_hash: null, disabled: false, quota_docs_per_day: null, quota_bytes: null, sessions_valid_after: null });
  const bCookie = await userCookie(2);
  const aId = await seedPaste({ owner_id: 1, origin: 'agent:main:main' });
  const bId = await seedPaste({ owner_id: 2, origin: 'agent:main:main' });

  const aInbox = await doc({ action: 'inbox' }, { headers: { cookie: COOKIE } });
  const aIds = Object.values(aInbox.body.groups).flat().map((x) => x.id);
  assert.ok(aIds.includes(aId));
  assert.ok(!aIds.includes(bId), 'owner A never sees owner B\'s documents in the inbox');

  const bInbox = await doc({ action: 'inbox' }, { headers: { cookie: bCookie } });
  const bIds = Object.values(bInbox.body.groups).flat().map((x) => x.id);
  assert.ok(bIds.includes(bId));
  assert.ok(!bIds.includes(aId), 'owner B never sees owner A\'s documents in the inbox');

  // A tries to mark B's document done: the same 404 as a missing id, and nothing is written.
  const before = db.sb.tables.mdshare_reads.filter((r) => r.doc_id === bId).length;
  const cross = await doc({ action: 'done' }, { method: 'POST', body: { id: bId }, headers: { cookie: COOKIE } });
  assert.equal(cross.statusCode, 404);
  assert.equal(db.sb.tables.mdshare_reads.filter((r) => r.doc_id === bId).length, before, 'no row was created or changed for a document that is not A\'s');
});

// ---------- markDone write path ----------
test('markDone: upserts when no read row exists, patches archived_at when one does, and un-marks', async () => {
  const { markDone } = await import('../api/_lib/activity.js');
  const me = await asUser(1);
  const id = await seedPaste({ origin: 'agent:main:main' });
  assert.equal(db.sb.tables.mdshare_reads.find((r) => r.doc_id === id), undefined);
  await markDone(me, id, true);
  let row = db.sb.tables.mdshare_reads.find((r) => r.doc_id === id);
  assert.ok(row && row.archived_at, 'a row is created with archived_at set even though it was never opened');
  assert.equal(row.open_count, 0);
  await markDone(me, id, false);
  row = db.sb.tables.mdshare_reads.find((r) => r.doc_id === id);
  assert.equal(row.archived_at, null, 'un-marking clears archived_at without touching open_count/max_scroll');
  // A newer version of the same document is a different row with no read entry: the "done" never
  // carries forward (the inbox naturally un-archives it -- see activity.js buildInbox() comment).
  const v2 = await seedPaste({ origin: 'agent:main:main', parent_id: id, root_id: id, version_no: 2 });
  assert.equal(db.sb.tables.mdshare_reads.find((r) => r.doc_id === v2), undefined);
});

// ---------- Batch clean (2026-12-01): markDoneBulk / archiveByRule / the extended done action ----------
test('done (bulk ids): archives a mix of never-opened and already-read docs in one call, skips another owner\'s and a missing id, and undo restores exactly those ids', async () => {
  const { markDoneBulk } = await import('../api/_lib/activity.js');
  const me = await asUser(1);
  const never = await seedPaste({ origin: 'agent:main:cron:morning-brief' }); // no mdshare_reads row yet
  const partially = await seedPaste({ origin: 'agent:main:main' });
  db.sb.seed('mdshare_reads', { doc_id: partially, open_count: 1, max_scroll: 40 }); // has a row, not archived
  const alreadyDone = await seedPaste({ origin: 'agent:main:main' });
  db.sb.seed('mdshare_reads', { doc_id: alreadyDone, open_count: 1, max_scroll: 100, archived_at: new Date().toISOString() });

  db.sb.seed('mdshare_users', { id: 7, label: 'otherUser', entry_hash: null, disabled: false, quota_docs_per_day: null, quota_bytes: null, sessions_valid_after: null });
  const otherOwner = await asUser(7);
  db.sb.seed('mdshare_pastes', { id: 'other_doc01', owner_id: 7, content: '# x', title: 'not mine', expires_at: '2999-01-01T00:00:00Z' });

  const callsBefore = db.calls.length;
  const r = await markDoneBulk(me, [never, partially, alreadyDone, 'other_doc01', 'missingxxxx'], true);
  const writesDuring = db.calls.slice(callsBefore).filter((c) => c.method !== 'GET').length;
  assert.ok(writesDuring <= 2, `at most one bulk PATCH + one bulk INSERT, not one call per id (got ${writesDuring})`);

  assert.equal(r.skipped.length, 2, 'the other owner\'s id and the missing id are both skipped, not errors');
  assert.ok(r.skipped.includes('other_doc01') && r.skipped.includes('missingxxxx'));
  assert.deepEqual(new Set(r.ids), new Set([never, partially]), 'alreadyDone was already archived, so it is not reported as "changed"');
  assert.equal(r.done, 2);

  assert.ok(db.sb.tables.mdshare_reads.find((x) => x.doc_id === never)?.archived_at, 'a never-opened doc got a new reads row with archived_at set');
  assert.equal(db.sb.tables.mdshare_reads.find((x) => x.doc_id === partially).max_scroll, 40, 'the existing row\'s unrelated fields (max_scroll) are untouched by the bulk archive');
  assert.ok(db.sb.tables.mdshare_reads.find((x) => x.doc_id === partially).archived_at);
  assert.ok(db.sb.tables.mdshare_pastes.find((p) => p.id === 'other_doc01'));
  const otherReadsBefore = db.sb.tables.mdshare_reads.filter((x) => x.doc_id === 'other_doc01').length;
  assert.equal(otherReadsBefore, 0, 'the other owner\'s document was never touched');

  // Undo: re-call with exactly the changed ids and done:false restores precisely those, leaving
  // the already-done one (never included in `ids`) alone.
  const undo = await markDoneBulk(me, r.ids, false);
  assert.equal(undo.done, 2);
  assert.deepEqual(new Set(undo.ids), new Set([never, partially]));
  assert.equal(db.sb.tables.mdshare_reads.find((x) => x.doc_id === never).archived_at, null);
  assert.equal(db.sb.tables.mdshare_reads.find((x) => x.doc_id === partially).archived_at, null);
  assert.ok(db.sb.tables.mdshare_reads.find((x) => x.doc_id === alreadyDone).archived_at, 'untouched by the undo, since it was never part of the original batch\'s changed ids');
  void otherOwner;
});

test('done (bulk ids): re-archiving the same ids a second time changes nothing (idempotent, "done" count is 0)', async () => {
  const { markDoneBulk } = await import('../api/_lib/activity.js');
  const me = await asUser(1);
  const id = await seedPaste({ origin: 'agent:main:main' });
  const first = await markDoneBulk(me, [id], true);
  assert.equal(first.done, 1);
  const second = await markDoneBulk(me, [id], true);
  assert.equal(second.done, 0, 'already archived: not a change, not re-written');
  assert.deepEqual(second.ids, []);
});

test('archiveByRule: matches the exact "waiting" items buildInbox() would show, by age and agent/job, and dryRun never writes', async () => {
  const { archiveByRule, buildInbox } = await import('../api/_lib/activity.js');
  const me = await asUser(1);
  const old7 = await seedPaste({ origin: 'agent:scout:cron:territory-intel-daily', created_at: new Date(Date.now() - 10 * 86400000).toISOString() });
  const recent = await seedPaste({ origin: 'agent:scout:cron:territory-intel-daily', created_at: new Date(Date.now() - 1 * 86400000).toISOString() });
  const oldOtherAgent = await seedPaste({ origin: 'agent:ops:cron:nightly-learning-brief', created_at: new Date(Date.now() - 10 * 86400000).toISOString() });
  const oldNoOrigin = await seedPaste({ created_at: new Date(Date.now() - 10 * 86400000).toISOString() }); // no origin -> source "other"
  const alreadyArchived = await seedPaste({ origin: 'agent:scout:cron:territory-intel-daily', created_at: new Date(Date.now() - 20 * 86400000).toISOString() });
  db.sb.seed('mdshare_reads', { doc_id: alreadyArchived, open_count: 0, max_scroll: 0, archived_at: new Date().toISOString() });

  const preview = await archiveByRule(me, { days: 7, agent: 'scout', job: null, dryRun: true });
  assert.equal(preview.count, 1, 'only the old scout item is 7+ days old and still waiting (the already-archived one is not "waiting")');
  assert.deepEqual(db.sb.tables.mdshare_reads.find((r) => r.doc_id === old7), undefined, 'a dry run never writes');

  const applied = await archiveByRule(me, { days: 7, agent: 'scout', job: null, dryRun: false });
  assert.ok(applied.ids.includes(old7), 'the old scout item was archived by the rule');
  assert.ok(db.sb.tables.mdshare_reads.find((r) => r.doc_id === old7)?.archived_at);
  assert.equal(db.sb.tables.mdshare_reads.find((r) => r.doc_id === recent), undefined, 'too recent (< 7 days): left alone');
  assert.equal(db.sb.tables.mdshare_reads.find((r) => r.doc_id === oldOtherAgent), undefined, 'a different agent: left alone');

  // "整理所有未标来源的（其他）": days:0 (any age) + agent:'other' (no parsed agent at all). This
  // DB is shared across the whole test file (see other tests above), so other "other"-origin docs
  // may already exist; assert this test's own fixture is included/excluded correctly, not an
  // exact total (the same style markDone's own cross-test isolation test uses elsewhere).
  const otherRule = await archiveByRule(me, { days: 0, agent: 'other', job: null, dryRun: false });
  assert.ok(otherRule.ids.includes(oldNoOrigin), 'the no-origin item is archived by the "other" rule');
  assert.ok(db.sb.tables.mdshare_reads.find((r) => r.doc_id === oldNoOrigin)?.archived_at);
  assert.ok(!otherRule.ids.includes(oldOtherAgent), 'agent:other never matches a real, parsed agent');
  assert.equal(db.sb.tables.mdshare_reads.find((r) => r.doc_id === oldOtherAgent), undefined, 'agent:other never matches a real, parsed agent');

  const after = await buildInbox(me);
  assert.ok(!after.groups.waiting.find((x) => x.id === old7), 'the rule-archived item is no longer "waiting"');
  assert.ok(after.groups.archived.find((x) => x.id === old7));
});

test('parseArchiveRule: validates rule/days/agent/job shapes', async () => {
  const { parseArchiveRule } = await import('../api/_lib/activity.js');
  assert.ok(parseArchiveRule({ rule: 'older_than', days: 7 }).value);
  assert.ok(parseArchiveRule({ rule: 'older_than', days: 0, agent: 'other' }).value);
  assert.match(parseArchiveRule({ rule: 'not-a-rule', days: 7 }).error, /older_than/);
  assert.match(parseArchiveRule({ rule: 'older_than', days: -1 }).error, /days/);
  assert.match(parseArchiveRule({ rule: 'older_than', days: 99999 }).error, /days/);
  assert.match(parseArchiveRule({ rule: 'older_than', days: 7, agent: 'not ok!' }).error, /agent/);
  assert.match(parseArchiveRule({ rule: 'older_than', days: 7, job: 'bad job!' }).error, /job|Invalid/);
  assert.equal(parseArchiveRule({ rule: 'older_than', days: '3' }).value.days, 3, 'days coerces from a numeric string');
});

// ---------- done action: bulk shapes through the real HTTP surface, auth + cross-user isolation ----------
test('done action (bulk ids): owner-only, validates/caps ids, cross-user isolation, and the response shape', async () => {
  const a = await seedPaste({ origin: 'agent:main:main' });
  const b = await seedPaste({ origin: 'agent:main:main' });
  const actRead = await tok(['activity:read']);

  assert.equal((await doc({ action: 'done' }, { method: 'POST', body: { ids: [a, b] } })).statusCode, 401, 'anonymous: 401');
  assert.equal((await doc({ action: 'done' }, { method: 'POST', body: { ids: [a, b] }, headers: bearer(actRead) })).statusCode, 403, 'activity:read may list the inbox but not archive in bulk either');
  assert.equal((await doc({ action: 'done' }, { method: 'POST', body: { ids: [] }, headers: { cookie: COOKIE } })).statusCode, 400, 'an empty ids array is a 400, not a silent no-op');
  const tooMany = await doc({ action: 'done' }, { method: 'POST', body: { ids: Array.from({ length: 501 }, (_, i) => `id${i}`) }, headers: { cookie: COOKIE } });
  assert.equal(tooMany.statusCode, 400, 'more than 500 ids is a 400 (DONE_BULK_LIMIT)');

  const r = await doc({ action: 'done' }, { method: 'POST', body: { ids: [a, b] }, headers: { cookie: COOKIE } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.done, 2);
  assert.deepEqual(new Set(r.body.ids), new Set([a, b]));
  assert.deepEqual(r.body.skipped, []);

  // Cross-user isolation: a mix of this owner's and another owner's ids archives only the first.
  db.sb.seed('mdshare_users', { id: 8, label: 'userC', entry_hash: null, disabled: false, quota_docs_per_day: null, quota_bytes: null, sessions_valid_after: null });
  const { userCookie } = await import('./_fakedb.mjs');
  const cCookie = await userCookie(8);
  const cId = (await call(shareHandler, { method: 'POST', body: { markdown: '# c doc' }, headers: { cookie: cCookie } })).body.id;
  const mixed = await doc({ action: 'done' }, { method: 'POST', body: { ids: [a, cId] }, headers: { cookie: COOKIE } });
  assert.equal(mixed.statusCode, 200);
  assert.deepEqual(mixed.body.skipped, [cId]);
  const cStillUntouched = await doc({ action: 'done' }, { method: 'POST', body: { id: cId }, headers: { cookie: cCookie } });
  assert.equal(cStillUntouched.statusCode, 200, 'c\'s own owner can still act on it normally -- it was never written by the mixed call above');
});

test('done action (rule): dryRun previews a count, owner-only, and the applied rule matches the preview', async () => {
  const old = await seedPaste({ origin: 'agent:scout:cron:territory-intel-daily', created_at: new Date(Date.now() - 30 * 86400000).toISOString() });
  const actRead = await tok(['activity:read']);

  const anonPreview = await doc({ action: 'done' }, { method: 'POST', body: { rule: 'older_than', days: 7, dryRun: true } });
  assert.equal(anonPreview.statusCode, 401);
  assert.equal((await doc({ action: 'done' }, { method: 'POST', body: { rule: 'older_than', days: 7, dryRun: true }, headers: bearer(actRead) })).statusCode, 403);

  const badRule = await doc({ action: 'done' }, { method: 'POST', body: { rule: 'nonsense' }, headers: { cookie: COOKIE } });
  assert.equal(badRule.statusCode, 400);

  const preview = await doc({ action: 'done' }, { method: 'POST', body: { rule: 'older_than', days: 7, agent: 'scout', dryRun: true }, headers: { cookie: COOKIE } });
  assert.equal(preview.statusCode, 200);
  assert.equal(preview.body.count, 1);
  assert.equal(db.sb.tables.mdshare_reads.find((r) => r.doc_id === old), undefined, 'the preview did not write anything');

  const apply = await doc({ action: 'done' }, { method: 'POST', body: { rule: 'older_than', days: 7, agent: 'scout' }, headers: { cookie: COOKIE } });
  assert.equal(apply.statusCode, 200);
  assert.equal(apply.body.done, 1);
  assert.deepEqual(apply.body.ids, [old]);
  assert.ok(db.sb.tables.mdshare_reads.find((r) => r.doc_id === old)?.archived_at);
});
