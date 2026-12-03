-- 023: per-document style metadata (customization contract, contract/PLAN.md §2 "Applying style
-- to an existing document without rewriting stored Markdown"). An agent (Claude Code, Codex,
-- OpenClaw via MCP) restyling a document should not cost a document-quota slot, bump version_no,
-- or show up as a fake "revision" in /inbox — all of which the existing parent/revise path would
-- do. This column is the alternative Riley picked: a per-row metadata patch, same id, same links,
-- no new version, applied in place.
--
-- Additive only: one nullable jsonb column on mdshare_pastes (migration 004 already enabled RLS
-- on this table; no new table here, so nothing new to enable or revoke).
--
--   style_meta jsonb  -- NULL for every row that existed before this migration runs (no backfill,
--                        same "NULL means nothing set yet" convention migration 006's `scopes`
--                        column uses for a legacy token). Read back as {} by
--                        api/_lib/style.js's sanitizeStyleMeta() (which is just
--                        api/_lib/contract.js's validateStyleMeta() applied to a stored row, the
--                        same "sanitize on read too" posture api/_lib/skins.js's
--                        sanitizeStoredCss() already has for mdshare_skins) -- a client never
--                        sees `null` and never needs its own "treat null as empty" logic.
--
-- Validated ONLY by api/_lib/contract.js's validateStyleMeta() (no second enum list is declared
-- anywhere near this column); written in the mutate (PATCH) sense ONLY by
-- api/_lib/style.js's patchStyle() (through tenant.js's patchOwned -- invariant
-- "skins-single-writer", extended in this same step to also cover style_meta/style.js).
--
-- Scoped per ROW (per version), not per translation/collection family, unlike
-- lang/translation_of/collection (migration 012): a restyle is cosmetic, and each version of a
-- document may legitimately want its own look. The one exception, by design, not by accident: a
-- NEW version created from an existing one (api/share.js's `parent` path, api/_lib/activity.js's
-- canUseParent()) copies the parent's style_meta onto the child unconditionally at INSERT time --
-- the exact same pattern lang/translation_of/collection already use (set at insert in
-- api/share.js's supabaseSet(), patched thereafter only through api/_lib/collections.js's
-- patchMeta()). A restyled document therefore keeps its look across a content revision without
-- this migration needing any cascade/family concept of its own.
--
-- Run this manually against Supabase (the owner applies it -- NOT run by this change, per the
-- task's LOCAL ONLY scope, same precedent as migrations 018/021/022/023-before-this-comment).

ALTER TABLE mdshare_pastes ADD COLUMN IF NOT EXISTS style_meta jsonb;

NOTIFY pgrst, 'reload schema';
