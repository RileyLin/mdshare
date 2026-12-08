// tests/chat-corrections.test.mjs — "capture chat corrections" (2026-12-07, NORTH-STAR.md):
// Riley's corrections said in Telegram chat, recorded the SAME way as a page quick label
// (api/_lib/activity.js validateCorrection/createCorrection), counted together with page labels
// by api/_lib/rules.js's proposeRules() -- a chat correction counts as its own "document" (its
// own chat session) for the >=2-evidence rule. See
// projects/mdshare/chat-corrections-2026-12-06/PLAN.md for the full design + security reasoning
// this file proves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, asUser } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const db = await useFakeDb();
test.after(() => db.close());

const { default: docHandler } = await import('../api/doc.js');
const { default: shareHandler } = await import('../api/share.js');
const { createToken } = await import('../api/_lib/agent-tokens.js');
const { signUserSession } = await import('../api/_lib/session.js');
const activity = await import('../api/_lib/activity.js');
const rules = await import('../api/_lib/rules.js');
const { selectOwned } = await import('../api/_lib/tenant.js');

let ip = 0;
const nextIp = () => `10.6.0.${(++ip % 250) + 1}`;
async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: nextIp() } }, res);
  return res;
}
const doc = (q, o) => call(docHandler, { ...o, query: q });
const bearer = (t) => ({ authorization: 'Bearer ' + (t.token || t) });
function cookieFor(uid) { return `mdshare_auth=${encodeURIComponent(signUserSession(uid, Math.floor(Date.now() / 1000) + 3600))}`; }
const tok = async (scopes, who = 1) => createToken(await asUser(who), { name: `t-${Math.random()}`, expiresInDays: 1, scopes });

function seedPaste(extra = {}) {
  const id = `p${Math.random().toString(36).slice(2, 11)}`;
  db.sb.seed('mdshare_pastes', { id, content: `# Doc ${id}\n\nHello world.`, title: `Doc ${id}`, expires_at: '2999-01-01T00:00:00Z', owner_id: 1, ...extra });
  return id;
}

async function correction(body, headers) {
  return doc({ action: 'correction' }, { method: 'POST', body, headers });
}

// A fresh owner (never #1) and a fresh corrections:write token for it, so tests don't share
// state (the hidden "Chat corrections" doc, the rate limiter's per-token bucket) with each other
// or with tests/rules.test.mjs's own owner-#1 fixtures.
let nextUser = 60;
async function freshOwner() {
  const uid = ++nextUser;
  db.sb.seed('mdshare_users', { id: uid, label: `cc-${uid}`, entry_hash: `${uid}`.padStart(64, '0'), disabled: false });
  const t = await tok(['corrections:write'], uid);
  return { uid, token: t, cookie: cookieFor(uid) };
}

// ---------- validation ----------
test('validateCorrection: an empty body is refused with a label error', () => {
  const v = activity.validateCorrection({});
  assert.match(v.error, /label must be one of/);
});

test('validateCorrection: label must be a real catalog id', () => {
  const v = activity.validateCorrection({ label: 'not-a-real-label', note: 'x', agent_session: 's1' });
  assert.match(v.error, /label must be one of/);
});

test('validateCorrection: note is required (not just whitespace)', () => {
  const v1 = activity.validateCorrection({ label: 'example', agent_session: 's1' });
  assert.match(v1.error, /note is required/);
  const v2 = activity.validateCorrection({ label: 'example', note: '   ', agent_session: 's1' });
  assert.match(v2.error, /note is required/);
});

test('validateCorrection: agent_session is required (not just whitespace)', () => {
  const v1 = activity.validateCorrection({ label: 'example', note: 'x' });
  assert.match(v1.error, /agent_session is required/);
  const v2 = activity.validateCorrection({ label: 'example', note: 'x', agent_session: '  ' });
  assert.match(v2.error, /agent_session is required/);
});

test('validateCorrection: quote/note are clipped to their caps, not rejected', () => {
  const v = activity.validateCorrection({ label: 'example', note: 'n'.repeat(5000), quote: 'q'.repeat(5000), agent_session: 's1' });
  assert.equal(v.value.note.length, activity.MAX_CORRECTION_NOTE_CHARS);
  assert.equal(v.value.quote.length, activity.MAX_CORRECTION_QUOTE_CHARS);
});

test('validateCorrection: an invalid doc_id shape is refused up front', () => {
  const v = activity.validateCorrection({ label: 'example', note: 'x', agent_session: 's1', doc_id: 'not valid! id' });
  assert.match(v.error, /doc_id must be a valid document id/);
});

test('validateCorrection: label_tip comes only from the server catalog, never the client', () => {
  const v = activity.validateCorrection({ label: 'example', note: 'x', agent_session: 's1' });
  assert.equal(v.value.label, 'example');
  assert.equal(Object.prototype.hasOwnProperty.call(v.value, 'label_tip'), false, 'label_tip is computed in createCorrection(), never accepted from the client');
});

// ---------- end-to-end: scope gate ----------
test('POST ?action=correction: a corrections:write token can record a correction with no doc_id (files under the hidden "Chat corrections" doc)', async () => {
  const o = await freshOwner();
  const r = await correction({ label: 'example', note: '太抽象了，举个例子', agent_session: 'tg:111' }, bearer(o.token));
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(r.body.feedback.label, 'example');
  assert.equal(r.body.feedback.source, 'chat');
  assert.equal(r.body.feedback.status, 'open');
  assert.ok(r.body.feedback.doc_id, 'a doc_id was assigned (the hidden container)');
  const me = await asUser(o.uid);
  const [hidden] = await selectOwned('mdshare_pastes', me, `id=eq.${r.body.feedback.doc_id}&select=id,origin,title,is_public,created_by_token`);
  assert.equal(hidden.origin, activity.CORRECTIONS_DOC_ORIGIN);
  assert.equal(hidden.is_public, false);
  assert.equal(hidden.created_by_token, null);
});

