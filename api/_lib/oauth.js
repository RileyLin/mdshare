// OAuth 2.1 authorization server for the hosted remote MCP endpoint (POST /mcp, api/_lib/mcp-remote.js).
// Written for the MCP authorization spec (2026-07-28 revision; also what Claude.ai, ChatGPT and other
// hosted clients speak): protected-resource metadata (RFC 9728), authorization-server metadata
// (RFC 8414), dynamic client registration (RFC 7591, public clients only), authorization code + PKCE
// S256 (no `plain`), resource indicators (RFC 8707), `iss` on authorization responses (RFC 9207),
// rotating refresh tokens, revocation (RFC 7009). Underscore directory: not a Vercel function; every
// route is dispatched from api/auth.js (`?oauth=<route>`, set by vercel.json rewrites) so the 12-function
// cap holds. projects/mdshare/remote-mcp-2026-12-10/PLAN.md has the flow and the threat model.
//
// An access token IS an agent token (api/_lib/agent-tokens.js createOAuthGrant): same hash-only storage,
// same scopes, same owner scoping, revocable from Settings next to the others. What this file adds:
//   * clients register themselves; a user sees who is asking and picks the scopes on a consent screen;
//   * a consent decision becomes a single-use, 5-minute authorization code (stored as its SHA-256);
//   * the code is redeemed with the PKCE verifier for a 1-hour access token + a rotating refresh token.
// No secret is ever stored or logged raw. Nothing here fetches a URL a client supplied.
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { sessionOwner, rowOwner, patchOwned, insertOwned, findOAuthCode, findGrantByRefresh, findTokenByHash, tokenOwner, userActive, userProfile, registerOAuthClient, findOAuthClient, approveOAuthClient, purgeStaleOAuthClients, listOAuthClientIds, isValidClientId } from './tenant.js';
import { ALLOWED_SCOPES, SCOPE_UI, OAUTH_DEFAULT_SCOPES, OAUTH_ACCESS_TTL_SECONDS, createOAuthGrant, rotateOAuthGrant, revokeGrant, countLiveOAuthGrants, parseRefreshToken, newTokenId, sha256Hex } from './agent-tokens.js';
import { signTicket, verifyTicket, COOKIE_NAME } from './session.js';
import { rateLimiter, clientIp } from './rate-limit.js';
import { siteOrigin } from './content.js';
import { esc, head, header, loginPage, messagePage, CSP_PAGE } from './ui.js';

export const SERVER_SCOPES = OAUTH_DEFAULT_SCOPES; // scopes_supported in the protected-resource metadata: the minimal set
const CODE_TTL_MS = 5 * 60 * 1000;
const TICKET_TTL_SECONDS = 10 * 60;
const TICKET_LABEL = 'oauth-consent-v1';
const MAX_CLIENTS = 2000;
const UNUSED_CLIENT_MS = 86400000; // a registration nobody approved within a day
const UNUSED_CLIENT_FULL_MS = 10 * 60 * 1000; // ... or, when the table is full, within the 10-minute consent window
const DEAD_CLIENT_MS = 35 * 86400000; // no grant used it for 35 days: every grant lapses after 30
const MAX_LIVE_GRANTS_PER_USER = 25;
const MAX_REDIRECT_URIS = 5;

// Per instance, best effort, like every limiter in this app (api/_lib/rate-limit.js).
const REGISTER_LIMIT = rateLimiter({ limit: 20, windowMs: 60 * 60 * 1000 });
const AUTHORIZE_LIMIT = rateLimiter({ limit: 120, windowMs: 15 * 60 * 1000 });
const TOKEN_LIMIT = rateLimiter({ limit: 120, windowMs: 15 * 60 * 1000 });
const REVOKE_LIMIT = rateLimiter({ limit: 60, windowMs: 15 * 60 * 1000 });

// One key per network a client controls: an IPv6 /64 (one host can use any address in it) or an IPv4 address.
export function ipBucket(ip) {
  const s = String(ip || 'unknown');
  if (!s.includes(':') || s.includes('.')) return s; // IPv4, IPv4-mapped IPv6, or unknown
  const [head, tail = ''] = s.split('::');
  const a = head ? head.split(':') : [];
  const b = tail ? tail.split(':') : [];
  const groups = s.includes('::') ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  return `v6:${groups.slice(0, 4).map((g) => g.padStart(4, '0').toLowerCase()).join(':')}`;
}

