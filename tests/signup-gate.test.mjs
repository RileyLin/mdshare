// Launch P5 review (2026-12-12): the sign-up limit is durable. Before, 5 an hour per address was counted in memory per
// serverless instance, so a script that reached several instances took all 50 beta seats (reproduced here with a fresh copy
// of api/auth.js per "instance"). Now migration 037's mdshare_signup_gate counts in SQL (the fake database runs the same
// logic atomically), keyed by an HMAC of the network (IPv6 as its /64), with a global ceiling and an owner alert. Also pinned
// here: a request a browser marks cross-site can neither sign up nor sign in (login CSRF).
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, userCookie } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
delete process.env.OPENAI_API_KEY;
delete process.env.MDSHARE_MAX_USERS;
delete process.env.MDSHARE_SIGNUP_GLOBAL_PER_HOUR;

const db = await useFakeDb();
test.after(() => db.close());
const { default: auth } = await import('../api/auth.js');
const { default: share } = await import('../api/share.js');
const { ipBucket } = await import('../api/_lib/rate-limit.js');
const { globalSignupsPerHour, DEFAULT_GLOBAL_SIGNUPS_PER_HOUR, networkHash } = await import('../api/_lib/signup-gate.js');

async function call(handler, req = {}) {
  const res = responseRecorder();
  await handler({ method: 'GET', query: {}, body: undefined, ...req, headers: { host: '127.0.0.1:3000', ...(req.headers || {}) }, socket: { remoteAddress: req.ip || '10.0.0.1' } }, res);
  return res;
}
// A fresh copy of the handler = a fresh serverless instance (its own in-memory limiter).
let inst = 0;
const freshInstance = async () => (await import(`../api/auth.js?instance=${++inst}`)).default;
const signup = (handler, ip, extra = {}) => call(handler, { method: 'POST', query: { action: 'signup' }, body: { no_token: true }, ip, ...extra });
const users = () => db.sb.tables.mdshare_users.filter((u) => u.id > 1).length;
const reset = () => { db.sb.reset(); db.calls.length = 0; delete process.env.MDSHARE_SIGNUP_GLOBAL_PER_HOUR; };
const events = (kind) => db.sb.tables.mdshare_events.filter((e) => e.kind === kind);
const alertDocs = () => db.sb.tables.mdshare_pastes.filter((p) => p.origin === 'agent:signup:system');

test('ipBucket: IPv4 as is, IPv4-mapped as IPv4, any IPv6 as its /64', () => {
  assert.equal(ipBucket('203.0.113.9'), '203.0.113.9');
  assert.equal(ipBucket('::ffff:203.0.113.9'), '203.0.113.9');
  assert.equal(ipBucket('2001:db8:1:2:3:4:5:6'), ipBucket('2001:DB8:1:2:ffff::1'));
  assert.equal(ipBucket('2001:db8:1:2::1'), '2001:db8:1:2::/64');
  assert.notEqual(ipBucket('2001:db8:1:3::1'), ipBucket('2001:db8:1:2::1'));
  assert.equal(ipBucket('unknown'), 'unknown');
  assert.equal(ipBucket('not an address'), 'not an address');
});

test('REPRODUCED then fixed: one address across 12 serverless instances gets 5 sign-ups an hour, not 50 seats', async () => {
  reset();
  const results = [];
  for (let i = 0; i < 12; i++) {
    const instance = await freshInstance();
    for (let j = 0; j < 5; j++) results.push((await signup(instance, '198.51.100.7')).statusCode);
  }
  assert.equal(results.filter((c) => c === 201).length, 5, `statuses: ${results.join(',')}`);
  assert.equal(results.filter((c) => c === 429).length, 55);
  assert.equal(users(), 5);
});

