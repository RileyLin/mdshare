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
//   - the write itself: api/_lib/tenant.js's patchOwned() — the same scoped helper every other
//     table write in this codebase uses. No PostgREST URL of its own.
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
import { ownerOf, patchOwned } from './tenant.js';

const TABLE = 'mdshare_pastes';

// A document's style_meta, re-validated on the way OUT of storage too — not just on the way in —
// same "sanitize on read too" posture api/_lib/skins.js's sanitizeStoredCss() already has for
// mdshare_skins, for the same reason: a future validator bug, a direct DB write, or a column that
// predates a stricter rule must never become unsanitized output. A row that has never been
// styled reads back as `{}` (NULL -> {}), never `null` — no client needs its own null-handling.
export function sanitizeStyleMeta(raw) {
  const { value } = validateStyleMeta(raw && typeof raw === 'object' ? raw : {});
  return value || {};
}

// Splits a caller's raw patch into { toValidate, clears }: a key whose value is literally `null`
// is a request to CLEAR that axis (drop it back to the skin/frontmatter default); every other key
// is passed to validateStyleMeta() unchanged, exactly like any other request body. This is the
// ONLY place "null means clear" is decided — validateStyleMeta() itself has no concept of it (it
// would reject `null` for any axis as "not one of the allowed values", correctly, since a bare
// value-validator should not also carry merge semantics).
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

// GET: this document's current style, already sanitized, plus the id (so a 404 and a 200 can't
// be told apart from the shape alone — same posture every other per-document action in
// api/doc.js has). { ok: true, id, style } | { ok: false, status, error }.
export async function getStyle(id, req, res, agentAuth) {
  const e = await canEditMeta(id, req, res, agentAuth);
  if (!e.ok) return { ok: false, status: e.status, error: e.error };
  return { ok: true, id: e.row.id, style: sanitizeStyleMeta(e.row.style_meta) };
}

// POST: merge `rawPatch` over the row's current style_meta (not clobber it) and persist the
// result. Only the keys present in `rawPatch` change; everything else already stored is kept
// verbatim. A key with value `null` clears that axis (removed from the stored object entirely,
// so it falls back to the skin's/frontmatter's own default on the next read, same precedence
// chain contract/PLAN.md §2 describes — C2b's job, not this file's).
// { ok: true, id, style } | { ok: false, status, error }.
export async function patchStyle(id, req, res, agentAuth, rawPatch) {
  const e = await canEditMeta(id, req, res, agentAuth);
  if (!e.ok) return { ok: false, status: e.status, error: e.error };
  const { toValidate, clears } = splitStylePatch(rawPatch);
  const { value, error } = validateStyleMeta(toValidate);
  if (error) return { ok: false, status: 400, error };
  const merged = { ...sanitizeStyleMeta(e.row.style_meta), ...value };
  for (const k of clears) delete merged[k];
  const me = ownerOf(req, res, agentAuth || null);
  const r = await patchOwned(TABLE, me, `id=eq.${encodeURIComponent(id)}`, { style_meta: merged });
  if (!r.ok) return { ok: false, status: 503, error: 'Temporarily unavailable' };
  return { ok: true, id: e.row.id, style: merged };
}
