// Adversarial review of launch P1 (account data), 2026-12-12. Each test reproduces something a reviewer tried
// against the in-memory database; the fixed ones fail on the pre-review code. See
// projects/mdshare/launch-2026-12-11/p1-account-data/REVIEW.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, userCookie } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
delete process.env.OPENAI_API_KEY;

const db = await useFakeDb();
const { default: auth } = await import('../api/auth.js');
const { removeObject } = await import('../api/_lib/storage.js');
test.after(() => db.close());

let ipN = 0;
async function call(method, query, { cookie, bearer, body, headers = {} } = {}) {
  const req = { method, query, body, headers: { ...(cookie ? { cookie } : {}), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers }, socket: { remoteAddress: `10.8.${Math.floor(++ipN / 250)}.${ipN % 250}` } };
  const res = { statusCode: 200, headers: {}, body: undefined, headersSent: false,
    status(c) { res.statusCode = c; return res; }, setHeader(n, v) { res.headers[n.toLowerCase()] = v; }, getHeader(n) { return res.headers[n.toLowerCase()]; },
    json(v) { res.headersSent = true; res.body = v; return res; }, send(v) { res.headersSent = true; res.body = v; return res; }, end() { return res; } };
  await auth(req, res);
  return res;
}
const DELETE = { confirm: 'delete my account' };
const FUTURE = '2999-01-01T00:00:00Z';

test('R-1 (fixed) a write that lands after the sweep leaves the account open with a retryable 502, not a bare 500', async () => {
  db.sb.reset();
  db.sb.seed('mdshare_users', { id: 33, label: 'V', disabled: false });
  db.sb.seed('mdshare_pastes', { id: 'p33', owner_id: 33, title: 't', content: 'x', expires_at: FUTURE });
  const cookie = await userCookie(33);
  const realFetch = global.fetch;
  let injected = false;
  global.fetch = async (url, opts = {}) => {
    // an agent or a second tab writes right before the users row is deleted: the foreign keys refuse it
    if (!injected && opts.method === 'DELETE' && /\/rest\/v1\/mdshare_users\?/.test(String(url))) {
      injected = true;
      db.sb.seed('mdshare_pastes', { id: 'racer', owner_id: 33, title: 'r', content: 'x', expires_at: FUTURE });
    }
    return realFetch(url, opts);
  };
  try {
    const first = await call('POST', { action: 'delete-account' }, { cookie, body: DELETE });
    assert.equal(first.statusCode, 502, JSON.stringify(first.body));
    assert.match(first.body.error, /try again/i);
    assert.equal(first.headers['set-cookie'], undefined, 'still signed in');
    assert.ok(db.sb.tables.mdshare_users.find((u) => u.id === 33), 'account kept so the user can retry');
    const retry = await call('POST', { action: 'delete-account' }, { cookie, body: DELETE });
    assert.equal(retry.statusCode, 200, JSON.stringify(retry.body));
    assert.equal(db.sb.tables.mdshare_pastes.filter((r) => r.owner_id === 33).length, 0);
    assert.equal(db.sb.tables.mdshare_users.find((u) => u.id === 33), undefined);
  } finally { global.fetch = realFetch; }
});

test('R-2 (fixed) removeObject: a Storage version that answers 400 "not found" for a missing file does not block a retry; real errors still do', async () => {
  const realUrl = process.env.SUPABASE_URL;
  process.env.SUPABASE_URL = 'http://storage.invalid';
  const realFetch = global.fetch;
  const answer = (status, text) => { global.fetch = async () => ({ ok: status >= 200 && status < 300, status, text: async () => text }); };
  try {
    answer(200, '{}'); assert.equal(await removeObject('media/a.png'), true);
    answer(404, '{"message":"Object not found"}'); assert.equal(await removeObject('media/a.png'), true);
    answer(400, '{"statusCode":"404","error":"not_found","message":"Object not found"}'); assert.equal(await removeObject('media/a.png'), true);
    answer(400, '{"message":"Invalid request"}'); assert.equal(await removeObject('media/a.png'), false);
    answer(500, 'boom'); assert.equal(await removeObject('media/a.png'), false);
    answer(401, 'nope'); assert.equal(await removeObject('media/a.png'), false);
    global.fetch = async () => { throw new Error('network'); }; assert.equal(await removeObject('media/a.png'), false);
    await assert.rejects(() => removeObject('../other-bucket/x'), 'a path outside the bucket is never sent');
  } finally { global.fetch = realFetch; process.env.SUPABASE_URL = realUrl; }
});

test('R-3 a deleted account\'s old cookie cannot write anything, and cannot mint rows for the freed id', async () => {
  db.sb.reset();
  db.sb.seed('mdshare_users', { id: 34, label: 'V', disabled: false });
  db.sb.seed('mdshare_pastes', { id: 'p34', owner_id: 34, title: 't', content: 'x', expires_at: FUTURE });
  const cookie = await userCookie(34);
  assert.equal((await call('POST', { action: 'delete-account' }, { cookie, body: DELETE })).statusCode, 200);
  const before = JSON.stringify(db.sb.tables);
  assert.equal((await call('POST', { action: 'delete-account' }, { cookie, body: DELETE })).statusCode, 401, 'second delete with the dead cookie');
  assert.equal((await call('GET', { action: 'export' }, { cookie })).statusCode, 401);
  assert.equal((await call('POST', { action: 'entry-link' }, { cookie })).statusCode, 401);
  assert.equal((await call('POST', { action: 'disable-user' }, { cookie, body: { user_id: 1, disabled: true } })).statusCode, 401);
  assert.equal(JSON.stringify(db.sb.tables), before, 'nothing changed');
});