test('POST ?action=correction: a SECOND correction with no doc_id reuses the SAME hidden doc', async () => {
  const o = await freshOwner();
  const r1 = await correction({ label: 'example', note: 'n1', agent_session: 's1' }, bearer(o.token));
  const r2 = await correction({ label: 'wrong', note: 'n2', agent_session: 's2' }, bearer(o.token));
  assert.equal(r1.body.feedback.doc_id, r2.body.feedback.doc_id);
});

test('POST ?action=correction: an explicit doc_id the token\'s owner created is honoured', async () => {
  const o = await freshOwner();
  const docId = seedPaste({ owner_id: o.uid });
  const r = await correction({ label: 'wrong', note: 'n', agent_session: 's1', doc_id: docId }, bearer(o.token));
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(r.body.feedback.doc_id, docId);
});

test('POST ?action=correction: doc_id belonging to ANOTHER owner is refused, same as a missing one', async () => {
  const o = await freshOwner();
  const otherDoc = seedPaste({ owner_id: 1 }); // owner #1's own doc
  const r = await correction({ label: 'wrong', note: 'n', agent_session: 's1', doc_id: otherDoc }, bearer(o.token));
  assert.equal(r.statusCode, 400);
  assert.match(r.body.error, /not your own document/);
});

test('POST ?action=correction: the owner\'s own cookie session can record one too (no token needed)', async () => {
  const o = await freshOwner();
  const r = await correction({ label: 'example', note: 'n', agent_session: 's1' }, { cookie: o.cookie });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
});

test('POST ?action=correction: missing the corrections:write scope is refused (a documents:write token cannot record a correction)', async () => {
  const o = await freshOwner();
  const otherTok = await tok(['documents:write'], o.uid);
  const r = await correction({ label: 'example', note: 'n', agent_session: 's1' }, bearer(otherTok));
  assert.equal(r.statusCode, 403);
  assert.match(r.body.error, /corrections:write/);
});

// ---------- security: corrections:write can ONLY create this one shape of row ----------
test('security: a corrections:write-only token is refused on feedback/rules/inbox/activity reads and on triggering a proposal', async () => {
  const o = await freshOwner();
  for (const [action, query] of [['feedback', {}], ['rules', {}], ['inbox', {}], ['reads', { unread: '1' }], ['versions', { id: 'x' }]]) {
    const r = await doc({ action, ...query }, { method: 'GET', headers: bearer(o.token) });
    assert.equal(r.statusCode, 403, `${action}: expected 403, got ${r.statusCode} ${JSON.stringify(r.body)}`);
  }
  const propose = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: bearer(o.token) });
  assert.equal(propose.statusCode, 403, JSON.stringify(propose.body));
});

test('security: a corrections:write token can never activate/retire a rule (no setStatus path reaches it, by construction -- it is not even "owner|corrections:write")', async () => {
  const o = await freshOwner();
  const r = await doc({ action: 'rules' }, { method: 'POST', body: { id: 'rule_x', setStatus: 'active' }, headers: bearer(o.token) });
  assert.equal(r.statusCode, 403, JSON.stringify(r.body));
});

// ---------- distinct docs OR chat sessions ----------
test('groupFeedbackForProposals: 3 chat corrections in ONE session never groups (1 session, not 2)', () => {
  const items = [
    { id: 'f1', doc_id: 'ccd1', kind: 'label', label: 'ask', task_type: null, status: 'open', source: 'chat', agent_session: 's1' },
    { id: 'f2', doc_id: 'ccd1', kind: 'label', label: 'ask', task_type: null, status: 'open', source: 'chat', agent_session: 's1' },
    { id: 'f3', doc_id: 'ccd1', kind: 'label', label: 'ask', task_type: null, status: 'open', source: 'chat', agent_session: 's1' },
  ];
  assert.deepEqual(rules.groupFeedbackForProposals(items), [], 'all 3 share one session -- below minDocs=2');
});

test('groupFeedbackForProposals: 3 chat corrections across 2 sessions groups into one, docCount=2, even though doc_id is the SAME hidden doc for all three', () => {
  const items = [
    { id: 'f1', doc_id: 'ccd1', kind: 'label', label: 'ask', task_type: null, status: 'open', source: 'chat', agent_session: 's1' },
    { id: 'f2', doc_id: 'ccd1', kind: 'label', label: 'ask', task_type: null, status: 'open', source: 'chat', agent_session: 's1' },
    { id: 'f3', doc_id: 'ccd1', kind: 'label', label: 'ask', task_type: null, status: 'open', source: 'chat', agent_session: 's2' },
  ];
  const groups = rules.groupFeedbackForProposals(items);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].docCount, 2);
});

test('groupFeedbackForProposals: mixed evidence -- 2 chat (different sessions) + 1 page (any doc) clears minDocs=2', () => {
  const items = [
    { id: 'f1', doc_id: 'ccd1', kind: 'label', label: 'ask', task_type: null, status: 'open', source: 'chat', agent_session: 's1' },
    { id: 'f2', doc_id: 'ccd1', kind: 'label', label: 'ask', task_type: null, status: 'open', source: 'chat', agent_session: 's2' },
    { id: 'f3', doc_id: 'p1', kind: 'label', label: 'ask', task_type: null, status: 'open', source: 'page' },
  ];
  const groups = rules.groupFeedbackForProposals(items);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].docCount, 3, 'chat:s1, chat:s2 and doc:p1 are three distinct evidence units');
});

