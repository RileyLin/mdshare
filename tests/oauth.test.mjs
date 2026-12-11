// Remote MCP, part 1: the OAuth 2.1 authorization server (api/_lib/oauth.js, dispatched from api/auth.js
// as ?oauth=<route>), against the in-memory Supabase. One happy path end to end, then a negative test
// for every row of the threat model in projects/mdshare/remote-mcp-2026-12-10/PLAN.md section 6.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { useFakeDb, responseRecorder, userCookie } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
delete process.env.OPENAI_API_KEY;
delete process.env.MDSHARE_MAX_USERS;

const db = await useFakeDb();
const { default: auth } = await import('../api/auth.js');
const { signTicket } = await import('../api/_lib/session.js');
const { sha256Hex } = await import('../api/_lib/agent-tokens.js');
test.after(() => db.close());

const ORIGIN = 'http://127.0.0.1:3000';
const REDIRECT = 'https://claude.example/api/mcp/auth_callback';
let ipSeq = 0;
const freshIp = () => `10.140.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
const bearer = (raw) => ['Bea', 'rer'].join('') + ' ' + raw;
async function call(handler, req = {}) {
  const res = responseRecorder();
  await handler({ method: 'GET', query: {}, body: undefined, ...req, headers: { host: '127.0.0.1:3000', ...(req.headers || {}) }, socket: { remoteAddress: req.ip || freshIp() } }, res);
  return res;
}
const oauth = (route, req = {}) => call(auth, { ...req, query: { oauth: route, ...(req.query || {}) } });
const OWNER = await userCookie(1);
const reset = () => { db.sb.reset(); db.calls.length = 0; };
const pkce = () => { const verifier = randomBytes(32).toString('base64url'); return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }; };
const same = { origin: ORIGIN };

async function registerClient(over = {}) {
  const r = await oauth('register', { method: 'POST', body: { client_name: 'Claude', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', ...over } });
  assert.equal(r.statusCode, 201, JSON.stringify(r.body));
  return r.body;
}
const authQuery = (client, p, extra = {}) => ({ response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: p.challenge, code_challenge_method: 'S256', state: 'st-123', resource: `${ORIGIN}/mcp`, ...extra });
const ticketOf = (res) => /name="ticket" value="([^"]+)"/.exec(String(res.body))?.[1];
const location = (res) => new URL(res.headers.location);

// Runs register -> authorize (consent page) -> approve and returns what a client would hold.
async function connect({ scopes, cookie = OWNER, queryExtra = {}, clientOver = {} } = {}) {
  const client = await registerClient(clientOver);
  const p = pkce();
  const page = await oauth('authorize', { query: authQuery(client, p, queryExtra), headers: { cookie } });
  assert.equal(page.statusCode, 200, String(page.body).slice(0, 300));
  const ticket = ticketOf(page);
  const post = await oauth('authorize', { method: 'POST', headers: { cookie, ...same }, body: { ticket, decision: 'approve', scope: scopes ?? ['documents:read', 'documents:write', 'documents:publish'] } });
  assert.equal(post.statusCode, 303, String(post.body).slice(0, 300));
  const back = location(post);
  return { client, p, ticket, code: back.searchParams.get('code'), back };
}
const exchange = (client, p, code, over = {}) => oauth('token', { method: 'POST', body: { grant_type: 'authorization_code', code, code_verifier: p.verifier, client_id: client.client_id, redirect_uri: REDIRECT, resource: `${ORIGIN}/mcp`, ...over } });
async function whoami(token) { return call(auth, { query: { action: 'whoami' }, headers: { authorization: bearer(token) } }); }

// ---------- discovery ----------
test('metadata: protected resource + authorization server documents carry what the MCP spec requires', async () => {
  const prm = await oauth('prm');
  assert.equal(prm.statusCode, 200);
  assert.equal(prm.body.resource, `${ORIGIN}/mcp`);
  assert.deepEqual(prm.body.authorization_servers, [ORIGIN]);
  assert.deepEqual(prm.body.scopes_supported, ['documents:read', 'documents:write', 'documents:publish']);
  assert.deepEqual(prm.body.bearer_methods_supported, ['header']);
  const as = await oauth('as');
  assert.equal(as.statusCode, 200);
  assert.equal(as.body.issuer, ORIGIN);
  for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint']) assert.ok(as.body[k].startsWith(`${ORIGIN}/oauth/`), k);
  assert.deepEqual(as.body.code_challenge_methods_supported, ['S256'], 'PKCE S256 only, never plain');
  assert.deepEqual(as.body.token_endpoint_auth_methods_supported, ['none']);
  assert.equal(as.body.authorization_response_iss_parameter_supported, true);
  assert.ok(as.body.grant_types_supported.includes('refresh_token'));
  assert.equal(as.headers['access-control-allow-origin'], '*');
  assert.equal((await oauth('prm', { method: 'POST' })).statusCode, 405);
  assert.equal((await oauth('nope')).statusCode, 404);
});

// ---------- registration ----------
test('register: a public client gets a client_id; bad redirect URIs are refused (open-redirect line #1)', async () => {
  reset();
  const ok = await registerClient({ client_name: '  Claude\u0007 \n AI  ' });
  assert.match(ok.client_id, /^mdcl_[A-Za-z0-9_-]{20}$/);
  assert.equal(ok.client_name, 'Claude AI', 'control characters removed, whitespace collapsed');
  assert.equal(ok.token_endpoint_auth_method, 'none');
  assert.equal(db.sb.tables.mdshare_oauth_clients.length, 1);
  const bad = [
    ['javascript:alert(1)'], ['data:text/html,x'], ['http://evil.example/cb'], ['https://x.example/cb#frag'], ['https://user:pw@x.example/cb'],
    ['claude://callback'], ['//evil.example/cb'], ['/relative'], ['https://x.example/cb\r\nSet-Cookie: a=b'], ['https://x.example/' + 'a'.repeat(600)],
    [], 'https://x.example/cb', Array.from({ length: 6 }, (_, i) => `https://x.example/cb${i}`),
  ];
  for (const uris of bad) {
    const r = await oauth('register', { method: 'POST', body: { client_name: 'x', redirect_uris: uris } });
    assert.equal(r.statusCode, 400, JSON.stringify(uris).slice(0, 80));
    assert.equal(r.body.error, 'invalid_redirect_uri');
  }
  for (const uri of ['http://localhost:8123/cb', 'http://127.0.0.1/cb', 'http://[::1]:9/cb', 'https://chatgpt.com/connector_platform_oauth_redirect']) {
    assert.equal((await oauth('register', { method: 'POST', body: { client_name: 'x', redirect_uris: [uri] } })).statusCode, 201, uri);
  }
  const wrongGrant = await oauth('register', { method: 'POST', body: { client_name: 'x', redirect_uris: [REDIRECT], grant_types: ['password'] } });
  assert.equal(wrongGrant.body.error, 'invalid_client_metadata');
  assert.equal((await oauth('register', { method: 'GET' })).statusCode, 405);
});