test('R-4 CSRF: a form or fetch from another site, in every header combination a browser can send, deletes nothing', async () => {
  db.sb.reset();
  db.sb.seed('mdshare_users', { id: 35, label: 'V', disabled: false });
  db.sb.seed('mdshare_pastes', { id: 'p35', owner_id: 35, title: 't', content: 'x', expires_at: FUTURE });
  const cookie = await userCookie(35);
  for (const site of ['cross-site', 'same-site']) {
    // text/plain body (what a cross-site <form enctype=text/plain> sends) as a string, plus the JSON form
    for (const body of ['{"confirm":"delete my account"}', DELETE, { action: 'delete-account', confirm: 'delete my account' }]) {
      const r = await call('POST', { action: 'delete-account' }, { cookie, body, headers: { 'sec-fetch-site': site } });
      assert.equal(r.statusCode, 403, `${site}: ${JSON.stringify(body)}`);
    }
    const viaBody = await call('POST', {}, { cookie, body: { action: 'delete-account', confirm: 'delete my account' }, headers: { 'sec-fetch-site': site } });
    assert.equal(viaBody.statusCode, 403, `${site}: action in the body`);
  }
  // no cookie (SameSite=Lax withholds it on a cross-site POST): nothing to act on
  assert.equal((await call('POST', { action: 'delete-account' }, { body: DELETE, headers: { 'sec-fetch-site': 'none' } })).statusCode, 401);
  // a GET never deletes
  const get = await call('GET', { action: 'delete-account' }, { cookie });
  assert.ok(!(get.body && get.body.deleted), 'a GET never deletes');
  assert.equal(db.sb.tables.mdshare_pastes.filter((r) => r.owner_id === 35).length, 1);
  assert.ok(db.sb.tables.mdshare_users.find((u) => u.id === 35));
  const sessionCookie = (await import('../api/_lib/session.js')).buildSessionCookieHeader('x', 60);
  assert.match(sessionCookie, /SameSite=Lax/, 'the session cookie that makes these refusals sufficient');
});

test('R-5 the second of two simultaneous deletes is harmless', async () => {
  db.sb.reset();
  db.sb.seed('mdshare_users', { id: 36, label: 'V', disabled: false });
  db.sb.seed('mdshare_users', { id: 37, label: 'W', disabled: false });
  for (const u of [36, 37]) db.sb.seed('mdshare_pastes', { id: `p${u}`, owner_id: u, title: 't', content: 'x', expires_at: FUTURE });
  const cookie = await userCookie(36);
  const [a, b] = await Promise.all([call('POST', { action: 'delete-account' }, { cookie, body: DELETE }), call('POST', { action: 'delete-account' }, { cookie, body: DELETE })]);
  assert.ok([200, 401].includes(a.statusCode) && [200, 401].includes(b.statusCode), `${a.statusCode}/${b.statusCode}`);
  assert.equal(db.sb.tables.mdshare_pastes.filter((r) => r.owner_id === 36).length, 0);
  assert.equal(db.sb.tables.mdshare_pastes.filter((r) => r.owner_id === 37).length, 1, 'W untouched');
  assert.ok(db.sb.tables.mdshare_users.find((u) => u.id === 37));
});

test('R-6 (documented, not fixed) an agent token with documents:write can mint an entry link, open it and delete the account', async () => {
  // The token-vs-cookie rule keeps a token from calling delete-account itself, but the existing entry-link flow
  // lets a documents:write token become a browser session (by design: that is how the human gets in). This
  // test pins today's behaviour so the decision in REVIEW.md ("accept, or add a delay") is visible in code.
  const { sha256Hex } = await import('../api/_lib/agent-tokens.js');
  db.sb.reset();
  db.sb.seed('mdshare_users', { id: 38, label: 'V', disabled: false, quota_docs_per_day: null, quota_bytes: null });
  const raw = `mds_${'d'.repeat(40)}`;
  db.sb.seed('mdshare_agent_tokens', { id: 'tok_38', owner_id: 38, name: 'agent', token_hash: sha256Hex(raw), scopes: ['documents:read'] });
  db.sb.seed('mdshare_agent_tokens', { id: 'tok_38w', owner_id: 38, name: 'agent-w', token_hash: sha256Hex(raw + 'w'), scopes: ['documents:read', 'documents:write'] });
  assert.equal((await call('POST', { action: 'entry-link' }, { bearer: raw })).statusCode, 403, 'a read-only token cannot mint a session');
  const link = await call('POST', { action: 'entry-link' }, { bearer: raw + 'w' });
  assert.equal(link.statusCode, 200);
  const entered = await call('POST', { action: 'enter' }, { body: { secret: link.body.entry_url.split('#')[1] } });
  const cookie = entered.headers['set-cookie'].split(';')[0];
  assert.equal((await call('POST', { action: 'delete-account' }, { cookie, body: DELETE })).statusCode, 200);
});
