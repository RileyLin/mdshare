// User-issued, per-agent bearer API credentials — additive and parallel to the password/cookie
// flow in api/auth.js. Deliberately does NOT import from access.js or auth.js: auth.js imports this
// file to expose the token management endpoints, so importing either of those back here would
// create a circular module graph. Database access goes through api/_lib/tenant.js (multi-user,
// 2026-11-27): a token belongs to the user who created it (owner_id), resolves to that user, and
// is listed and revoked only by them.
//
// Security model:
//   - Raw token is generated with 256 bits of crypto-random entropy and a "mds_" prefix. It is
//     returned to the owner exactly once (at creation) and never stored anywhere — only its
//     SHA-256 hash is persisted (mdshare_agent_tokens.token_hash).
//   - A token that is malformed, unknown, revoked, or past expires_at resolves to
//     { valid: false } — every caller (api/share.js, api/diagram.js, api/archify.js) MUST treat
//     that as a hard 401, never as "fall back to anonymous". Only the complete ABSENCE of an
//     Authorization header ({ present: false }) is the signal to keep existing anonymous
//     behavior.
//   - Any Supabase lookup error fails closed (valid: false), same convention as
//     access.js#getRow's dbError handling.
//
// Scopes (added 2026-10-08, migration 006, see AGENT-SEARCH-PLAN.md): a token's `scopes` column
// is either `null` ("legacy" — every token that existed before migration 006, by construction,
// since the column has no backfill) or a text[] array ("scoped" — only produced going forward by
// api/auth.js's create_token when the owner explicitly passes a `scopes` array). Legacy tokens
// keep the exact pre-scopes behavior: unconditional create + own-row-read, no catalog, no
// publish — hasScope() always returns false for them, so no code path can accidentally grant a
// legacy token a new capability by checking a scope it was never given. Scoped tokens'
// capabilities come only from their array (plus the same universal own-row-read floor every
// token has always had — that floor is not one of the three scopes below and is never gated by
// them).
//
// documents:publish:any (added 2026-10-08, same evening follow-up): a deliberately SEPARATE,
// strictly broader scope — never implied by documents:publish alone, never implied by any
// combination of the other scopes, only ever active when the owner explicitly includes this
// exact string in a token's scopes array at creation time. documents:publish stays own-rows-only
// by default (security UX requirement: explicit + scoped to own-created docs unless the owner
// directly grants the broader capability) — see api/pin.js for the gate that checks this scope
// before, not instead of, the own-row check.
import { randomBytes, createHash } from 'crypto';
import { findTokenByHash, touchToken, insertOwned, selectOwned, selectOwnedOptional, patchOwned } from './tenant.js';

const TABLE = 'mdshare_agent_tokens';

const TOKEN_PREFIX = 'mds_';
const MIN_EXPIRES_DAYS = 1;
const MAX_EXPIRES_DAYS = 365;
const DEFAULT_EXPIRES_DAYS = 90;

// Same shape as access.js's ID_PATTERN — token ids are app-generated ("tok_" + base64url), never
// user-supplied at creation, but revoke() takes an id from the (owner-authenticated) request body
// so it still gets validated before hitting a PostgREST filter string.
const TOKEN_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidTokenId(id) {
  return typeof id === 'string' && TOKEN_ID_PATTERN.test(id);
}

