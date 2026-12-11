// The tenant layer (multi-user beta, 2026-11-27): who is asking, and every read and write of a user
// table. This is the only file that builds a PostgREST table URL (invariant "tenant-scoped"); the
// server uses the Supabase service key, so isolation between users lives here and nowhere else.
// Underscore directory: not a Vercel function.
//
// Who is asking — a "principal", minted only here and frozen:
//   sessionOwner(req, res)          the signed-in browser user (v3 cookie uid; v2/legacy = user #1)
//   tokenOwner(agentAuth)           the owner of a valid agent token
//   ownerOf(req, res, agentAuth)    a present Bearer decides (its owner; invalid -> null), else the cookie
//   creatorOf(req, res, agentAuth)  ownerOf, or for an anonymous create the site owner (user #1, as
//                                   before multi-user); that principal can insert but never read
//   rowOwner(row)                   the owner of a row this file returned (a document's own page)
// Scoped helpers accept only these principals (a WeakSet), so `{ uid: body.user }` is refused.
// `null` means "nobody": scoped reads find nothing, scoped writes change nothing.
//
// Rows: readOwned / selectOwned / patchOwned / deleteOwned put `owner_id=eq.<uid>` first in every
// query, insertOwned sets owner_id from the principal (invariant "owner-on-insert"). UNSCOPED lists
// the few reads that are not per-user by nature; adding one means changing the invariant.
// Missing and not-yours look the same to callers: a scoped lookup simply finds nothing.
//
// Accounts (P3): the users table (mdshare_users) and the owner's stats rpc are touched only by the
// ACCOUNTS functions at the end of this file. A disabled user is shut out in three places, all here:
// gateSession (their cookie), findTokenByHash (their tokens), readForView (their pages, public ones
// too). User #1 is never limited and never disabled (COMPAT-CHECK G2), and is never looked up.
// Quotas (users other than #1) are enforced inside insertOwned/patchOwned, so no create path skips them.
import { sessionUid, sessionIssuedAt, rejectSession, sessionRejected, safeHexEqual } from './session.js';
import { sanitizeSvg, SvgRejected } from './svg-sanitize.js';

export const USER_TABLES = ['mdshare_pastes', 'mdshare_diagrams', 'mdshare_archify', 'mdshare_agent_tokens', 'mdshare_events', 'mdshare_reads', 'mdshare_feedback', 'mdshare_skins', 'mdshare_skin_generates', 'mdshare_topics', 'mdshare_doc_topics', 'mdshare_doc_embeddings', 'mdshare_doc_structure', 'mdshare_structure_generates', 'mdshare_quiz_results', 'mdshare_rules', 'mdshare_inline_cards', 'mdshare_inline_card_generates', 'mdshare_media', 'mdshare_oauth_codes', 'mdshare_image_jobs', 'mdshare_abuse_reports'];
export const CONTENT_TABLES = ['mdshare_pastes', 'mdshare_diagrams', 'mdshare_archify'];
// media-2026-12-09: mdshare_media needs an unscoped-by-id lookup (readForView, for GET
// /api/media/:id -- visibility comes from the LINKED DOCUMENT, checked by api/_lib/media.js, not
// from CONTENT_TABLES' own per-document byte/daily quota, which must never apply to an upload row)
// and an owner-scoped one (readOwned). BY_ID_TABLES is deliberately a SEPARATE list from
// CONTENT_TABLES (byId()'s own guard below reads this one) so insertOwned()'s `if
// (CONTENT_TABLES.includes(table)) await enforceQuota(...)` never runs for mdshare_media --
// enforceQuota's daily counter sums CONTENT_TABLES rows created in the last 24h against the
// 200-documents/day cap, and a media upload is not a document.
const BY_ID_TABLES = [...CONTENT_TABLES, 'mdshare_media', 'mdshare_image_jobs'];
export const SITE_OWNER_UID = 1;
// Not scoped to one user, on purpose: a document's own page (then isVisible), the credential
// lookup, the token last-used touch, the health ping, the monitor's event counts and its
// "every row has an owner" check.
export const UNSCOPED = ['readForView', 'findTokenByHash', 'touchToken', 'pingDb', 'recentEventsAllUsers', 'ownerlessTables', 'findGrantByRefresh', 'findOAuthCode', 'imageSpendSince'];
// Tables where every row must have an owner (COMPAT-CHECK G1). mdshare_events is not one: an event
// with no signed-in user (an anonymous browser error, a crash before auth) is ownerless by design.
export const OWNED_TABLES = USER_TABLES.filter((t) => t !== 'mdshare_events');
// The accounts table (013) and the owner's stats rpc (014): no owner_id; only ACCOUNTS touch them.
// The sign-up and quota rpcs (016) make the seat cap and the daily count atomic in SQL. The skin-
// generate quota rpc (017, review fixes 2026-12-01) does the same for mdshare_skin_generates.
const USERS = 'mdshare_users';
const STATS_RPC = 'rpc/mdshare_user_stats';
const SIGNUP_RPC = 'rpc/mdshare_signup_user';
const QUOTA_RPC = 'rpc/mdshare_reserve_doc';
const SKIN_QUOTA_RPC = 'rpc/mdshare_reserve_skin_generate';
const STRUCTURE_QUOTA_RPC = 'rpc/mdshare_reserve_structure_generate';
// Atomic helpers added by the adversarial review fixes (contract/c2a/ADVERSARIAL-REVIEW-C2A.md,
// 2026-12-02): L2 (concurrent style patches losing an axis) and L6 (the 50-skins-per-user cap's
// check-then-insert race, the same shape reserveSkinGenerate fixed for generation quota on
// 2026-12-01). Both pass p_owner in the rpc's JSON body, same as SKIN_QUOTA_RPC/STRUCTURE_QUOTA_RPC
// above, so they belong in this same "owner-scoped via rpc body, not a URL filter" group rather
// than needing a second scoping mechanism. migrations/024_style_atomic.sql (additive, NOT applied
// to any database by this change) defines both functions.
const STYLE_PATCH_RPC = 'rpc/mdshare_patch_style_meta';
const SKIN_SAVE_RPC = 'rpc/mdshare_reserve_skin_save';
// Inline answer cards (migration 030, 2026-12-07): same shape as SKIN_QUOTA_RPC/
// STRUCTURE_QUOTA_RPC above -- an atomic per-owner daily-cap reservation over its own bookkeeping
// table (mdshare_inline_card_generates), owned exclusively by api/_lib/inline-cards.js.
const INLINE_CARD_QUOTA_RPC = 'rpc/mdshare_reserve_inline_card_generate';
// media-2026-12-09: the atomic "verify real bytes, re-check the 2GB cap, flip pending->ready"
// reservation (migration 032), the same "one RPC call under a per-owner advisory lock" shape as
// every other atomic cap above -- a plain SELECT-sum-then-UPDATE in application code is the exact
// race 017/021/024/030 already fixed the same way (ADVERSARIAL.md "oversized uploads and quota
// bypass"). Owned exclusively by api/_lib/media.js.
const MEDIA_FINALIZE_RPC = 'rpc/mdshare_finalize_media';
// Remote MCP (migration 033, 2026-12-10): the registry of dynamically registered OAuth clients. A registry,
// not user data (no owner_id; public clients only, nothing secret in it), so it is an account path.
const OAUTH_CLIENTS = 'mdshare_oauth_clients';
// Spend ledger (migration 035, launch P4): the one atomic gate every paid provider call passes
// (api/_lib/spend.js) and the owner's read of it. No owner_id filter: the rpc takes p_owner in its body.
const SPEND_RESERVE_RPC = 'rpc/mdshare_reserve_spend';
const SPEND_REPORT_RPC = 'rpc/mdshare_spend_report';
// Server-side images (migration 034, server-image-2026-12-11): the atomic "reuse the identical job, else
// count this owner's month and day, else create the job" reservation, the same one-RPC-under-a-per-owner-
// advisory-lock shape as every other cap above. Owned exclusively by api/_lib/image-gen.js.
const IMAGE_START_RPC = 'rpc/mdshare_start_image_job';
const ACCOUNT_PATHS = [USERS, STATS_RPC, SIGNUP_RPC, QUOTA_RPC, SKIN_QUOTA_RPC, STRUCTURE_QUOTA_RPC, STYLE_PATCH_RPC, SKIN_SAVE_RPC, INLINE_CARD_QUOTA_RPC, MEDIA_FINALIZE_RPC, OAUTH_CLIENTS, IMAGE_START_RPC, SPEND_RESERVE_RPC, SPEND_REPORT_RPC];
export const ACCOUNTS = ['userActive', 'gateSession', 'createUser', 'reserveDoc', 'reserveSkinGenerate', 'reserveStructureGenerate', 'patchStyleMetaAtomic', 'reserveSkinSave', 'reserveInlineCardGenerate', 'finalizeMedia', 'startImageJob', 'reserveSpend', 'spendReport', 'writeOwnerAlertDoc', 'findUserByEntry', 'rotateEntry', 'setUserDisabled', 'userStats', 'userProfile', 'registerOAuthClient', 'findOAuthClient', 'approveOAuthClient', 'purgeStaleOAuthClients', 'listOAuthClientIds'];