test('the refusal says when to come back, and a refused attempt writes nothing (a flood cannot extend its own lockout)', async () => {
  reset();
  for (let i = 0; i < 5; i++) assert.equal((await signup(await freshInstance(), '198.51.100.8')).statusCode, 201);
  const hits = db.sb.tables.mdshare_signup_hits.length;
  const r = await signup(await freshInstance(), '198.51.100.8');
  assert.equal(r.statusCode, 429);
  assert.equal(r.body.limit, 'network_hourly');
  assert.ok(r.body.retry_after > 3500 && r.body.retry_after <= 3600, `retry_after ${r.body.retry_after}`);
  assert.equal(r.headers['retry-after'], String(r.body.retry_after));
  for (let i = 0; i < 20; i++) await signup(await freshInstance(), '198.51.100.8');
  assert.equal(db.sb.tables.mdshare_signup_hits.length, hits, 'refused attempts are not recorded');
});

test('the hour slides: the first sign-up leaves the window after 60 minutes and the network can sign up again', async () => {
  reset();
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    for (let i = 0; i < 5; i++) assert.equal((await signup(await freshInstance(), '198.51.100.9')).statusCode, 201);
    assert.equal((await signup(await freshInstance(), '198.51.100.9')).statusCode, 429);
    mock.timers.tick(59 * 60 * 1000);
    assert.equal((await signup(await freshInstance(), '198.51.100.9')).statusCode, 429, 'still inside the hour');
    mock.timers.tick(2 * 60 * 1000);
    assert.equal((await signup(await freshInstance(), '198.51.100.9')).statusCode, 201, 'an hour after the first');
  } finally { mock.timers.reset(); }
});

test('IPv6: one /64 is one network, however many addresses a machine rotates through; another /64 has its own five', async () => {
  reset();
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await signup(await freshInstance(), `2001:db8:aaaa:bbbb:${i.toString(16)}::${i + 1}`)).statusCode);
  assert.equal(codes.filter((c) => c === 201).length, 5, codes.join(','));
  assert.equal((await signup(await freshInstance(), '2001:db8:aaaa:cccc::1')).statusCode, 201, 'another /64');
  assert.equal((await signup(await freshInstance(), '::ffff:198.51.100.20')).statusCode, 201);
  assert.equal((await signup(await freshInstance(), '198.51.100.20')).statusCode, 201, 'IPv4-mapped = the IPv4 address (same network)');
  const mapped = db.sb.tables.mdshare_signup_hits.filter((h) => h.ip_hash === networkHash({ headers: { 'x-real-ip': '198.51.100.20' } }));
  assert.equal(mapped.length, 2);
});

test('the address is never stored: the gate tables hold only a keyed 64-hex hash, and it is not a plain SHA-256 of the address', async () => {
  reset();
  await signup(await freshInstance(), '198.51.100.30');
  const row = db.sb.tables.mdshare_signup_hits[0];
  assert.match(row.ip_hash, /^[0-9a-f]{64}$/);
  const { createHash } = await import('node:crypto');
  assert.notEqual(row.ip_hash, createHash('sha256').update('198.51.100.30').digest('hex'), 'keyed: a table of addresses cannot reverse it');
  const everything = JSON.stringify([db.sb.tables.mdshare_signup_hits, db.sb.tables.mdshare_signup_alerts, db.sb.tables.mdshare_users, db.sb.tables.mdshare_events, db.calls.map((c) => c.body)]);
  assert.ok(!everything.includes('198.51.100.30'), 'no table, event or database request carried the address');
});