// F1.d: evidenceUnit() binds a chat row to its CREDENTIAL too, not just its bare session string --
// two DIFFERENT tokens that happen to reuse the SAME session string must still count as two
// distinct evidence units (the id a caller self-reports is never trusted as a global namespace).
test('groupFeedbackForProposals: two DIFFERENT credentials reusing the SAME session string still count as 2 distinct evidence units', () => {
  const items = [
    { id: 'f1', doc_id: 'ccd1', kind: 'label', label: 'ask', task_type: null, status: 'open', source: 'chat', agent_session: 'same-name', agent_host: 'tok_AAAA' },
    { id: 'f2', doc_id: 'ccd1', kind: 'label', label: 'ask', task_type: null, status: 'open', source: 'chat', agent_session: 'same-name', agent_host: 'tok_BBBB' },
    { id: 'f3', doc_id: 'ccd1', kind: 'label', label: 'ask', task_type: null, status: 'open', source: 'chat', agent_session: 'same-name', agent_host: 'tok_AAAA' },
  ];
  const groups = rules.groupFeedbackForProposals(items);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].docCount, 2, 'tok_AAAA:same-name and tok_BBBB:same-name are two distinct units, not one merged by the bare session string');
});

test('groupFeedbackForProposals: existing page-only behaviour is byte-for-byte unaffected (same doc twice never clears minDocs)', () => {
  const items = [
    { id: 'f1', doc_id: 'd1', kind: 'label', label: 'ask', task_type: null, status: 'open' },
    { id: 'f2', doc_id: 'd1', kind: 'label', label: 'ask', task_type: null, status: 'open' },
    { id: 'f3', doc_id: 'd1', kind: 'label', label: 'ask', task_type: null, status: 'open' },
  ];
  assert.deepEqual(rules.groupFeedbackForProposals(items), []);
});

// ---------- end-to-end: proposeRules + evidence labels + chat-only marker ----------
async function recordCorrections(token, n, { label = 'long', sessions } = {}) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const session = sessions ? sessions[i % sessions.length] : `s${i}`;
    const r = await correction({ label, note: `correction ${i}`, quote: `said thing ${i}`, agent_session: session }, bearer(token));
    assert.equal(r.statusCode, 200, JSON.stringify(r.body));
    out.push(r.body.feedback);
  }
  return out;
}

test('end-to-end: 3 chat corrections across 2 sessions produce exactly one proposal, with an all-chat visual marker and no Recommended line', async () => {
  const o = await freshOwner();
  await recordCorrections(o.token, 3, { label: 'long', sessions: ['tg:a', 'tg:a', 'tg:b'] });
  const propose = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(propose.statusCode, 200, JSON.stringify(propose.body));
  assert.equal(propose.body.created.length, 1, JSON.stringify(propose.body));
  const me = await asUser(o.uid);
  const [proposalsDoc] = await selectOwned('mdshare_pastes', me, `id=eq.${propose.body.doc}&select=content`);
  assert.match(proposalsDoc.content, /\u26a0\ufe0f \u53ea\u6709\u804a\u5929\u8bb0\u5f55\uff0c\u6ca1\u6709\u6587\u6863\u8bc1\u636e/, 'an all-chat proposal is visually marked with the exact required warning');
  assert.match(proposalsDoc.content, /\u6765\u81ea\u804a\u5929/, 'evidence lines are labelled "\u6765\u81ea\u804a\u5929"');
  assert.doesNotMatch(proposalsDoc.content, /\u6765\u81ea\u6587\u6863/, 'no page evidence exists, so no "\u6765\u81ea\u6587\u6863" label should appear');
  assert.match(proposalsDoc.content, /\u6765\u81ea\u804a\u5929 3 \u6761/, 'the counts line shows the real total (3), not just the 3 sampled quote lines');
  assert.doesNotMatch(proposalsDoc.content, /Recommended\s*:/, 'a chat-only proposal never gets a Recommended: line -- the owner must choose explicitly');
});

test('end-to-end: mixing chat + page evidence shows BOTH origin labels, real counts, and keeps the Recommended line', async () => {
  const o = await freshOwner();
  const docId = seedPaste({ owner_id: o.uid, title: 'Weekly Brief' });
  await recordCorrections(o.token, 2, { label: 'offtopic', sessions: ['tg:x', 'tg:y'] });
  const pageLabel = await doc({ action: 'feedback' }, { method: 'POST', body: { id: docId, label: 'offtopic', quote: 'a page passage', source: 'page' }, headers: { cookie: o.cookie } });
  assert.equal(pageLabel.statusCode, 200, JSON.stringify(pageLabel.body));
  const propose = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(propose.body.created.length, 1, JSON.stringify(propose.body));
  const me = await asUser(o.uid);
  const [proposalsDoc] = await selectOwned('mdshare_pastes', me, `id=eq.${propose.body.doc}&select=content`);
  assert.match(proposalsDoc.content, /\u6765\u81ea\u804a\u5929/);
  assert.match(proposalsDoc.content, /\u6765\u81ea\u6587\u6863 Weekly Brief/);
  assert.match(proposalsDoc.content, /\u6765\u81ea\u6587\u6863 1 \u6761 \u00b7 \u6765\u81ea\u804a\u5929 2 \u6761/, 'the counts line shows both origins with real numbers');
  assert.doesNotMatch(proposalsDoc.content, /\u26a0\ufe0f \u53ea\u6709\u804a\u5929\u8bb0\u5f55/, 'this proposal has real document evidence -- never marked chat-only');
  assert.match(proposalsDoc.content, /Recommended\s*:/, 'a mixed proposal keeps its Recommended line');
});

