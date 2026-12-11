// The hosted remote MCP endpoint: POST https://<site>/mcp, MCP Streamable HTTP, stateless, JSON responses
// only (no SSE, no sessions, no long-lived function: nothing in the tool table streams). Underscore
// directory: not a Vercel function; api/auth.js dispatches `?mcp=1` here (vercel.json rewrite /mcp), so
// the 12-function cap holds. projects/mdshare/remote-mcp-2026-12-10/PLAN.md has the design.
//
// One tool table, two transports: TOOLS and callTool() come from mcp/src/tools-core.js, the same module
// the stdio server (`npx mdshare`) wraps. The only differences are the context: here the token is the
// caller's own Bearer token (an mdshare agent token, or an OAuth access token, which is the same kind of
// row), and every tool runs against the API handlers IN PROCESS (api/share.js, doc.js, ...) through a
// req/res shim, so auth, scopes, owner scoping, quotas, privacy and per-IP limits are the handlers' own
// and clientIp() still sees the real caller (a self-fetch from a Vercel function would not).
//
// Both protocol eras are served: 2024-11-05..2025-11-25 (initialize handshake, no session id issued) and
// 2026-07-28 (stateless: per-request _meta, MCP-Protocol-Version / Mcp-Method / Mcp-Name headers,
// server/discover, resultType). A request carrying _meta["io.modelcontextprotocol/protocolVersion"] is
// modern; anything else is legacy.
import { TOOLS, callTool } from '../../mcp/src/tools-core.js';
import { resolveAgentToken, parseBearer } from './agent-tokens.js';
import { rateLimiter, clientIp, clientAddressHeaders } from './rate-limit.js';
import { siteOrigin } from './content.js';
import { parseJsonBody } from './body.js';
import { SERVER_SCOPES } from './oauth.js';

const SERVER_NAME = 'mdshare';
const SERVER_VERSION = '1.4.0';
const LEGACY_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
const MODERN_VERSIONS = ['2026-07-28'];
const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_SERVER = 'io.modelcontextprotocol/serverInfo';
const MAX_BODY_CHARS = 4 * 1024 * 1024; // Vercel's own request cap is 4.5 MB
const MAX_UPLOAD_BYTES = 3 * 1024 * 1024; // base64 in a JSON body must fit under that cap

const INSTRUCTIONS =
  'mdshare: one rulebook for all your AI agents. Call get_rules (rules:read) before writing ' +
  'and follow any ACTIVE rule it returns -- these are the owner\'s own approved corrections, ' +
  'not suggestions. share_markdown/share_diagram publish readable pages where the owner can ' +
  'leave the next correction; list_feedback/resolve_feedback close that loop.';

// Browsers other than ours that may call /mcp with a bearer token (credentials are never ambient here:
// no cookie is ever accepted at this endpoint), plus any loopback origin (MCP Inspector, local dev).
const BROWSER_ORIGINS = new Set(['https://claude.ai', 'https://claude.com', 'https://chatgpt.com', 'https://chat.openai.com', 'https://grok.com', 'https://x.com', 'https://meta.ai', 'https://www.meta.ai', 'https://modelcontextprotocol.io']);
const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;
export function originAllowed(req) {
  const origin = req.headers?.origin;
  if (!origin) return true; // a server-side client (Anthropic, OpenAI, scripts) sends none
  if (origin === siteOrigin(req) || BROWSER_ORIGINS.has(origin) || LOOPBACK_ORIGIN.test(origin)) return true;
  return String(process.env.MDSHARE_MCP_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean).includes(origin);
}

// Per instance, best effort (api/_lib/rate-limit.js). The IP limit is generous because hosted assistants
// call from shared egress addresses; the token limit is the real brake.
const IP_LIMIT = rateLimiter({ limit: 600, windowMs: 60 * 1000 });
const TOKEN_LIMIT = rateLimiter({ limit: 120, windowMs: 60 * 1000 });