export const resourceUrl = (req) => `${siteOrigin(req)}/mcp`;

// ---------- small helpers ----------
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const b64urlSha256 = (s) => createHash('sha256').update(s).digest('base64url');
const equalStrings = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
const cleanText = (v, max) => [...String(v ?? '')].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c)).join('').replace(/\s+/g, ' ').trim().slice(0, max);

// A redirect URI a client may register: https, or http on a loopback host (a native app's own
// listener); no fragment, no credentials, bounded. Anything else (javascript:, data:, custom schemes,
// plain http to a real host) is refused at registration, so the authorization endpoint can never be
// pointed at it. Matching at authorization time is exact string equality with a registered value.
export function validRedirectUri(value) {
  if (typeof value !== 'string' || value.length > 512 || [...value].some((c) => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127 || c === '\\')) return false;
  let u;
  try { u = new URL(value); } catch { return false; }
  if (u.hash || value.includes('#') || u.username || u.password || !u.hostname) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && LOOPBACK.has(u.hostname);
}
export const isLoopbackRedirect = (uri) => { try { return LOOPBACK.has(new URL(uri).hostname); } catch { return false; } };

// RFC 8707: the one resource this server issues tokens for. Accept the MCP URL or the bare origin, with or
// without a trailing slash; anything else is invalid_target. Stored and issued as the canonical MCP URL.
function canonicalResource(req, value) {
  let u;
  try { u = new URL(value); } catch { return null; }
  if (u.search || u.hash) return null;
  const origin = siteOrigin(req);
  const path = u.pathname.replace(/\/+$/, '');
  return u.origin === origin && (path === '' || path === '/mcp') ? `${origin}/mcp` : null;
}

function bodyParams(req) {
  const b = req.body;
  const type = String(req.headers?.['content-type'] || '');
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
  if (typeof b !== 'string' || !b) return {};
  if (type.includes('json')) { try { const j = JSON.parse(b); return j && typeof j === 'object' ? j : {}; } catch { return {}; } }
  const out = {};
  for (const [k, v] of new URLSearchParams(b)) out[k] = k in out ? [].concat(out[k], v) : v;
  return out;
}
const one = (v) => (typeof v === 'string' ? v : undefined);

function noStore(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
}
function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*'); // public JSON or bearer-less protocol calls; never credentials
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name');
  res.setHeader('Access-Control-Max-Age', '86400');
}
function tooMany(res, rate) {
  res.setHeader('Retry-After', String(rate.retryAfter));
  return res.status(429).json({ error: 'rate_limited', error_description: `Too many requests. Retry in ${rate.retryAfter}s.` });
}
function oauthError(res, status, error, description) {
  noStore(res);
  return res.status(status).json({ error, error_description: description });
}

// ---------- metadata ----------
export function protectedResourceMetadata(req) {
  const origin = siteOrigin(req);
  return {
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    scopes_supported: SERVER_SCOPES,
    bearer_methods_supported: ['header'],
    resource_name: 'mdshare',
    resource_documentation: `${origin}/agents`,
  };
}

export function authorizationServerMetadata(req) {
  const origin = siteOrigin(req);
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ALLOWED_SCOPES,
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: false,
    service_documentation: `${origin}/agents`,
  };
}

function metadata(build) {
  return (req, res) => {
    cors(res);
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.status(200).json(build(req));
  };
}

