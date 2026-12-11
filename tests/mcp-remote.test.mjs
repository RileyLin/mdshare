// Remote MCP, part 2: the hosted endpoint POST /mcp (api/_lib/mcp-remote.js, dispatched from api/auth.js as
// ?mcp=1): auth, protocol eras (legacy + 2026-07-28), the shared tool table, in-process tool calls, and the
// negative tests (anonymous, cookie, Origin, owner scoping, scopes, limits).
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, userCookie, asUser } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
delete process.env.OPENAI_API_KEY;
delete process.env.MDSHARE_MAX_USERS;
delete process.env.MDSHARE_ANON_CREATE;

const db = await useFakeDb();
const { default: auth } = await import('../api/auth.js');
const { default: share } = await import('../api/share.js');
const { createToken } = await import('../api/_lib/agent-tokens.js');
const { TOOLS: CORE_TOOLS } = await import('../mcp/src/tools-core.js');
const { TOOLS: STDIO_TOOLS } = await import('../mcp/src/tools.ts');
const { inProcessFetch, toolContext, originAllowed, shimRequest } = await import('../api/_lib/mcp-remote.js');
test.after(() => db.close());

let ipSeq = 0;
const freshIp = () => `10.150.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
const bearer = (raw) => ['Bea', 'rer'].join('') + ' ' + raw;
async function call(handler, req = {}) {
  const res = responseRecorder();
  await handler({ method: 'GET', query: {}, body: undefined, ...req, headers: { host: '127.0.0.1:3000', ...(req.headers || {}) }, socket: { remoteAddress: req.ip || freshIp() } }, res);
  return res;
}
const mcpCall = (body, { token, headers = {}, method = 'POST', ip } = {}) =>
  call(auth, { method, query: { mcp: '1' }, body, ip, headers: { 'content-type': 'application/json', ...(token ? { authorization: bearer(token) } : {}), ...headers } });
const rpc = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
const MODERN_META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 't', version: '0' }, 'io.modelcontextprotocol/clientCapabilities': {} };
const modern = (method, params = {}, id = 1) => rpc(method, { ...params, _meta: MODERN_META }, id);
const modernHeaders = (method, name) => ({ 'mcp-protocol-version': '2026-07-28', 'mcp-method': method, ...(name ? { 'mcp-name': name } : {}) });
const reset = () => { db.sb.reset(); db.calls.length = 0; };
const ALL = ['documents:read', 'documents:write', 'documents:publish'];
async function mint(uid = 1, scopes = ALL, name = 'remote test') {
  if (uid > 1 && !db.sb.tables.mdshare_users.some((u) => u.id === uid)) db.sb.tables.mdshare_users.push({ id: uid, created_at: new Date().toISOString(), label: `u${uid}`, entry_hash: null, disabled: false, quota_docs_per_day: 200, quota_bytes: 524288, sessions_valid_after: null });
  return createToken(await asUser(uid), { name, scopes, expiresInDays: 30 });
}
const textOf = (r) => r.body.result.content[0].text;

// ---------- one tool table ----------
test('the remote endpoint and the stdio server share ONE tool table (same objects, same order)', async () => {
  assert.equal(CORE_TOOLS, STDIO_TOOLS, 'tools.ts re-exports tools-core.js TOOLS');
  reset();
  const t = await mint();
  const r = await mcpCall(rpc('tools/list'), { token: t.token });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.body.result.tools, JSON.parse(JSON.stringify(CORE_TOOLS)));
  assert.ok(r.body.result.tools.length >= 19);
  assert.deepEqual(r.body.result.tools.map((x) => x.name).slice(0, 3), ['share_markdown', 'share_diagram', 'upload_media']);
});

// ---------- authentication ----------
test('no anonymous access: no header -> 401 with the OAuth discovery pointer; bad/revoked/expired -> 401 invalid_token', async () => {
  reset();
  const none = await mcpCall(rpc('tools/list'));
  assert.equal(none.statusCode, 401);
  const wa = none.headers['www-authenticate'];
  assert.match(wa, /^Bearer /);
  assert.match(wa, /resource_metadata="http:\/\/127\.0\.0\.1:3000\/\.well-known\/oauth-protected-resource\/mcp"/);
  assert.match(wa, /scope="documents:read documents:write documents:publish"/);
  assert.doesNotMatch(wa, /invalid_token/, 'absent credentials are not an error code (RFC 6750)');
  for (const method of ['initialize', 'tools/list', 'tools/call', 'server/discover', 'ping']) assert.equal((await mcpCall(rpc(method))).statusCode, 401, `${method} needs auth too`);
  const bad = await mcpCall(rpc('tools/list'), { token: 'mds_' + 'x'.repeat(43) });
  assert.equal(bad.statusCode, 401);
  assert.match(bad.headers['www-authenticate'], /error="invalid_token"/);
  const t = await mint();
  db.sb.tables.mdshare_agent_tokens.find((x) => x.id === t.id).revoked_at = new Date().toISOString();
  assert.equal((await mcpCall(rpc('tools/list'), { token: t.token })).statusCode, 401, 'revoked');
  const t2 = await mint();
  db.sb.tables.mdshare_agent_tokens.find((x) => x.id === t2.id).expires_at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await mcpCall(rpc('tools/list'), { token: t2.token })).statusCode, 401, 'expired');
  assert.equal((await mcpCall(rpc('tools/list'), { token: 'short' })).statusCode, 401, 'malformed');
});

test('a browser session cookie is never accepted at /mcp (bearer only), so a visited web page cannot use it', async () => {
  reset();
  const r = await mcpCall(rpc('tools/list'), { headers: { cookie: await userCookie(1) } });
  assert.equal(r.statusCode, 401);
  const x = await mcpCall(rpc('tools/call', { name: 'share_markdown', arguments: { markdown: '# nope' } }), { headers: { cookie: await userCookie(1) } });
  assert.equal(x.statusCode, 401);
  assert.equal(db.sb.tables.mdshare_pastes.length, 0);
});

test('Origin validation (DNS rebinding / browser abuse): foreign origins 403, known hosts and loopback pass, preflight answers', async () => {
  reset();
  const t = await mint();
  const withOrigin = (origin) => mcpCall(rpc('tools/list'), { token: t.token, headers: { origin } });
  assert.equal((await withOrigin('https://evil.example')).statusCode, 403);
  assert.equal((await withOrigin('https://claude.ai.evil.example')).statusCode, 403);
  assert.equal((await withOrigin('null')).statusCode, 403);
  for (const o of ['https://claude.ai', 'https://chatgpt.com', 'http://localhost:6274', 'http://127.0.0.1:3000']) {
    const r = await withOrigin(o);
    assert.equal(r.statusCode, 200, o);
    assert.equal(r.headers['access-control-allow-origin'], o);
  }
  assert.equal((await mcpCall(rpc('tools/list'), { token: t.token })).headers['access-control-allow-origin'], undefined, 'no Origin, no CORS header');
  const pre = await mcpCall(undefined, { method: 'OPTIONS', headers: { origin: 'https://claude.ai' } });
  assert.equal(pre.statusCode, 204);
  assert.match(pre.headers['access-control-allow-headers'], /Authorization/);
  assert.equal((await mcpCall(undefined, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })).statusCode, 403);
  process.env.MDSHARE_MCP_ORIGINS = 'https://muse.example';
  assert.equal(originAllowed({ headers: { origin: 'https://muse.example', host: '127.0.0.1:3000' } }), true);
  delete process.env.MDSHARE_MCP_ORIGINS;
  assert.equal(originAllowed({ headers: { origin: 'https://muse.example', host: '127.0.0.1:3000' } }), false);
});

test('transport shape: stateless, POST only, one JSON-RPC message, JSON answers, bounded', async () => {
  reset();
  const t = await mint();
  const get = await mcpCall(undefined, { method: 'GET', token: t.token });
  assert.equal(get.statusCode, 405);
  assert.match(get.headers.allow, /POST/);
  assert.equal((await mcpCall(undefined, { method: 'DELETE', token: t.token })).statusCode, 405);
  assert.equal((await mcpCall([rpc('ping', undefined, 1), rpc('ping', undefined, 2)], { token: t.token })).statusCode, 400, 'no batches');
  assert.equal((await mcpCall('not json', { token: t.token })).statusCode, 400);
  assert.equal((await mcpCall({ foo: 1 }, { token: t.token })).statusCode, 400);
  assert.equal((await mcpCall(undefined, { token: t.token })).statusCode, 400);
  const note = await mcpCall({ jsonrpc: '2.0', method: 'notifications/initialized' }, { token: t.token });
  assert.equal(note.statusCode, 202);
  assert.equal(note.body, undefined);
  const ok = await mcpCall(rpc('ping'), { token: t.token });
  assert.match(ok.headers['content-type'], /^application\/json/);
  assert.equal(ok.headers['cache-control'], 'no-store');
  assert.equal(ok.headers['mcp-session-id'], undefined, 'no session is ever issued');
  assert.deepEqual(ok.body.result, {});
  const unk = await mcpCall(rpc('resources/list'), { token: t.token });
  assert.equal(unk.body.error.code, -32601);
});

// ---------- protocol eras ----------
test('legacy era: initialize negotiates a known version (or the newest legacy one) and returns instructions', async () => {
  reset();
  const t = await mint();
  for (const v of ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']) {
    const r = await mcpCall(rpc('initialize', { protocolVersion: v, capabilities: {}, clientInfo: { name: 'x', version: '1' } }), { token: t.token });
    assert.equal(r.body.result.protocolVersion, v);
  }
  const r = await mcpCall(rpc('initialize', { protocolVersion: '1999-01-01', capabilities: {} }), { token: t.token });
  assert.equal(r.body.result.protocolVersion, '2025-11-25');
  assert.equal(r.body.result.serverInfo.name, 'mdshare');
  assert.ok(r.body.result.capabilities.tools);
  assert.match(r.body.result.instructions, /get_rules/);
  assert.equal(r.body.result.resultType, undefined, 'legacy results carry no resultType');
});

test('2026-07-28 era: server/discover, per-request _meta, resultType, ttlMs/cacheScope, header validation', async () => {
  reset();
  const t = await mint();
  const d = await mcpCall(modern('server/discover'), { token: t.token, headers: modernHeaders('server/discover') });
  assert.equal(d.statusCode, 200, JSON.stringify(d.body));
  assert.deepEqual(d.body.result.supportedVersions, ['2026-07-28']);
  assert.equal(d.body.result.resultType, 'complete');
  assert.equal(d.body.result.cacheScope, 'private');
  assert.equal(typeof d.body.result.ttlMs, 'number');
  assert.equal(d.body.result._meta['io.modelcontextprotocol/serverInfo'].name, 'mdshare');
  const l = await mcpCall(modern('tools/list'), { token: t.token, headers: modernHeaders('tools/list') });
  assert.equal(l.body.result.resultType, 'complete');
  assert.equal(l.body.result.tools.length, CORE_TOOLS.length);
  const c = await mcpCall(modern('tools/call', { name: 'auth_status', arguments: {} }), { token: t.token, headers: modernHeaders('tools/call', 'auth_status') });
  assert.equal(c.body.result.resultType, 'complete');
  assert.equal(JSON.parse(c.body.result.content[0].text).ok, true);
  const b64 = '=?base64?' + Buffer.from('auth_status').toString('base64') + '?=';
  assert.equal((await mcpCall(modern('tools/call', { name: 'auth_status', arguments: {} }), { token: t.token, headers: modernHeaders('tools/call', b64) })).statusCode, 200, 'Base64 sentinel decoded');
  const mismatch = [
    ['no version header', {}],
    ['version header differs from _meta', { 'mcp-protocol-version': '2025-11-25', 'mcp-method': 'tools/list' }],
    ['Mcp-Method differs from the body', { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call' }],
    ['no Mcp-Method', { 'mcp-protocol-version': '2026-07-28' }],
  ];
  for (const [name, headers] of mismatch) {
    const r = await mcpCall(modern('tools/list'), { token: t.token, headers });
    assert.equal(r.statusCode, 400, name);
    assert.equal(r.body.error.code, -32020, name);
  }
  const nameMismatch = await mcpCall(modern('tools/call', { name: 'auth_status', arguments: {} }), { token: t.token, headers: modernHeaders('tools/call', 'read_document') });
  assert.equal(nameMismatch.body.error.code, -32020);
  const badVersion = await mcpCall(rpc('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } }), { token: t.token, headers: { 'mcp-protocol-version': '2099-01-01', 'mcp-method': 'tools/list' } });
  assert.equal(badVersion.statusCode, 400);
  assert.equal(badVersion.body.error.code, -32022);
  assert.ok(badVersion.body.error.data.supported.includes('2026-07-28'));
  const unknown = await mcpCall(modern('nope'), { token: t.token, headers: modernHeaders('nope') });
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.body.error.code, -32601);
  const legacyBadHeader = await mcpCall(rpc('tools/list'), { token: t.token, headers: { 'mcp-protocol-version': '2099-01-01' } });
  assert.equal(legacyBadHeader.statusCode, 400);
});

// ---------- tools run through the real handlers ----------
test('tools/call publishes and reads a document as the token\'s own user; the page stays private', async () => {
  reset();
  const t = await mint();
  const md = '# From a hosted assistant\n\nHello.';
  const pub = await mcpCall(rpc('tools/call', { name: 'share_markdown', arguments: { markdown: md, ttl: 3600 } }), { token: t.token });
  assert.equal(pub.statusCode, 200, JSON.stringify(pub.body));
  assert.notEqual(pub.body.result.isError, true, textOf(pub));
  const url = textOf(pub);
  assert.match(url, /^http:\/\/127\.0\.0\.1:3000\/v\/[A-Za-z0-9_-]+$/);
  const id = url.split('/v/')[1];
  const row = db.sb.tables.mdshare_pastes.find((p) => p.id === id);
  assert.equal(row.owner_id, 1);
  assert.equal(row.is_public, false, 'private by default');
  assert.equal(row.created_by_token, t.id);
  const read = await mcpCall(rpc('tools/call', { name: 'read_document', arguments: { id, kind: 'paste' } }), { token: t.token });
  assert.equal(textOf(read), md);
  const anon = await call(share, { query: { id } });
  assert.notEqual(anon.statusCode, 200, 'an anonymous reader still cannot read it');
  const who = await mcpCall(rpc('tools/call', { name: 'auth_status', arguments: {} }), { token: t.token });
  assert.deepEqual(JSON.parse(textOf(who)).scopes, ALL);
  const search = await mcpCall(rpc('tools/call', { name: 'search_documents', arguments: { q: 'hosted' } }), { token: t.token });
  assert.notEqual(search.body.result.isError, true, textOf(search));
  assert.match(textOf(search), new RegExp(id));
  const priv = await mcpCall(rpc('tools/call', { name: 'publish_document', arguments: { id, kind: 'paste', is_public: true } }), { token: t.token });
  assert.notEqual(priv.body.result.isError, true, textOf(priv));
});

test('scopes and owner scoping are the handlers\' own: a read-only token cannot publish; another user cannot read your document', async () => {
  reset();
  const writer = await mint(1, ALL);
  const reader = await mint(1, ['documents:read']);
  const other = await mint(2, ALL, 'other user');
  const pub = await mcpCall(rpc('tools/call', { name: 'share_markdown', arguments: { markdown: '# secret' } }), { token: writer.token });
  const id = textOf(pub).split('/v/')[1];
  const denied = await mcpCall(rpc('tools/call', { name: 'share_markdown', arguments: { markdown: '# x' } }), { token: reader.token });
  assert.equal(denied.statusCode, 200);
  assert.equal(denied.body.result.isError, true);
  assert.match(textOf(denied), /403|scope/i);
  assert.equal(db.sb.tables.mdshare_pastes.length, 1);
  const own = await mcpCall(rpc('tools/call', { name: 'read_document', arguments: { id, kind: 'paste' } }), { token: reader.token });
  assert.equal(textOf(own), '# secret', 'documents:read sees the owner\'s library');
  const cross = await mcpCall(rpc('tools/call', { name: 'read_document', arguments: { id, kind: 'paste' } }), { token: other.token });
  assert.equal(cross.body.result.isError, true);
  assert.doesNotMatch(textOf(cross), /secret/);
  const crossPub = await mcpCall(rpc('tools/call', { name: 'publish_document', arguments: { id, kind: 'paste', is_public: true } }), { token: other.token });
  assert.equal(crossPub.body.result.isError, true);
  assert.equal(db.sb.tables.mdshare_pastes.find((p) => p.id === id).is_public, false);
  const created = await mcpCall(rpc('tools/call', { name: 'share_markdown', arguments: { markdown: '# mine' } }), { token: other.token });
  assert.equal(db.sb.tables.mdshare_pastes.find((p) => p.id === textOf(created).split('/v/')[1]).owner_id, 2);
});

test('tool errors are results (isError), unknown tools are protocol errors, and no response ever contains the token', async () => {
  reset();
  const t = await mint();
  const missing = await mcpCall(rpc('tools/call', { name: 'share_markdown', arguments: {} }), { token: t.token });
  assert.equal(missing.body.result.isError, true);
  assert.match(textOf(missing), /markdown argument is required/);
  const unknown = await mcpCall(rpc('tools/call', { name: 'rm_rf', arguments: {} }), { token: t.token });
  assert.equal(unknown.body.error.code, -32602);
  const hostile = await mcpCall(rpc('tools/call', { name: 'read_document', arguments: { id: '../../etc/passwd?x=1', kind: 'paste' } }), { token: t.token });
  assert.equal(hostile.body.result.isError, true);
  const weird = await mcpCall(rpc('tools/call', { name: 'share_markdown', arguments: 'not an object' }), { token: t.token });
  assert.equal(weird.body.result.isError, true);
  for (const r of [missing, unknown, hostile, weird]) assert.ok(!JSON.stringify(r.body).includes(t.token), 'the token is never echoed');
  const huge = await mcpCall(rpc('tools/call', { name: 'upload_media', arguments: { data: Buffer.alloc(3.2 * 1024 * 1024, 1).toString('base64'), mime: 'image/png' } }), { token: t.token });
  assert.equal(huge.body.result.isError, true);
  assert.match(textOf(huge), /3MB/);
});

test('the in-process dispatcher only ever calls this site, with only the caller\'s bearer token and never a cookie', async () => {
  const req = { headers: { host: '127.0.0.1:3000', cookie: 'mdshare_auth=SECRET', origin: 'https://claude.ai', 'x-real-ip': '9.9.9.9' }, socket: { remoteAddress: '1.1.1.1' } };
  const f = inProcessFetch(req, 'mds_abc', 'http://127.0.0.1:3000');
  await assert.rejects(f('https://evil.example/api/share'), /only call this site/);
  await assert.rejects(f('http://127.0.0.1:3001/api/share'), /only call this site/);
  const nf = await f('http://127.0.0.1:3000/api/nonexistent');
  assert.equal(nf.status, 404);
  const ctx = toolContext(req, 'mds_abc');
  assert.equal(ctx.endpoints.share, 'http://127.0.0.1:3000/api/share');
  assert.equal(ctx.token, 'mds_abc');
  assert.ok(ctx.maxUploadBytes <= 4 * 1024 * 1024);
});

test('rate limits: per token and per IP, with Retry-After', async () => {
  reset();
  const t = await mint();
  const ip = '10.151.0.1';
  let last;
  for (let i = 0; i < 125; i++) last = await mcpCall(rpc('ping'), { token: t.token, ip });
  assert.equal(last.statusCode, 429);
  assert.ok(Number(last.headers['retry-after']) >= 1);
  const t2 = await mint(1, ALL, 'second');
  assert.equal((await mcpCall(rpc('ping'), { token: t2.token, ip })).statusCode, 200, 'a different token is not throttled by the first');
  let ipLast;
  const ip2 = '10.151.0.2';
  for (let i = 0; i < 605; i++) ipLast = await mcpCall(rpc('ping'), { ip: ip2 });
  assert.equal(ipLast.statusCode, 429, 'unauthenticated floods are throttled per IP before any lookup');
});

test('F5: the request a handler sees carries only the bearer token, the caller\'s network address, user-agent and host: no cookie, Origin or anything else', () => {
  const origReq = { headers: { host: '127.0.0.1:3000', cookie: 'mdshare_auth=SECRET', origin: 'https://claude.ai', 'user-agent': 'ua/1', 'x-forwarded-for': '6.6.6.6, 7.7.7.7', 'x-vercel-forwarded-for': '9.9.9.9', 'x-real-ip': '8.8.8.8', authorization: 'Bearer other', 'x-api-key': 'k', referer: 'https://claude.ai/chat' }, socket: { remoteAddress: '1.1.1.1' } };
  const u = new URL('http://127.0.0.1:3000/api/share?id=abc');
  const req = shimRequest(origReq, 'mds_tool_token', u, { path: '/api/share', query: { id: 'abc' } }, { method: 'post', body: JSON.stringify({ a: 1 }) });
  assert.deepEqual(Object.keys(req.headers).sort(), ['authorization', 'content-type', 'host', 'user-agent', 'x-vercel-forwarded-for']);
  assert.equal(req.headers.authorization, 'Bearer mds_tool_token', 'the bearer is the tool token, not the incoming Authorization header');
  assert.equal(req.headers['x-vercel-forwarded-for'], '9.9.9.9');
  assert.deepEqual(req.cookies, {});
  assert.equal(req.method, 'POST');
  assert.deepEqual(req.body, { a: 1 });
  const get = shimRequest(origReq, 'mds_tool_token', u, { path: '/api/share', query: {} });
  assert.equal(get.headers['content-type'], undefined);
  assert.equal(get.body, undefined);
});