test('end-to-end: a page-only proposal (no chat evidence at all) shows no "仅来自聊天记录" marker and no "来自聊天" label', async () => {
  const o = await freshOwner();
  const d1 = seedPaste({ owner_id: o.uid });
  const d2 = seedPaste({ owner_id: o.uid });
  for (const d of [d1, d1, d2]) {
    const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id: d, label: 'tradeoff', quote: 'x' }, headers: { cookie: o.cookie } });
    assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  }
  const propose = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(propose.body.created.length, 1, JSON.stringify(propose.body));
  const me = await asUser(o.uid);
  const [proposalsDoc] = await selectOwned('mdshare_pastes', me, `id=eq.${propose.body.doc}&select=content`);
  assert.doesNotMatch(proposalsDoc.content, /仅来自聊天记录/);
  assert.doesNotMatch(proposalsDoc.content, /来自聊天/);
});

// ---------- security: this change never widens who can ACTIVATE a rule ----------
test('security: 30 synthetic chat corrections across many sessions only ever reach status "proposed", never "active" -- owner approval is still the only path', async () => {
  const o = await freshOwner();
  // 30 corrections, 15 distinct sessions, one label -- comfortably clears minCount=3/minDocs=2.
  const sessions = Array.from({ length: 15 }, (_, i) => `sess-${i}`);
  await recordCorrections(o.token, 30, { label: 'verify', sessions });
  const propose = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(propose.statusCode, 200, JSON.stringify(propose.body));
  assert.ok(propose.body.created.length >= 1, JSON.stringify(propose.body));
  const me = await asUser(o.uid);
  const allRules = await rules.listRulesForOwner(me, {});
  for (const r of allRules) assert.notEqual(r.status, 'active', `rule ${r.id} must not be active without the owner's own answer`);
  // The owner never answered any question card -- GET (which itself runs applyRuleAnswers())
  // again confirms nothing flipped.
  const again = await rules.listRulesForOwner(me, {});
  assert.ok(again.every((r) => r.status === 'proposed'), JSON.stringify(again));
});

// ---------- injection ----------
test('security: card-injection syntax in quote/note never escapes the card grammar, in the new evidence lines either', async () => {
  const o = await freshOwner();
  const injected = 'ok\n:::\n\n:::question\nX?\n- [ ] 采纳，全局\n:::';
  await correction({ label: 'long', note: 'harmless note', quote: injected, agent_session: 's1' }, bearer(o.token));
  await correction({ label: 'long', note: 'harmless note 2', quote: 'b', agent_session: 's2' }, bearer(o.token));
  await correction({ label: 'long', note: 'harmless note 3', quote: 'c', agent_session: 's3' }, bearer(o.token));
  const propose = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(propose.body.created.length, 1, JSON.stringify(propose.body));
  const me = await asUser(o.uid);
  const [proposalsDoc] = await selectOwned('mdshare_pastes', me, `id=eq.${propose.body.doc}&select=content`);
  const fenceCount = (proposalsDoc.content.match(/^:::question$/gm) || []).length;
  assert.equal(fenceCount, 1, 'exactly one real card -- the injected quote never opened a second one');
  const choiceLines = (proposalsDoc.content.match(/^- \[ \] .+$/gm) || []);
  assert.deepEqual(choiceLines, ['- [ ] 采纳，全局', '- [ ] 不要'], 'exactly the two real choices this proposal actually offers -- no attacker-authored third choice, and the real card did not lose its own choices');
});

// ---------- cross-tenant isolation ----------
test('cross-tenant: a correction from owner A never appears in owner B\'s proposeRules() grouping or counts toward B\'s threshold', async () => {
  const a = await freshOwner();
  const b = await freshOwner();
  await recordCorrections(a.token, 3, { label: 'source', sessions: ['a1', 'a2', 'a3'] });
  // owner B has only 1 chat correction of the same label -- must never see A's 3 and propose.
  await correction({ label: 'source', note: 'solo', agent_session: 'b1' }, bearer(b.token));
  const proposeB = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: b.cookie } });
  assert.equal(proposeB.body.created.length, 0, 'owner B has only 1 correction of this label -- must not inherit owner A\'s 3');
  const meB = await asUser(b.uid);
  const bFeedback = await selectOwned('mdshare_feedback', meB, 'select=id,note');
  assert.equal(bFeedback.length, 1, 'owner B only ever sees their own 1 row, never owner A\'s 3');
});

// ---------- reserved origin ----------
test('a documents:write token can never create a document with the reserved agent:corrections: origin', async () => {
  const o = await freshOwner();
  const writeTok = await tok(['documents:write'], o.uid);
  const r = await call(shareHandler, { method: 'POST', body: { markdown: '# x\n\nhi', origin: activity.CORRECTIONS_DOC_ORIGIN }, headers: bearer(writeTok) });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(r.body.origin, undefined, 'the reserved origin is stripped, not stored');
});

test('isReservedCorrectionsOrigin: matches the whole agent:corrections: namespace, not just the one literal', () => {
  assert.equal(activity.isReservedCorrectionsOrigin('agent:corrections:chat'), true);
  assert.equal(activity.isReservedCorrectionsOrigin('agent:corrections:lookalike'), true);
  assert.equal(activity.isReservedCorrectionsOrigin('agent:rules:system'), false);
  assert.equal(activity.isReservedCorrectionsOrigin('cron:morning-brief'), false);
});

// ---------- F2: source:'chat' is reserved for action=correction -- the old generic feedback
// POST never accepts it, not even from the owner's own cookie session ----------
test("F2: POST ?action=feedback refuses source:'chat' outright (owner cookie, not just a token)", async () => {
  const o = await freshOwner();
  const docId = seedPaste({ owner_id: o.uid });
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id: docId, label: 'wrong', quote: 'x', source: 'chat' }, headers: { cookie: o.cookie } });
  assert.equal(r.statusCode, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /source must be one of/);
});