// The only scope strings a scoped token may ever be issued with (activity:* added 2026-11-25 for
// read receipts and feedback, api/doc.js; style:* added 2026-12-02, contract/PLAN.md §4, for
// api/_lib/style.js's `style` action and the widened skin actions). Enforced in api/auth.js
// before createToken() is ever called (reject unknown values there, 400, before any Supabase
// write) — this constant is exported so that validation and this module's own usage never drift
// out of sync. documents:publish:any is intentionally separate from documents:publish (see the
// comment above and api/pin.js) — it is never implied by it. style:read/style:write are likewise
// a deliberately SEPARATE scope family from documents:*/activity:* — an owner may grant an agent
// the ability to restyle a document (titleVariant, summaryVariant, which skin) without granting
// it the ability to rewrite content, or vice versa. Neither style scope is ever implied by any
// other scope, and no other scope is ever implied by either of these: hasScope() below checks one
// exact string, so there is no scope-implication code path that a future scope could get wrong.
// corrections:write (added 2026-12-07, "capture chat corrections" -- mdshare NORTH-STAR.md):
// a deliberately separate scope family from rules:read/rules:propose, the same way style:*/
// activity:* are separate from documents:* (see the comment above). A token holding ONLY
// corrections:write can create an ordinary mdshare_feedback row (kind:'label', source:'chat',
// status:'open' -- the exact shape a page label already produces, api/_lib/activity.js's
// createCorrection()); it can never call proposeRules() (needs rules:propose), read
// feedback/rules/inbox back (needs activity:read/rules:read), or activate/retire anything
// (owner cookie session only -- no scope reaches that at all, see rules.js's `rules` POST
// handler).
// cards:write (added 2026-12-07, F3 adversarial review -- "inline answers"): its OWN scope for
// api/doc.js's `inlinecardupdate` action, deliberately NOT activity:write. Before this fix,
// activity:write ("resolve feedback") could rewrite ANY of this owner's inline answer cards,
// including public ones, as "Kit 核实过" -- a bookkeeping scope reaching all the way to the
// owner's public pages. cards:write by itself still is NOT enough: api/_lib/inline-cards.js's
// agentUpdateCard() additionally requires an OPEN "让 Kit 核实" feedback row naming that EXACT
// card (created only by the owner's own cookie session, api/doc.js's `inlinecard` verify op),
// which it resolves in the same call -- so a cards:write token can update a card only after, and
// only because, the owner's own browser specifically asked for that card to be verified. Never
// implied by activity:write or any other scope, and never implies any of them.
export const ALLOWED_SCOPES = ['documents:read', 'documents:write', 'documents:publish', 'documents:publish:any', 'activity:read', 'activity:write', 'style:read', 'style:write', 'rules:read', 'rules:propose', 'corrections:write', 'cards:write'];

// UI metadata for the Settings -> API tokens panel (api/dashboard.js) and its client-side
// createToken() payload builder (public/assets/library.js) -- co-located with ALLOWED_SCOPES,
// not a second list elsewhere, so a new scope can't ship without its own checkbox (M2,
// adversarial review 2026-12-02: library.js used to hold its OWN hard-coded copy of the scope
// list, missing style:read/style:write entirely -- there was no documented way to mint a token
// the new style tools would accept). `id` is the checkbox element id (kept backward-compatible
// with the ids the pre-existing scopes already used, since e2e/screenshot selectors reference
// them); `label`/`hint` are shown next to the checkbox; `advanced` puts it under the collapsed
// <details> section; `danger` gives it the warning colour documents:publish:any already had.
// tests/scopes.test.mjs's drift check fails the build the moment an ALLOWED_SCOPES entry has no
// matching key here.
export const SCOPE_UI = {
  'documents:read': { id: 'scope-read', label: 'read the library' },
  'documents:write': { id: 'scope-write', label: 'publish' },
  'documents:publish': { id: 'scope-publish', label: 'share its own docs' },
  'activity:read': { id: 'scope-activity-read', label: 'see reads + feedback', hint: 'Read receipts and reader feedback (api/doc.js).' },
  'activity:write': { id: 'scope-activity-write', label: 'resolve feedback', hint: 'Mark feedback resolved after revising.' },
  'style:read': { id: 'scope-style-read', label: "read the style contract + a document's style + saved skins", hint: 'get_style_contract, get_document_style, list_skins (api/_lib/style.js, api/_lib/skins.js).' },
  'style:write': { id: 'scope-style-write', label: 'restyle a document, generate/save/delete a skin', hint: 'Includes deleting ANY of this account\u2019s saved skins, not just ones this token made -- that can un-skin a document that referenced it.' },
  'rules:read': { id: 'scope-rules-read', label: 'read active, synced rules', hint: 'GET ?action=rules / the get_rules MCP tool -- active writing/communication rules only; process/work rules and anything still proposed never leave the server for a token (api/_lib/rules.js).' },
  'rules:propose': { id: 'scope-rules-propose', label: 'trigger a rule proposal (create-only)', hint: 'Can only CREATE a proposed rule from existing feedback; can never activate, retire or edit one -- only the owner\u2019s own answer to its question card can do that.' },
  'corrections:write': { id: 'scope-corrections-write', label: 'record a chat correction (create-only)', hint: 'Lets this token file a correction you said in chat (not on a page) as feedback, counted the same way as page labels toward a rule proposal (api/_lib/activity.js, the record_correction MCP tool / correction CLI command). Can never read feedback/rules back, trigger a proposal, or activate/retire anything.' },
  'cards:write': { id: 'scope-cards-write', label: 'update an inline answer card after "让 Kit 核实" (create-only)', hint: 'Lets this token replace ONE inline answer card\'s answer, but ONLY while you have an open "让 Kit 核实" request on that exact card -- never any other card, never while that request is already closed. Can never make a card public, change its anchor, or touch anything else (api/_lib/inline-cards.js agentUpdateCard, the update_inline_card MCP tool).' },
  'documents:publish:any': { id: 'scope-publish-any', label: 'share any document', advanced: true, danger: true, hint: 'Lets this token change public/private on ANY document, not just ones it created.' },
};

