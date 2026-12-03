// api/_lib/style.js — per-document style metadata (migration 023's `mdshare_pastes.style_meta`
// column, contract/PLAN.md §2). A pure, additive metadata patch: it never creates a new version,
// never bumps version_no, never touches stored Markdown, and costs no document-quota slot or
// Inbox noise — the exact properties Riley asked an agent's restyle to have.
//
// Riley's hard rule (2026-12-02 19:44): the SAME engine as the Aa/Restyle panel, no second
// anything. This file is deliberately thin and owns none of the three things that must stay
// singular:
//   - validation: every value this file ever accepts goes through api/_lib/contract.js's
//     validateStyleMeta() — the ONE place that knows the axis names and their allowed values.
//     This file never redeclares an enum, a regex, or a "which keys are known" list of its own
//     for VALUE validation.
//   - ownership: api/_lib/collections.js's canEditMeta() — the SAME function collection()/
//     translation() already use in api/doc.js (owner's cookie, or the token that created the
//     row; missing and not-yours are the same 404). This file calls it, never reimplements it.
//   - the write itself: api/_lib/tenant.js's patchStyleMetaAtomic() — the one, single-writer,
//     owner-scoped RPC wrapper every style_meta mutation in this codebase goes through (migration
//     024, adversarial review L2, 2026-12-02 — see the merge-not-sequential comment on
//     patchStyle() below for why a plain readOwned()+patchOwned() round trip is no longer enough).
//
// What THIS file does own (and nothing else may): the one "writer" of style_meta in the mutate
// (PATCH) sense (invariant "skins-single-writer", extended in scripts/check-invariants.mjs to
// cover this column too) and the merge-vs-clobber MERGE SEMANTICS — "a key you send `null` for is
// cleared; a key you don't mention is left exactly as it was" is a patch-shape decision about how
// a PARTIAL update combines with a stored value, not a second opinion on whether any individual
// value is legal (that question is answered by validateStyleMeta() alone, every time, for every
// non-null key).
import { validateStyleMeta } from './contract.js';
import { canEditMeta } from './collections.js';
import { getSkin, BASES } from './skins.js';
import { ownerOf, uidOf, patchStyleMetaAtomic, rowOwner } from './tenant.js';

// A document's style_meta, re-validated on the way OUT of storage too — not just on the way in —
// same "sanitize on read too" posture api/_lib/skins.js's sanitizeStoredCss() already has for
// mdshare_skins, for the same reason: a future validator bug, a direct DB write, or a column that
// predates a stricter rule must never become unsanitized output. A row that has never been
// styled reads back as `{}` (NULL, undefined (H1: the column may not exist in production yet —
// api/_lib/tenant.js's byId() already degrades that to "key absent") or {} -> {}), never `null` —
// no client needs its own null-handling.
//
// Adversarial review L3 (2026-12-02): this used to call validateStyleMeta() ONCE on the whole
// stored object and discard everything (-> {}) the instant ANY key failed — so one stale or
// no-longer-valid axis (a future contract change retiring a value, or a tightened `sk_` id rule)
// silently erased every OTHER, still-valid axis on the next read, and the next partial POST then
// merged over that emptied `{}` and permanently deleted them. Each stored key is now re-validated
// on its own (`validateStyleMeta({ [k]: v })`), so a bad key is dropped alone and every valid key
// survives — the same per-key independence a real schema migration already gives every other
// column. This is still the ONLY validator: each single-key call still goes through contract.js's
// validateStyleMeta(), never a second rule.
export function sanitizeStyleMeta(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const k of Object.keys(r)) {
    const { value, error } = validateStyleMeta({ [k]: r[k] });
    if (!error && value && Object.prototype.hasOwnProperty.call(value, k)) out[k] = value[k];
  }
  return out;
}

// Splits a caller's raw patch into { toValidate, clears }: a key whose value is literally `null`
// is a request to CLEAR that axis (drop it back to the skin/frontmatter default); every other key
// is passed to validateStyleMeta() unchanged, exactly like any other request body. This is the
// ONLY place "null means clear" is decided — validateStyleMeta() itself has no concept of it (it
// would reject `null` for any axis as "not one of the allowed values", correctly, since a bare
// value-validator should not also carry merge semantics). A POST's own patch keeps the
// all-or-nothing validation shape (any invalid key in THIS request is a 400 naming the allowed
// values, same as any other input validation) — only the READ side (sanitizeStyleMeta above) is
// per-key; a caller submitting a bad value right now should see it rejected, not silently dropped.
function splitStylePatch(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const toValidate = {};
  const clears = [];
  for (const [k, v] of Object.entries(r)) {
    if (v === null) clears.push(k);
    else toValidate[k] = v;
  }
  return { toValidate, clears };
}