test('global ceiling: default 20 an hour across networks; the 21st is refused, nothing is created, ONE owner alert and event per hour', async () => {
  reset();
  assert.equal(globalSignupsPerHour(), DEFAULT_GLOBAL_SIGNUPS_PER_HOUR);
  assert.equal(DEFAULT_GLOBAL_SIGNUPS_PER_HOUR, 20);
  for (let i = 0; i < 20; i++) assert.equal((await signup(await freshInstance(), `192.0.2.${i + 1}`)).statusCode, 201, `sign-up ${i + 1}`);
  assert.equal(events('signup_ceiling_reached').length, 0, 'not reached yet');
  assert.equal(alertDocs().length, 0);
  const r = await signup(await freshInstance(), '192.0.2.100');
  assert.equal(r.statusCode, 429);
  assert.equal(r.body.limit, 'global_hourly');
  assert.ok(r.body.retry_after >= 1 && r.body.retry_after <= 3600);
  assert.equal(users(), 20);
  for (let i = 0; i < 10; i++) assert.equal((await signup(await freshInstance(), `192.0.2.${101 + i}`)).statusCode, 429);
  assert.equal(users(), 20, 'a script with many networks is stopped at the ceiling');
  assert.equal(events('signup_ceiling_reached').length, 1, 'one event for the hour, however many refusals');
  const alerts = alertDocs();
  assert.equal(alerts.length, 1, 'one Inbox alert for the hour');
  assert.equal(alerts[0].owner_id, 1, "in the owner's Inbox");
  assert.equal(alerts[0].is_public, false);
  assert.match(alerts[0].content, /20/);
  assert.ok(!/192\.0\.2\./.test(alerts[0].content + JSON.stringify(events('signup_ceiling_reached'))), 'no address in the alert');
});

test('global ceiling: a refused network-limit attempt does not trip it, the ceiling is configurable, and the next hour alerts again', async () => {
  reset();
  process.env.MDSHARE_SIGNUP_GLOBAL_PER_HOUR = '3';
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    for (let i = 0; i < 3; i++) assert.equal((await signup(await freshInstance(), `192.0.2.${200 + i}`)).statusCode, 201);
    assert.equal((await signup(await freshInstance(), '192.0.2.250')).statusCode, 429);
    assert.equal(events('signup_ceiling_reached').length, 1);
    mock.timers.tick(61 * 60 * 1000);
    for (let i = 0; i < 3; i++) assert.equal((await signup(await freshInstance(), `192.0.2.${210 + i}`)).statusCode, 201, 'the window moved on');
    assert.equal((await signup(await freshInstance(), '192.0.2.251')).statusCode, 429);
    assert.equal(events('signup_ceiling_reached').length, 2, 'a new hour alerts again');
    assert.equal(alertDocs().length, 2);
  } finally { mock.timers.reset(); delete process.env.MDSHARE_SIGNUP_GLOBAL_PER_HOUR; }
  for (const bad of ['0', '-4', 'abc', '']) { process.env.MDSHARE_SIGNUP_GLOBAL_PER_HOUR = bad; assert.equal(globalSignupsPerHour(), 20, `"${bad}" is the default, never "no ceiling"`); }
  delete process.env.MDSHARE_SIGNUP_GLOBAL_PER_HOUR;
});

test('a network that is itself over its limit is refused first and never trips the global alert', async () => {
  reset();
  process.env.MDSHARE_SIGNUP_GLOBAL_PER_HOUR = '6';
  for (let i = 0; i < 5; i++) await signup(await freshInstance(), '192.0.2.60');
  for (let i = 0; i < 10; i++) assert.equal((await signup(await freshInstance(), '192.0.2.60')).statusCode, 429);
  assert.equal(events('signup_ceiling_reached').length, 0);
  assert.equal(alertDocs().length, 0);
  assert.equal((await signup(await freshInstance(), '192.0.2.61')).statusCode, 201, 'a sixth account from elsewhere is still welcome');
});

test('concurrency: 40 simultaneous sign-ups from 40 networks make exactly 20; 12 from one network make exactly 5', async () => {
  reset();
  const instances = await Promise.all(Array.from({ length: 40 }, () => freshInstance()));
  const many = await Promise.all(instances.map((h, i) => signup(h, `203.0.113.${i + 1}`)));
  assert.equal(many.filter((r) => r.statusCode === 201).length, 20);
  assert.equal(users(), 20);
  reset();
  const one = await Promise.all(instances.slice(0, 12).map((h) => signup(h, '203.0.113.200')));
  assert.equal(one.filter((r) => r.statusCode === 201).length, 5);
  assert.equal(users(), 5);
});