// Every ALLOWED_SCOPES entry must have a SCOPE_UI entry, or the Settings panel silently has no
// way to mint a token for it (exactly M2's bug). Exported so tests/scopes.test.mjs can assert
// this returns [] and mutation-prove that removing an entry makes it non-empty again.
export function scopeUiDrift() {
  return ALLOWED_SCOPES.filter((s) => !SCOPE_UI[s]);
}

// true only for a token row whose `scopes` column is literally null — i.e. every token that
// existed before migration 006 ran, by construction (no backfill), plus any new token created by
// explicitly omitting `scopes` from the create_token request body (see api/auth.js). A legacy
// token's capabilities never depend on hasScope() — they're the unconditional pre-scopes floor.
export function isLegacyToken(tokenResult) {
  return tokenResult?.valid === true && tokenResult.scopes == null;
}

// false for a legacy token (scopes == null) in every case, by construction — Array.isArray(null)
// is false, so there is no way for a legacy token to accidentally pass a scope check. For a
// scoped token, true only if the exact scope string is present in its array.
export function hasScope(tokenResult, scope) {
  return Array.isArray(tokenResult?.scopes) && tokenResult.scopes.includes(scope);
}

export function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

function nanoid(size = 16) {
  return randomBytes(size).toString('base64url').slice(0, size);
}

export function generateRawToken() {
  return TOKEN_PREFIX + randomBytes(32).toString('base64url'); // ~256 bits of entropy
}

export function clampExpiresDays(days) {
  const n = Number.isFinite(days) ? Math.floor(days) : DEFAULT_EXPIRES_DAYS;
  return Math.min(MAX_EXPIRES_DAYS, Math.max(MIN_EXPIRES_DAYS, n));
}

export function parseBearer(req) {
  const header = req?.headers?.authorization || req?.headers?.Authorization;
  if (!header || typeof header !== 'string') return null;
  const m = header.match(/^Bearer\s+(.+)$/i);
  const raw = m ? m[1].trim() : null;
  return raw && raw.length ? raw : null;
}