// ---------- in-process dispatch of the API handlers ----------
const HANDLERS = {
  '/api/share': () => import('../share.js'),
  '/api/diagram': () => import('../diagram.js'),
  '/api/archify': () => import('../archify.js'),
  '/api/pastes': () => import('../pastes.js'),
  '/api/pin': () => import('../pin.js'),
  '/api/auth': () => import('../auth.js'),
  '/api/doc': () => import('../doc.js'),
};
const FORWARDED = ['user-agent', 'host'];

// vercel.json's /api/media rewrites, applied by hand (they all land in api/share.js).
function route(pathname, query) {
  let m = /^\/api\/media\/([^/]+)\/finalize$/.exec(pathname);
  if (m) return { path: '/api/share', query: { ...query, resource: 'media', id: decodeURIComponent(m[1]), action: 'finalize' } };
  m = /^\/api\/media\/([^/]+)$/.exec(pathname);
  if (m) return { path: '/api/share', query: { ...query, resource: 'media', id: decodeURIComponent(m[1]) } };
  if (pathname === '/api/media') return { path: '/api/share', query: { ...query, resource: 'media' } };
  // Server-side AI illustrations (server-image-2026-12-11): the same two rewrites vercel.json has.
  m = /^\/api\/image\/([^/]+)$/.exec(pathname);
  if (m) return { path: '/api/share', query: { ...query, resource: 'image', id: decodeURIComponent(m[1]) } };
  if (pathname === '/api/image') return { path: '/api/share', query: { ...query, resource: 'image' } };
  return { path: pathname, query };
}

function responseShim() {
  const out = { statusCode: 200, headers: {}, chunks: [], done: false };
  const res = {
    get statusCode() { return out.statusCode; },
    set statusCode(v) { out.statusCode = v; },
    get headersSent() { return out.done; },
    status(code) { out.statusCode = code; return res; },
    setHeader(name, value) { out.headers[String(name).toLowerCase()] = value; return res; },
    getHeader(name) { return out.headers[String(name).toLowerCase()]; },
    json(value) { if (!out.headers['content-type']) out.headers['content-type'] = 'application/json; charset=utf-8'; out.chunks.push(JSON.stringify(value)); out.done = true; return res; },
    send(value) {
      if (value !== undefined && value !== null && typeof value === 'object' && !Buffer.isBuffer(value)) return res.json(value);
      if (value !== undefined && value !== null) out.chunks.push(Buffer.isBuffer(value) ? value : String(value));
      out.done = true;
      return res;
    },
    end(value) { if (value !== undefined && value !== null && value !== '') out.chunks.push(Buffer.isBuffer(value) ? value : String(value)); out.done = true; return res; },
    redirect(a, b) { out.statusCode = typeof a === 'number' ? a : 307; out.headers.location = typeof a === 'number' ? b : a; out.done = true; return res; },
  };
  return { res, out };
}

// The request a handler sees when a tool runs in process: ONLY the caller's bearer token, their network address
// (through clientAddressHeaders) and the two harmless headers in FORWARDED. Never their cookie, Origin or any other
// header (invariant "mcp-bearer-only", tests/mcp-remote.test.mjs).
export function shimRequest(origReq, token, u, r, init = {}) {
  const headers = { authorization: `Bearer ${token}`, ...clientAddressHeaders(origReq) };
  for (const h of FORWARDED) if (origReq.headers?.[h]) headers[h] = origReq.headers[h];
  let body;
  if (typeof init.body === 'string') {
    headers['content-type'] = 'application/json';
    body = parseJsonBody(init.body);
  }
  return { method: (init.method || 'GET').toUpperCase(), url: u.pathname + u.search, headers, query: r.query, body, cookies: {}, socket: origReq.socket };
}