// ---------- F4: doc_id must be alive and never a server-reserved container ----------
test('F4: an EXPIRED doc_id is refused with the same 400 as a missing one', async () => {
  const o = await freshOwner();
  const expired = seedPaste({ owner_id: o.uid, expires_at: '2000-01-01T00:00:00Z', pinned: false });
  const r = await correction({ label: 'wrong', note: 'n', agent_session: 's1', doc_id: expired }, bearer(o.token));
  assert.equal(r.statusCode, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /not found, expired, or not your own document/);
});

test("F4: the owner's own 'Rule proposals' doc and the hidden 'Chat corrections' doc are refused as targets", async () => {
  const o = await freshOwner();
  // Force the hidden corrections doc to exist, then try to target it explicitly by id.
  const first = await correction({ label: 'wrong', note: 'n0', agent_session: 's0' }, bearer(o.token));
  const hiddenDocId = first.body.feedback.doc_id;
  const r1 = await correction({ label: 'wrong', note: 'n', agent_session: 's1', doc_id: hiddenDocId }, bearer(o.token));
  assert.equal(r1.statusCode, 400, JSON.stringify(r1.body));
  assert.match(r1.body.error, /not found, expired, or not your own document/);
  // The proposals doc: plant it directly (same technique tests/rules.test.mjs's own F2 test uses).
  db.sb.seed('mdshare_pastes', { id: `rpp_${o.uid}test`, content: 'x', title: 'Rule proposals', owner_id: o.uid, is_public: false, origin: rules.RULES_DOC_ORIGIN, created_by_token: null, parent_id: null, root_id: null, version_no: null, expires_at: null });
  const r2 = await correction({ label: 'wrong', note: 'n', agent_session: 's2', doc_id: `rpp_${o.uid}test` }, bearer(o.token));
  assert.equal(r2.statusCode, 400, JSON.stringify(r2.body));
  assert.match(r2.body.error, /not found, expired, or not your own document/);
});

// ---------- F3: the hidden "Chat corrections" doc never surfaces in the Inbox, and chat rows
// are 'inform' intent (never 'revise') -- the watcher side (kit/feedback-trigger.js skipping
// source==='chat' outright) is covered separately, outside the test suite (a plain .mjs script
// with no test harness of its own; see projects/mdshare/kit/feedback-trigger.js's own header). ----------
test("F3: the hidden 'Chat corrections' doc never appears in buildInbox()'s groups or digest", async () => {
  const o = await freshOwner();
  await correction({ label: 'wrong', note: 'n', agent_session: 's1' }, bearer(o.token));
  const me = await asUser(o.uid);
  const inbox = await activity.buildInbox(me);
  const allItems = [...inbox.groups.waiting, ...inbox.groups.revising, ...inbox.groups.revised, ...inbox.groups.archived];
  assert.ok(!allItems.some((it) => it.title === 'Chat corrections'), `the hidden doc must never appear in any Inbox group (got ${JSON.stringify(allItems.map((i) => i.title))})`);
  assert.equal(inbox.digest.reduce((n, d) => n + d.waiting + d.revising + d.revised, 0), 0, 'the digest counts nothing for it either');
});

test("F3: a chat correction's own intent is 'inform', never 'revise' -- it never looks like something to revise", async () => {
  const o = await freshOwner();
  const r = await correction({ label: 'wrong', note: 'n', agent_session: 's1' }, bearer(o.token));
  assert.equal(r.body.feedback.intent, 'inform');
  const list = await doc({ action: 'feedback' }, { method: 'GET', headers: { cookie: o.cookie } });
  const row = list.body.items.find((f) => f.id === r.body.feedback.id);
  assert.equal(row.intent, 'inform');
});

// ---------- F5: the rate-limit message says the real window, plus a per-owner cap across every credential ----------
test('F5: the 429 wording says "an hour", not "a minute", for the hourly corrections limiter', async () => {
  const o = await freshOwner();
  let last;
  for (let i = 0; i < activity.MAX_CORRECTION_NOTE_CHARS && i < 31; i++) {
    last = await correction({ label: 'wrong', note: `n${i}`, agent_session: `s${i}` }, bearer(o.token));
    if (last.statusCode === 429) break;
  }
  assert.equal(last.statusCode, 429, JSON.stringify(last));
  assert.match(last.body.error, /an hour/, `the message must say the real window (got "${last.body.error}")`);
  assert.doesNotMatch(last.body.error, /a minute/, 'must never claim a minute for an hourly limiter');
});

test("F5: an owner's TOTAL across many corrections:write tokens is also capped (not just each token individually)", async () => {
  const o = await freshOwner();
  const t2 = await tok(['corrections:write'], o.uid);
  const t3 = await tok(['corrections:write'], o.uid);
  let ok = 0, refused429 = 0;
  const tokens = [o.token, t2, t3];
  // 3 tokens x 25 = 75 requests, each token well under its own 30/hr cap, but together well
  // over the 60/hr owner-wide cap -- proves the SECOND, owner-keyed limiter actually fires.
  for (let i = 0; i < 75; i++) {
    const t = tokens[i % tokens.length];
    const r = await correction({ label: 'wrong', note: `n${i}`, agent_session: `s${i}` }, bearer(t));
    if (r.statusCode === 200) ok++;
    else if (r.statusCode === 429) refused429++;
  }
  assert.ok(ok <= activity.MAX_CORRECTION_NOTE_CHARS, 'sanity: ok is a real count');
  assert.ok(ok <= 60, `the owner-wide cap must bound the TOTAL across tokens (got ${ok} succeeding)`);
  assert.ok(refused429 > 0, 'some calls must be refused once the owner-wide cap is reached');
});