test('register: rate limited per IP (20 an hour) and capped (DCR spam)', async () => {
  reset();
  const ip = '10.141.0.1';
  let last;
  for (let i = 0; i < 21; i++) last = await oauth('register', { method: 'POST', ip, body: { client_name: 'x', redirect_uris: [REDIRECT] } });
  assert.equal(last.statusCode, 429);
  assert.ok(Number(last.headers['retry-after']) >= 1);
  assert.equal(db.sb.tables.mdshare_oauth_clients.length, 20);
});

// ---------- authorization endpoint ----------
test('authorize: an unknown client or an unregistered redirect_uri is shown to the user and NEVER redirected', async () => {
  reset();
  const client = await registerClient();
  const p = pkce();
  const cases = [
    authQuery({ client_id: 'mdcl_doesnotexist123456' }, p),
    authQuery(client, p, { redirect_uri: 'https://evil.example/cb' }),
    authQuery(client, p, { redirect_uri: `${REDIRECT}/` }),
    authQuery(client, p, { redirect_uri: `${REDIRECT}?x=1` }),
    authQuery(client, p, { redirect_uri: REDIRECT.toUpperCase() }),
    authQuery(client, p, { redirect_uri: 'https://claude.example/api/mcp/auth_callback.evil.example' }),
    authQuery(client, p, { redirect_uri: undefined }),
    authQuery(client, p, { client_id: undefined }),
    authQuery(client, p, { redirect_uri: ['https://evil.example/cb', REDIRECT] }),
  ];
  for (const query of cases) {
    const r = await oauth('authorize', { query, headers: { cookie: OWNER } });
    assert.equal(r.statusCode, 400, JSON.stringify(query));
    assert.equal(r.headers.location, undefined, 'no redirect on a client/redirect_uri failure');
    assert.match(String(r.body), /does not work/);
  }
});

test('authorize: a request error after client+redirect validation is a page with a link the user clicks, NEVER an automatic redirect (no zero-click open redirector); PKCE is mandatory and S256', async () => {
  reset();
  const client = await registerClient();
  const p = pkce();
  const err = async (extra, cookie) => {
    const r = await oauth('authorize', { query: authQuery(client, p, extra), headers: cookie ? { cookie } : {} });
    assert.equal(r.statusCode, 400, JSON.stringify(extra));
    assert.equal(r.headers.location, undefined, 'no Location header: the browser is not sent anywhere');
    const html = String(r.body);
    const href = /href="([^"]+)"/.exec(html.slice(html.indexOf('Return to')- 400))?.[1]?.replace(/&amp;/g, '&');
    const back = new URL(href);
    assert.equal(back.origin + back.pathname, REDIRECT);
    assert.equal(back.searchParams.get('state'), 'st-123');
    assert.equal(back.searchParams.get('iss'), ORIGIN);
    assert.equal(back.searchParams.get('code'), null);
    assert.match(html, /Return to claude\.example/);
    return back.searchParams.get('error');
  };
  assert.equal(await err({ code_challenge: undefined }), 'invalid_request');
  assert.equal(await err({ code_challenge_method: 'plain' }, OWNER), 'invalid_request');
  assert.equal(await err({ code_challenge_method: undefined }), 'invalid_request');
  assert.equal(await err({ code_challenge: 'short' }), 'invalid_request');
  assert.equal(await err({ response_type: 'token' }), 'unsupported_response_type', 'with no session at all too: nothing redirects before sign-in');
  assert.equal(await err({ resource: 'https://other.example/mcp' }, OWNER), 'invalid_target');
  assert.equal(await err({ resource: `${ORIGIN}/mcp?x=1` }), 'invalid_target');
  for (const ok of [`${ORIGIN}/mcp`, `${ORIGIN}/mcp/`, ORIGIN, `${ORIGIN}/`]) {
    const r = await oauth('authorize', { query: authQuery(client, p, { resource: ok }), headers: { cookie: OWNER } });
    assert.equal(r.statusCode, 200, ok);
  }
  const attacker = await registerClient({ client_name: 'Attacker', redirect_uris: ['https://evil.example/phish/login'] });
  const zero = await oauth('authorize', { query: { response_type: 'x', client_id: attacker.client_id, redirect_uri: 'https://evil.example/phish/login', state: 'anything' } });
  assert.equal(zero.statusCode, 400);
  assert.equal(zero.headers.location, undefined, 'F1: no zero-click redirect to a self-registered address');
});