// A request refused for a reason the caller should see (a quota, a disabled account, owner-only):
// withErrors() (api/_lib/events.js) answers it with `status` and `message`, never a 500.
export class Refused extends Error {
  constructor(status, message, { retryAfter, extra } = {}) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
    this.extra = extra; // more fields for the JSON answer (a hint), never secrets
  }
}

// mdshare ids are nanoid(10) from the base64url alphabet; anything else never reaches a filter.
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export function isValidId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id);
}

// ---------- Principals ----------
const PRINCIPALS = new WeakSet();
const FROM_DB = new WeakSet();
const isUid = (n) => Number.isSafeInteger(n) && n > 0;

function principal(uid, via, extra) {
  const p = Object.freeze({ uid, via, ...(extra || {}) });
  PRINCIPALS.add(p);
  return p;
}
const ANON_CREATE = principal(SITE_OWNER_UID, 'anonymous-create');

export function sessionOwner(req, res) {
  const uid = sessionUid(req, res);
  return isUid(uid) ? principal(uid, 'cookie') : null;
}

export function tokenOwner(agentAuth) {
  return agentAuth && agentAuth.present === true && agentAuth.valid === true && isUid(agentAuth.ownerId)
    ? principal(agentAuth.ownerId, 'token', { tokenId: agentAuth.id })
    : null;
}

// agentAuth: the route's resolveAgentToken() result, or null for a route that takes no tokens.
export function ownerOf(req, res, agentAuth) {
  if (agentAuth === undefined) throw new Error('ownerOf(req, res, agentAuth): resolve the Bearer token first, or pass null for a cookie-only route');
  if (agentAuth && agentAuth.present) return tokenOwner(agentAuth);
  return sessionOwner(req, res);
}

// MDSHARE_ANON_CREATE=off (read per request; default on, as before): every create without a token
// or session (paste, diagram, archify) is a 401 with a hint to sign up, instead of a row filed under
// user #1 (ADV-MU-B 4). Any other value, or unset, keeps anonymous creates.
export function anonCreateAllowed() {
  return String(process.env.MDSHARE_ANON_CREATE ?? 'on').trim().toLowerCase() !== 'off';
}
const ANON_CREATE_OFF = {
  hint: 'Creating without an account is turned off on this site. Sign up for a free account (POST /api/auth?action=signup returns an agent token), then send Authorization: Bearer <token>; or sign in in a browser.',
  signup: '/api/auth?action=signup',
};

// A disabled user's rejected session must not turn into an anonymous create filed under user #1.
export function creatorOf(req, res, agentAuth) {
  const me = ownerOf(req, res, agentAuth);
  if (me) return me;
  if (sessionRejected(req)) throw new Refused(403, 'This account is disabled.');
  if (!anonCreateAllowed()) throw new Refused(401, 'Sign up or sign in to create documents.', { extra: ANON_CREATE_OFF });
  return ANON_CREATE;
}

export function rowOwner(row) {
  return row && FROM_DB.has(row) && isUid(row.owner_id) ? principal(row.owner_id, 'row') : null;
}

// A principal for trusted operational scripts ONLY (never from a request body, a header, or any
// other untrusted input) -- scripts/backfill-topics.mjs is the one caller (2026-12-01, Bookshelf
// v0), run by a human/operator with SUPABASE_SERVICE_KEY already in their environment, the same
// trust level as holding the key directly. Scripts live outside api/** on purpose (scripts/ is not
// part of the request-handling surface these invariants scan), so this is the one narrow, named
// door for them to reuse tenant.js's scoped helpers instead of talking to PostgREST directly.
export function scriptPrincipal(uid) {
  if (!isUid(uid)) throw new Error('scriptPrincipal: uid must be a positive integer');
  return principal(uid, 'script');
}

const readable = (me) => !!me && PRINCIPALS.has(me) && me.via !== 'anonymous-create' && isUid(me.uid);

// Does principal `me` own `row`? False for anonymous, the anonymous-create principal and ownerless rows.
export function owns(me, row) {
  return readable(me) && !!row && isUid(row.owner_id) && row.owner_id === me.uid;
}

// The user id for a scoped query; throws on anything that isn't a readable principal.
export function uidOf(me) {
  if (!readable(me)) throw new Error('tenant: a scoped query needs a principal from ownerOf()/sessionOwner()/tokenOwner()/rowOwner()');
  return me.uid;
}

function ownerFilter(me) {
  return `owner_id=eq.${encodeURIComponent(uidOf(me))}`;
}

// ---------- PostgREST ----------
export const dbConfigured = () => !!(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY);

function dbHeaders(extra) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  return { Authorization: `Bearer ${key}`, apikey: key, ...(extra || {}) };
}

function request(table, query, init = {}) {
  if (!USER_TABLES.includes(table) && !ACCOUNT_PATHS.includes(table)) throw new Error(`tenant: ${table} is not a user table`);
  return fetch(`${process.env.SUPABASE_URL}/rest/v1/${table}${query ? `?${query}` : ''}`, { ...init, headers: dbHeaders(init.headers) });
}

const mark = (r) => { if (r && typeof r === 'object') FROM_DB.add(r); return r; };
async function rowsOf(res) {
  const rows = await res.json().catch(() => []);
  return Array.isArray(rows) ? rows.map(mark) : [];
}
const withOwnerColumn = (select) => (String(select).split(',').includes('owner_id') ? select : `${select},owner_id`);
const expired = (row) => !!row.expires_at && new Date(row.expires_at) < new Date();
const assertNoOwner = (obj, fn) => { if (obj && Object.prototype.hasOwnProperty.call(obj, 'owner_id')) throw new Error(`${fn}: owner_id is set only by insertOwned() from the request owner`); };

// Columns an additive migration adds that application code may start SELECTing before that
// migration has actually run in production (adversarial review H1, 2026-12-02: api/share.js,
// api/_lib/collections.js's canEditMeta() and api/_lib/activity.js's canUseParent() all widened
// their select= to include style_meta the moment migration 023 was WRITTEN, not once it was
// APPLIED -- the normal order CLAUDE.md 10a describes is migrate first, ship second, but a green
// branch merges automatically and neither npm run verify/e2e (the in-memory fake accepts any
// column) nor the release check (it never exercises parent/collection/translation/style) would
// have caught shipping in the wrong order). Real PostgREST answers an unknown column in a
// select= with 400 code 42703 (see contract/c2a/ADVERSARIAL-REVIEW-C2A.md H1 for the exact
// body); byId() retries once without an OPTIONAL_COLUMNS member on exactly that error, so every
// reader that merely selects the column -- never one that needs its value to do its job -- keeps
// working before the migration lands. A row missing the column simply reads back `undefined` for
// it, which every caller already treats the same as a stored `null` (api/_lib/style.js's
// sanitizeStyleMeta(undefined) -> {}). This is NOT a general "swallow any unknown column" escape
// hatch -- a typo'd column name anywhere else is still a real, loud bug; only a column explicitly
// listed here, by name, ever gets the retry.
const OPTIONAL_COLUMNS = ['style_meta'];
const isUnknownColumnError = (status, bodyText) => status === 400 && /"code"\s*:\s*"42703"/.test(bodyText || '');
const dropOptionalColumns = (select) => select.split(',').filter((c) => !OPTIONAL_COLUMNS.includes(c)).join(',');
// A Postgres CHECK constraint violation (23514, e.g. migration 009's `kind` check before 025
// widens it) -- distinct from the unknown-column errors above. insertOwned()'s own error message
// embeds the PostgREST response body text, which carries the code the same way.
const isCheckViolationError = (message) => /\b23514\b/.test(message || '');

// { row } | { row: null } (missing, expired, invalid id, not yours) | { row: null, dbError: true }
async function byId(table, scope, id, select) {
  if (!BY_ID_TABLES.includes(table)) throw new Error(`tenant: ${table} is not a content table`);
  if (!isValidId(id)) return { row: null };
  try {
    const fullSelect = withOwnerColumn(select);
    let res = await request(table, `${scope}id=eq.${encodeURIComponent(id)}&select=${fullSelect}`);
    if (!res.ok) {
      const strippedSelect = withOwnerColumn(dropOptionalColumns(select));
      if (strippedSelect !== fullSelect && isUnknownColumnError(res.status, await res.text().catch(() => ''))) {
        res = await request(table, `${scope}id=eq.${encodeURIComponent(id)}&select=${strippedSelect}`);
      }
      if (!res.ok) return { row: null, dbError: true };
    }
    const rows = await rowsOf(res);
    if (!rows.length || expired(rows[0])) return { row: null };
    return { row: rows[0] };
  } catch {
    return { row: null, dbError: true };
  }
}

