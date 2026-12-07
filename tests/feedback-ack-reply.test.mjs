// Live feedback loop: ack + inline reply (migration 029, 2026-12-06, "mdshare live feedback"
// PRD). Riley's own gap report: ~4 minutes of silence between a reader's feedback and the
// agent's fix, with nothing on the open page showing progress. These tests prove the server
// half:
//  - POST ?action=ack stamps ack_at/ack_note on a submitted (not draft, not already resolved/
//    dismissed) item, scoped to the owner, capped, validated.
//  - POST ?action=resolve's optional `reply` stores reply/replied_at alongside the existing
//    status/resolved_in write, without disturbing it when omitted.
//  - GET ?action=feedback returns all four new fields, with the SAME OPTIONAL_FEEDBACK_COLUMNS
//    fallback every other optional column on this table already gets (never a 500 on a database
//    that hasn't run migration 029 yet -- it just doesn't carry these fields until it has).
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, asUser } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const db = await useFakeDb();
test.after(() => db.close());

const { default: docHandler } = await import('../api/doc.js');
const { createToken } = await import('../api/_lib/agent-tokens.js');
const { signUserSession } = await import('../api/_lib/session.js');
const { ackFeedback, resolveFeedback, MAX_ACK_NOTE_CHARS, MAX_REPLY_CHARS } = await import('../api/_lib/activity.js');

let ip = 0;
const nextIp = () => `10.3.0.${++ip}`;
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

async function submitLabel(id, label = 'ask', quote = 'some claim') {
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label, quote }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  return r.body.feedback.id;
}

test('ack: stamps ack_at/ack_note on a submitted item, visible on the next GET', async () => {
  const id = await seedPaste();
  const fbId = await submitLabel(id);
  const r = await doc({ action: 'ack' }, { method: 'POST', body: { ids: [fbId], note: '看一下' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.acked, [fbId]);
  const list = await doc({ action: 'feedback', id }, { headers: { cookie: OWNER_COOKIE } });
  const item = list.body.items.find((f) => f.id === fbId);
  assert.ok(item.ack_at, 'ack_at is set');
  assert.equal(item.ack_note, '看一下');
  assert.equal(item.reply, null);
  assert.equal(item.replied_at, null);
});

test('ack: note is optional; an omitted note stores null, not undefined or the string "undefined"', async () => {
  const id = await seedPaste();
  const fbId = await submitLabel(id);
  const r = await doc({ action: 'ack' }, { method: 'POST', body: { ids: [fbId] }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === fbId);
  assert.equal(stored.ack_note, null);
  assert.ok(stored.ack_at);
});

test('ack: capped to MAX_ACK_NOTE_CHARS', async () => {
  const id = await seedPaste();
  const fbId = await submitLabel(id);
  const long = 'x'.repeat(500);
  await doc({ action: 'ack' }, { method: 'POST', body: { ids: [fbId], note: long }, headers: { cookie: OWNER_COOKIE } });
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === fbId);
  assert.equal(stored.ack_note.length, MAX_ACK_NOTE_CHARS);
});

test('ack: never touches a draft or an already-resolved/dismissed item (only status=open)', async () => {
  const id = await seedPaste();
  // a draft (never submitted)
  const draftRes = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'draft claim', draft: true }, headers: { cookie: OWNER_COOKIE } });
  const draftId = draftRes.body.feedback.id;
  const r1 = await doc({ action: 'ack' }, { method: 'POST', body: { ids: [draftId] }, headers: { cookie: OWNER_COOKIE } });
  assert.deepEqual(r1.body.acked, [], 'a draft is never acked');
  assert.equal(db.sb.tables.mdshare_feedback.find((f) => f.id === draftId).ack_at, undefined);

  // an already-resolved item
  const fbId = await submitLabel(id, 'ask', 'resolved claim');
  await doc({ action: 'resolve' }, { method: 'POST', body: { ids: [fbId], status: 'resolved' }, headers: { cookie: OWNER_COOKIE } });
  const r2 = await doc({ action: 'ack' }, { method: 'POST', body: { ids: [fbId] }, headers: { cookie: OWNER_COOKIE } });
  assert.deepEqual(r2.body.acked, [], 'an already-resolved item is never acked');
});