test('authorize: signed out shows the sign-in card (no code, no redirect); signed in shows the consent screen', async () => {
  reset();
  const client = await registerClient({ client_name: '<img src=x onerror=alert(1)> Evil' });
  const p = pkce();
  const out = await oauth('authorize', { query: authQuery(client, p) });
  assert.equal(out.statusCode, 401);
  assert.match(String(out.body), /Sign in to continue/);
  assert.doesNotMatch(String(out.body), /<img src=x/, 'the client name is escaped');
  assert.equal(out.headers.location, undefined);
  assert.equal(db.sb.tables.mdshare_oauth_codes.length, 0);
  const page = await oauth('authorize', { query: authQuery(client, p, { scope: 'documents:read documents:publish:any bogus:scope' }), headers: { cookie: OWNER } });
  assert.equal(page.statusCode, 200);
  const html = String(page.body);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; Evil/);
  assert.match(html, /<b>claude\.example<\/b>/, 'the return host is shown');
  assert.match(html, /name="ticket" value="[^"]+"/);
  assert.match(html, /name="scope" value="documents:read" checked/);
  assert.doesNotMatch(html, /name="scope" value="documents:write" checked/, 'only what the app asked for is pre-ticked');
  assert.doesNotMatch(html, /value="documents:publish:any" checked/, 'the dangerous scope is never pre-ticked, even when asked for');
  assert.match(html, /value="documents:publish:any"/, 'but it is offered');
  assert.doesNotMatch(html, /bogus:scope/);
  assert.equal(page.headers['x-frame-options'], 'DENY');
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.doesNotMatch(page.headers['content-security-policy'], /form-action/);
  assert.equal(page.headers['cache-control'], 'no-store');
  const defaults = await oauth('authorize', { query: authQuery(client, p), headers: { cookie: OWNER } });
  for (const s of ['documents:read', 'documents:write', 'documents:publish']) assert.match(String(defaults.body), new RegExp(`value="${s}" checked`));
  const loop = await registerClient({ redirect_uris: ['http://localhost:8123/cb'] });
  const lp = await oauth('authorize', { query: { ...authQuery(loop, p), redirect_uri: 'http://localhost:8123/cb' }, headers: { cookie: OWNER } });
  assert.match(String(lp.body), /on your own computer \(localhost\)/);
});

// ---------- consent (CSRF, scope escalation) ----------
const addUser = (id) => db.sb.tables.mdshare_users.push({ id, created_at: new Date().toISOString(), label: `u${id}`, entry_hash: null, disabled: false, quota_docs_per_day: 200, quota_bytes: 524288, sessions_valid_after: null });

test('consent POST: CSRF defences (Origin, session, ticket integrity, binding to the user, expiry)', async () => {
  reset();
  addUser(2);
  const client = await registerClient();
  const p = pkce();
  const page = await oauth('authorize', { query: authQuery(client, p), headers: { cookie: OWNER } });
  const ticket = ticketOf(page);
  const body = { ticket, decision: 'approve', scope: ['documents:read'] };
  const attempts = [
    ['no Origin header', { headers: { cookie: OWNER } }, 403],
    ['cross-site Origin', { headers: { cookie: OWNER, origin: 'https://evil.example' } }, 403],
    ['no session', { headers: { ...same } }, 401],
    ['ticket of another user', { headers: { cookie: await userCookie(2), ...same } }, 400],
    ['tampered ticket', { headers: { cookie: OWNER, ...same }, body: { ...body, ticket: ticket.slice(0, -2) + 'AA' } }, 400],
    ['payload swapped under the same signature', { headers: { cookie: OWNER, ...same }, body: { ...body, ticket: Buffer.from(JSON.stringify({ uid: 1, cid: client.client_id, ru: 'https://evil.example/cb', cc: p.challenge, res: `${ORIGIN}/mcp`, exp: 9999999999 })).toString('base64url') + '.' + ticket.split('.')[1] } }, 400],
    ['no ticket', { headers: { cookie: OWNER, ...same }, body: { decision: 'approve', scope: ['documents:read'] } }, 400],
    ['expired ticket', { headers: { cookie: OWNER, ...same }, body: { ...body, ticket: signTicket('oauth-consent-v1', { uid: 1, cid: client.client_id, ru: REDIRECT, st: null, cc: p.challenge, res: `${ORIGIN}/mcp`, rq: [], exp: 1000 }) } }, 400],
    ['ticket for a different purpose', { headers: { cookie: OWNER, ...same }, body: { ...body, ticket: signTicket('something-else', { uid: 1, cid: client.client_id, ru: REDIRECT, st: null, cc: p.challenge, res: `${ORIGIN}/mcp`, rq: [], exp: 9999999999 }) } }, 400],
  ];
  for (const [name, extra, status] of attempts) {
    const r = await oauth('authorize', { method: 'POST', body, ...extra });
    assert.equal(r.statusCode, status, name);
    assert.equal(r.headers.location, undefined, `${name}: no redirect`);
  }
  assert.equal(db.sb.tables.mdshare_oauth_codes.length, 0, 'no code was ever issued');
  // Sec-Fetch-Site same-origin stands in for a missing Origin
  const sf = await oauth('authorize', { method: 'POST', body, headers: { cookie: OWNER, 'sec-fetch-site': 'same-origin' } });
  assert.equal(sf.statusCode, 303);
});