// The one unscoped document read: by id, for the document's own page or raw route. The caller must
// pass the row through isVisible() (api/_lib/access.js) before returning anything from it. A row of
// a disabled user (or with no owner) is missing, public or not (the kill switch).
export async function readForView(table, id, select) {
  const found = await byId(table, '', id, select);
  if (found.row && found.row.owner_id !== SITE_OWNER_UID && !(await userActive(found.row.owner_id))) return { row: null };
  return found;
}

// One of `me`'s documents by id (same result shape as readForView).
export function readOwned(table, me, id, select) {
  if (me === null) return Promise.resolve({ row: null });
  return byId(table, `${ownerFilter(me)}&`, id, select);
}

// `me`'s rows matching a PostgREST query. Throws on a database error.
export async function selectOwned(table, me, query) {
  if (me === null) return [];
  const res = await request(table, `${ownerFilter(me)}${query ? `&${query}` : ''}`);
  if (!res.ok) throw new Error(`Supabase select ${table} failed: ${res.status} ${await res.text().catch(() => '')}`);
  return rowsOf(res);
}

// Tolerant of a `select=` naming a column a migration hasn't added yet (same C2a H1 lesson as
// OPTIONAL_COLUMNS/byId() above, generalized to selectOwned()'s generic activity-table reads):
// on PostgREST's unknown-column error (42703), retry once with `fallbackQuery` (the caller's own
// narrower query, built without the optional columns) instead of failing the whole read. Any
// other error still throws. Used by api/_lib/activity.js's listFeedback() so an un-migrated
// mdshare_feedback keeps answering with whichever columns actually exist.
export async function selectOwnedOptional(table, me, query, fallbackQuery) {
  try {
    return await selectOwned(table, me, query);
  } catch (e) {
    if (!fallbackQuery || !/\b(42703|PGRST204)\b/.test(e.message)) throw e;
    return selectOwned(table, me, fallbackQuery);
  }
}

// Update `me`'s rows matching `filter`. { ok: true, rows } (rows = what changed) | { ok: false, status, error }.
export async function patchOwned(table, me, filter, patch) {
  if (!filter) throw new Error('patchOwned: a filter is required');
  assertNoOwner(patch, 'patchOwned');
  if (me === null) return { ok: true, rows: [] };
  patch = cleanStored(table, patch);
  if (CONTENT_TABLES.includes(table) && Object.keys(patch).some((k) => BODY_FIELDS.includes(k))) await enforceQuota(me, patch, { daily: false });
  const res = await request(table, `${ownerFilter(me)}&${filter}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) return { ok: false, status: 502, error: await res.text() };
  return { ok: true, rows: await rowsOf(res) };
}

// Delete one of `me`'s rows (content tables and bookkeeping-only user tables alike — e.g.
// mdshare_skins). Returns the deleted rows (empty: missing or not yours).
export async function deleteOwned(table, me, id) {
  if (!USER_TABLES.includes(table)) throw new Error(`tenant: ${table} is not a user table`);
  if (me === null) return [];
  const res = await request(table, `${ownerFilter(me)}&id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Prefer: 'return=representation' } });
  if (!res.ok) throw new Error(`Supabase delete failed: ${res.status}`);
  return rowsOf(res);
}

// Delete `me`'s rows matching an arbitrary `filter` -- deleteOwned() above assumes a single row by
// its own `id` column, which mdshare_doc_topics (migration 019) doesn't have (its primary key is
// the pair doc_id/topic_id). Same shape as patchOwned() but DELETE. { ok, rows } | { ok: false,
// status, error }.
export async function deleteOwnedWhere(table, me, filter) {
  if (!filter) throw new Error('deleteOwnedWhere: a filter is required');
  if (me === null) return { ok: true, rows: [] };
  const res = await request(table, `${ownerFilter(me)}&${filter}`, { method: 'DELETE', headers: { Prefer: 'return=representation' } });
  if (!res.ok) return { ok: false, status: 502, error: await res.text() };
  return { ok: true, rows: await rowsOf(res) };
}

// Stored user markup that a browser could run: a diagram's SVG is sanitised on every insert and
// patch (api/_lib/svg-sanitize.js; invariant "user-content-sandboxed"), so no write path skips it.
// Archify HTML is not: it runs only in its sandbox (api/archify-render.js, api/archify-html.js).
function cleanStored(table, row) {
  if (table !== 'mdshare_diagrams' || !row || !Object.prototype.hasOwnProperty.call(row, 'svg')) return row;
  let svg;
  try {
    svg = sanitizeSvg(row.svg);
  } catch (e) {
    if (e instanceof SvgRejected) throw new Refused(400, `svg rejected: ${e.message}`);
    throw e;
  }
  if (!/^\s*<svg[\s>/]/i.test(svg)) throw new Refused(400, 'svg field must be valid SVG markup (an <svg> root element)');
  return { ...row, svg };
}

// Insert one row owned by `owner` (a principal from ownerOf()/creatorOf()/sessionOwner(); null only
// for an event with no signed-in user). owner_id never comes from the row itself.
export async function insertOwned(table, owner, row, { returning = false } = {}) {
  assertNoOwner(row, 'insertOwned');
  let uid = null;
  if (owner === null) {
    if (table !== 'mdshare_events') throw new Error(`insertOwned: ${table} rows always have an owner`);
  } else {
    if (!PRINCIPALS.has(owner) || !isUid(owner.uid)) throw new Error('insertOwned: the owner must be a principal from ownerOf()/creatorOf()/sessionOwner()');
    uid = owner.uid;
  }
  row = cleanStored(table, row);
  if (CONTENT_TABLES.includes(table)) await enforceQuota(owner, row, { daily: true });
  const res = await request(table, '', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Prefer: returning ? 'return=representation' : 'return=minimal' },
    body: JSON.stringify({ ...row, owner_id: uid }),
  });
  if (!res.ok) throw new Error(`Supabase insert into ${table} failed: ${res.status} — ${await res.text()}`);
  return returning ? rowsOf(res) : [];
}

// Tolerant of a row naming columns a migration hasn't added yet (the same C2a H1 lesson
// selectOwnedOptional() above applies to reads): on PostgREST's unknown-column error (PGRST204 on
// an insert body key), retry once with every name in `optionalCols` stripped from the row, so an
// ordinary write still succeeds before the migration lands -- it just doesn't carry the new
// columns until it does. Any other error still throws. Used by api/_lib/activity.js's
// createFeedback() (api/_lib/labels.js's quick-label/verdict/answer columns, migration 025).
//
// `degrade(originalRow, error) -> row | null` (H1 review fix, 2026-12-03): a second, independent
// failure mode the column-strip retry above does NOT cover -- a CHECK constraint (Postgres code
// 23514), not an unknown column. Migration 009's `kind` CHECK predates 025's widened version, so
// before 025 runs, a row whose `kind` is one of the three new generic values (label/verdict/
// answer) still violates the OLD check even once every optional column is stripped from it --
// the retry above would otherwise let that 23514 propagate straight to a 500 (the exact H1
// failure: 12 of 15 feedback shapes 500 per tap, one `server_error` event each, until 025 lands).
// `degrade` gets the ORIGINAL (unstripped) row -- it needs the fields optionalCols already
// removed (label/verdict/answer's own values) to fold them into whatever the OLD schema accepts
// -- and returns a safe replacement row to insert once more, or null to let the error through
// unchanged (a caller with nothing sensible to degrade to). Checked after EITHER the first
// attempt (no optionalCols matched, or none were given) or the stripped retry, so a check
// violation is caught wherever it actually occurs.
// R3 (2026-12-03): `degrade` now also receives `strippedCols` -- the optional columns ALREADY
// known not to exist, when the CHECK violation was reached only after the column-strip retry
// above already ran (empty array otherwise, i.e. the columns DO exist and the row failed on a
// pure value/CHECK problem). This lets one degrade function answer two independent questions
// correctly instead of guessing: "does this safe row need every optional column stripped too"
// (yes, if strippedCols is non-empty) and "which check actually failed" (from the error message).
// Backward compatible: a degrade callback that ignores the third argument behaves exactly as
// before.
export async function insertOwnedOptional(table, owner, row, optionalCols, opts, degrade) {
  const tryDegrade = async (e, strippedCols) => {
    const safe = degrade && isCheckViolationError(e.message) ? degrade(row, e, strippedCols) : null;
    if (!safe) throw e;
    return insertOwned(table, owner, safe, opts);
  };
  try {
    return await insertOwned(table, owner, row, opts);
  } catch (e) {
    if (!optionalCols?.length || !/\b(42703|PGRST204)\b/.test(e.message)) return tryDegrade(e, []);
    const stripped = { ...row };
    for (const c of optionalCols) delete stripped[c];
    try {
      return await insertOwned(table, owner, stripped, opts);
    } catch (e2) {
      return tryDegrade(e2, optionalCols);
    }
  }
}