test('ack: owner scoping -- an agent token (or a cookie) never acks another owner\'s feedback', async () => {
  db.sb.seed('mdshare_users', { id: 2, disabled: false, sessions_valid_after: null });
  const id = await seedPaste();
  const fbId = await submitLabel(id);
  const otherCookie = `mdshare_auth=${encodeURIComponent(signUserSession(2, Math.floor(Date.now() / 1000) + 3600))}`;
  const r = await doc({ action: 'ack' }, { method: 'POST', body: { ids: [fbId] }, headers: { cookie: otherCookie } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.acked, [], 'owner 2 cannot ack owner 1\'s row');
  assert.equal(db.sb.tables.mdshare_feedback.find((f) => f.id === fbId).ack_at, undefined);
});

test('ack: refuses a missing/empty ids array and a non-string note', async () => {
  const r1 = await ackFeedback(await asUser(1), { ids: [] });
  assert.equal(r1.error, 'Missing feedback id(s)');
  const r2 = await ackFeedback(await asUser(1), { ids: ['fb_doesnotexist000'], note: 42 });
  assert.equal(r2.error, 'note must be a string');
});

test('ack: an activity:write agent token may ack; an activity:read-only token may not', async () => {
  const id = await seedPaste({ origin: 'agent:main:telegram:group:-1' });
  const fbId = await submitLabel(id);
  const me = await asUser(1);
  const writeTok = (await createToken(me, { name: 'ack-write', expiresInDays: 1, scopes: ['activity:write'] })).token;
  const readTok = (await createToken(me, { name: 'ack-read', expiresInDays: 1, scopes: ['activity:read'] })).token;
  const denied = await doc({ action: 'ack' }, { method: 'POST', body: { ids: [fbId] }, headers: bearer(readTok) });
  assert.equal(denied.statusCode, 403, JSON.stringify(denied.body));
  const ok = await doc({ action: 'ack' }, { method: 'POST', body: { ids: [fbId], note: 'on it' }, headers: bearer(writeTok) });
  assert.equal(ok.statusCode, 200, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.acked, [fbId]);
});

test('resolve: an optional reply is stored with replied_at; omitting it leaves an existing reply untouched', async () => {
  const id = await seedPaste();
  const fbId = await submitLabel(id);
  const r1 = await doc({ action: 'resolve' }, { method: 'POST', body: { ids: [fbId], status: 'resolved', reply: '改好了，谢谢' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r1.statusCode, 200, JSON.stringify(r1.body));
  let stored = db.sb.tables.mdshare_feedback.find((f) => f.id === fbId);
  assert.equal(stored.reply, '改好了，谢谢');
  assert.ok(stored.replied_at);
  assert.equal(stored.status, 'resolved');

  // Re-resolving (e.g. status: 'dismissed') without sending reply again must not clear it.
  const r2 = await doc({ action: 'resolve' }, { method: 'POST', body: { ids: [fbId], status: 'dismissed' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r2.statusCode, 200, JSON.stringify(r2.body));
  stored = db.sb.tables.mdshare_feedback.find((f) => f.id === fbId);
  assert.equal(stored.reply, '改好了，谢谢', 'omitting reply on a later resolve call never clears an earlier one');
});

test('resolve: reply is capped to MAX_REPLY_CHARS, and a non-string reply is a clean 400', async () => {
  const id = await seedPaste();
  const fbId = await submitLabel(id);
  const long = 'y'.repeat(3000);
  await doc({ action: 'resolve' }, { method: 'POST', body: { ids: [fbId], reply: long }, headers: { cookie: OWNER_COOKIE } });
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === fbId);
  assert.equal(stored.reply.length, MAX_REPLY_CHARS);

  const r = await resolveFeedback(await asUser(1), { ids: [fbId], status: 'resolved', reply: 42 });
  assert.equal(r.error, 'reply must be a string');
});

test('resolve: an empty-string reply explicitly clears reply/replied_at', async () => {
  const id = await seedPaste();
  const fbId = await submitLabel(id);
  await doc({ action: 'resolve' }, { method: 'POST', body: { ids: [fbId], reply: 'first answer' }, headers: { cookie: OWNER_COOKIE } });
  await doc({ action: 'resolve' }, { method: 'POST', body: { ids: [fbId], status: 'open', reply: '' }, headers: { cookie: OWNER_COOKIE } });
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === fbId);
  assert.equal(stored.reply, null);
  assert.equal(stored.replied_at, null);
});

test('GET ?action=feedback returns ack_at/ack_note/reply/replied_at for every item', async () => {
  const id = await seedPaste();
  const fbId = await submitLabel(id);
  await doc({ action: 'ack' }, { method: 'POST', body: { ids: [fbId], note: 'on it' }, headers: { cookie: OWNER_COOKIE } });
  const list = await doc({ action: 'feedback', id }, { headers: { cookie: OWNER_COOKIE } });
  const item = list.body.items[0];
  for (const k of ['ack_at', 'ack_note', 'reply', 'replied_at']) assert.ok(Object.prototype.hasOwnProperty.call(item, k), `GET ?action=feedback should return ${k}`);
});

test('pre-migration (029 not applied yet): GET ?action=feedback still 200s, simply omitting the four new fields -- never a 500', async () => {
  const fresh = await useFakeDb({ unknownColumns: { mdshare_feedback: ['ack_at', 'ack_note', 'reply', 'replied_at'] } });
  try {
    const id2 = `p${Math.random().toString(36).slice(2, 11)}`;
    fresh.sb.seed('mdshare_pastes', { id: id2, content: '# x\n\nHello world', title: 'x', expires_at: '2999-01-01T00:00:00Z' });
    const create = await doc({ action: 'feedback' }, { method: 'POST', body: { id: id2, label: 'ask', quote: 'Hello world' }, headers: { cookie: OWNER_COOKIE } });
    assert.equal(create.statusCode, 200, JSON.stringify(create.body));
    const list = await doc({ action: 'feedback', id: id2 }, { headers: { cookie: OWNER_COOKIE } });
    assert.equal(list.statusCode, 200, JSON.stringify(list.body));
    assert.equal(list.body.items.length, 1);
    assert.equal(list.body.items[0].ack_at, undefined, 'simply absent, not a 503, before the migration lands');
  } finally {
    await fresh.close();
  }
});