test('consent POST: deny redirects access_denied; approving nothing is refused; the app only gets what the user ticked', async () => {
  reset();
  const client = await registerClient();
  const p = pkce();
  const ticket = ticketOf(await oauth('authorize', { query: authQuery(client, p, { scope: 'documents:read documents:publish:any' }), headers: { cookie: OWNER } }));
  const deny = await oauth('authorize', { method: 'POST', headers: { cookie: OWNER, ...same }, body: { ticket, decision: 'deny', scope: ['documents:read'] } });
  assert.equal(deny.statusCode, 303);
  assert.equal(location(deny).searchParams.get('error'), 'access_denied');
  assert.equal(location(deny).searchParams.get('state'), 'st-123');
  assert.equal(location(deny).searchParams.get('iss'), ORIGIN);
  const none = await oauth('authorize', { method: 'POST', headers: { cookie: OWNER, ...same }, body: { ticket, decision: 'approve' } });
  assert.equal(none.statusCode, 400);
  assert.match(String(none.body), /Pick at least one/);
  assert.equal(db.sb.tables.mdshare_oauth_codes.length, 0);
  // posted scopes: unknown strings dropped, duplicates collapsed, publish:any only if ticked
  const approve = await oauth('authorize', { method: 'POST', headers: { cookie: OWNER, ...same }, body: { ticket, decision: 'approve', scope: ['documents:read', 'documents:read', 'root:everything', 'documents:write'] } });
  assert.equal(approve.statusCode, 303);
  const code = location(approve).searchParams.get('code');
  assert.match(code, /^mdc_/);
  const row = db.sb.tables.mdshare_oauth_codes[0];
  assert.deepEqual(row.scopes, ['documents:read', 'documents:write'], 'scope escalation: the request asked for publish:any, the user did not tick it');
  assert.equal(row.code_hash, sha256Hex(code));
  assert.equal(row.owner_id, 1);
  assert.equal(row.used_at, null);
  assert.ok(Date.parse(row.expires_at) - Date.now() <= 5 * 60 * 1000 + 1000);
  assert.equal(db.sb.tables.mdshare_oauth_clients[0].last_used_at !== null, true, 'an approved client is no longer "unused"');
});