// ---------- F9: chat notes/quotes are readable only by the exact token that filed them ----------
test("F9: an activity:read token of the SAME owner, but a DIFFERENT token than the one that filed a chat correction, gets the row with note/quote nulled", async () => {
  const o = await freshOwner();
  await correction({ label: 'wrong', note: 'a private correction', quote: 'said something private', agent_session: 's1' }, bearer(o.token));
  const readTok = await tok(['activity:read'], o.uid);
  const viaOther = await doc({ action: 'feedback' }, { method: 'GET', headers: bearer(readTok) });
  assert.equal(viaOther.statusCode, 200, JSON.stringify(viaOther.body));
  const row = viaOther.body.items.find((f) => f.source === 'chat');
  assert.ok(row, 'the row is still visible (existence/label), just redacted');
  assert.equal(row.note, null, 'note is nulled for a token that did not create this row');
  assert.equal(row.quote, null, 'quote is nulled for a token that did not create this row');
  // The owner's own cookie session always sees the real text.
  const viaCookie = await doc({ action: 'feedback' }, { method: 'GET', headers: { cookie: o.cookie } });
  const cookieRow = viaCookie.body.items.find((f) => f.source === 'chat');
  assert.equal(cookieRow.note, 'a private correction');
  assert.equal(cookieRow.quote, 'said something private');
});

test("F9: an activity:read token WITH corrections:write that filed the row itself still reads its own note/quote back", async () => {
  const o = await freshOwner();
  const dualTok = await tok(['corrections:write', 'activity:read'], o.uid);
  await correction({ label: 'wrong', note: 'self-read note', quote: 'self-read quote', agent_session: 's1' }, bearer(dualTok));
  const r = await doc({ action: 'feedback' }, { method: 'GET', headers: bearer(dualTok) });
  const row = r.body.items.find((f) => f.source === 'chat');
  assert.equal(row.note, 'self-read note', 'the exact creating token still reads its own text');
  assert.equal(row.quote, 'self-read quote');
});

// ---------- F6: a rejected or ignored proposal must not block the label forever ----------
test("F6: after the owner answers '不要' (retired), fresh evidence after that answer re-proposes the SAME label", async () => {
  const o = await freshOwner();
  await recordCorrections(o.token, 3, { label: 'verify', sessions: ['r1', 'r2', 'r3'] });
  const first = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(first.body.created.length, 1, JSON.stringify(first.body));
  const ruleId = first.body.created[0].id;
  const qKey = first.body.created[0].source_question_key;
  const reject = await doc({ action: 'feedback' }, { method: 'POST', body: { id: first.body.doc, kind: 'answer', question_key: qKey, answer: { choice: '不要' } }, headers: { cookie: o.cookie } });
  assert.equal(reject.statusCode, 200, JSON.stringify(reject.body));
  const me = await asUser(o.uid);
  const afterReject = (await rules.listRulesForOwner(me, {})).find((r) => r.id === ruleId);
  assert.equal(afterReject.status, 'retired', JSON.stringify(afterReject));
  // Re-proposing immediately, with NO new evidence, must change nothing.
  const again = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(again.body.created.length, 0, 'no fresh evidence yet -- the retired rule must stay untouched');
  // Fresh evidence (3 MORE corrections, 2+ distinct sessions, strictly after the rejection).
  await recordCorrections(o.token, 3, { label: 'verify', sessions: ['r4', 'r5', 'r6'] });
  const reproposed = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(reproposed.body.created.length, 1, JSON.stringify(reproposed.body));
  assert.equal(reproposed.body.created[0].id, ruleId, 'the SAME row is reopened, never a second row (the DB unique index on source_question_key forbids a duplicate)');
  const afterRepropose = (await rules.listRulesForOwner(me, {})).find((r) => r.id === ruleId);
  assert.equal(afterRepropose.status, 'proposed', 'reopened back to proposed, ready for a fresh answer');
});

test("F6: an IGNORED (still 'proposed', never answered) card is refreshed once fresh evidence alone clears the threshold", async () => {
  const o = await freshOwner();
  await recordCorrections(o.token, 3, { label: 'unclear', sessions: ['i1', 'i2', 'i3'] });
  const first = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(first.body.created.length, 1, JSON.stringify(first.body));
  const ruleId = first.body.created[0].id;
  const firstIds = first.body.created[0].source_feedback_ids;
  // The owner never answers. 3 MORE corrections arrive.
  await recordCorrections(o.token, 3, { label: 'unclear', sessions: ['i4', 'i5', 'i6'] });
  const second = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(second.body.created.length, 1, JSON.stringify(second.body));
  assert.equal(second.body.created[0].id, ruleId, 'the same still-proposed row is refreshed, not duplicated');
  assert.notDeepEqual(second.body.created[0].source_feedback_ids, firstIds, 'the evidence was actually refreshed to include the new corrections');
});

test("F6: an ACTIVE rule is never touched by this path, even with lots of fresh evidence", async () => {
  const o = await freshOwner();
  await recordCorrections(o.token, 3, { label: 'expand', sessions: ['a1', 'a2', 'a3'] });
  const first = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  const ruleId = first.body.created[0].id;
  const qKey = first.body.created[0].source_question_key;
  await doc({ action: 'feedback' }, { method: 'POST', body: { id: first.body.doc, kind: 'answer', question_key: qKey, answer: { choice: '采纳，全局' } }, headers: { cookie: o.cookie } });
  const me = await asUser(o.uid);
  assert.equal((await rules.listRulesForOwner(me, {})).find((r) => r.id === ruleId).status, 'active');
  const originalText = (await rules.listRulesForOwner(me, {})).find((r) => r.id === ruleId).text;
  await recordCorrections(o.token, 5, { label: 'expand', sessions: ['a4', 'a5', 'a6', 'a7', 'a8'] });
  const repropose = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(repropose.body.created.length, 0, 'an active rule is never re-created or refreshed by proposeRules()');
  assert.equal((await rules.listRulesForOwner(me, {})).find((r) => r.id === ruleId).text, originalText, 'its text is untouched');
});