// Adversarial review L7 (2026-12-02): validateStyleMeta() only checks the SHAPE of `skin`
// (`/^sk_[A-Za-z0-9_-]{1,32}$/` or a built-in base) — it accepted any id that merely looked right,
// including another user's saved skin or one that never existed, because nothing re-checked it
// against a real row. A built-in base (already enum-checked above) never needs this; a saved
// skin id must belong to the SAME owner as the document being styled — reusing
// api/_lib/skins.js's own getSkin() (the one allowed reader of mdshare_skins) rather than a
// second ownership query, so this is still "no second engine": the skins single-writer/ownership
// rules already live there. Returns { ok: true } or { ok: false, error } whose message never says
// whether the id exists for someone else — same shape as a missing id, so this can't be used to
// probe another user's skin ids.
async function checkSkinOwnership(me, skin, builtInBases) {
  if (builtInBases.includes(skin)) return { ok: true };
  const found = await getSkin(me, skin);
  return found ? { ok: true } : { ok: false, error: 'skin must be a built-in base or a saved skin id of this document\'s owner' };
}

// Adversarial review L2 (2026-12-02): skindelete() never touched style_meta.skin on the documents
// that referenced it, so getStyle()/patchStyle() kept reporting a deleted (or otherwise no-longer-
// resolvable) skin id FOREVER, while every reader's own page already dropped it silently on the
// very next view (resolveDocStyleForRender() below -- the same drop-on-miss rule). Of the two
// fixes the review named (teach skindelete() a second, bulk, cross-document write; or make the
// owner/agent-facing read agree with what a reader already sees), this is the simpler one: no new
// RPC, no new migration, and it self-heals the FIRST time anyone reads or patches the style again
// after the skin is gone -- there is no code path left that still believes a dead id is live.
// Reuses the exact same check patchStyle()'s own write-time checkSkinOwnership() already makes (a
// built-in base is always fine; a saved id must still exist and still belong to THIS row's
// owner), so this is still "no second engine" for deciding whether a skin id is alive.
async function dropDeadSkinRef(style, owner) {
  if (!style.skin || BASES.includes(style.skin)) return style;
  const found = owner ? await getSkin(owner, style.skin).catch(() => null) : null;
  if (found) return style;
  const rest = { ...style };
  delete rest.skin;
  return rest;
}

// GET: this document's current style, already sanitized, plus the id (so a 404 and a 200 can't
// be told apart from the shape alone — same posture every other per-document action in
// api/doc.js has). { ok: true, id, style } | { ok: false, status, error }.
export async function getStyle(id, req, res, agentAuth) {
  const e = await canEditMeta(id, req, res, agentAuth);
  if (!e.ok) return { ok: false, status: e.status, error: e.error };
  const style = await dropDeadSkinRef(sanitizeStyleMeta(e.row.style_meta), rowOwner(e.row));
  return { ok: true, id: e.row.id, style };
}