/**
 * Resolves the Authorization header (if any) against the agent-token table.
 * Returns exactly one of:
 *   { present: false }                              — no Authorization header. Callers keep
 *                                                      their existing anonymous behavior, unchanged.
 *   { present: true, valid: true, id, name, scopes, ownerId } — a currently-usable token; ownerId
 *                                                      is the user it acts for (tenant.js tokenOwner).
 *   { present: true, valid: false, reason }          — header was present but unusable
 *     (malformed | not_found | revoked | expired | no_owner | disabled | lookup_failed | lookup_error). Callers MUST
 *     respond 401 and must NOT fall back to treating the request as anonymous.
 */
export async function resolveAgentToken(req) {
  const raw = parseBearer(req);
  if (!raw) return { present: false };
  if (raw.length < 16 || raw.length > 512) {
    return { present: true, valid: false, reason: 'malformed' };
  }
  const hash = sha256Hex(raw);
  try {
    const found = await findTokenByHash(hash);
    if (found.error) return { present: true, valid: false, reason: 'lookup_failed' };
    const row = found.row;
    if (!row) return { present: true, valid: false, reason: 'not_found' };
    if (row.revoked_at) return { present: true, valid: false, reason: 'revoked' };
    if (row.expires_at && new Date(row.expires_at) < new Date()) return { present: true, valid: false, reason: 'expired' };
    // A token acts for exactly one user; an ownerless row (impossible after migration 013) fails closed.
    if (!row.ownerId) return { present: true, valid: false, reason: 'no_owner' };
    // The kill switch (tenant.js findTokenByHash): every token of a disabled user is a 401.
    if (row.ownerDisabled) return { present: true, valid: false, reason: 'disabled' };
    touchToken(row.id);
    // row.scopes is `null` for a legacy (pre-migration-006 or scopes-omitted-at-creation) token,
    // or an array for a scoped one — passed through verbatim; see isLegacyToken()/hasScope() above.
    return { present: true, valid: true, id: row.id, name: row.name, scopes: row.scopes ?? null, ownerId: row.ownerId, oauth: !!row.oauthClientId };
  } catch {
    return { present: true, valid: false, reason: 'lookup_error' };
  }
}

// --- Management operations (called only from api/auth.js, cookie-gated). `me` is the signed-in
// user (tenant.js sessionOwner): a token is created for them and only they list or revoke it. ---

export async function createToken(me, { name, expiresInDays, scopes, neverExpires = false }) {
  // Only a signed-in user mints tokens (or sign-up, for the new user's first token, api/auth.js);
  // a token can't mint another one.
  if (!me || (me.via !== 'cookie' && me.via !== 'signup')) throw new Error('createToken: needs the signed-in user (sessionOwner) or a new user (createUser)');
  const id = 'tok_' + nanoid(16);
  const raw = generateRawToken();
  const hash = sha256Hex(raw);
  const days = clampExpiresDays(expiresInDays);
  const expiresAt = neverExpires === true ? null : new Date(Date.now() + days * 86400000).toISOString();
  // `scopes` is undefined unless the caller (api/auth.js) explicitly validated and passed an
  // array — omitting the field entirely from this insert leaves the column at its DB default
  // (null), producing a legacy token. Never defaulted to [] here: that would silently turn "owner
  // didn't ask for scopes" into "scoped token with zero scopes" (create+own-read would then stop
  // working for it), breaking the "omit scopes = old simple token" contract from the plan.
  const insertBody = { id, name, token_hash: hash, expires_at: expiresAt };
  if (Array.isArray(scopes)) insertBody.scopes = scopes;
  // Explicit field list — never a body spread. token_hash only, the raw value never touches
  // storage at all (it exists only in this function's local variables and the response below).
  // owner_id comes from `me` (insertOwned), never from the request.
  const rows = await insertOwned(TABLE, me, insertBody, { returning: true });
  const created_at = rows?.[0]?.created_at || new Date().toISOString();
  // token: raw is returned to the caller exactly once, here. Callers must send it straight to the
  // HTTP response and never log it.
  return { id, name, token: raw, expires_at: expiresAt, created_at, scopes: Array.isArray(scopes) ? scopes : null };
}