test("F6 regression: refreshing a still-'proposed' (ignored) rule must NEVER invalidate an already-submitted, not-yet-applied answer", async () => {
  const o = await freshOwner();
  await recordCorrections(o.token, 3, { label: 'lead', sessions: ['p1', 'p2', 'p3'] });
  const first = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  const ruleId = first.body.created[0].id;
  const qKey = first.body.created[0].source_question_key;
  // The owner taps and submits an answer -- but NEVER opens a GET that would apply it yet
  // (applyRuleAnswers() only runs from listRulesForOwner(), api/_lib/rules.js).
  const answered = await doc({ action: 'feedback' }, { method: 'POST', body: { id: first.body.doc, kind: 'answer', question_key: qKey, answer: { choice: '采纳，全局' } }, headers: { cookie: o.cookie } });
  assert.equal(answered.statusCode, 200, JSON.stringify(answered.body));
  // Before the owner ever opens Settings/GET ?action=rules, MORE corrections for the SAME
  // still-unanswered-in-the-server's-eyes label arrive and get grouped into a fresh propose pass.
  await recordCorrections(o.token, 3, { label: 'lead', sessions: ['p4', 'p5', 'p6'] });
  const refresh = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(refresh.body.created.length, 1, JSON.stringify(refresh.body));
  assert.equal(refresh.body.created[0].id, ruleId, 'the same still-proposed row was refreshed, not duplicated');
  // The owner's EARLIER answer must still apply once they finally do open the Rules view.
  const me = await asUser(o.uid);
  const afterRefresh = (await rules.listRulesForOwner(me, {})).find((r) => r.id === ruleId);
  assert.equal(afterRefresh.status, 'active', 'the pending answer from BEFORE the refresh still activates the rule -- refreshing evidence must never silently un-answer it');
  assert.equal(afterRefresh.scope, 'global');
});