// ---------- dynamic client registration (RFC 7591) ----------
async function register(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  noStore(res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const rate = REGISTER_LIMIT.check(ipBucket(clientIp(req)));
  if (!rate.allowed) return tooMany(res, rate);
  const body = bodyParams(req);
  if (JSON.stringify(body).length > 8192) return oauthError(res, 400, 'invalid_client_metadata', 'Registration body too large');
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > MAX_REDIRECT_URIS || !uris.every(validRedirectUri)) {
    return oauthError(res, 400, 'invalid_redirect_uri', `redirect_uris must be 1-${MAX_REDIRECT_URIS} https URLs (or http on localhost / 127.0.0.1 / [::1]) without fragments or credentials`);
  }
  const redirectUris = [...new Set(uris)];
  const within = (v, allowed) => v === undefined || (Array.isArray(v) && v.every((x) => allowed.includes(x)));
  if (!within(body.grant_types, ['authorization_code', 'refresh_token']) || !within(body.response_types, ['code'])) {
    return oauthError(res, 400, 'invalid_client_metadata', 'Only the authorization_code and refresh_token grants and the code response type are supported');
  }
  const name = cleanText(body.client_name, 100) || 'Unnamed app';
  // Registrations are unauthenticated: cap the table and keep it self-cleaning. Never-approved rows go after a day,
  // rows no grant has touched for 35 days go too, and when the table is full anything unapproved older than the
  // 10-minute consent window is evicted, so filling it only ever blocks registration for minutes, not days.
  const purge = (unusedMs) => purgeStaleOAuthClients(new Date(Date.now() - unusedMs).toISOString(), new Date(Date.now() - DEAD_CLIENT_MS).toISOString());
  let ids = await listOAuthClientIds(MAX_CLIENTS + 1);
  if (ids === null) return oauthError(res, 503, 'temporarily_unavailable', 'Try again shortly');
  if (ids.length > MAX_CLIENTS) {
    await purge(UNUSED_CLIENT_FULL_MS);
    ids = await listOAuthClientIds(MAX_CLIENTS + 1);
    if (ids === null || ids.length > MAX_CLIENTS) return oauthError(res, 503, 'temporarily_unavailable', 'Client registration is full right now; try again in a few minutes');
  } else if (ids.length > MAX_CLIENTS * 0.5 && Math.random() < 0.1) {
    await purge(UNUSED_CLIENT_MS);
  }
  const clientId = `mdcl_${randomBytes(15).toString('base64url')}`;
  await registerOAuthClient({ clientId, name, redirectUris });
  return res.status(201).json({
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
}

// ---------- authorization endpoint ----------
// Checks an authorization request in the order OAuth requires: the client and its redirect URI FIRST
// (a failure there is shown to the user and never redirected: that is the open-redirect line), then
// everything else (a failure there goes back to the client as an error response).
async function checkAuthRequest(req, p) {
  const clientId = one(p.client_id);
  const redirectUri = one(p.redirect_uri);
  if (!clientId || !isValidClientId(clientId)) return { fatal: 'This link names an unknown app (client_id). Start the connection again from the app.' };
  const client = await findOAuthClient(clientId);
  if (!client) return { fatal: 'This link names an unknown app (client_id). Start the connection again from the app.' };
  if (!redirectUri || !client.redirect_uris.some((u) => equalStrings(u, redirectUri))) return { fatal: 'The return address in this link (redirect_uri) is not one this app registered, so mdshare will not send you there.' };
  const state = one(p.state);
  const fail = (error, description) => ({ client, redirectUri, state, error, description });
  if (state !== undefined && state.length > 512) return fail('invalid_request', 'state is too long');
  if (one(p.response_type) !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported');
  const challenge = one(p.code_challenge);
  if (!challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return fail('invalid_request', 'A PKCE code_challenge (S256, 43 characters) is required');
  if (one(p.code_challenge_method) !== 'S256') return fail('invalid_request', 'code_challenge_method must be S256');
  let resource = null;
  if (p.resource !== undefined) {
    resource = typeof p.resource === 'string' ? canonicalResource(req, p.resource) : null;
    if (!resource) return fail('invalid_target', `resource must be ${resourceUrl(req)}`);
  }
  const requested = (one(p.scope) || '').split(/\s+/).filter(Boolean);
  return { client, redirectUri, state, challenge, resource: resource || resourceUrl(req), requested: requested.filter((s) => ALLOWED_SCOPES.includes(s)) };
}

function redirectUrl(req, redirectUri, params) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  u.searchParams.set('iss', siteOrigin(req));
  return u.toString();
}

// Only ever the answer to a decision the user just made (Allow / Deny on the consent page).
function redirectTo(req, res, redirectUri, params) {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Location', redirectUrl(req, redirectUri, params));
  return res.status(303).end();
}

// A request error found after the client and its return address checked out. It is NOT redirected: anyone can register
// an app, so redirecting on a bad parameter would make mdshare's own address a zero-click redirector. The user is
// shown the problem and chooses to go back to the app.
function requestErrorPage(req, res, c) {
  const host = new URL(c.redirectUri).host;
  const back = redirectUrl(req, c.redirectUri, { error: c.error, error_description: c.description, state: c.state });
  return res.status(400).send(messagePage({
    title: 'Cannot connect', heading: 'The app\u2019s request was not valid', glyph: '⚠',
    body: `${c.client.client_name} asked in a way mdshare cannot accept (${c.description}). Nothing was connected.`,
    cta: `<a class="btn" rel="noreferrer" href="${esc(back)}">Return to ${esc(host)}</a>`,
  }));
}

function pageHeaders(res) {
  noStore(res);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  // form-action is left out on purpose: Chromium applies it to the redirect that follows a form
  // submission too, and the consent form's answer is a redirect to the client's own return address.
  res.setHeader('Content-Security-Policy', `${CSP_PAGE.replace(" form-action 'self'", '')}; frame-ancestors 'none'`);
  res.setHeader('X-Frame-Options', 'DENY');
  // same-origin, not no-referrer: Chromium sends "Origin: null" on a form post from a no-referrer page, and the
  // consent POST is checked against its Origin. The redirect to the app (redirectTo) is no-referrer.
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

const CONSENT_CSS = `
.consent{width:100%;max-width:520px;padding:30px 30px 24px;border-radius:20px;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow-2)}
.consent h1{font:400 26px/1.2 var(--serif);margin:0 0 8px;color:var(--ink)}
.consent p{margin:0 0 14px;color:var(--ink-3);font-size:14px;line-height:1.55}
.consent .who{color:var(--ink)}
.consent .back{margin:14px 0;padding:12px 14px;border-radius:12px;border:1px solid var(--line);background:var(--accent-soft)}
.consent .back b{display:block;font:600 17px/1.3 var(--sans);color:var(--ink);word-break:break-all}
.consent .back small{display:block;margin-top:4px;color:var(--ink-3);font-size:12.5px}
.consent .warn{color:var(--bad)}
.consent fieldset{border:0;margin:16px 0 0;padding:0}
.consent legend{font:600 11px var(--sans);letter-spacing:.1em;text-transform:uppercase;color:var(--ink-3);margin:0 0 8px;padding:0}
.consent label.scope{display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-top:1px solid var(--line);cursor:pointer;font-size:14px;color:var(--ink)}
.consent label.scope:first-of-type{border-top:0}
.consent label.scope input{margin-top:3px}
.consent label.scope small{display:block;color:var(--ink-3);font-size:12.5px;line-height:1.45;margin-top:2px}
.consent label.scope.danger b{color:var(--bad)}
.consent details{margin:6px 0 0}
.consent summary{cursor:pointer;color:var(--accent-ink);font-size:13.5px;padding:6px 0}
.consent .actions{display:flex;gap:10px;margin-top:20px}
.consent .actions .btn{flex:1;height:44px}
.consent .fine{margin:16px 0 0;padding-top:14px;border-top:1px solid var(--line);font-size:12.5px;color:var(--ink-3);line-height:1.5}
.consent .linklike{background:none;border:0;padding:0;font:inherit;color:var(--accent-ink);text-decoration:underline;cursor:pointer}
.consent .err{color:var(--bad);font-size:13.5px;margin:0 0 12px}
@media (max-width:480px){.consent{padding:22px 18px}.consent .actions{flex-direction:column-reverse}.consent .actions .btn{flex:none;width:100%}}
`;

function consentPage({ client, redirectUri, ticket, who, checked, error }) {
  const host = new URL(redirectUri).host;
  const loopback = isLoopbackRedirect(redirectUri);
  const row = (s) => {
    const ui = SCOPE_UI[s] || { label: s };
    const on = checked.includes(s) ? ' checked' : '';
    return `<label class="scope${ui.danger ? ' danger' : ''}"><input type="checkbox" name="scope" value="${esc(s)}"${on}><span><b>${esc(ui.label)}</b>${ui.hint ? `<small>${esc(ui.hint)}</small>` : ''}<small><code>${esc(s)}</code></small></span></label>`;
  };
  const main = ALLOWED_SCOPES.filter((s) => OAUTH_DEFAULT_SCOPES.includes(s) || checked.includes(s));
  const more = ALLOWED_SCOPES.filter((s) => !main.includes(s));
  return `${head({ title: 'Connect an app — mdshare' })}
<body>${header({})}
<main class="center-page"><style>${CONSENT_CSS}</style>
<form class="consent" method="post" action="/oauth/authorize" autocomplete="off">
  <h1>Connect “${esc(client.client_name)}” to mdshare?</h1>
  <p><b class="who">${esc(client.client_name)}</b> registered itself with mdshare. mdshare has not verified who runs it; the name is whatever the app chose. It asks to act as <span class="who">${esc(who)}</span>.</p>
  <div class="back"><small>After you decide, your browser goes back to</small><b>${esc(host)}</b>${loopback ? '<small class="warn">This address is a program on your own computer (localhost). Continue only if you just started this connection yourself.</small>' : ''}</div>
  ${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
  <fieldset><legend>What it may do</legend>${main.map(row).join('')}
  <details${more.some((s) => checked.includes(s)) ? ' open' : ''}><summary>More access (off unless you turn it on)</summary>${more.map(row).join('')}</details></fieldset>
  <input type="hidden" name="ticket" value="${esc(ticket)}">
  <div class="actions"><button class="btn" type="submit" name="decision" value="deny">Deny</button><button class="btn primary" type="submit" name="decision" value="approve">Allow</button></div>
  <p class="fine">Not the right account? <button class="linklike" type="submit" name="decision" value="signout">Sign out</button> first. You can take this back at any time: Settings → API tokens lists every connected app and has a Revoke button. The app gets a one-hour access token, renewed in the background, and nothing else about your account.</p>
</form></main></body></html>`;
}

// Who is signed in, in words the person can recognise (a session can be swapped by an entry link someone else sent).
async function whoLabel(me) {
  const prof = await userProfile(me.uid);
  const label = prof && prof.label ? `“${cleanText(prof.label, 60)}”` : '';
  const since = prof && prof.created_at ? ` since ${String(prof.created_at).slice(0, 10)}` : '';
  return me.uid === 1 ? 'the owner account (user #1)' : `${label ? `${label}, ` : ''}account #${me.uid}${since}`;
}

function ticketFor(me, c) {
  return signTicket(TICKET_LABEL, {
    uid: me.uid, cid: c.client.client_id, ru: c.redirectUri, st: c.state ?? null, cc: c.challenge, res: c.resource,
    rq: c.requested, exp: Math.floor(Date.now() / 1000) + TICKET_TTL_SECONDS,
  });
}

async function authorizeGet(req, res) {
  const rate = AUTHORIZE_LIMIT.check(clientIp(req));
  if (!rate.allowed) return tooMany(res, rate);
  const c = await checkAuthRequest(req, req.query || {});
  pageHeaders(res);
  if (c.fatal) return res.status(400).send(messagePage({ title: 'Cannot connect', heading: 'This connection link does not work', body: c.fatal, glyph: '⚠' }));
  if (c.error) return requestErrorPage(req, res, c);
  const me = sessionOwner(req, res);
  if (!me) {
    return res.status(401).send(loginPage({
      title: 'Sign in to connect',
      heading: 'Sign in to continue',
      sub: `“${c.client.client_name}” wants to connect to your mdshare account. Sign in first; you will see exactly what it asks for.`,
      fine: 'Not the owner? Open your private entry link in this browser first, then come back to this page.',
    }));
  }
  const checked = c.requested.filter((s) => s !== 'documents:publish:any');
  return res.status(200).send(consentPage({ client: c.client, redirectUri: c.redirectUri, ticket: ticketFor(me, c), who: await whoLabel(me), checked: checked.length ? checked : OAUTH_DEFAULT_SCOPES }));
}

function sameOrigin(req) {
  const origin = req.headers?.origin;
  if (origin && origin !== 'null') return origin === siteOrigin(req);
  // No Origin (or the opaque "null" a privacy setting can produce): only the browser's own, unforgeable
  // Sec-Fetch-Site header can vouch for a same-origin form post.
  return req.headers?.['sec-fetch-site'] === 'same-origin';
}

async function authorizePost(req, res) {
  const rate = AUTHORIZE_LIMIT.check(clientIp(req));
  if (!rate.allowed) return tooMany(res, rate);
  pageHeaders(res);
  const refuse = (status, body) => res.status(status).send(messagePage({ title: 'Cannot connect', heading: 'This connection did not go through', body, glyph: '⚠' }));
  if (!sameOrigin(req)) return refuse(403, 'This form must be submitted from the mdshare consent page itself.');
  const me = sessionOwner(req, res);
  if (!me) return refuse(401, 'You are signed out. Open the connection link from the app again and sign in.');
  const p = bodyParams(req);
  const t = verifyTicket(TICKET_LABEL, one(p.ticket));
  if (!t || t.uid !== me.uid || typeof t.exp !== 'number' || t.exp < Math.floor(Date.now() / 1000)) {
    return refuse(400, 'This consent page expired or does not belong to your session. Start the connection again from the app.');
  }
  // The registry is the authority, not the ticket: re-check the client and its exact return address.
  const c = await checkAuthRequest(req, { client_id: t.cid, redirect_uri: t.ru, response_type: 'code', code_challenge: t.cc, code_challenge_method: 'S256', resource: t.res, state: t.st ?? undefined, scope: (t.rq || []).join(' ') });
  if (c.fatal) return refuse(400, c.fatal);
  if (c.error) return requestErrorPage(req, res, c);
  if (one(p.decision) === 'signout') {
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax; Secure`);
    return res.status(401).send(loginPage({ title: 'Sign in to connect', heading: 'Signed out', sub: `Signed out. Open the connection link from “${c.client.client_name}” again to sign in as the right account.`, fine: 'Entry links sign you in as that account; the owner signs in with the password.' }));
  }
  if (one(p.decision) !== 'approve') return redirectTo(req, res, c.redirectUri, { error: 'access_denied', error_description: 'The user denied the request', state: c.state });
  // Scopes come only from the boxes the user left ticked, never from the request the app made.
  const posted = [].concat(p.scope ?? []).filter((s) => typeof s === 'string');
  const scopes = [...new Set(posted.filter((s) => ALLOWED_SCOPES.includes(s)))];
  if (!scopes.length) {
    return res.status(400).send(consentPage({ client: c.client, redirectUri: c.redirectUri, ticket: ticketFor(me, c), who: await whoLabel(me), checked: OAUTH_DEFAULT_SCOPES, error: 'Pick at least one thing the app may do, or press Deny.' }));
  }
  if ((await countLiveOAuthGrants(me)) >= MAX_LIVE_GRANTS_PER_USER) {
    return res.status(400).send(consentPage({ client: c.client, redirectUri: c.redirectUri, ticket: ticketFor(me, c), who: await whoLabel(me), checked: scopes, error: `You already have ${MAX_LIVE_GRANTS_PER_USER} connected apps. Revoke some in Settings → API tokens first.` }));
  }
  const code = `mdc_${randomBytes(24).toString('base64url')}`;
  await insertOwned('mdshare_oauth_codes', me, {
    code_hash: sha256Hex(code), client_id: c.client.client_id, redirect_uri: c.redirectUri, code_challenge: c.challenge,
    scopes, resource: c.resource, expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(),
  });
  await approveOAuthClient(c.client.client_id);
  return redirectTo(req, res, c.redirectUri, { code, state: c.state });
}

async function authorize(req, res) {
  if (req.method === 'GET') return authorizeGet(req, res);
  if (req.method === 'POST') return authorizePost(req, res);
  res.setHeader('Allow', 'GET, POST');
  return res.status(405).json({ error: 'Method not allowed' });
}

// ---------- token endpoint ----------
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

function tokenResponse(res, grant, scopes) {
  noStore(res);
  return res.status(200).json({
    access_token: grant.accessToken,
    token_type: 'Bearer',
    expires_in: grant.expiresIn ?? OAUTH_ACCESS_TTL_SECONDS,
    refresh_token: grant.refreshToken,
    scope: scopes.join(' '),
  });
}

async function redeemCode(req, res, p, client) {
  const code = one(p.code);
  const verifier = one(p.code_verifier);
  if (!code || code.length > 200 || !verifier || !VERIFIER.test(verifier)) return oauthError(res, 400, 'invalid_grant', 'code and a valid code_verifier are required');
  const hash = sha256Hex(code);
  const found = await findOAuthCode(hash);
  if (found.error) return oauthError(res, 503, 'temporarily_unavailable', 'Try again shortly');
  const row = found.row;
  if (!row) return oauthError(res, 400, 'invalid_grant', 'Unknown or expired authorization code');
  const owner = rowOwner(row);
  if (row.used_at) {
    // A second redemption of a code means it leaked: what it already produced is revoked.
    if (row.token_id) await revokeGrant(owner, row.token_id);
    return oauthError(res, 400, 'invalid_grant', 'This authorization code was already used; the connection it created was revoked');
  }
  if (new Date(row.expires_at) < new Date()) return oauthError(res, 400, 'invalid_grant', 'This authorization code expired');
  if (row.client_id !== client.client_id) return oauthError(res, 400, 'invalid_grant', 'This code was issued to a different app');
  const redirectUri = one(p.redirect_uri);
  if (!redirectUri || !equalStrings(redirectUri, row.redirect_uri)) return oauthError(res, 400, 'invalid_grant', 'redirect_uri does not match the authorization request');
  if (p.resource !== undefined) {
    const r = typeof p.resource === 'string' ? canonicalResource(req, p.resource) : null;
    if (!r || r !== row.resource) return oauthError(res, 400, 'invalid_target', `resource must be ${row.resource}`);
  }
  if (!equalStrings(b64urlSha256(verifier), row.code_challenge)) return oauthError(res, 400, 'invalid_grant', 'PKCE verification failed');
  if (!(await userActive(owner.uid))) return oauthError(res, 400, 'invalid_grant', 'This account is disabled');
  // One atomic conditional update decides who redeems: the loser of a race is a replay.
  const tokenId = newTokenId();
  const won = await patchOwned('mdshare_oauth_codes', owner, `code_hash=eq.${encodeURIComponent(hash)}&used_at=is.null`, { used_at: new Date().toISOString(), token_id: tokenId });
  if (!won.ok || won.rows.length !== 1) {
    // The loser leaves a mark BEFORE it tries to revoke: the winner may not have inserted its grant yet, and re-reads
    // the mark after it does (below), so one of the two always ends the grant.
    await patchOwned('mdshare_oauth_codes', owner, `code_hash=eq.${encodeURIComponent(hash)}&replayed_at=is.null`, { replayed_at: new Date().toISOString() });
    const again = await findOAuthCode(hash);
    if (again.row?.token_id) await revokeGrant(owner, again.row.token_id);
    return oauthError(res, 400, 'invalid_grant', 'This authorization code was already used');
  }
  const grant = await createOAuthGrant(owner, { id: tokenId, clientId: client.client_id, clientName: client.client_name, scopes: row.scopes });
  const after = await findOAuthCode(hash);
  if (!after.row || after.row.replayed_at) {
    await revokeGrant(owner, tokenId);
    return oauthError(res, 400, 'invalid_grant', 'This authorization code was used twice; the connection it created was revoked');
  }
  await approveOAuthClient(client.client_id);
  return tokenResponse(res, grant, row.scopes);
}

async function refresh(req, res, p, client) {
  const parsed = parseRefreshToken(one(p.refresh_token));
  if (!parsed) return oauthError(res, 400, 'invalid_grant', 'refresh_token is required');
  const found = await findGrantByRefresh(parsed.family);
  if (found.error) return oauthError(res, 503, 'temporarily_unavailable', 'Try again shortly');
  const row = found.row;
  if (!row || row.oauth_client_id !== client.client_id) return oauthError(res, 400, 'invalid_grant', 'Unknown refresh token');
  const owner = rowOwner(row);
  if (!equalStrings(row.refresh_hash || '', parsed.hash)) {
    // A refresh token of this grant that is not the current one, however many rotations old: someone holds a stale
    // copy. End the grant (the real app is told to connect again).
    await revokeGrant(owner, row.id);
    return oauthError(res, 400, 'invalid_grant', 'This refresh token was already used; the connection was revoked. Connect the app again');
  }
  if (row.revoked_at) return oauthError(res, 400, 'invalid_grant', 'This connection was revoked');
  if (!row.refresh_expires_at || new Date(row.refresh_expires_at) < new Date()) return oauthError(res, 400, 'invalid_grant', 'The connection expired; connect the app again');
  const scopes = Array.isArray(row.scopes) ? row.scopes : [];
  if (p.scope !== undefined) {
    const asked = (one(p.scope) || '').split(/\s+/).filter(Boolean);
    if (!asked.every((s) => scopes.includes(s))) return oauthError(res, 400, 'invalid_scope', 'A refresh cannot widen what was approved');
  }
  const next = await rotateOAuthGrant(owner, row, parsed.family);
  if (!next) return oauthError(res, 400, 'invalid_grant', 'This refresh token was already used or the connection was revoked');
  await approveOAuthClient(client.client_id);
  return tokenResponse(res, next, scopes);
}

async function token(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  noStore(res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const rate = TOKEN_LIMIT.check(clientIp(req));
  if (!rate.allowed) return tooMany(res, rate);
  const p = bodyParams(req);
  let clientId = one(p.client_id);
  if (!clientId) {
    // A client that wrongly sends its id as HTTP Basic (client_secret_basic): the id is honoured, any secret is
    // ignored (all clients here are public and PKCE-bound), so such a client still works.
    const basic = /^Basic\s+([A-Za-z0-9+/=]{1,400})$/i.exec(String(req.headers?.authorization || ''));
    if (basic) { try { clientId = decodeURIComponent(Buffer.from(basic[1], 'base64').toString('utf8').split(':')[0]); } catch { clientId = undefined; } }
  }
  const client = clientId ? await findOAuthClient(clientId) : null;
  if (!client) return oauthError(res, 401, 'invalid_client', 'Unknown client_id (public clients send client_id in the body)');
  const grantType = one(p.grant_type);
  if (grantType === 'authorization_code') return redeemCode(req, res, p, client);
  if (grantType === 'refresh_token') return refresh(req, res, p, client);
  return oauthError(res, 400, 'unsupported_grant_type', 'Use authorization_code or refresh_token');
}

// ---------- revocation (RFC 7009) ----------
async function revoke(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  noStore(res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const rate = REVOKE_LIMIT.check(clientIp(req));
  if (!rate.allowed) return tooMany(res, rate);
  const p = bodyParams(req);
  const raw = one(p.token);
  const clientId = one(p.client_id);
  // Always 200 (RFC 7009): the endpoint must not tell a caller whether a token existed.
  if (!raw || raw.length > 512 || !clientId) return res.status(200).json({});
  const hash = sha256Hex(raw);
  const parsed = parseRefreshToken(raw);
  const asRefresh = parsed ? await findGrantByRefresh(parsed.family) : { row: null };
  if (asRefresh.row && asRefresh.row.oauth_client_id === clientId && equalStrings(asRefresh.row.refresh_hash || '', parsed.hash)) {
    await revokeGrant(rowOwner(asRefresh.row), asRefresh.row.id);
    return res.status(200).json({});
  }
  const asAccess = await findTokenByHash(hash);
  if (asAccess.row && asAccess.row.oauthClientId === clientId && asAccess.row.ownerId) {
    const owner = tokenOwner({ present: true, valid: true, ownerId: asAccess.row.ownerId, id: asAccess.row.id });
    if (owner) await revokeGrant(owner, asAccess.row.id);
  }
  return res.status(200).json({});
}

// ---------- dispatch (api/auth.js: ?oauth=<route>) ----------
const ROUTES = {
  prm: metadata(protectedResourceMetadata),
  as: metadata(authorizationServerMetadata),
  register,
  authorize,
  token,
  revoke,
};
export const OAUTH_ROUTES = Object.keys(ROUTES);

export default async function oauthRoute(req, res, route) {
  const fn = Object.prototype.hasOwnProperty.call(ROUTES, route) ? ROUTES[route] : null;
  if (!fn) return res.status(404).json({ error: 'Not found' });
  return fn(req, res);
}