// ---------- tokens ----------
test('happy path: code -> access + refresh token; the access token is an ordinary scoped agent token, stored hashed', async () => {
  reset();
  const { client, p, code } = await connect({ scopes: ['documents:read', 'documents:write'] });
  const t = await exchange(client, p, code);
  assert.equal(t.statusCode, 200, JSON.stringify(t.body));
  assert.equal(t.body.token_type, 'Bearer');
  assert.equal(t.body.expires_in, 3600);
  assert.equal(t.body.scope, 'documents:read documents:write');
  assert.match(t.body.access_token, /^mds_/);
  assert.match(t.body.refresh_token, /^mdr_[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
  assert.equal(t.headers['cache-control'], 'no-store');
  const w = await whoami(t.body.access_token);
  assert.equal(w.statusCode, 200);
  assert.deepEqual(w.body.scopes, ['documents:read', 'documents:write']);
  assert.equal(w.body.user_id, 1);
  assert.match(w.body.name, /^OAuth: Claude$/);
  // token theft (database leak): nothing raw is stored anywhere
  const dump = JSON.stringify(db.sb.tables);
  for (const secret of [t.body.access_token, t.body.refresh_token, code]) assert.ok(!dump.includes(secret), 'a raw secret reached the database');
  const row = db.sb.tables.mdshare_agent_tokens.find((r) => r.oauth_client_id === client.client_id);
  assert.equal(row.token_hash, sha256Hex(t.body.access_token));
  assert.equal(row.refresh_hash, sha256Hex(t.body.refresh_token.split('.')[1]));
  assert.equal(row.refresh_family, t.body.refresh_token.slice(4).split('.')[0]);
  assert.ok(Date.parse(row.expires_at) - Date.now() <= 3600 * 1000 + 1000, 'access token lives one hour');
  assert.ok(Date.parse(row.refresh_expires_at) - Date.now() > 29 * 86400000);
  assert.equal(db.sb.tables.mdshare_oauth_codes[0].token_id, row.id);
});

test('token: PKCE, client, redirect_uri, resource and expiry are all enforced (code injection / theft)', async () => {
  reset();
  const wrong = async (name, make) => {
    const { client, p, code } = await connect();
    const other = await registerClient();
    const r = await make({ client, p, code, other });
    assert.equal(r.statusCode, 400, `${name}: ${JSON.stringify(r.body)}`);
    assert.ok(['invalid_grant', 'invalid_target'].includes(r.body.error), name);
    assert.equal(db.sb.tables.mdshare_agent_tokens.filter((x) => x.oauth_client_id).length, 0, `${name}: nothing issued`);
    db.sb.reset();
  };
  await wrong('wrong verifier', ({ client, code }) => exchange(client, { verifier: randomBytes(32).toString('base64url') }, code));
  await wrong('verifier too short', ({ client, code }) => exchange(client, { verifier: 'short' }, code));
  await wrong('verifier absent', ({ client, p, code }) => exchange(client, p, code, { code_verifier: undefined }));
  await wrong('challenge sent as verifier (plain downgrade)', ({ client, p, code }) => exchange(client, { verifier: p.challenge }, code));
  await wrong('another client redeems the code', ({ other, p, code }) => exchange(other, p, code));
  await wrong('different redirect_uri', ({ client, p, code }) => exchange(client, p, code, { redirect_uri: 'https://evil.example/cb' }));
  await wrong('missing redirect_uri', ({ client, p, code }) => exchange(client, p, code, { redirect_uri: undefined }));
  await wrong('wrong resource', ({ client, p, code }) => exchange(client, p, code, { resource: 'https://other.example/mcp' }));
  await wrong('unknown code', ({ client, p }) => exchange(client, p, 'mdc_' + randomBytes(24).toString('base64url')));
  await wrong('expired code', async ({ client, p, code }) => { db.sb.tables.mdshare_oauth_codes[0].expires_at = new Date(Date.now() - 1000).toISOString(); return exchange(client, p, code); });
  const unknownClient = await oauth('token', { method: 'POST', body: { grant_type: 'authorization_code', code: 'x', code_verifier: 'y'.repeat(43), client_id: 'mdcl_nope1234567890123456' } });
  assert.equal(unknownClient.statusCode, 401);
  assert.equal(unknownClient.body.error, 'invalid_client');
  assert.equal((await oauth('token', { method: 'POST', body: { grant_type: 'password' } })).statusCode, 401);
  assert.equal((await oauth('token', { method: 'GET' })).statusCode, 405);
  const { client } = await connect();
  assert.equal((await oauth('token', { method: 'POST', body: { grant_type: 'client_credentials', client_id: client.client_id } })).body.error, 'unsupported_grant_type');
});

test('token: a replayed authorization code is refused and revokes the token it produced', async () => {
  reset();
  const { client, p, code } = await connect();
  const first = await exchange(client, p, code);
  assert.equal(first.statusCode, 200);
  assert.equal((await whoami(first.body.access_token)).statusCode, 200);
  const replay = await exchange(client, p, code);
  assert.equal(replay.statusCode, 400);
  assert.equal(replay.body.error, 'invalid_grant');
  assert.equal((await whoami(first.body.access_token)).statusCode, 401, 'the first access token no longer works');
  const refresh = await oauth('token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: client.client_id } });
  assert.equal(refresh.body.error, 'invalid_grant', 'nor does its refresh token');
});

test('token: two concurrent redemptions of one code yield at most one working grant', async () => {
  reset();
  const { client, p, code } = await connect();
  const [a, b] = await Promise.all([exchange(client, p, code), exchange(client, p, code)]);
  const ok = [a, b].filter((r) => r.statusCode === 200);
  assert.ok(ok.length <= 1, 'never two successes');
  for (const r of ok) assert.equal((await whoami(r.body.access_token)).statusCode, ok.length === 1 && [a, b].some((x) => x.statusCode !== 200) ? 401 : 200);
});

test('a disabled user cannot redeem a code, and a disabled user\'s OAuth token stops working', async () => {
  reset();
  addUser(2);
  const { client, p, code } = await connect({ cookie: await userCookie(2) });
  const t = await exchange(client, p, code);
  assert.equal(t.statusCode, 200);
  assert.equal((await whoami(t.body.access_token)).body.user_id, 2);
  db.sb.tables.mdshare_users.find((u) => u.id === 2).disabled = true;
  assert.equal((await whoami(t.body.access_token)).statusCode, 401, 'the kill switch covers OAuth tokens');
  const again = await connect({ cookie: await userCookie(2) }).catch((e) => e);
  assert.ok(again instanceof Error, 'a disabled user cannot even reach the consent screen (their session counts as signed out)');
});

// ---------- refresh ----------
test('refresh: rotates both tokens; the old access token is replaced; scope cannot widen; a reused refresh token revokes the grant', async () => {
  reset();
  const { client, p, code } = await connect({ scopes: ['documents:read'] });
  const t1 = (await exchange(client, p, code)).body;
  const refresh = (token, extra = {}, c = client) => oauth('token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: token, client_id: c.client_id, ...extra } });
  const widen = await refresh(t1.refresh_token, { scope: 'documents:read documents:write' });
  assert.equal(widen.body.error, 'invalid_scope');
  const other = await registerClient();
  assert.equal((await refresh(t1.refresh_token, {}, other)).body.error, 'invalid_grant', 'another client cannot use it');
  const r2 = await refresh(t1.refresh_token, { scope: 'documents:read' });
  assert.equal(r2.statusCode, 200, JSON.stringify(r2.body));
  const t2 = r2.body;
  assert.notEqual(t2.access_token, t1.access_token);
  assert.notEqual(t2.refresh_token, t1.refresh_token);
  assert.equal(t2.scope, 'documents:read');
  assert.equal((await whoami(t1.access_token)).statusCode, 401, 'the superseded access token is dead');
  assert.equal((await whoami(t2.access_token)).statusCode, 200);
  const dump = JSON.stringify(db.sb.tables);
  for (const secret of [t1.refresh_token, t2.refresh_token, t1.access_token, t2.access_token]) assert.ok(!dump.includes(secret));
  // replay of the rotated refresh token = a stale copy exists: the whole grant ends
  const replay = await refresh(t1.refresh_token);
  assert.equal(replay.statusCode, 400);
  assert.equal(replay.body.error, 'invalid_grant');
  assert.equal((await whoami(t2.access_token)).statusCode, 401, 'access token of the revoked grant');
  assert.equal((await refresh(t2.refresh_token)).body.error, 'invalid_grant', 'and its refresh token');
  assert.equal(db.sb.tables.mdshare_agent_tokens.filter((r) => r.oauth_client_id === client.client_id).length, 1, 'rotation is in place: one row per grant');
});

test('refresh: an expired grant is refused; an access token that expired is a 401 until refreshed', async () => {
  reset();
  const { client, p, code } = await connect();
  const t = (await exchange(client, p, code)).body;
  const row = db.sb.tables.mdshare_agent_tokens.find((r) => r.oauth_client_id);
  row.expires_at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await whoami(t.access_token)).statusCode, 401);
  const ok = await oauth('token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: client.client_id } });
  assert.equal(ok.statusCode, 200);
  assert.equal((await whoami(ok.body.access_token)).statusCode, 200);
  row.refresh_expires_at = new Date(Date.now() - 1000).toISOString();
  const late = await oauth('token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: ok.body.refresh_token, client_id: client.client_id } });
  assert.equal(late.body.error, 'invalid_grant');
});

// ---------- revocation ----------
test('revoke: Settings -> Revoke (the existing token button) and /oauth/revoke both end the grant', async () => {
  reset();
  const a = await connect();
  const ta = (await exchange(a.client, a.p, a.code)).body;
  const listed = await call(auth, { query: { action: 'tokens' }, headers: { cookie: OWNER } });
  const g = listed.body.tokens.find((t) => t.oauth);
  assert.ok(g, 'the connected app is listed with the other tokens');
  assert.equal(g.status, 'active');
  assert.match(g.name, /^OAuth: /);
  assert.ok(Date.parse(g.expires_at) - Date.now() > 29 * 86400000, 'the shown expiry is the grant\'s, not the 1-hour access token\'s');
  assert.ok(!JSON.stringify(listed.body).includes('hash'), 'no hash is ever listed');
  const del = await call(auth, { method: 'DELETE', headers: { cookie: OWNER }, body: { action: 'revoke_token', id: g.id } });
  assert.equal(del.statusCode, 200);
  assert.equal((await whoami(ta.access_token)).statusCode, 401);
  assert.equal((await oauth('token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: ta.refresh_token, client_id: a.client.client_id } })).body.error, 'invalid_grant');
  assert.equal((await call(auth, { query: { action: 'tokens' }, headers: { cookie: OWNER } })).body.tokens.find((t) => t.oauth).status, 'revoked');

  const b = await connect();
  const tb = (await exchange(b.client, b.p, b.code)).body;
  const rev = (token, c) => oauth('revoke', { method: 'POST', body: { token, client_id: c.client_id } });
  const other = await registerClient();
  assert.equal((await rev(tb.access_token, other)).statusCode, 200, 'always 200');
  assert.equal((await whoami(tb.access_token)).statusCode, 200, 'another client cannot revoke it');
  assert.equal((await rev(tb.refresh_token, b.client)).statusCode, 200);
  assert.equal((await whoami(tb.access_token)).statusCode, 401);
  const c = await connect();
  const tc = (await exchange(c.client, c.p, c.code)).body;
  assert.equal((await rev(tc.access_token, c.client)).statusCode, 200);
  assert.equal((await whoami(tc.access_token)).statusCode, 401, 'revoking by access token works too');
  assert.equal((await rev('garbage', c.client)).statusCode, 200);
});

// ---------- scope escalation via the API itself ----------
test('an OAuth-connected app cannot mint a browser session (entry-link), the escalation a documents:write token would otherwise have', async () => {
  reset();
  addUser(2);
  const { client, p, code } = await connect({ cookie: await userCookie(2), scopes: ['documents:read', 'documents:write'] });
  const t = (await exchange(client, p, code)).body;
  const link = await call(auth, { method: 'POST', query: { action: 'entry-link' }, headers: { authorization: bearer(t.access_token) } });
  assert.equal(link.statusCode, 403);
  assert.match(link.body.error, /OAuth/);
  assert.equal(db.sb.tables.mdshare_users.find((u) => u.id === 2).entry_hash, null, 'no link was created');
  const normal = await call(auth, { method: 'POST', query: { action: 'signup' }, body: {}, ip: '10.145.0.1' });
  assert.equal(normal.statusCode, 201);
  const ordinary = await call(auth, { method: 'POST', query: { action: 'entry-link' }, headers: { authorization: bearer(normal.body.token) } });
  assert.equal(ordinary.statusCode, 200, 'an ordinary agent token still can');
});

test('token: a client that sends its id as HTTP Basic still works (secret ignored); a garbage Basic header is invalid_client', async () => {
  reset();
  const { client, p, code } = await connect();
  const basic = 'Basic ' + Buffer.from(`${client.client_id}:ignored-secret`).toString('base64');
  const t = await oauth('token', { method: 'POST', headers: { authorization: basic }, body: { grant_type: 'authorization_code', code, code_verifier: p.verifier, redirect_uri: REDIRECT } });
  assert.equal(t.statusCode, 200, JSON.stringify(t.body));
  const bad = await oauth('token', { method: 'POST', headers: { authorization: 'Basic !!!notbase64' }, body: { grant_type: 'refresh_token', refresh_token: 'mdr_x' } });
  assert.equal(bad.statusCode, 401);
});

test('token endpoint is rate limited per IP (guessing)', async () => {
  reset();
  const ip = '10.146.0.1';
  let last;
  for (let i = 0; i < 125; i++) last = await oauth('token', { method: 'POST', ip, body: { grant_type: 'refresh_token', refresh_token: 'mdr_x', client_id: 'mdcl_nope1234567890123456' } });
  assert.equal(last.statusCode, 429);
});

// ---------- review findings (2026-12-10 adversarial review) ----------
test('F2: a thief who rotates a stolen refresh token twice is still caught when the real app presents its old one', async () => {
  reset();
  const { client, p, code } = await connect();
  const t1 = (await exchange(client, p, code)).body;
  const refresh = (token) => oauth('token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: token, client_id: client.client_id } });
  const t2 = (await refresh(t1.refresh_token)).body;
  const t3 = (await refresh(t2.refresh_token)).body;
  assert.equal((await whoami(t3.access_token)).statusCode, 200);
  const victim = await refresh(t1.refresh_token);
  assert.equal(victim.statusCode, 400);
  assert.match(victim.body.error_description, /already used.*revoked/);
  assert.equal((await whoami(t3.access_token)).statusCode, 401, 'the thief\'s grant is dead');
  assert.equal((await refresh(t3.refresh_token)).body.error, 'invalid_grant');
  assert.equal(db.sb.tables.mdshare_agent_tokens.find((r) => r.oauth_client_id).revoked_at !== null, true);
  // a refresh token with the right family but a made-up secret also ends the grant; garbage is just unknown
  const c2 = await connect();
  const g = (await exchange(c2.client, c2.p, c2.code)).body;
  const forged = `${g.refresh_token.split('.')[0]}.${'A'.repeat(43)}`;
  assert.equal((await oauth('token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: forged, client_id: c2.client.client_id } })).statusCode, 400);
  assert.equal((await whoami(g.access_token)).statusCode, 401);
  const c3 = await connect();
  const h = (await exchange(c3.client, c3.p, c3.code)).body;
  for (const junk of ['mdr_short', 'x', `mdr_${'A'.repeat(22)}.${'A'.repeat(43)}`]) assert.equal((await oauth('token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: junk, client_id: c3.client.client_id } })).statusCode, 400);
  assert.equal((await whoami(h.access_token)).statusCode, 200, 'junk tokens revoke nothing');
});

test('F3: registration is limited per IPv6 /64, the table cleans itself, and a user can only hold so many connected apps', async () => {
  reset();
  const { ipBucket } = await import('../api/_lib/oauth.js');
  assert.equal(ipBucket('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), ipBucket('2001:DB8:1:2::1'));
  assert.notEqual(ipBucket('2001:db8:1:2::1'), ipBucket('2001:db8:1:3::1'));
  assert.equal(ipBucket('1.2.3.4'), '1.2.3.4');
  assert.equal(ipBucket('::ffff:1.2.3.4'), '::ffff:1.2.3.4');
  let last;
  for (let i = 0; i < 21; i++) last = await oauth('register', { method: 'POST', ip: `2001:db8:77:1:${i.toString(16)}::${i + 1}`, body: { client_name: 'x', redirect_uris: [REDIRECT] } });
  assert.equal(last.statusCode, 429, 'twenty-one addresses of one /64 share one budget');
  // a full table evicts old never-approved rows instead of staying closed; approved live ones stay
  reset();
  const old = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  for (let i = 0; i < 2001; i++) db.sb.tables.mdshare_oauth_clients.push({ client_id: `mdcl_fill${String(i).padStart(14, '0')}`, client_name: 'fill', redirect_uris: [REDIRECT], created_at: old, last_used_at: i === 0 ? new Date().toISOString() : null });
  const fresh = await oauth('register', { method: 'POST', body: { client_name: 'legit', redirect_uris: [REDIRECT] } });
  assert.equal(fresh.statusCode, 201, JSON.stringify(fresh.body));
  assert.ok(db.sb.tables.mdshare_oauth_clients.some((c) => c.client_id === 'mdcl_fill00000000000000'), 'a client a user approved is kept');
  assert.ok(db.sb.tables.mdshare_oauth_clients.length < 10);
  // clients that no grant used for 35 days are dead weight
  reset();
  const dead = new Date(Date.now() - 40 * 86400000).toISOString();
  for (let i = 0; i < 2001; i++) db.sb.tables.mdshare_oauth_clients.push({ client_id: `mdcl_dead${String(i).padStart(14, '0')}`, client_name: 'dead', redirect_uris: [REDIRECT], created_at: dead, last_used_at: dead });
  assert.equal((await oauth('register', { method: 'POST', body: { client_name: 'legit', redirect_uris: [REDIRECT] } })).statusCode, 201);
  // per-user cap of connected apps at the consent POST
  reset();
  for (let i = 0; i < 25; i++) { const c = await connect(); assert.equal((await exchange(c.client, c.p, c.code)).statusCode, 200); }
  const client = await registerClient();
  const p = pkce();
  const ticket = ticketOf(await oauth('authorize', { query: authQuery(client, p), headers: { cookie: OWNER } }));
  const capped = await oauth('authorize', { method: 'POST', headers: { cookie: OWNER, ...same }, body: { ticket, decision: 'approve', scope: ['documents:read'] } });
  assert.equal(capped.statusCode, 400);
  assert.match(String(capped.body), /25 connected apps/);
  assert.equal(capped.headers.location, undefined);
});

test('F3: redeeming a code and refreshing keep the client "in use"', async () => {
  reset();
  const { client, p, code } = await connect();
  const row = db.sb.tables.mdshare_oauth_clients.find((c) => c.client_id === client.client_id);
  row.last_used_at = new Date(Date.now() - 20 * 86400000).toISOString();
  const t = (await exchange(client, p, code)).body;
  assert.ok(Date.now() - Date.parse(row.last_used_at) < 5000, 'redemption touches it');
  row.last_used_at = new Date(Date.now() - 20 * 86400000).toISOString();
  await oauth('token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: client.client_id } });
  assert.ok(Date.now() - Date.parse(row.last_used_at) < 5000, 'refresh touches it');
});

test('F4: a concurrent code replay revokes the winner even when the grant insert is slow (the loser marks the code, the winner re-checks)', async () => {
  reset();
  const { client, p, code } = await connect();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/rest/v1/mdshare_agent_tokens') && init && init.method === 'POST') await new Promise((r) => setTimeout(r, 150));
    return realFetch(url, init);
  };
  try {
    const [a, b] = await Promise.all([exchange(client, p, code), exchange(client, p, code)]);
    const ok = [a, b].filter((r) => r.statusCode === 200);
    assert.ok(ok.length <= 1);
    for (const r of ok) assert.equal((await whoami(r.body.access_token)).statusCode, 401, 'the winner\'s grant did not survive the replay');
    const g = db.sb.tables.mdshare_agent_tokens.find((r) => r.oauth_client_id);
    assert.ok(!g || g.revoked_at, 'no live grant is left');
    assert.ok(db.sb.tables.mdshare_oauth_codes[0].replayed_at, 'the replay is recorded on the code');
  } finally { globalThis.fetch = realFetch; }
});

test('F6: the consent page says who is signed in (label, number, since when) and offers Sign out; signing out clears the session', async () => {
  reset();
  addUser(2);
  db.sb.tables.mdshare_users.find((u) => u.id === 2).label = 'Mallory';
  const client = await registerClient();
  const p = pkce();
  const page = await oauth('authorize', { query: authQuery(client, p), headers: { cookie: await userCookie(2) } });
  const html = String(page.body);
  assert.match(html, /“Mallory”, account #2 since \d{4}-\d{2}-\d{2}/);
  assert.match(html, /name="decision" value="signout"/);
  const out = await oauth('authorize', { method: 'POST', headers: { cookie: await userCookie(2), ...same }, body: { ticket: ticketOf(page), decision: 'signout' } });
  assert.equal(out.statusCode, 401);
  assert.match(out.headers['set-cookie'], /mdshare_auth=; Max-Age=0/);
  assert.match(String(out.body), /Signed out/);
  assert.equal(db.sb.tables.mdshare_oauth_codes.length, 0);
  const forged = await oauth('authorize', { method: 'POST', headers: { cookie: await userCookie(2), origin: 'https://evil.example' }, body: { ticket: ticketOf(page), decision: 'signout' } });
  assert.equal(forged.statusCode, 403, 'sign-out is CSRF-guarded like the rest');
});
