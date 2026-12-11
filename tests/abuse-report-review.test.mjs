// Adversarial review of launch P2 (abuse reports), 2026-12-12. Each test reproduces something a reviewer tried
// against the in-memory database; the ones marked (fixed) fail on the pre-review code.
// See projects/mdshare/launch-2026-12-11/p2-abuse/REVIEW.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, userCookie } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
delete process.env.OPENAI_API_KEY;

const db = await useFakeDb();
const { default: render } = await import('../api/render.js');
const { default: auth } = await import('../api/auth.js');
const { default: dashboard } = await import('../api/dashboard.js');
const { PER_IP_DAILY, THRESHOLD } = await import('../api/_lib/abuse.js');
test.after(() => db.close());

const FUTURE = '2999-01-01T00:00:00Z';
const OWNER = await userCookie(1);
const B = await userCookie(2);
const C = await userCookie(3);

function reset() {
  db.sb.reset();
  for (const u of [{ id: 2, label: 'B' }, { id: 3, label: 'C' }]) db.sb.seed('mdshare_users', structuredClone(u));
  for (const [id, o] of [['ownerPub01', 1], ['bPub000001', 2], ['cPub000001', 3]]) db.sb.seed('mdshare_pastes', { id, owner_id: o, title: id, content: '# x', is_public: true, expires_at: FUTURE, pinned: true });
}
async function call(handler, req) { const res = responseRecorder(); await handler({ method: 'GET', query: {}, headers: {}, ...req }, res); return res; }
const post = (body, ip, headers = {}) => call(render, { method: 'POST', query: { kind: 'report' }, headers: { 'content-type': 'application/json', 'x-vercel-forwarded-for': ip, ...headers }, body });
const rep = (id, ip, extra = {}) => post({ id, type: 'paste', reason: 'spam', ...extra }, ip);
const rows = () => db.sb.tables.mdshare_abuse_reports;
const isPublic = (id) => db.sb.tables.mdshare_pastes.find((r) => r.id === id).is_public;
const act = (action, cookie, body) => call(auth, { method: 'POST', query: { action }, headers: cookie ? { cookie } : {}, body });
const IPS = ['198.51.100.1', '198.51.100.2', '198.51.100.3', '198.51.100.4', '198.51.100.5', '198.51.100.6'];

test('R-1 (fixed) three reporters cannot take down the OWNER\'s own public page; the reports still reach the Inbox', async () => {
  reset();
  for (const ip of IPS.slice(0, THRESHOLD)) assert.equal((await rep('ownerPub01', ip)).statusCode, 200);
  assert.equal(isPublic('ownerPub01'), true, 'the owner moderates their own pages');
  assert.equal(rows().length, THRESHOLD);
  assert.ok(rows().every((r) => r.status === 'open'), 'still open, waiting for the owner');
  const inbox = await call(dashboard, { query: { view: 'inbox' }, headers: { cookie: OWNER, accept: 'text/html' } });
  assert.match(inbox.body, /\/v\/ownerPub01/);
  assert.match(inbox.body, /3 reports/);
});

test('R-2 (fixed) once the owner dismisses a page\'s reports, three fresh addresses cannot unpublish it again; a manual Unpublish still works', async () => {
  reset();
  for (const ip of IPS.slice(0, 3)) await rep('bPub000001', ip);
  assert.equal(isPublic('bPub000001'), false, 'the first wave unpublishes it (by design)');
  db.sb.tables.mdshare_pastes.find((r) => r.id === 'bPub000001').is_public = true; // its author republishes
  assert.equal((await act('dismiss-report', OWNER, { report_id: rows()[0].id })).statusCode, 200);
  for (const ip of ['203.0.113.1', '203.0.113.2', '203.0.113.3', '203.0.113.4']) assert.equal((await rep('bPub000001', ip)).statusCode, 200);
  assert.equal(isPublic('bPub000001'), true, 'a page the owner looked at is not taken down by a second brigade');
  const fresh = rows().find((r) => r.status === 'open');
  assert.ok(fresh, 'the new reports are open in the Inbox');
  assert.equal((await act('takedown', OWNER, { report_id: fresh.id })).statusCode, 200);
  assert.equal(isPublic('bPub000001'), false, 'the owner can still unpublish with one click');
});

test('R-3 (fixed) a burst of parallel posts from one network cannot flood the table: one open report per page, at most the daily cap in total', async () => {
  reset();
  for (let i = 0; i < 30; i += 1) db.sb.seed('mdshare_pastes', { id: `bulk${String(i).padStart(5, '0')}`, owner_id: 2, title: 'x', content: 'x', is_public: true, expires_at: FUTURE, pinned: true });
  // 60 different addresses of one /64: the per-instance in-memory limiter keys on each string, the stored hash is the /64
  const v6 = (n) => `2001:db8:abcd:1::${n.toString(16)}`;
  const same = await Promise.all(Array.from({ length: 20 }, (_, i) => rep('bPub000001', v6(i + 1))));
  assert.ok(same.every((r) => r.statusCode === 200), 'every poster is thanked');
  assert.equal(rows().filter((r) => r.doc_id === 'bPub000001').length, 1, 'one open report for that page from that network');
  reset();
  for (let i = 0; i < 30; i += 1) db.sb.seed('mdshare_pastes', { id: `bulk${String(i).padStart(5, '0')}`, owner_id: 2, title: 'x', content: 'x', is_public: true, expires_at: FUTURE, pinned: true });
  const many = await Promise.all(Array.from({ length: 30 }, (_, i) => rep(`bulk${String(i).padStart(5, '0')}`, v6(i + 100))));
  assert.ok(rows().length <= PER_IP_DAILY, `stored ${rows().length} reports from one network (cap ${PER_IP_DAILY})`);
  assert.ok(many.filter((r) => r.statusCode === 429).length >= 30 - PER_IP_DAILY, 'the rest were told to slow down');
  assert.ok(new Set(rows().map((r) => r.ip_hash)).size <= 1, 'one network, one hash (zero rows is possible when every post of the burst counted the others and withdrew itself)');
});

