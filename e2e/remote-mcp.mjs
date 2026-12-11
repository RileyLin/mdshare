// e2e/remote-mcp.mjs: the hosted remote MCP endpoint (POST /mcp) driven by the OFFICIAL
// @modelcontextprotocol/sdk client over Streamable HTTP against the local stack, as a hosted assistant would.
//   remote-mcp-bearer     Authorization: Bearer <agent token> -> list tools, publish a doc, read it back
//   remote-mcp-oauth      discovery -> dynamic registration -> PKCE authorize (Playwright drives the consent
//                         page) -> token -> tools/call -> refresh -> revoke -> 401
//   remote-mcp-discovery  the documents a client reads first, the 401 challenge, the consent page's headers
// run.mjs passes its own helpers in `h`.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { TOOLS } from '../mcp/src/tools-core.js';

const SCOPES = ['documents:read', 'documents:write', 'documents:publish'];
const REDIRECT = 'http://localhost:8765/callback';

async function mintToken(ctx, h, name = 'remote mcp e2e') {
  const r = await h.ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name, scopes: SCOPES, expires_in_days: 7 });
  if (!r.json || !r.json.token) throw new Error(`could not mint a token: ${r.status} ${r.text}`);
  return r.json;
}
// A distinct client address per run (the harness shares 127.0.0.1 with every other feature, and creates are limited per IP).
const CLIENT_IP = { 'x-vercel-forwarded-for': '10.201.7.9' };
const connect = async (url, init = {}, authProvider) => {
  const client = new Client({ name: 'e2e-sdk-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { ...init, headers: { ...CLIENT_IP, ...(init.headers || {}) } }, authProvider });
  await client.connect(transport);
  return { client, transport };
};
const textOf = (r) => (r.content || []).map((c) => c.text).join('');

// ---------- Bearer ----------
export async function runRemoteMcpBearer(ctx, ok, h) {
  const url = `${ctx.serverUrl}/mcp`;
  const tok = await mintToken(ctx, h);
  const { client } = await connect(url, { headers: { Authorization: `Bearer ${tok.token}` } });
  ok(client.getServerVersion()?.name === 'mdshare', `initialize answered by mdshare (${JSON.stringify(client.getServerVersion())})`);
  const listed = await client.listTools();
  const names = listed.tools.map((t) => t.name);
  ok(names.length === TOOLS.length && TOOLS.every((t, i) => names[i] === t.name), `tools/list is the stdio server's tool table, same order (${names.length} tools)`);
  ok(listed.tools.find((t) => t.name === 'share_markdown')?.inputSchema?.required?.[0] === 'markdown', 'schemas come through intact');

  const md = `# Remote MCP bearer test\n\nPublished through POST /mcp by the official SDK client.\n`;
  const pub = await client.callTool({ name: 'share_markdown', arguments: { markdown: md, ttl: 3600 } });
  const link = textOf(pub);
  ok(!pub.isError && /\/v\/[A-Za-z0-9_-]+$/.test(link), `share_markdown returned a link (${link})`);
  const id = link.split('/v/')[1];
  const read = await client.callTool({ name: 'read_document', arguments: { id, kind: 'paste' } });
  ok(textOf(read) === md, 'read_document returns exactly what was published');
  const anon = await fetch(`${ctx.serverUrl}/raw/${id}`);
  ok(anon.status === 401 || anon.status === 404, `the page is private to a stranger (HTTP ${anon.status})`);
  const owner = await h.ownerApi(ctx, 'GET', `/api/pastes`);
  ok(Array.isArray(owner.json) && owner.json.some((p) => p.id === id), 'and it is in the owner\'s library');
  const who = JSON.parse(textOf(await client.callTool({ name: 'auth_status', arguments: {} })));
  ok(JSON.stringify(who.scopes) === JSON.stringify(SCOPES), 'auth_status reports the token\'s own scopes');
  const rules = await client.callTool({ name: 'get_rules', arguments: {} });
  ok(rules.isError === true && /rules:read|403/.test(textOf(rules)), 'a tool the token has no scope for answers isError with the server\'s own 403 text');
  await client.close();

  let anonErr = null;
  try { await connect(url, {}); } catch (e) { anonErr = e; }
  ok(anonErr && anonErr.code === 401, `no Authorization header -> the SDK client is refused with 401 (${anonErr && anonErr.code})`);
  let badErr = null;
  try { await connect(url, { headers: { Authorization: 'Bearer mds_notatoken-notatoken-notatoken-0000' } }); } catch (e) { badErr = e; }
  ok(badErr && badErr.code === 401, 'a made-up token is refused with 401');
}

// ---------- OAuth ----------
class MemoryProvider {
  constructor(onAuthorize) { this._info = undefined; this._tokens = undefined; this._verifier = undefined; this.onAuthorize = onAuthorize; this.saved = []; this.stateSent = null; }
  get redirectUrl() { return REDIRECT; }
  get clientMetadata() { return { client_name: 'E2E hosted assistant', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }; }
  state() { this.stateSent = `st-${Math.random().toString(36).slice(2)}`; return this.stateSent; }
  clientInformation() { return this._info; }
  saveClientInformation(i) { this._info = i; }
  tokens() { return this._tokens; }
  saveTokens(t) { this._tokens = t; this.saved.push(t); }
  redirectToAuthorization(url) { this.authUrl = url; this.onAuthorize?.(url); }
  saveCodeVerifier(v) { this._verifier = v; }
  codeVerifier() { return this._verifier; }
  invalidateCredentials(scope) { this.invalidated = scope; if (scope === 'all' || scope === 'tokens') this._tokens = undefined; }
}

export async function runRemoteMcpOauth(ctx, ok, h) {
  const url = `${ctx.serverUrl}/mcp`;
  const provider = new MemoryProvider();
  // 1. an unauthenticated connect: the SDK discovers, registers and asks us to send the user to authorize
  const first = new Client({ name: 'e2e-sdk-client', version: '1.0.0' });
  const t1 = new StreamableHTTPClientTransport(new URL(url), { authProvider: provider, requestInit: { headers: CLIENT_IP } });
  let unauthorized = null;
  try { await first.connect(t1); } catch (e) { unauthorized = e; }
  ok(unauthorized instanceof UnauthorizedError, `the first connect ends in UnauthorizedError after discovery + registration (${unauthorized && unauthorized.constructor.name}: ${unauthorized && unauthorized.message})`);
  const info = provider.clientInformation();
  ok(info && /^mdcl_/.test(info.client_id), `dynamic client registration gave a client_id (${info && info.client_id})`);
  ok(ctx.sb.tables.mdshare_oauth_clients.some((c) => c.client_id === info.client_id && c.redirect_uris[0] === REDIRECT), 'the registry holds the exact redirect URI');
  const authUrl = provider.authUrl;
  ok(authUrl && authUrl.origin === ctx.serverUrl && authUrl.pathname === '/oauth/authorize', `redirected to our /oauth/authorize (${authUrl && authUrl.origin + authUrl.pathname})`);
  ok(authUrl.searchParams.get('code_challenge_method') === 'S256' && authUrl.searchParams.get('resource') === `${ctx.serverUrl}/mcp`, 'PKCE S256 and the resource indicator are on the request');

  // 2. the user: the consent page (Playwright), signed in as the owner
  let callbackUrl = null;
  await h.withContext(ctx, async (context) => {
    await context.route('http://localhost:8765/**', (route) => { callbackUrl = new URL(route.request().url()); route.fulfill({ status: 200, contentType: 'text/plain', body: 'connected' }); });
    const page = await h.openOwner(ctx, context, `${authUrl.pathname}${authUrl.search}`);
    await page.waitForSelector('form.consent', { timeout: 6000 });
    const txt = await page.evaluate(() => document.querySelector('form.consent').innerText);
    ok(/E2E hosted assistant/.test(txt) && /localhost:8765/.test(txt), 'the consent page names the app and where you are sent back');
    ok(/on your own computer/.test(txt), 'a localhost return address carries its warning');
    const boxes = await page.$$eval('input[name=scope]', (els) => els.map((e) => [e.value, e.checked]));
    ok(SCOPES.every((s) => boxes.find(([v, c]) => v === s && c)), 'the three default scopes are pre-ticked');
    ok(boxes.some(([v, c]) => v === 'documents:publish:any' && !c) && boxes.filter(([, c]) => c).length === 3, 'the dangerous and extra scopes are offered, unticked');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-consent-1280.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-consent-390.png'), fullPage: true });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    ok(!overflow, 'the consent page fits a phone (no horizontal scroll)');
    const heights = await page.$$eval('.consent .actions .btn', (els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    ok(heights.length === 2 && heights.every((x) => x >= 40), `Allow and Deny keep a tappable height on a phone (${heights})`);
    // take 'publish' away: the user picks the scopes, the app does not
    await page.uncheck('input[name=scope][value="documents:publish"]');
    try {
      const [req] = await Promise.all([page.waitForRequest((r) => r.url().startsWith('http://localhost:8765/'), { timeout: 8000 }), page.click('button[value=approve]')]);
      callbackUrl = new URL(req.url());
    } catch (e) { throw new Error(`${e.message}; page now: ${page.url()} :: ${(await page.evaluate(() => document.body.innerText)).slice(0, 300)}`, { cause: e }); }
  }, { viewport: { width: 1280, height: 900 } });
  ok(callbackUrl && callbackUrl.searchParams.get('code'), `the browser went back to the registered redirect URI with a code (${callbackUrl && callbackUrl.origin + callbackUrl.pathname})`);
  ok(callbackUrl.searchParams.get('state') === provider.stateSent, 'with the state the client sent');
  ok(callbackUrl.searchParams.get('iss') === ctx.serverUrl, 'and the issuer (RFC 9207)');

  // 3. finish: token endpoint, then use the connection
  await t1.finishAuth(callbackUrl.searchParams.get('code'));
  const granted = provider.tokens();
  ok(granted && granted.access_token && granted.refresh_token && granted.token_type.toLowerCase() === 'bearer', 'the code was exchanged for an access + refresh token');
  ok(granted.scope === 'documents:read documents:write', `the grant is what the user ticked, not what the app asked for (${granted.scope})`);
  const { client } = await connect(url, {}, provider);
  const names = (await client.listTools()).tools.map((t) => t.name);
  ok(names.length === TOOLS.length, 'tools/list works with the OAuth access token');
  const pub = await client.callTool({ name: 'share_markdown', arguments: { markdown: '# From OAuth\n\nHello.', ttl: 3600 } });
  const id = textOf(pub).split('/v/')[1];
  ok(!pub.isError && id, `share_markdown works (${textOf(pub)})`);
  ok(textOf(await client.callTool({ name: 'read_document', arguments: { id, kind: 'paste' } })).startsWith('# From OAuth'), 'read_document works');
  const denied = await client.callTool({ name: 'publish_document', arguments: { id, kind: 'paste', is_public: true } });
  ok(denied.isError === true, 'publish was un-ticked on the consent page, so publish_document is refused');
  const row = ctx.sb.tables.mdshare_agent_tokens.find((t) => t.oauth_client_id === info.client_id);
  ok(row && JSON.stringify(row.scopes) === JSON.stringify(['documents:read', 'documents:write']), 'stored scopes match');
  ok(!JSON.stringify(ctx.sb.tables).includes(granted.access_token) && !JSON.stringify(ctx.sb.tables).includes(granted.refresh_token), 'neither token is stored raw');

  // 4. Settings lists it like any token
  await h.withContext(ctx, async (context) => {
    const page = await h.openOwner(ctx, context, '/settings');
    await page.waitForSelector('#tokens-list .token-row', { timeout: 6000 });
    const rowText = await page.$eval('#tokens-list', (el) => el.innerText);
    ok(/OAuth: E2E hosted assistant/.test(rowText) && /connected app/.test(rowText), 'Settings -> API tokens shows the connected app');
    await page.locator('#tokens').screenshot({ path: ctx.proofPath.replace(/\.png$/, '-settings.png') });
  }, { viewport: { width: 1280, height: 900 } });

  // 5. refresh: the access token lapses (an hour), the SDK refreshes on its own
  const before = { refresh: granted.refresh_token, saves: provider.saved.length };
  row.expires_at = new Date(Date.now() - 5000).toISOString();
  const again = await client.callTool({ name: 'auth_status', arguments: {} });
  ok(!again.isError, 'after the access token expired, the next call still works');
  ok(provider.saved.length === before.saves + 1 && provider.tokens().refresh_token !== before.refresh, 'because the client refreshed (rotated refresh token saved)');
  ok(provider.tokens().access_token !== granted.access_token, 'with a new access token');
  const replay = await fetch(`${ctx.serverUrl}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: before.refresh, client_id: info.client_id }) });
  ok(replay.status === 400, 'replaying the old refresh token is refused');
  const afterReplay = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.tokens().access_token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  ok(afterReplay.status === 401, 'and that replay revoked the whole grant (the current access token now answers 401)');

  // 6. a fresh grant, revoked from Settings (the existing Revoke button)
  const provider2 = new MemoryProvider();
  const c2 = new Client({ name: 'e2e-sdk-client-2', version: '1.0.0' });
  const tr2 = new StreamableHTTPClientTransport(new URL(url), { authProvider: provider2, requestInit: { headers: CLIENT_IP } });
  try { await c2.connect(tr2); } catch { /* UnauthorizedError: expected */ }
  let cb2 = null;
  await h.withContext(ctx, async (context) => {
    await context.route('http://localhost:8765/**', (route) => { cb2 = new URL(route.request().url()); route.fulfill({ status: 200, body: 'ok' }); });
    const page = await h.openOwner(ctx, context, `${provider2.authUrl.pathname}${provider2.authUrl.search}`);
    await page.waitForSelector('form.consent');
    const [seen2] = await Promise.all([page.waitForRequest((r) => r.url().startsWith('http://localhost:8765/')), page.click('button[value=approve]')]);
    cb2 = new URL(seen2.url());
    await tr2.finishAuth(cb2.searchParams.get('code'));
    const live = await connect(url, {}, provider2);
    ok((await live.client.listTools()).tools.length === TOOLS.length, 'a second grant works');
    const settings = await h.openOwner(ctx, context, '/settings');
    await settings.waitForSelector('#tokens-list [data-revoke]', { timeout: 6000 });
    const targetRow = settings.locator('#tokens-list .token-row', { hasText: 'connected app' }).filter({ has: settings.locator('[data-revoke]') }).first();
    await targetRow.locator('[data-revoke]').click();
    await settings.waitForFunction(() => !document.querySelector('#tokens-list .token-row [data-revoke]') || true, null, { timeout: 3000 });
    let after = null;
    for (let i = 0; i < 20 && !after; i++) {
      const rowDb = ctx.sb.tables.mdshare_agent_tokens.find((t) => t.oauth_client_id === provider2.clientInformation().client_id);
      if (rowDb && rowDb.revoked_at) after = rowDb;
      else await new Promise((r) => setTimeout(r, 150));
    }
    ok(!!after, 'Revoke in Settings sets revoked_at on the grant');
    let revokedErr = null;
    try { await live.client.callTool({ name: 'auth_status', arguments: {} }); } catch (e) { revokedErr = e; }
    ok(revokedErr instanceof UnauthorizedError || /401|Unauthorized|invalid_grant/i.test(String(revokedErr && revokedErr.message)), `after revoke the SDK client gets 401 (${revokedErr && revokedErr.constructor.name}: ${revokedErr && revokedErr.message})`);
  }, { viewport: { width: 1280, height: 900 } });
  await client.close().catch(() => {});
}

// ---------- discovery + headers ----------
export async function runRemoteMcpDiscovery(ctx, ok, h) {
  const base = ctx.serverUrl;
  const get = async (p, init) => { const r = await fetch(`${base}${p}`, init); const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* html */ } return { r, text, json }; };
  const a = await get('/.well-known/oauth-protected-resource/mcp');
  ok(a.r.status === 200 && a.json.resource === `${base}/mcp` && a.json.authorization_servers[0] === base, 'protected-resource metadata (path form)');
  const a2 = await get('/.well-known/oauth-protected-resource');
  ok(a2.json && a2.json.resource === `${base}/mcp`, 'protected-resource metadata (root form)');
  const b = await get('/.well-known/oauth-authorization-server');
  ok(b.r.status === 200 && b.json.code_challenge_methods_supported.join() === 'S256' && b.json.registration_endpoint === `${base}/oauth/register` && b.json.issuer === base, 'authorization-server metadata');
  const b2 = await get('/.well-known/openid-configuration');
  ok(b2.json && b2.json.issuer === base, 'openid-configuration alias answers too');
  const n = await get('/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  ok(n.r.status === 401 && /resource_metadata="[^"]+oauth-protected-resource\/mcp"/.test(n.r.headers.get('www-authenticate') || ''), `no token: 401 + WWW-Authenticate resource_metadata (${n.r.headers.get('www-authenticate')})`);
  const g = await get('/mcp');
  ok(g.r.status === 405, 'GET /mcp is 405 (no session stream)');
  const o = await get('/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', Authorization: 'Bearer x' }, body: '{}' });
  ok(o.r.status === 403, 'a foreign Origin is 403');
  const reg = await get('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'x', redirect_uris: ['javascript:alert(1)'] }) });
  ok(reg.r.status === 400 && reg.json.error === 'invalid_redirect_uri', 'registration refuses a javascript: redirect');
  const reg2 = await get('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'x', redirect_uris: ['https://app.example/cb'] }) });
  const cid = reg2.json && reg2.json.client_id;
  const bad = await get(`/oauth/authorize?response_type=code&client_id=${cid}&redirect_uri=${encodeURIComponent('https://evil.example/cb')}&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256`, { redirect: 'manual' });
  ok(bad.r.status === 400 && !bad.r.headers.get('location'), 'an unregistered redirect_uri is an error page, never a redirect');
  const login = await get(`/oauth/authorize?response_type=code&client_id=${cid}&redirect_uri=${encodeURIComponent('https://app.example/cb')}&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256`, { redirect: 'manual' });
  ok(login.r.status === 401 && /Sign in to continue/.test(login.text) && !login.r.headers.get('location'), 'signed out: the mdshare sign-in card');
  const signed = await fetch(`${base}/oauth/authorize?response_type=code&client_id=${cid}&redirect_uri=${encodeURIComponent('https://app.example/cb')}&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256`, { headers: { cookie: ctx.ownerCookie }, redirect: 'manual' });
  const html = await signed.text();
  ok(signed.status === 200 && signed.headers.get('x-frame-options') === 'DENY' && /frame-ancestors 'none'/.test(signed.headers.get('content-security-policy') || '') && /<b>app\.example<\/b>/.test(html), 'consent page: not frameable, shows the return host');
  const forged = await fetch(`${base}/oauth/authorize`, { method: 'POST', headers: { cookie: ctx.ownerCookie, 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://evil.example' }, body: new URLSearchParams({ decision: 'approve', ticket: 'x.y', scope: 'documents:read' }), redirect: 'manual' });
  ok(forged.status === 403, 'a cross-site consent POST is refused');
  ok(ctx.sb.tables.mdshare_oauth_codes.length === 0, 'and no authorization code was ever issued');
}
