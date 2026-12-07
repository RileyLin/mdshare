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

test('end-to-end: 3 chat corrections across 2 sessions produce exactly one proposal, with an all-chat visual marker', async () => {
  const o = await freshOwner();
  await recordCorrections(o.token, 3, { label: 'long', sessions: ['tg:a', 'tg:a', 'tg:b'] });
  const propose = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(propose.statusCode, 200, JSON.stringify(propose.body));
  assert.equal(propose.body.created.length, 1, JSON.stringify(propose.body));
  const me = await asUser(o.uid);
  const [proposalsDoc] = await selectOwned('mdshare_pastes', me, `id=eq.${propose.body.doc}&select=content`);
  assert.match(proposalsDoc.content, /仅来自聊天记录/, 'an all-chat proposal is visually marked');
  assert.match(proposalsDoc.content, /来自聊天/, 'evidence lines are labelled "来自聊天"');
  assert.doesNotMatch(proposalsDoc.content, /来自文档/, 'no page evidence exists, so no "来自文档" label should appear');
});

test('end-to-end: mixing chat + page evidence shows BOTH origin labels, and no all-chat marker', async () => {
  const o = await freshOwner();
  const docId = seedPaste({ owner_id: o.uid, title: 'Weekly Brief' });
  await recordCorrections(o.token, 2, { label: 'offtopic', sessions: ['tg:x', 'tg:y'] });
  const pageLabel = await doc({ action: 'feedback' }, { method: 'POST', body: { id: docId, label: 'offtopic', quote: 'a page passage', source: 'page' }, headers: { cookie: o.cookie } });
  assert.equal(pageLabel.statusCode, 200, JSON.stringify(pageLabel.body));
  const propose = await doc({ action: 'rules' }, { method: 'POST', body: { propose: true }, headers: { cookie: o.cookie } });
  assert.equal(propose.body.created.length, 1, JSON.stringify(propose.body));
  const me = await asUser(o.uid);
  const [proposalsDoc] = await selectOwned('mdshare_pastes', me, `id=eq.${propose.body.doc}&select=content`);
  assert.match(proposalsDoc.content, /来自聊天/);
  assert.match(proposalsDoc.content, /来自文档 Weekly Brief/);
  assert.doesNotMatch(proposalsDoc.content, /仅来自聊天记录/, 'this proposal has real document evidence -- never marked all-chat');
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
    const needle = "  let docId = value.doc_id;\n  if (docId) {\n    const { row, dbError } = await readOwned('mdshare_pastes', me, docId, 'id');\n    if (dbError) return { error: 'Temporarily unavailable' };\n    if (!row) return { error: 'doc_id not found, expired, or not your own document' };\n  } else {";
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