// Resolves a token id to its own display name, scoped to its owner -- used ONLY to label the
// submit-flow dock button ("发给 <token name>") for a document created by a named agent token
// whose origin doesn't name an OpenClaw agent (api/render.js). isValidTokenId() refuses anything
// that isn't this app's own id shape before it ever reaches a PostgREST filter; selectOwned()'s
// ownerFilter keeps this scoped to `me`'s own tokens, so it can never read another owner's name.
export async function tokenNameById(me, id) {
  if (!isValidTokenId(id)) return null;
  const rows = await selectOwned(TABLE, me, `id=eq.${encodeURIComponent(id)}&select=name`).catch(() => []);
  return rows[0]?.name || null;
}

export async function listTokens(me) {
  // oauth_client_id / refresh_expires_at: migration 033 (a fallback query keeps Settings working before it runs).
  const base = 'select=id,name,created_at,expires_at,revoked_at,last_used_at,scopes';
  const rows = await selectOwnedOptional(TABLE, me, `${base},oauth_client_id,refresh_expires_at&order=created_at.desc`, `${base}&order=created_at.desc`);
  const now = new Date();
  // token_hash, refresh_hash and prev_refresh_hash are never selected above, so there is nothing
  // sensitive to strip — this map only adds a derived, human-readable status (and normalizes scopes
  // to null for a legacy row, same shape resolveAgentToken() returns). An OAuth grant's access token
  // lasts an hour, but the grant lives as long as its refresh token: that is the expiry shown.
  return rows.map(({ oauth_client_id: oauthClientId, refresh_expires_at: refreshExpiresAt, ...r }) => {
    const oauth = !!oauthClientId;
    const expiresAt = oauth ? refreshExpiresAt : r.expires_at;
    return {
      ...r,
      expires_at: expiresAt ?? null,
      oauth,
      scopes: r.scopes ?? null,
      status: r.revoked_at ? 'revoked' : expiresAt && new Date(expiresAt) < now ? 'expired' : 'active',
    };
  });
}