// POST: merge `rawPatch` over the row's current style_meta (not clobber it) and persist the
// result. Only the keys present in `rawPatch` change; everything else already stored is kept
// verbatim. A key with value `null` clears that axis (removed from the stored object entirely,
// so it falls back to the skin's/frontmatter's own default on the next read, same precedence
// chain contract/PLAN.md §2 describes — C2b's job, not this file's).
//
// Adversarial review L2 (2026-12-02): this used to read the row, merge the patch in JS, then
// PATCH the whole merged object back — "merge, don't clobber" only held for SEQUENTIAL calls.
// Two concurrent POSTs setting different axes raced each other and the slower write's axis
// vanished every time (proven: 20/20 trials lost one axis). The merge now happens in ONE
// statement inside the database (migration 024's mdshare_patch_style_meta, an atomic
// `style_meta = (style_meta || set) - clears`), so two concurrent callers each keep their own
// axis regardless of ordering — the same fix shape reserveGeneration()'s atomic RPC already
// uses for a different race (skins.js, 2026-12-01). The row is still read first, but ONLY for the
// ownership check and this request's OWN "what does null clear" accounting — never to compute the
// merged value that gets persisted (BASE here is for the local 400 error message only, not the
// write).
// { ok: true, id, style } | { ok: false, status, error }.
export async function patchStyle(id, req, res, agentAuth, rawPatch, { builtInBases } = {}) {
  const e = await canEditMeta(id, req, res, agentAuth);
  if (!e.ok) return { ok: false, status: e.status, error: e.error };
  const { toValidate, clears } = splitStylePatch(rawPatch);
  const { value, error } = validateStyleMeta(toValidate);
  if (error) return { ok: false, status: 400, error };
  const me = ownerOf(req, res, agentAuth || null);
  if (value.skin !== undefined && Array.isArray(builtInBases)) {
    const skinCheck = await checkSkinOwnership(me, value.skin, builtInBases);
    if (!skinCheck.ok) return { ok: false, status: 400, error: skinCheck.error };
  }
  const merged = await patchStyleMetaAtomic(uidOf(me), id, value, clears);
  // L2 (2026-12-02): same drop-on-miss agreement getStyle() makes above — a POST that only
  // touches a DIFFERENT axis must not keep echoing a skin id that has since stopped resolving.
  const sanitized = await dropDeadSkinRef(sanitizeStyleMeta(merged), rowOwner(e.row));
  return { ok: true, id: e.row.id, style: sanitized };
}

// C2b -- render-time wiring: a content row's style_meta, resolved into exactly what a page
// bootstrap may embed for the client's renderer to apply, for ANY visible viewer (owner or a
// public reader, including signed out -- this never reads a cookie/token, only the ROW). Two
// pieces, same precedence contract/PLAN.md Section 2 describes:
//   - `style`: sanitizeStyleMeta(row.style_meta) -- re-validated on the way OUT exactly like
//     getStyle() above (the same "sanitize on read too" posture, the same single validator).
//   - `skin`: null UNLESS style.skin names a SAVED skin (not a built-in base, which the client
//     already knows how to apply by name alone) -- then the one resolved skin object a signed-out
//     reader has no other way to reach: skins.js's own getSkin() (the one allowed reader of
//     mdshare_skins), scoped to the DOCUMENT's owner (rowOwner(row), never the viewer -- the same
//     "whose skin, not who's asking" scoping structure.js's getStructure() already uses for
//     reading modes) -- never a list, never any OTHER skin, and never the viewer's own saved
//     skins. A skin id that no longer resolves (deleted after being set, a transient DB error)
//     drops just that one key -- `style` keeps every other still-valid axis, the same per-key
//     independence sanitizeStyleMeta()'s own loop already has for a value the contract later
//     stops allowing.
//
// Adversarial review M1 (2026-12-02): this used to drop `saved.dark` on the way out, so
// public/assets/app.js's resolveSkin('auto') branch had no way to know whether the owner's saved
// skin was designed for light or dark paper -- the inline colour tokens it applies always win
// over mdshare.css's own [data-theme="dark"] rules (an inline style beats a stylesheet selector),
// so a reader in Dark theme got the owner's LIGHT tokens verbatim, overriding the one precedence
// rule contract/PLAN.md Section 2 does NOT allow a document to override (reader's own Aa choice
// beats style_meta). Carrying `dark` lets the client apply the saved colour tokens only when they
// match the reader's live theme, falling back to the base's own theme-aware CSS otherwise --
// exactly what a frontmatter `skin: editorial` base already does for the same reader. Still only
// 5 keys from `saved`, never the whole object (name/prompt/raw stay server-side).
export async function resolveDocStyleForRender(row) {
  const style = sanitizeStyleMeta(row && row.style_meta);
  if (!style.skin || BASES.includes(style.skin)) return { style, skin: null };
  const owner = rowOwner(row);
  const saved = owner ? await getSkin(owner, style.skin).catch(() => null) : null;
  if (!saved) {
    const rest = { ...style };
    delete rest.skin;
    return { style: rest, skin: null };
  }
  return { style, skin: { id: saved.id, base: saved.base, backdrop: saved.backdrop, css: saved.css, dark: saved.dark === true } };
}