test('R-4 (fixed) a report note can never inject markup into the owner\'s Inbox, and invisible/bidi marks are dropped', async () => {
  reset();
  const note = '<img src=x onerror=alert(1)></blockquote><script>alert(2)</script>"\'` {{7*7}} \u202eevil\u202c\u200b ok';
  assert.equal((await rep('bPub000001', IPS[0], { note })).statusCode, 200);
  assert.equal(rows()[0].note.includes('\u202e'), false);
  assert.equal(rows()[0].note.includes('\u200b'), false);
  const inbox = await call(dashboard, { query: { view: 'inbox' }, headers: { cookie: OWNER, accept: 'text/html' } });
  assert.equal(inbox.statusCode, 200);
  assert.ok(inbox.body.includes('&lt;img src=x onerror=alert(1)&gt;'), 'escaped');
  assert.ok(!/<img src=x/.test(inbox.body) && !/<script>alert\(2\)/.test(inbox.body), 'no raw tag from the note');
  assert.ok(!inbox.body.includes('\u202e'));
  // hostile ids and other fields never reach the page raw either
  for (const id of ['"><script>alert(3)</script>', '../../etc/passwd', 'x'.repeat(200)]) assert.notEqual((await rep(id, IPS[1])).statusCode, 200, id);
  assert.equal(rows().length, 1);
});

test('R-5 only the owner\'s browser session can unpublish, dismiss or read: not another user, not a token, not anonymous, not a GET', async () => {
  reset();
  assert.equal((await rep('bPub000001', IPS[0])).statusCode, 200);
  const rid = rows()[0].id;
  for (const [who, cookie] of [['anonymous', undefined], ['author B', B], ['user C', C]]) {
    for (const action of ['takedown', 'dismiss-report']) {
      const r = await act(action, cookie, { report_id: rid });
      assert.ok([401, 403].includes(r.statusCode), `${who} ${action}: ${r.statusCode}`);
    }
  }
  const viaToken = await call(auth, { method: 'POST', query: { action: 'takedown' }, headers: { authorization: `Bearer mds_${'a'.repeat(40)}` }, body: { report_id: rid } });
  assert.equal(viaToken.statusCode, 401);
  const viaGet = await call(auth, { method: 'GET', query: { action: 'takedown', report_id: rid }, headers: { cookie: OWNER } });
  assert.ok(!(viaGet.body && viaGet.body.unpublished));
  assert.equal(isPublic('bPub000001'), true);
  assert.equal(rows()[0].status, 'open');
  // the Inbox section is the owner's alone
  for (const cookie of [B, C, undefined]) {
    const r = await call(dashboard, { query: { view: 'inbox' }, headers: { cookie, accept: 'text/html' } });
    assert.ok(!/abuse-reports/.test(String(r.body)), 'no Reports section');
  }
  // the owner's own takedown works and touches only that page
  assert.equal((await act('takedown', OWNER, { report_id: rid })).statusCode, 200);
  assert.equal(isPublic('bPub000001'), false);
  assert.equal(isPublic('cPub000001'), true);
  assert.equal(isPublic('ownerPub01'), true);
});

test('R-6 the reporter\'s address comes only from the edge\'s header: a forged X-Forwarded-For makes no extra reporters', async () => {
  reset();
  for (let i = 0; i < 5; i += 1) {
    const r = await post({ id: 'bPub000001', type: 'paste', reason: 'spam' }, '198.51.100.77', { 'x-forwarded-for': `10.0.0.${i}, 198.51.100.77`, 'x-real-ip': `10.1.0.${i}` });
    assert.equal(r.statusCode, 200);
  }
  assert.equal(new Set(rows().map((r) => r.ip_hash)).size, 1);
  assert.equal(isPublic('bPub000001'), true);
  // with no edge header at all, the LAST hop (added by the nearest proxy) counts, never the first one the client wrote
  reset();
  for (let i = 0; i < 5; i += 1) {
    const res = responseRecorder();
    await render({ method: 'POST', query: { kind: 'report' }, headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.9.9.${i}, 198.51.100.88` }, body: { id: 'bPub000001', type: 'paste', reason: 'spam' } }, res);
  }
  assert.equal(new Set(rows().map((r) => r.ip_hash)).size, 1, 'forged first hops are ignored');
});

test('R-7 (documented, not fixed) three real addresses still unpublish another user\'s page; only that page, and its author can republish', async () => {
  // Brigading by three distinct networks is the design's price (threshold 3). Mitigations pinned elsewhere: the owner's own pages and
  // pages the owner dismissed are exempt (R-1, R-2); every automatic action is an event + an Inbox row; the author can republish.
  reset();
  for (const ip of ['192.0.2.1', '192.0.2.2', '192.0.2.3']) await rep('cPub000001', ip);
  assert.equal(isPublic('cPub000001'), false);
  assert.equal(isPublic('bPub000001'), true);
  assert.ok(db.sb.tables.mdshare_events.some((e) => e.kind === 'abuse_report' && e.detail && e.detail.auto === true), 'the owner is told');
});