test('a database error never means "allowed": the gate refuses with 503 and creates nothing', async () => {
  reset();
  const original = global.fetch;
  global.fetch = (url, opts) => (String(url).includes('mdshare_signup_gate') ? Promise.resolve({ ok: false, status: 500, json: async () => ({}), text: async () => '' }) : original(url, opts));
  try {
    const r = await signup(await freshInstance(), '198.51.100.50');
    assert.equal(r.statusCode, 503);
    assert.equal(users(), 0);
  } finally { global.fetch = original; }
});

test('the label is validated before the gate, so a bad label spends none of the five', async () => {
  reset();
  for (let i = 0; i < 8; i++) assert.equal((await signup(await freshInstance(), '198.51.100.51', { body: { label: 'x'.repeat(101) } })).statusCode, 400);
  assert.equal(db.sb.tables.mdshare_signup_hits.length, 0);
});

test('the sign-up ceiling alert origin is reserved: no create can plant a look-alike alert', async () => {
  reset();
  const res = await call(share, { method: 'POST', headers: { cookie: await userCookie(1) }, body: { markdown: '# fake alert', origin: 'agent:signup:system' }, ip: '10.7.0.2' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.notEqual(db.sb.tables.mdshare_pastes.find((p) => p.id === res.body.id).origin, 'agent:signup:system');
});

// ---------- cross-site: sign-up and sign-in ----------
const entrySecret = async (ip) => (await signup(await freshInstance(), ip, { body: {} })).body.entry_url.split('#')[1];

test('REPRODUCED then fixed: a form on another site cannot sign a visitor in (login CSRF): 403, no cookie, even as a text/plain navigation', async () => {
  reset();
  const secret = await entrySecret('198.51.100.60');
  for (const headers of [
    { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'content-type': 'text/plain', origin: 'https://evil.example' },
    { origin: 'https://evil.example' }, // a browser without Sec-Fetch-Site
    { origin: 'null' }, // a sandboxed iframe or a redirected form
    { origin: 'http://127.0.0.1:3001' }, // same host, other port = other origin
  ]) {
    const r = await call(auth, { method: 'POST', query: { action: 'enter' }, body: JSON.stringify({ secret }), headers, ip: '198.51.100.61' });
    assert.equal(r.statusCode, 403, JSON.stringify(headers));
    assert.equal(r.headers['set-cookie'], undefined, 'no session was issued');
  }
  // The real callers still work: /enter and the home page (same origin), curl and the skill (no Origin), a navigation from a link.
  for (const headers of [{ origin: 'http://127.0.0.1:3000', 'sec-fetch-site': 'same-origin' }, {}, { 'sec-fetch-site': 'none' }]) {
    const r = await call(auth, { method: 'POST', query: { action: 'enter' }, body: { secret }, headers, ip: '198.51.100.62' });
    assert.equal(r.statusCode, 200, JSON.stringify(headers));
    assert.match(r.headers['set-cookie'], /^mdshare_auth=/);
  }
});

test('sign-up: Origin alone (a browser that sends no Sec-Fetch-Site) also marks a cross-site request, refused before anything is counted', async () => {
  reset();
  const ip = '198.51.100.70';
  for (let i = 0; i < 8; i++) assert.equal((await signup(await freshInstance(), ip, { headers: { origin: 'https://evil.example' } })).statusCode, 403);
  assert.equal(users(), 0);
  assert.equal(db.sb.tables.mdshare_signup_hits.length, 0, 'not counted');
  assert.equal((await signup(await freshInstance(), ip, { headers: { origin: 'http://127.0.0.1:3000' } })).statusCode, 201, 'same origin works');
});