// --- OAuth grants (remote MCP, migration 033). A grant is an ordinary agent-token row whose access
// token is short-lived and whose refresh token is rotated; api/_lib/oauth.js is the only caller. `owner`
// is the principal of the user who approved the consent screen (the cookie principal at authorize time,
// rowOwner(codeRow) at redemption). Every secret is stored as its SHA-256 only. ---
export const OAUTH_ACCESS_TTL_SECONDS = 3600;
export const OAUTH_REFRESH_TTL_DAYS = 30;
// The scopes a normal agent token gets (api/auth.js SIGNUP_SCOPES); the consent screen starts from these.
export const OAUTH_DEFAULT_SCOPES = ['documents:read', 'documents:write', 'documents:publish'];
// A refresh token is "mdr_<family>.<secret>": the family names the grant (stored in the clear on its row), the secret is
// stored only as its SHA-256 and replaced on every use. A token whose family is known but whose secret is not the
// current one is a replay, however many rotations old, and ends the grant.
export function newRefreshToken(family = randomBytes(16).toString('base64url')) {
  const secret = randomBytes(32).toString('base64url');
  return { family, secret, token: `mdr_${family}.${secret}`, hash: sha256Hex(secret) };
}
const REFRESH_TOKEN = /^mdr_([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;
export function parseRefreshToken(token) {
  const m = typeof token === 'string' ? REFRESH_TOKEN.exec(token) : null;
  return m ? { family: m[1], hash: sha256Hex(m[2]) } : null;
}
export const newTokenId = () => 'tok_' + nanoid(16);

function oauthTimes() {
  const now = Date.now();
  return {
    expiresAt: new Date(now + OAUTH_ACCESS_TTL_SECONDS * 1000).toISOString(),
    refreshExpiresAt: new Date(now + OAUTH_REFRESH_TTL_DAYS * 86400000).toISOString(),
  };
}

export async function createOAuthGrant(owner, { id, clientId, clientName, scopes }) {
  if (!Array.isArray(scopes) || scopes.some((s) => !ALLOWED_SCOPES.includes(s))) throw new Error('createOAuthGrant: scopes must be a subset of ALLOWED_SCOPES');
  const accessToken = generateRawToken();
  const refresh = newRefreshToken();
  const { expiresAt, refreshExpiresAt } = oauthTimes();
  const name = `OAuth: ${String(clientName || 'app').replace(/\s+/g, ' ').trim() || 'app'}`.slice(0, 100);
  await insertOwned(TABLE, owner, {
    id, name, token_hash: sha256Hex(accessToken), expires_at: expiresAt, scopes,
    oauth_client_id: clientId, refresh_family: refresh.family, refresh_hash: refresh.hash, refresh_expires_at: refreshExpiresAt,
  });
  return { accessToken, refreshToken: refresh.token, expiresIn: OAUTH_ACCESS_TTL_SECONDS, scopes };
}

// Swap in a new access + refresh token for grant `row` (from findGrantByRefresh), only if its refresh
// token is still the one that was presented and the grant is not revoked: one atomic conditional
// update, so two concurrent refreshes cannot both win. null when it lost.
export async function rotateOAuthGrant(owner, row, family) {
  const accessToken = generateRawToken();
  const refresh = newRefreshToken(family);
  const { expiresAt, refreshExpiresAt } = oauthTimes();
  const result = await patchOwned(TABLE, owner, `id=eq.${encodeURIComponent(row.id)}&refresh_hash=eq.${encodeURIComponent(row.refresh_hash)}&revoked_at=is.null`, {
    token_hash: sha256Hex(accessToken), expires_at: expiresAt,
    refresh_hash: refresh.hash, refresh_expires_at: refreshExpiresAt,
  });
  if (!result.ok || result.rows.length !== 1) return null;
  return { accessToken, refreshToken: refresh.token, expiresIn: OAUTH_ACCESS_TTL_SECONDS };
}

// How many connected apps this user has right now (not revoked, refresh token not lapsed): the consent screen
// caps it, so one free account cannot register-and-approve an unbounded number of clients.
export async function countLiveOAuthGrants(me) {
  const rows = await selectOwned(TABLE, me, `select=id&oauth_client_id=not.is.null&revoked_at=is.null&refresh_expires_at=gt.${encodeURIComponent(new Date().toISOString())}&limit=200`);
  return rows.length;
}

// Revoke a grant by id for its own user (replay of a code or of a refresh token; /oauth/revoke).
export async function revokeGrant(owner, id) {
  if (!isValidTokenId(id)) return false;
  const result = await patchOwned(TABLE, owner, `id=eq.${encodeURIComponent(id)}&revoked_at=is.null&oauth_client_id=not.is.null`, { revoked_at: new Date().toISOString() });
  return result.ok && result.rows.length > 0;
}

export async function revokeToken(me, id) {
  if (!isValidTokenId(id)) return { ok: false, status: 400, error: 'Invalid id' };
  const result = await patchOwned(TABLE, me, `id=eq.${encodeURIComponent(id)}&revoked_at=is.null`, { revoked_at: new Date().toISOString() });
  if (!result.ok) return { ok: false, status: 502, error: result.error };
  if (result.rows.length > 0) return { ok: true, id, already: false };

  // No row of `me` matched "id + not already revoked" — distinguish "already revoked" (idempotent
  // ok) from "never existed or someone else's" (the same 404) with one more scoped read.
  const checkRows = await selectOwned(TABLE, me, `id=eq.${encodeURIComponent(id)}&select=id`).catch(() => []);
  if (checkRows.length > 0) return { ok: true, id, already: true };
  return { ok: false, status: 404, error: 'Not found' };
}