// Insert many rows in one request, each owned by `owner` (the same principal rule as
// insertOwned). The ONLY other sanctioned insert path (invariant "owner-on-insert" now expects
// exactly two POST inserts in this file: this one and insertOwned's). Refuses a
// CONTENT_TABLES table outright: a content row's quota is checked per document inside
// insertOwned (enforceQuota), and a bulk path must never become a way to create 500 documents in
// one request without paying for each — so this exists only for small activity-table batches
// (api/_lib/activity.js's inbox bulk-archive, migration 018, 2026-12-01).
export async function insertManyOwned(table, owner, rows, { returning = false } = {}) {
  if (CONTENT_TABLES.includes(table)) throw new Error(`insertManyOwned: ${table} is a content table; insert one at a time through insertOwned (per-document quota)`);
  if (!Array.isArray(rows) || !rows.length) throw new Error('insertManyOwned: rows must be a non-empty array');
  rows.forEach((row) => assertNoOwner(row, 'insertManyOwned'));
  if (!PRINCIPALS.has(owner) || !isUid(owner.uid)) throw new Error('insertManyOwned: the owner must be a principal from ownerOf()/creatorOf()/sessionOwner()');
  const uid = owner.uid;
  const res = await request(table, '', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Prefer: returning ? 'return=representation' : 'return=minimal' },
    body: JSON.stringify(rows.map((row) => ({ ...cleanStored(table, row), owner_id: uid }))),
  });
  if (!res.ok) throw new Error(`Supabase insert into ${table} failed: ${res.status} — ${await res.text()}`);
  return returning ? rowsOf(res) : [];
}

// ---------- Quotas (users other than #1; mdshare_users quota_* columns, NULL = unlimited) ----------
const BODY_FIELDS = ['content', 'svg', 'html', 'markdown', 'ir'];
const DAY_MS = 24 * 3600 * 1000;
const kb = (n) => Math.ceil(n / 1024);
// The stored size of a row: UTF-8 bytes of its strings plus the JSON of its objects (archify IR).
export function rowBytes(row) {
  let n = 0;
  for (const v of Object.values(row || {})) {
    if (typeof v === 'string') n += Buffer.byteLength(v);
    else if (v && typeof v === 'object') n += Buffer.byteLength(JSON.stringify(v));
  }
  return n;
}

// Throws Refused: 413 over the per-document size, 429 (+ Retry-After) when `daily` and the owner
// already created quota_docs_per_day documents in the last 24 hours (all three content tables).
// User #1 (and the anonymous-create principal, which is user #1) is never limited (G2).
async function enforceQuota(owner, row, { daily }) {
  if (owner.uid === SITE_OWNER_UID) return;
  const q = await quotaRow(owner.uid);
  if (!q) throw new Refused(503, 'Temporarily unavailable');
  if (q.disabled !== false) throw new Refused(403, 'This account is disabled.');
  const bytes = rowBytes(row);
  if (Number.isSafeInteger(q.quota_bytes) && bytes > q.quota_bytes) throw new Refused(413, `Document too large: ${kb(bytes)} KB. Each document may be at most ${kb(q.quota_bytes)} KB during the beta.`);
  const max = q.quota_docs_per_day;
  if (!daily || !Number.isSafeInteger(max)) return;
  const since = new Date(Date.now() - DAY_MS).toISOString();
  const lists = await Promise.all(CONTENT_TABLES.map(async (t) => {
    const res = await request(t, `${ownerFilter(owner)}&created_at=gte.${encodeURIComponent(since)}&select=created_at&order=created_at.asc&limit=${Math.max(1, max)}`);
    if (!res.ok) throw new Refused(503, 'Temporarily unavailable');
    return rowsOf(res);
  }));
  const times = lists.flat().map((x) => Date.parse(x.created_at)).filter(Number.isFinite).sort((a, b) => a - b);
  if (times.length >= max) {
    // The count drops below the limit when the (count - max + 1)-th oldest document leaves the window.
    const retryAfter = Math.max(1, Math.ceil(((times[times.length - max] ?? Date.now()) + DAY_MS - Date.now()) / 1000));
    throw new Refused(429, `Daily limit reached: at most ${max} documents in 24 hours during the beta. Retry in ${Math.ceil(retryAfter / 60)} min.`, { retryAfter });
  }
  // The count above is check-then-act: concurrent creates all pass it (ADV-MU-B 3). The hard limit is
  // this atomic reservation (one row per user and UTC day, incremented only while below max).
  const n = await reserveDoc(owner.uid, max);
  if (n === null) {
    const midnight = new Date();
    midnight.setUTCHours(24, 0, 0, 0);
    const retryAfter = Math.max(1, Math.ceil((midnight.getTime() - Date.now()) / 1000));
    throw new Refused(429, `Daily limit reached: at most ${max} documents per day (UTC) during the beta. Retry in ${Math.ceil(retryAfter / 60)} min.`, { retryAfter });
  }
}

// ---------- Unscoped by nature (UNSCOPED) ----------
// Credential lookup: the hash is the secret. { row: {..., ownerId} } | { row: null } | { error }.
export async function findTokenByHash(hash) {
  const q = `token_hash=eq.${encodeURIComponent(hash)}&select=id,name,expires_at,revoked_at,scopes,owner_id`;
  let res = await request('mdshare_agent_tokens', `${q},oauth_client_id`);
  // Migration 033 not applied yet (ship-order safety, same lesson as OPTIONAL_COLUMNS): an ordinary token still resolves.
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    if (!isUnknownColumnError(res.status, body)) return { error: 'lookup_failed' };
    res = await request('mdshare_agent_tokens', q);
    if (!res.ok) return { error: 'lookup_failed' };
  }
  const rows = await rowsOf(res);
  if (!rows.length) return { row: null };
  const { owner_id: ownerId, oauth_client_id: oauthClientId, ...rest } = rows[0];
  // The kill switch: a token of a disabled user resolves, but as unusable (api/_lib/agent-tokens.js -> 401).
  const ownerDisabled = isUid(ownerId) && ownerId !== SITE_OWNER_UID && !(await userActive(ownerId));
  return { row: { ...rest, ownerId: isUid(ownerId) ? ownerId : null, ownerDisabled, oauthClientId: oauthClientId || null } };
}

// OAuth refresh (migration 033): the grant whose refresh-token family is `family` (the public part of
// "mdr_<family>.<secret>"). UNSCOPED by nature, like the access-token lookup: the family id is unguessable
// and only ever travels inside the refresh token. The caller compares the secret's hash to row.refresh_hash:
// anything else is a replay of an older token of this grant. The row is the marked database row, so
// rowOwner(row) names its user. A disabled user's grant is not found. { row } | { row: null } | { error }.
export async function findGrantByRefresh(family) {
  if (typeof family !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(family)) return { row: null };
  const res = await request('mdshare_agent_tokens', `refresh_family=eq.${encodeURIComponent(family)}&select=id,name,scopes,owner_id,oauth_client_id,revoked_at,refresh_hash,refresh_expires_at`);
  if (!res.ok) return { error: 'lookup_failed' };
  const row = (await rowsOf(res))[0];
  if (!row || !isUid(row.owner_id)) return { row: null };
  if (row.owner_id !== SITE_OWNER_UID && !(await userActive(row.owner_id))) return { row: null };
  return { row };
}

// OAuth authorization code (migration 033) by the SHA-256 of the code. UNSCOPED by nature (the hash is
// the credential); the caller redeems it only through patchOwned() with rowOwner(row), so redemption is
// owner-scoped and atomic. { row } | { row: null } | { error }.
export async function findOAuthCode(hash) {
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return { row: null };
  const res = await request('mdshare_oauth_codes', `code_hash=eq.${encodeURIComponent(hash)}&select=code_hash,owner_id,client_id,redirect_uri,code_challenge,scopes,resource,expires_at,used_at,token_id,replayed_at`);
  if (!res.ok) return { error: 'lookup_failed' };
  const row = (await rowsOf(res))[0];
  return { row: row && isUid(row.owner_id) ? row : null };
}