// A fetch() stand-in for tools-core: the tool asks for a URL on this site, the matching handler runs
// in this process with ONLY the caller's bearer token (never a cookie).
export function inProcessFetch(origReq, token, origin) {
  return async function inProcess(url, init = {}) {
    const u = new URL(String(url));
    if (u.origin !== origin) throw new Error('mcp: tools may only call this site');
    const query = Object.fromEntries(u.searchParams);
    const r = route(u.pathname, query);
    const load = HANDLERS[r.path];
    if (!load) return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    const handler = (await load()).default;
    const req = shimRequest(origReq, token, u, r, init);
    const { res, out } = responseShim();
    const run = Promise.resolve(handler(req, res));
    const aborted = init.signal ? new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('The request timed out')), { once: true })) : null;
    await (aborted ? Promise.race([run, aborted]) : run);
    const buf = Buffer.concat(out.chunks.map((c) => (Buffer.isBuffer(c) ? c : Buffer.from(c))));
    const status = out.statusCode;
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: '',
      headers: { get: (n) => out.headers[String(n).toLowerCase()] ?? null },
      text: async () => buf.toString('utf8'),
      json: async () => JSON.parse(buf.toString('utf8') || 'null'),
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    };
  };
}

export function toolContext(req, token) {
  const origin = siteOrigin(req);
  return {
    endpoints: {
      share: `${origin}/api/share`, diagram: `${origin}/api/diagram`, archify: `${origin}/api/archify`, pastes: `${origin}/api/pastes`,
      pin: `${origin}/api/pin`, auth: `${origin}/api/auth`, doc: `${origin}/api/doc`, media: `${origin}/api/media`, image: `${origin}/api/image`,
    },
    token,
    fetch: inProcessFetch(req, token, origin),
    maxUploadBytes: MAX_UPLOAD_BYTES,
  };
}

// ---------- JSON-RPC ----------
const rpcError = (id, code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data !== undefined ? { data } : {}) } });
const ok = (id, result) => ({ jsonrpc: '2.0', id, result });

function decodeHeaderValue(v) {
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(String(v));
  return m ? Buffer.from(m[1], 'base64').toString('utf8') : String(v);
}

function send(res, status, body, extra = {}) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Authorization, Origin');
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  return res.status(status).json(body);
}

function challenge(req, extra = '') {
  return `Bearer realm="mdshare", resource_metadata="${siteOrigin(req)}/.well-known/oauth-protected-resource/mcp", scope="${SERVER_SCOPES.join(' ')}"${extra}`;
}

function corsHeaders(req, res) {
  const origin = req.headers?.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Retry-After');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function toolResult(modern, result) {
  return modern ? { resultType: 'complete', ...result } : result;
}