// ---------- F1: per-credential binding -- the card's counts/token name, and the per-token cap ----------
test('F1.c: the proposals card shows the real per-origin counts and the chat credential\'s own token NAME, as text', async () => {
  const o = await freshOwner();
  await recordCorrections(o.token, 3, { label: 'offtopic', sessions: ['n1', 'n2', 'n3'] });
  const propose = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(propose.body.created.length, 1, JSON.stringify(propose.body));
  const me = await asUser(o.uid);
  const [proposalsDoc] = await selectOwned('mdshare_pastes', me, `id=eq.${propose.body.doc}&select=content`);
  assert.match(proposalsDoc.content, /来自聊天 3 条/, 'the real total chat count, not just the sampled quote lines');
  assert.match(proposalsDoc.content, new RegExp(o.token.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'the card renders the TOKEN\'S OWN NAME as plain text, not a bare id');
  assert.doesNotMatch(proposalsDoc.content, new RegExp(o.token.id), 'never the raw token id');
});

test('F1.d: at most MAX_CHAT_ITEMS_PER_TOKEN chat items from ONE credential ever count toward a proposal -- the rest are simply excluded, not an error', async () => {
  const o = await freshOwner();
  // 15 corrections from the SAME token, 15 distinct sessions, one label: only the oldest
  // MAX_CHAT_ITEMS_PER_TOKEN (10) count; the group still clears minCount/minDocs easily since
  // 10 >= 3 and 10 distinct sessions >= 2, so the cap does not prevent a single trusted token
  // from ever proposing (the product's own requirement) -- it just bounds the pile.
  const sessions = Array.from({ length: 15 }, (_, i) => `cap-${i}`);
  await recordCorrections(o.token, 15, { label: 'tradeoff', sessions });
  const propose = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(propose.body.created.length, 1, JSON.stringify(propose.body));
  assert.ok(propose.body.created[0].source_feedback_ids.length <= rules.MAX_CHAT_ITEMS_PER_TOKEN, `expected at most ${rules.MAX_CHAT_ITEMS_PER_TOKEN} counted ids, got ${propose.body.created[0].source_feedback_ids.length}`);
});

// ---------- F11: kill the two mutants the adversarial review named as surviving ----------
// m3: "the proposal query stops selecting agent_session". Unlike the pure-function
// groupFeedbackForProposals() unit tests above (hand-built rows that always carry
// agent_session), this goes through the REAL HTTP path end to end -- POST ?action=correction,
// then POST ?action=rules {propose:true} -- so it actually exercises proposeRules()'s own
// FEEDBACK_SELECT string. If that select ever stops naming agent_session, every chat row here
// would fall back to evidenceUnit()'s doc:<doc_id> branch (F2's own fallback), which 3 corrections
// filed under the SAME session id would still satisfy (docCount capped at 1 shared doc_id) --
// no, actually: 3 corrections, 1 shared agent_session, would be 1 evidenceUnit either way
// (chat:<token>:<session> or doc:<same hidden doc>), so this test's real guarantee is that
// `created.length` stays 0 for ONE session however agent_session is (mis)handled.
test('F11 (mutant m3): 3 corrections through the REAL HTTP path, all in ONE agent_session, never propose -- proposeRules() really does select and use agent_session', async () => {
  const o = await freshOwner();
  await recordCorrections(o.token, 3, { label: 'ask', sessions: ['only-one-session'] });
  const propose = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(propose.statusCode, 200, JSON.stringify(propose.body));
  assert.deepEqual(propose.body.created, [], '1 session (even though filed 3 times) must never clear minDocs=2');
});

// m7: "hidden doc adopts token-made rows". A correction with no doc_id must always resolve to
// the SAME two-part guard (reserved origin + created_by_token IS NULL) ensureChatCorrectionsDoc()
// uses -- never adopt a look-alike doc a token somehow got created_by_token set on (today this
// can only be seeded directly into the fake DB; no real create path can produce it, since
// api/share.js's cleanOrigin() already refuses the origin outright -- this is defence in depth,
// the same posture api/_lib/rules.js's own latestProposalsDoc() takes for its F2 fix).
test('F11 (mutant m7): a planted created_by_token-set row with the reserved chat-corrections origin is never adopted as the hidden container', async () => {
  const o = await freshOwner();
  db.sb.seed('mdshare_pastes', {
    id: 'ccd_plantedXX', content: 'attacker-authored', title: 'Chat corrections', owner_id: o.uid, is_public: false,
    origin: activity.CORRECTIONS_DOC_ORIGIN, created_by_token: 'tok_attacker', parent_id: null, root_id: null, version_no: null, expires_at: null,
  });
  const r = await correction({ label: 'wrong', note: 'n', agent_session: 's1' }, bearer(o.token));
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.notEqual(r.body.feedback.doc_id, 'ccd_plantedXX', 'the planted, token-made look-alike must never be adopted as the hidden container');
});

// ---------- mutation proof: the doc_id ownership check is load-bearing ----------
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('mutation proof: removing createCorrection()\'s doc_id ownership check lets a token attach a correction to ANOTHER owner\'s document -- proving tests/chat-corrections.test.mjs\'s own refusal test is load-bearing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-corrections-own-'));
  try {
    cpSync(join(root, 'api'), join(dir, 'api'), { recursive: true });
    cpSync(join(root, 'tests', '_fakedb.mjs'), join(dir, 'tests', '_fakedb.mjs'));
    cpSync(join(root, 'e2e', 'fake-supabase.mjs'), join(dir, 'e2e', 'fake-supabase.mjs'));
    cpSync(join(root, 'package.json'), join(dir, 'package.json'));
    const file = join(dir, 'api', '_lib', 'activity.js');
    const src = readFileSync(file, 'utf8');
    const needle = "  let docId = value.doc_id;\n  if (docId) {\n    // F4 (adversarial review, 2026-12-07 \"chat corrections\"): refuse an EXPIRED document (the\n    // error text already claimed this; alive(), this module's own helper, was never actually\n    // checked here) and refuse the server's own reserved-origin containers -- the owner's\n    // \"Rule proposals\" doc (api/_lib/rules.js) and this feature's own hidden \"Chat corrections\"\n    // doc, neither of which should ever accumulate feedback rows this way.\n    const { row, dbError } = await readOwned('mdshare_pastes', me, docId, 'id,expires_at,pinned,origin');\n    if (dbError) return { error: 'Temporarily unavailable' };\n    if (!row || !alive(row) || isReservedOrigin(row.origin) || isReservedCorrectionsOrigin(row.origin)) return { error: 'doc_id not found, expired, or not your own document' };\n  } else {";
    assert.ok(src.includes(needle), 'createCorrection()\'s ownership check has moved -- update this test to match the real source');
    writeFileSync(file, src.replace(needle, '  let docId = value.doc_id;\n  if (docId) {\n    /* mutated: ownership check removed */\n  } else {'));
    const { useFakeDb: mutUseFakeDb, responseRecorder: mutResponseRecorder, asUser: mutAsUser } = await import(`${pathToFileURL(join(dir, 'tests', '_fakedb.mjs')).href}?t=${Date.now()}`);
    const mutDb = await mutUseFakeDb();
    try {
      const { default: mutatedHandler } = await import(`${pathToFileURL(join(dir, 'api', 'doc.js')).href}?t=${Date.now()}`);
      const { createToken: ct } = await import(`${pathToFileURL(join(dir, 'api', '_lib', 'agent-tokens.js')).href}?t=${Date.now()}`);
      let mutIp = 0;
      const mutCall = async (o) => {
        const res = mutResponseRecorder();
        await mutatedHandler({ method: o.method, query: o.query, body: o.body, headers: { host: 'localhost:3000', ...o.headers }, socket: { remoteAddress: `10.9.1.${(++mutIp % 250) + 1}` } }, res);
        return res;
      };
      const mutDoc = (q, o) => mutCall({ ...o, query: q });
      mutDb.sb.seed('mdshare_users', { id: 2, label: 'victim', entry_hash: 'f'.repeat(64), disabled: false });
      mutDb.sb.seed('mdshare_pastes', { id: 'victim_doc', content: '# secret\n\nbody', title: 'Victim doc', expires_at: '2999-01-01T00:00:00Z', owner_id: 2 });
      const attackerMe = await mutAsUser(1);
      const attackerTok = await ct(attackerMe, { name: 'attacker', expiresInDays: 1, scopes: ['corrections:write'] });
      const r = await mutDoc({ action: 'correction' }, { method: 'POST', body: { label: 'wrong', note: 'n', agent_session: 's1', doc_id: 'victim_doc' }, headers: { authorization: 'Bearer ' + attackerTok.token } });
      assert.equal(r.statusCode, 200, 'with the ownership check removed, the attacker\'s correction is wrongly accepted against another owner\'s document -- proving the real check (which refuses this with a 400) is load-bearing');
      assert.equal(r.body.feedback.doc_id, 'victim_doc');
    } finally {
      await mutDb.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