// Best-effort last-used stamp for a token that was just validated. Never throws.
export function touchToken(id) {
  if (!dbConfigured()) return;
  request('mdshare_agent_tokens', `id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ last_used_at: new Date().toISOString() }),
  }).catch(() => {});
}

export async function pingDb() {
  try {
    const r = await request('mdshare_pastes', 'select=id&limit=1');
    return r.ok ? 'ok' : `error ${r.status}`;
  } catch {
    return 'unreachable';
  }
}

// The monitor's error log (api/health.js, x-monitor-key only): kinds and messages, no owner.
export async function recentEventsAllUsers(sinceIso) {
  const r = await request('mdshare_events', `select=kind,message,commit,created_at&created_at=gte.${encodeURIComponent(sinceIso)}&order=created_at.desc&limit=500`);
  if (!r.ok) return { error: `events query failed: ${r.status}` };
  return { rows: await rowsOf(r) };
}

// Owner #1's spend view (api/_lib/image-gen.js, GET /api/image as user #1 only): what the image provider
// billed since `sinceIso`, over ALL users, as numbers only: jobs, dollars, per model and per user id
// counts. No prompt, no document text. UNSCOPED by nature, like recentEventsAllUsers.
export async function imageSpendSince(sinceIso) {
  const r = await request('mdshare_image_jobs', `select=owner_id,model,status,cost_usd&cost_usd=gt.0&created_at=gte.${encodeURIComponent(sinceIso)}&limit=5000`);
  if (!r.ok) return { error: `image spend query failed: ${r.status}` };
  const rows = await rowsOf(r);
  const byModel = {};
  let usd = 0;
  const users = new Set();
  for (const j of rows) {
    const c = Number(j.cost_usd) || 0;
    usd += c;
    users.add(j.owner_id);
    const m = (byModel[j.model] ||= { images: 0, usd: 0 });
    m.images += 1;
    m.usd = Math.round((m.usd + c) * 1e6) / 1e6;
  }
  return { images: rows.length, users: users.size, usd: Math.round(usd * 1e6) / 1e6, by_model: byModel, truncated: rows.length >= 5000 };
}

// The monitor's G1 check (api/health.js, x-monitor-key only): the names of OWNED_TABLES that have
// at least one row without an owner. One `limit=1` probe per table; never counts or ids.
// { ok: true, ownerless: [] } | { ok: false, ownerless: [...] } | { error }.
export async function ownerlessTables() {
  // Select owner_id itself: every owned table has it by definition, while primary keys differ
  // (id, doc_id, code_hash...). Selecting a missing column is a PostgREST 400 that fails the check.
  const found = await Promise.all(OWNED_TABLES.map(async (t) => {
    const r = await request(t, 'select=owner_id&owner_id=is.null&limit=1');
    if (!r.ok) throw new Error(`${t}: ${r.status}`);
    return (await rowsOf(r)).length ? t : null;
  })).catch((e) => ({ error: `owner check failed: ${e.message}` }));
  if (found.error) return found;
  const ownerless = found.filter(Boolean);
  return { ok: ownerless.length === 0, ownerless };
}

// L1 (adversarial review 2026-12-02): an OPTIONAL per-request lookup on the render path (a saved
// skin's tokens, the reading-modes/structure row) has no timeout anywhere -- tenant.js's own
// request() has no AbortSignal, and a slow/hung mdshare_skins or mdshare_doc_structure read used
// to keep the WHOLE page from responding, even though every caller already has a perfectly good
// fallback for "this lookup failed" (resolveDocStyleForRender()/structureForPage() both already
// degrade a REJECTED promise to an unstyled/no-modes page, never a 500). A hang is not a
// rejection, so neither caller's own .catch() ever ran. withTimeout() races the real lookup
// against a bound; losing the race resolves to `fallback` (the SAME value each caller's own
// .catch() already uses) WITHOUT cancelling the slow request -- it keeps running in the
// background and its result is simply ignored, exactly like letting a slow fetch finish after its
// caller has already given up elsewhere. `setTimeout`'s own timer is `.unref()`d (scripts/
// check-invariants.mjs's "timers without .unref()" rule) so a still-pending race never keeps the
// serverless function alive past its own response. Generic (never touches a user table itself --
// its own callers are already owner-scoped or UNSCOPED), so it lives here, just before the
// Accounts section, rather than inside it.
export function withTimeout(promise, ms, fallback) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    if (typeof timer.unref === 'function') timer.unref();
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(fallback); },
    );
  });
}

// ---------- Abuse reports (migration 036) ----------
// A public page's "Report" form files a row owned by the SITE OWNER (user #1), who alone receives and
// reads them. The reporter is anonymous, so the insert goes in through the insert-only anonymous
// principal (it can write, never read); every read and update below is scoped to user #1 like any
// other user table. Only api/_lib/abuse.js calls these, and only these four functions name the table
// (invariant "abuse-reports-safe"). A report stores a keyed hash of the reporter's address, never the
// address (api/_lib/abuse.js ipKey/keyedHash).
const ABUSE = 'mdshare_abuse_reports';
const ABUSE_INBOX = principal(SITE_OWNER_UID, 'abuse-inbox'); // never exported: the system's own view of user #1's reports
const ABUSE_STATUSES = ['taken_down', 'auto_unpublished', 'dismissed'];
const ABUSE_COLUMNS = 'id,doc_kind,doc_id,author_id,reason,note,status,created_at,handled_at';

// File one report. `row`: { id, doc_kind, doc_id, author_id, reason, note, ip_hash } (owner_id is never part of it).
export async function addAbuseReport(row) {
  const [made] = await insertOwned(ABUSE, ANON_CREATE, row, { returning: true });
  return made || null;
}

// Reports for one document since `sinceIso`: id, ip_hash, status, created_at only (the threshold count), plus
// the document's dismissals of the last 30 days (the owner already looked at this page: no automatic action).
export async function abuseReportsForDoc(kind, docId, sinceIso) {
  const me = ABUSE_INBOX;
  if (!isValidId(docId)) return [];
  const doc = `doc_kind=eq.${encodeURIComponent(kind)}&doc_id=eq.${encodeURIComponent(docId)}`;
  const res = await request(ABUSE, `${ownerFilter(me)}&${doc}&created_at=gte.${encodeURIComponent(sinceIso)}&select=id,ip_hash,status,created_at&order=created_at.desc&limit=200`);
  if (!res.ok) throw new Error(`Supabase select ${ABUSE} failed: ${res.status}`);
  const reviewed = await request(ABUSE, `${ownerFilter(me)}&${doc}&status=eq.dismissed&handled_at=gte.${encodeURIComponent(new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString())}&select=id,ip_hash,status,created_at&limit=1`);
  if (!reviewed.ok) throw new Error(`Supabase select ${ABUSE} failed: ${reviewed.status}`);
  const rows = await rowsOf(res);
  return [...rows, ...(await rowsOf(reviewed)).filter((r) => !rows.some((x) => x.id === r.id))];
}

// Take back one report this reporter just filed (the per-address daily cap is enforced after the insert, so a
// burst of parallel posts cannot slip past a count made before any of them was stored). Only an OPEN report with
// that id AND that keyed hash; false when nothing was removed.
export async function withdrawAbuseReport(id, ipHash) {
  if (!isValidId(id) || typeof ipHash !== 'string' || !ipHash) return false;
  const r = await deleteOwnedWhere(ABUSE, ABUSE_INBOX, `id=eq.${encodeURIComponent(id)}&ip_hash=eq.${encodeURIComponent(ipHash)}&status=eq.open`);
  return r.ok && r.rows.length === 1;
}

// Reports one reporter (a keyed ip hash) filed since `sinceIso`: the per-IP daily cap and the same-document check.
export async function abuseReportsFromIp(ipHash, sinceIso) {
  const me = ABUSE_INBOX;
  const res = await request(ABUSE, `${ownerFilter(me)}&ip_hash=eq.${encodeURIComponent(ipHash)}&created_at=gte.${encodeURIComponent(sinceIso)}&select=id,doc_kind,doc_id&limit=200`);
  if (!res.ok) throw new Error(`Supabase select ${ABUSE} failed: ${res.status}`);
  return rowsOf(res);
}

// The owner's Inbox: open reports and the recent auto-unpublished ones, newest first. The owner's own session only.
export async function openAbuseReports(me, { limit = 100 } = {}) {
  if (!isAdmin(me)) throw new Refused(403, 'Owner only');
  const n = Math.min(Math.max(1, Math.floor(limit) || 1), 200);
  const res = await request(ABUSE, `${ownerFilter(me)}&status=in.(open,auto_unpublished)&select=${ABUSE_COLUMNS}&order=created_at.desc&limit=${n}`);
  if (!res.ok) throw new Error(`Supabase select ${ABUSE} failed: ${res.status}`);
  return rowsOf(res);
}

// One report by id, for the owner's takedown click. The owner's own session only; null when missing.
export async function abuseReportById(me, id) {
  if (!isAdmin(me)) throw new Refused(403, 'Owner only');
  if (!isValidId(id)) return null;
  const res = await request(ABUSE, `${ownerFilter(me)}&id=eq.${encodeURIComponent(id)}&select=${ABUSE_COLUMNS}`);
  if (!res.ok) throw new Error(`Supabase select ${ABUSE} failed: ${res.status}`);
  return (await rowsOf(res))[0] || null;
}

// Close every OPEN report on one document: `actor` is the owner's session (takedown, dismiss) or the string
// 'auto' (the 3-distinct-IP threshold, status auto_unpublished only). Returns how many rows changed.
export async function settleAbuseReports(actor, kind, docId, status) {
  if (!ABUSE_STATUSES.includes(status)) throw new Error(`settleAbuseReports: unknown status ${status}`);
  if (actor === 'auto' ? status !== 'auto_unpublished' : (!isAdmin(actor) || status === 'auto_unpublished')) throw new Refused(403, 'Owner only');
  if (!isValidId(docId)) return 0;
  // A dismissal also closes rows the threshold already auto-unpublished ("got it"); every other close takes only open ones.
  const from = status === 'dismissed' ? 'in.(open,auto_unpublished)' : 'eq.open';
  const r = await patchOwned(ABUSE, ABUSE_INBOX, `doc_kind=eq.${encodeURIComponent(kind)}&doc_id=eq.${encodeURIComponent(docId)}&status=${from}`, { status, handled_at: new Date().toISOString() });
  if (!r.ok) throw new Error(`settling abuse reports failed: ${r.error}`);
  return r.rows.length;
}

// ---------- Accounts (mdshare_users and the stats rpc; ACCOUNTS) ----------
// Only these functions touch USERS / STATS_RPC, and they touch nothing else (invariant
// "tenant-scoped"). The entry-link secret never reaches this file: only its sha256 hex (64 chars).
const ENTRY_HASH = /^[0-9a-f]{64}$/;
function assertEntryHash(hash) {
  if (typeof hash !== 'string' || !ENTRY_HASH.test(hash)) throw new Error('tenant: store the sha256 hex of the entry secret (entryHash() in api/auth.js), never the secret');
}
const jsonInit = (method, body) => ({ method, headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: JSON.stringify(body) });

// The gate's view of user `uid`: { id, disabled, sessions_valid_after } or null (no such user, or a
// database error: fail closed).
async function accountRow(uid) {
  try {
    const r = await request(USERS, `id=eq.${encodeURIComponent(uid)}&select=id,disabled,sessions_valid_after`);
    if (!r.ok) return null;
    const rows = await rowsOf(r);
    return rows.length === 1 ? rows[0] : null;
  } catch {
    return null;
  }
}

// May user `uid` in? User #1 always, without a query (G2: never disabled). Anyone else: an existing,
// not disabled row. A database error is a no (fail closed).
export async function userActive(uid) {
  if (uid === SITE_OWNER_UID) return true;
  if (!isUid(uid)) return false;
  const u = await accountRow(uid);
  return !!u && u.disabled === false;
}

// A session issued before the user's last entry-link rotation (it may have come from the old link).
function signedInBefore(req, validAfter) {
  if (!validAfter) return false;
  const issued = sessionIssuedAt(req);
  return issued === null || issued * 1000 < Date.parse(validAfter);
}

// Run by withErrors() before every handler: the cookie of a disabled or unknown user, or one issued
// before their last entry-link rotation, is rejected for this request, so every sessionOwner() /
// sessionUid() after it sees nobody (the kill switch; a rotated link leaves no session behind).
export async function gateSession(req) {
  const uid = sessionUid(req);
  if (!isUid(uid) || uid === SITE_OWNER_UID) return;
  const u = await accountRow(uid);
  if (!u || u.disabled !== false || signedInBefore(req, u.sessions_valid_after)) rejectSession(req);
}

// A user's quota row for enforceQuota(): { disabled, quota_docs_per_day, quota_bytes } | null (error).
// A missing user reads as disabled.
async function quotaRow(uid) {
  const r = await request(USERS, `id=eq.${encodeURIComponent(uid)}&select=disabled,quota_docs_per_day,quota_bytes`).catch(() => null);
  if (!r || !r.ok) return null;
  const [q] = await rowsOf(r);
  return q || { disabled: true };
}

// Seats for users besides #1: MDSHARE_MAX_USERS (read per request; 0 closes sign-up), default 50.
export const DEFAULT_MAX_USERS = 50;
export function maxUsers() {
  const n = Number.parseInt(process.env.MDSHARE_MAX_USERS ?? '', 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : DEFAULT_MAX_USERS;
}

// Sign-up: a new user with this entry hash, only while fewer than `max` users besides #1 exist
// (disabled ones count). mdshare_signup_user (016) takes an advisory lock, counts and inserts in one
// transaction, so concurrent sign-ups can't overshoot the cap (ADV-MU-B 2). Label, quotas and
// disabled come only from here and the column defaults. Returns the new user's principal (it may
// mint the user's first token), or null when the beta is full.
export async function createUser({ label, entryHash, max }) {
  assertEntryHash(entryHash);
  if (!Number.isSafeInteger(max) || max < 0) throw new Error('createUser: max must be the seat cap (maxUsers())');
  const r = await request(SIGNUP_RPC, '', jsonInit('POST', { p_label: typeof label === 'string' ? label : null, p_entry_hash: entryHash, p_max: max }));
  if (!r.ok) throw new Error(`creating a user failed: ${r.status}`);
  const id = await r.json().catch(() => undefined);
  if (id === null) return null;
  if (!isUid(id) || id === SITE_OWNER_UID) throw new Error('createUser: no new user id');
  return principal(id, 'signup');
}

// The daily-count reservation for user `uid` (never user #1, G2): the user's count for today (UTC)
// after this create, or null when `max` was already reached. A database error refuses (503).
export async function reserveDoc(uid, max) {
  if (!isUid(uid) || uid === SITE_OWNER_UID) throw new Error('reserveDoc: only for users other than #1');
  const r = await request(QUOTA_RPC, '', jsonInit('POST', { p_owner: uid, p_max: max })).catch(() => null);
  if (!r || !r.ok) throw new Refused(503, 'Temporarily unavailable');
  const n = await r.json().catch(() => undefined);
  if (n === null) return null;
  if (!Number.isSafeInteger(n)) throw new Refused(503, 'Temporarily unavailable');
  return n;
}

// The atomic skin-generate reservation (migration 017's mdshare_reserve_skin_generate, review
// fixes 2026-12-01, MEDIUM-1): api/_lib/skins.js's reserveGeneration() used to SELECT a count
// and, in the caller, INSERT later — a real, proven race (10 concurrent callers at 199/200 all
// succeeded; the cap was blown to 209). Unlike reserveDoc(), this is for EVERY owner including #1
// (the owner's restyle cap is 200/day, not unlimited — a cost ceiling on real OpenAI spend, not a
// document-quota exemption). `id` is the bookkeeping row's id, generated by the caller
// (api/_lib/skins.js, same nanoid shape as every other id); the row is inserted inside the
// function only when the reservation is granted, so a denied attempt leaves no row behind. A
// database error refuses (503), never silently allows.
export async function reserveSkinGenerate(uid, max, id) {
  if (!isUid(uid)) throw new Error('reserveSkinGenerate: uid required');
  if (!isValidId(id)) throw new Error('reserveSkinGenerate: id must be a valid row id');
  const r = await request(SKIN_QUOTA_RPC, '', jsonInit('POST', { p_owner: uid, p_max: max, p_id: id })).catch(() => null);
  if (!r || !r.ok) throw new Refused(503, 'Temporarily unavailable');
  const allowed = await r.json().catch(() => undefined);
  if (typeof allowed !== 'boolean') throw new Refused(503, 'Temporarily unavailable');
  return allowed;
}

// The atomic structure-generate reservation (migration 021): same shape and same race-prevention
// reasoning as reserveSkinGenerate() just above (017's review fixes, MEDIUM-1) — a plain
// SELECT-count-then-INSERT in the caller would let N concurrent callers at max-1 all succeed.
// `id` is the bookkeeping row's id, generated by the caller (api/_lib/structure.js, same nanoid
// shape as every other id); inserted only when the reservation is granted.
export async function reserveStructureGenerate(uid, max, id) {
  if (!isUid(uid)) throw new Error('reserveStructureGenerate: uid required');
  if (!isValidId(id)) throw new Error('reserveStructureGenerate: id must be a valid row id');
  const r = await request(STRUCTURE_QUOTA_RPC, '', jsonInit('POST', { p_owner: uid, p_max: max, p_id: id })).catch(() => null);
  if (!r || !r.ok) throw new Refused(503, 'Temporarily unavailable');
  const allowed = await r.json().catch(() => undefined);
  if (typeof allowed !== 'boolean') throw new Refused(503, 'Temporarily unavailable');
  return allowed;
}

// The atomic daily-cap reservation for inline answer cards (migration 030, 2026-12-07): same
// shape and reasoning as reserveStructureGenerate()/reserveSkinGenerate() just above -- a plain
// SELECT-count-then-INSERT in the caller would let N concurrent callers at max-1 all succeed.
// `id` is the bookkeeping row's id, generated by the caller (api/_lib/inline-cards.js, same
// nanoid shape as every other id); inserted only when the reservation is granted.
// F10 (adversarial review, 2026-12-07): BOTH the daily and monthly caps are now checked inside
// this ONE call, under the SAME advisory lock (migrations/030_inline_cards.sql) -- the earlier
// version only made the daily cap atomic; the monthly soft cap was a separate, non-atomic
// SELECT in api/_lib/inline-cards.js's reserveGeneration(), which a burst of concurrent callers
// could overshoot the same way the daily cap could before 017. Returns an integer, not a
// boolean: 0 = reserved, 1 = daily cap reached, 2 = monthly cap reached -- the caller needs to
// tell the two apart for its error message, and a bare boolean can't.
export async function reserveInlineCardGenerate(uid, maxDay, maxMonth, id) {
  if (!isUid(uid)) throw new Error('reserveInlineCardGenerate: uid required');
  if (!isValidId(id)) throw new Error('reserveInlineCardGenerate: id must be a valid row id');
  const r = await request(INLINE_CARD_QUOTA_RPC, '', jsonInit('POST', { p_owner: uid, p_max_day: maxDay, p_max_month: maxMonth, p_id: id })).catch(() => null);
  if (!r || !r.ok) throw new Refused(503, 'Temporarily unavailable');
  const code = await r.json().catch(() => undefined);
  if (code !== 0 && code !== 1 && code !== 2) throw new Refused(503, 'Temporarily unavailable');
  return code; // 0 = ok, 1 = daily cap, 2 = monthly cap
}

// The atomic style-metadata merge (migration 024, L2 2026-12-02): api/_lib/style.js's patchStyle()
// used to read style_meta, merge in JS, then PATCH the whole object back -- two concurrent calls
// setting different axes raced and the slower one's axis vanished every time (proven: 20/20
// trials lost one axis, contract/c2a/ADVERSARIAL-REVIEW-C2A.md L2). mdshare_patch_style_meta does
// the merge inside one UPDATE (`style_meta = (style_meta || p_set) - p_clears`), so two concurrent
// callers each keep their own axis regardless of ordering. Returns the row's style_meta AFTER the
// merge (never validated -- the caller still runs it through sanitizeStyleMeta(), same as any
// other read of this column), or null when `id` doesn't belong to `uid`. A database error throws
// Refused(503) like every other RPC wrapper here.
export async function patchStyleMetaAtomic(uid, id, set, clears) {
  if (!isUid(uid)) throw new Error('patchStyleMetaAtomic: uid required');
  if (!isValidId(id)) throw new Error('patchStyleMetaAtomic: id must be a valid row id');
  const r = await request(STYLE_PATCH_RPC, '', jsonInit('POST', { p_owner: uid, p_id: id, p_set: set && typeof set === 'object' ? set : {}, p_clears: Array.isArray(clears) ? clears : [] })).catch(() => null);
  if (!r || !r.ok) throw new Refused(503, 'Temporarily unavailable');
  const styleMeta = await r.json().catch(() => undefined);
  if (styleMeta === undefined) throw new Refused(503, 'Temporarily unavailable');
  return styleMeta;
}

// The atomic 50-skins-per-user cap (migration 024, L6 2026-12-02): api/_lib/skins.js's saveSkin()
// used to SELECT a count then, in the caller, INSERT the new row -- the same check-then-act shape
// reserveSkinGenerate() was moved off of on 2026-12-01 (MEDIUM-1) for exactly this reason; C2a lets
// a style:write TOKEN drive skinsave at machine speed, and the review proved the race for real (45
// existing + 20 concurrent callers -> 51 stored, 1 over the cap). mdshare_reserve_skin_save counts
// and inserts the full row in one statement, under a per-owner advisory lock, only while under
// p_max; the id is generated by the caller (api/_lib/skins.js, same nanoid shape as every other
// id) so a denied attempt leaves no row behind.
export async function reserveSkinSave(uid, max, id, { name, prompt, base, tokens }) {
  if (!isUid(uid)) throw new Error('reserveSkinSave: uid required');
  if (!isValidId(id)) throw new Error('reserveSkinSave: id must be a valid row id');
  const r = await request(SKIN_SAVE_RPC, '', jsonInit('POST', { p_owner: uid, p_max: max, p_id: id, p_name: name, p_prompt: prompt, p_base: base, p_tokens: tokens })).catch(() => null);
  if (!r || !r.ok) throw new Refused(503, 'Temporarily unavailable');
  const allowed = await r.json().catch(() => undefined);
  if (typeof allowed !== 'boolean') throw new Refused(503, 'Temporarily unavailable');
  return allowed;
}

// The atomic "verify + finalize" reservation for media uploads (migration 032, media-2026-12-09):
// same shape and reasoning as reserveInlineCardGenerate/reserveSkinGenerate above -- a plain
// SELECT-sum-then-UPDATE in the caller is the same proven race those fixed. Re-checks the 2GB
// per-owner total (summing every OTHER 'ready' row's bytes) and flips the row from 'pending' to
// 'ready' in one statement, under a per-owner advisory lock, only while under `maxTotal`. Returns
// the updated row, or null when the row doesn't belong to `uid`, isn't currently 'pending', or the
// reservation was refused (over quota) -- the caller (api/_lib/media.js) can't tell those apart
// from this return value alone, which is fine: all three answer the upload the same way ("not
// finalized"), and media.js already knows which case it's in from its own prior reads.
export async function finalizeMedia(uid, id, fields, maxTotal) {
  if (!isUid(uid)) throw new Error('finalizeMedia: uid required');
  if (!isValidId(id)) throw new Error('finalizeMedia: id must be a valid row id');
  const r = await request(MEDIA_FINALIZE_RPC, '', jsonInit('POST', {
    p_owner: uid, p_id: id, p_max_total: maxTotal,
    p_storage_path: fields.storagePath, p_mime: fields.mime, p_bytes: fields.bytes,
    p_width: fields.width, p_height: fields.height, p_duration_ms: fields.durationMs, p_sha256: fields.sha256,
  })).catch(() => null);
  if (!r || !r.ok) throw new Refused(503, 'Temporarily unavailable');
  const rows = await rowsOf(r).catch(() => null);
  if (!Array.isArray(rows)) throw new Refused(503, 'Temporarily unavailable');
  return rows[0] || null;
}

// The atomic image-job reservation (migration 034, server-image-2026-12-11): ONE call decides whether
// this request (a) reuses an identical pending/ready job (cache hit: nothing counted), (b) is refused
// because the owner's UTC-month or UTC-day cap is used up, or (c) creates the job row. A plain
// count-then-insert in the caller is the race 017/021/024/030 each fixed; N concurrent callers at
// cap-1 must not all succeed. `maxMonth: null` (unlimited) is only for user #1 (G2); the SQL function
// refuses it for anyone else too. `fields` become the job row: owner_id is the uid, never a field.
// Returns { result: 'hit'|'created'|'month_cap'|'day_cap', job_id?, status?, used_month, used_day }.
export async function startImageJob(uid, id, fields, maxMonth, maxDay) {
  if (!isUid(uid)) throw new Error('startImageJob: uid required');
  if (!isValidId(id)) throw new Error('startImageJob: id must be a valid row id');
  if (maxMonth === null && uid !== SITE_OWNER_UID) throw new Error('startImageJob: only user #1 has an unlimited monthly quota');
  if (maxMonth !== null && !(Number.isSafeInteger(maxMonth) && maxMonth > 0)) throw new Error('startImageJob: maxMonth must be a positive integer or null (user #1)');
  if (!(Number.isSafeInteger(maxDay) && maxDay > 0)) throw new Error('startImageJob: maxDay must be a positive integer');
  const r = await request(IMAGE_START_RPC, '', jsonInit('POST', {
    p_owner: uid, p_id: id, p_cache_key: fields.cacheKey, p_style: fields.style, p_aspect: fields.aspect, p_prompt: fields.prompt,
    p_alt: fields.alt ?? null, p_doc_id: fields.docId ?? null, p_model: fields.model, p_max_month: maxMonth, p_max_day: maxDay,
  })).catch(() => null);
  if (!r || !r.ok) throw new Refused(503, 'Temporarily unavailable');
  const out = await r.json().catch(() => undefined);
  if (!out || typeof out !== 'object' || !['hit', 'created', 'month_cap', 'day_cap'].includes(out.result)) throw new Refused(503, 'Temporarily unavailable');
  return out;
}

// Entry link sign-in: the id of the user whose entry_hash is `hash` (compared in constant time), or
// null for no match, a disabled user or user #1 (the owner signs in with the password). UNSCOPED by
// nature, like the token lookup: the hash is the credential.
export async function findUserByEntry(hash) {
  if (typeof hash !== 'string' || !ENTRY_HASH.test(hash)) return null;
  const r = await request(USERS, `entry_hash=eq.${encodeURIComponent(hash)}&select=id,entry_hash,disabled`).catch(() => null);
  if (!r || !r.ok) return null;
  const rows = await rowsOf(r);
  const u = rows.length === 1 ? rows[0] : null;
  if (!u || !safeHexEqual(String(u.entry_hash), hash) || u.disabled !== false || !isUid(u.id) || u.id === SITE_OWNER_UID) return null;
  return u.id;
}

// A new entry link for `me`: the old hash is overwritten, so the old link stops working at once, and
// every session issued before now is signed out (gateSession). true when it changed. User #1 has none.
export async function rotateEntry(me, hash) {
  assertEntryHash(hash);
  const uid = uidOf(me);
  if (uid === SITE_OWNER_UID) throw new Refused(403, 'The owner signs in with the password; user #1 has no entry link.');
  const now = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString(); // whole seconds, like the cookie
  const r = await request(USERS, `id=eq.${encodeURIComponent(uid)}&disabled=is.false&select=id`, jsonInit('PATCH', { entry_hash: hash, sessions_valid_after: now }));
  if (!r.ok) throw new Error(`rotating the entry link failed: ${r.status}`);
  return (await rowsOf(r)).length === 1;
}

// The owner's admin rights: user #1's own browser session (not a token).
export function isAdmin(me) {
  return readable(me) && me.via === 'cookie' && me.uid === SITE_OWNER_UID;
}

// The kill switch. Only the owner's session; never user #1 (G2). { user_id, disabled } | null (no such user).
export async function setUserDisabled(me, uid, disabled) {
  if (!isAdmin(me)) throw new Refused(403, 'Owner only');
  if (uid === SITE_OWNER_UID) throw new Refused(400, 'User #1 (the owner) can never be disabled');
  if (!isUid(uid)) throw new Refused(400, 'user_id must be a positive integer');
  const r = await request(USERS, `id=eq.${encodeURIComponent(uid)}&select=id,disabled`, jsonInit('PATCH', { disabled: disabled === true }));
  if (!r.ok) throw new Error(`disabling a user failed: ${r.status}`);
  const [row] = await rowsOf(r);
  return row ? { user_id: row.id, disabled: row.disabled === true } : null;
}

// Per-user counts for the owner (user #1's session, or a user-#1 token api/doc.js allowed): label,
// created_at, disabled, documents this week / last week / total, documents the user opened, last
// active. No content, no titles. { rows } | { dbError: true }.
export async function userStats(me) {
  if (!readable(me) || me.uid !== SITE_OWNER_UID) throw new Refused(403, 'Owner only');
  const r = await request(STATS_RPC, '', jsonInit('POST', {})).catch(() => null);
  if (!r || !r.ok) return { dbError: true };
  return { rows: await rowsOf(r) };
}

// The atomic spend reservation (migration 035's mdshare_reserve_spend): the ONE gate every paid
// provider call passes before it leaves the server (api/_lib/spend.js, enforced by the invariant
// "paid-calls-through-ledger"). One call, under one global advisory lock, does the per-user daily
// count (never for user #1), the global daily budget and the ledger write. Returns
// { code: 0 reserved | 1 user cap | 2 global budget used up, firstTrip, totalMicro, capMicro, max }.
// A database error or a malformed answer refuses (503): a paid call never goes out unrecorded.
export async function reserveSpend(uid, feature, estMicro, userMax, capMicro) {
  if (!isUid(uid)) throw new Error('reserveSpend: uid required');
  if (typeof feature !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(feature)) throw new Error('reserveSpend: feature must be a lowercase identifier');
  if (![estMicro, userMax, capMicro].every(Number.isSafeInteger) || estMicro < 0 || userMax < 1 || capMicro < 1) throw new Error('reserveSpend: estMicro, userMax and capMicro must be whole numbers (micro-dollars, calls)');
  const r = await request(SPEND_RESERVE_RPC, '', jsonInit('POST', { p_owner: uid, p_feature: feature, p_est_micro: estMicro, p_user_max: userMax, p_cap_micro: capMicro })).catch(() => null);
  if (!r || !r.ok) throw new Refused(503, 'Temporarily unavailable');
  const out = await r.json().catch(() => undefined);
  if (!out || typeof out !== 'object' || ![0, 1, 2].includes(out.code)) throw new Refused(503, 'Temporarily unavailable');
  return { code: out.code, firstTrip: out.first_trip === true, totalMicro: Number(out.total_micro) || 0, capMicro: Number(out.cap_micro) || capMicro, max: Number(out.max) || userMax };
}

// Today's spend for the owner (user #1's session or a user-#1 token api/doc.js allowed): totals per
// feature, the ten biggest users, the trip row and the last week's totals, in micro-dollars.
// { report } | { dbError: true }. No content, no titles.
export async function spendReport(me) {
  if (!readable(me) || me.uid !== SITE_OWNER_UID) throw new Refused(403, 'Owner only');
  const r = await request(SPEND_REPORT_RPC, '', jsonInit('POST', { p_day: null })).catch(() => null);
  if (!r || !r.ok) return { dbError: true };
  const report = await r.json().catch(() => null);
  return report && typeof report === 'object' && !Array.isArray(report) ? { report } : { dbError: true };
}

// The spend-cap alert in the owner's Inbox: one private document filed under user #1, written by
// the server (never from a request) the one time a day the global budget trips. `row` carries only
// the document's own columns; the owner is fixed here. Best-effort for the caller (spend.js).
export async function writeOwnerAlertDoc(row) {
  return insertOwned('mdshare_pastes', principal(SITE_OWNER_UID, 'system'), row);
}

// ---- OAuth client registry (migration 033; OAUTH_CLIENTS) ----
const CLIENT_ID = /^mdcl_[A-Za-z0-9_-]{16,32}$/;
export const isValidClientId = (id) => typeof id === 'string' && CLIENT_ID.test(id);

// Who an account is, for a screen that asks "is this you?" (the OAuth consent page): { label, created_at } | null.
export async function userProfile(uid) {
  if (!isUid(uid)) return null;
  const r = await request(USERS, `id=eq.${encodeURIComponent(uid)}&select=label,created_at`).catch(() => null);
  if (!r || !r.ok) return null;
  const row = (await rowsOf(r))[0];
  return row ? { label: typeof row.label === 'string' ? row.label : '', created_at: row.created_at } : null;
}

// One unauthenticated registration (RFC 7591). The caller (api/_lib/oauth.js) has validated and capped
// every field; this only inserts the explicit field list.
export async function registerOAuthClient({ clientId, name, redirectUris }) {
  if (!isValidClientId(clientId)) throw new Error('registerOAuthClient: bad client id');
  const r = await request(OAUTH_CLIENTS, '', jsonInit('POST', { client_id: clientId, client_name: name, redirect_uris: redirectUris }));
  if (!r.ok) throw new Error(`registering an OAuth client failed: ${r.status}`);
}

// { client_id, client_name, redirect_uris } | null (unknown id, or a database error: fail closed).
export async function findOAuthClient(clientId) {
  if (!isValidClientId(clientId)) return null;
  const r = await request(OAUTH_CLIENTS, `client_id=eq.${encodeURIComponent(clientId)}&select=client_id,client_name,redirect_uris`).catch(() => null);
  if (!r || !r.ok) return null;
  const rows = await rowsOf(r);
  return rows.length === 1 && Array.isArray(rows[0].redirect_uris) ? rows[0] : null;
}

// A user approved this client: it no longer counts as unused (never purged).
export async function approveOAuthClient(clientId) {
  if (!isValidClientId(clientId)) return;
  await request(OAUTH_CLIENTS, `client_id=eq.${encodeURIComponent(clientId)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify({ last_used_at: new Date().toISOString() }) }).catch(() => {});
}