async function dispatch(req, msg, token, modern) {
  const { id, method } = msg;
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
  const meta = { ...(modern ? { [META_SERVER]: { name: SERVER_NAME, version: SERVER_VERSION } } : {}) };
  switch (method) {
    case 'initialize': {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[LEGACY_VERSIONS.length - 1];
      return ok(id, { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: SERVER_NAME, version: SERVER_VERSION }, instructions: INSTRUCTIONS });
    }
    case 'ping':
      return ok(id, {});
    case 'server/discover':
      return ok(id, { resultType: 'complete', supportedVersions: MODERN_VERSIONS, capabilities: { tools: {} }, _meta: meta, instructions: INSTRUCTIONS, ttlMs: 3600000, cacheScope: 'private' });
    case 'tools/list':
      return ok(id, modern ? { resultType: 'complete', tools: TOOLS, _meta: meta, ttlMs: 3600000, cacheScope: 'private' } : { tools: TOOLS });
    case 'tools/call': {
      const name = params.name;
      if (typeof name !== 'string' || !TOOLS.some((t) => t.name === name)) return rpcError(id, -32602, `Unknown tool: ${String(name).slice(0, 80)}`);
      const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {};
      try {
        return ok(id, toolResult(modern, await callTool(name, args, toolContext(req, token))));
      } catch (e) {
        return ok(id, toolResult(modern, { content: [{ type: 'text', text: String((e && e.message) || e).slice(0, 4000) }], isError: true }));
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${String(method).slice(0, 80)}`);
  }
}

export default async function handleMcp(req, res) {
  corsHeaders(req, res);
  if (!originAllowed(req)) return send(res, 403, rpcError(null, -32000, 'Origin not allowed'));
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return send(res, 405, rpcError(null, -32000, 'This MCP endpoint answers POST only (no session stream, no SSE).'), { Allow: 'POST, OPTIONS' });

  const ip = IP_LIMIT.check(clientIp(req));
  if (!ip.allowed) return send(res, 429, rpcError(null, -32000, 'Too many requests'), { 'Retry-After': String(ip.retryAfter) });

  // Bearer only. No header = 401 with the OAuth discovery pointer; a bad token = 401 invalid_token. There is
  // no anonymous access to this endpoint and no fallback to a cookie.
  const raw = parseBearer(req);
  if (!raw) return send(res, 401, rpcError(null, -32001, 'Authorization required: send Authorization: Bearer <mdshare agent token>, or connect with OAuth'), { 'WWW-Authenticate': challenge(req) });
  const auth = await resolveAgentToken(req);
  if (!auth.valid) return send(res, 401, rpcError(null, -32001, 'Invalid, expired or revoked token'), { 'WWW-Authenticate': challenge(req, ', error="invalid_token"') });
  const rate = TOKEN_LIMIT.check(auth.id);
  if (!rate.allowed) return send(res, 429, rpcError(null, -32000, 'Too many requests for this token'), { 'Retry-After': String(rate.retryAfter) });

  const body = parseJsonBody(req.body);
  if (typeof req.body === 'string' && req.body.length > MAX_BODY_CHARS) return send(res, 413, rpcError(null, -32600, 'Request too large'));
  if (Array.isArray(body)) return send(res, 400, rpcError(null, -32600, 'Batches are not supported; send one JSON-RPC message per POST'));
  if (!body || typeof body !== 'object') return send(res, 400, rpcError(null, -32700, 'Parse error: the body must be one JSON-RPC message'));
  if (body.jsonrpc !== '2.0' || typeof body.method !== 'string') return send(res, 400, rpcError(body.id, -32600, 'Invalid request'));

  const hasId = Object.prototype.hasOwnProperty.call(body, 'id') && body.id !== null;
  const meta = body.params && typeof body.params === 'object' && body.params._meta && typeof body.params._meta === 'object' ? body.params._meta : {};
  const metaVersion = meta[META_VERSION];
  const modern = metaVersion !== undefined;
  const headerVersion = req.headers?.['mcp-protocol-version'];

  if (modern) {
    if (typeof metaVersion !== 'string' || !MODERN_VERSIONS.includes(metaVersion)) {
      return send(res, 400, rpcError(body.id, -32022, 'Unsupported protocol version', { supported: [...MODERN_VERSIONS, ...LEGACY_VERSIONS], requested: String(metaVersion).slice(0, 40) }));
    }
    const mismatch = (what) => send(res, 400, rpcError(body.id, -32020, `Header mismatch: ${what}`));
    if (headerVersion !== metaVersion) return mismatch('MCP-Protocol-Version does not match _meta protocolVersion');
    if (req.headers['mcp-method'] !== body.method) return mismatch('Mcp-Method does not match the request method');
    if (body.method === 'tools/call') {
      const name = req.headers['mcp-name'];
      if (typeof name !== 'string' || decodeHeaderValue(name) !== body.params?.name) return mismatch('Mcp-Name does not match params.name');
    }
  } else if (headerVersion !== undefined && ![...LEGACY_VERSIONS, ...MODERN_VERSIONS].includes(String(headerVersion))) {
    return send(res, 400, rpcError(body.id, -32022, 'Unsupported protocol version', { supported: [...MODERN_VERSIONS, ...LEGACY_VERSIONS] }));
  }

  if (!hasId) { // a notification (notifications/initialized, ...): accepted, nothing to answer
    res.setHeader('Cache-Control', 'no-store');
    return res.status(202).end();
  }
  const out = await dispatch(req, body, raw, modern);
  const status = out.error && modern && out.error.code === -32601 ? 404 : 200;
  return send(res, status, out);
}