// Registrations nobody ever approved and older than `unusedBefore`, and registrations no grant has used since
// `usedBefore` (every grant lapses after 30 days without a refresh): unauthenticated registration must not
// be able to fill the table. Best effort; returns how many went.
export async function purgeStaleOAuthClients(unusedBefore, usedBefore) {
  for (const t of [unusedBefore, usedBefore]) if (typeof t !== 'string' || Number.isNaN(Date.parse(t))) throw new Error('purgeStaleOAuthClients: ISO times are required');
  let n = 0;
  for (const q of [`last_used_at=is.null&created_at=lt.${encodeURIComponent(unusedBefore)}`, `last_used_at=lt.${encodeURIComponent(usedBefore)}`]) {
    const r = await request(OAUTH_CLIENTS, `${q}&select=client_id`, { method: 'DELETE', headers: { Prefer: 'return=representation' } }).catch(() => null);
    if (r && r.ok) n += (await rowsOf(r)).length;
  }
  return n;
}

// Up to `limit` registered ids (the registration cap check); ids only, no other column.
export async function listOAuthClientIds(limit) {
  const n = Math.min(Math.max(1, Math.floor(limit) || 1), 5000);
  const r = await request(OAUTH_CLIENTS, `select=client_id&limit=${n}`).catch(() => null);
  return r && r.ok ? (await rowsOf(r)).map((x) => x.client_id) : null;
}
