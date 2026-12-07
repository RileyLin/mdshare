-- 029: live feedback loop -- ack + reply (2026-12-06, "mdshare live feedback" PRD). Additive
-- only: four nullable columns on mdshare_feedback, no constraint changes (no new enum -- `ack_at`/
-- `replied_at` are plain timestamps, `ack_note`/`reply` are free text, capped server-side the same
-- way every other free-text feedback field already is -- api/_lib/activity.js MAX_ACK_NOTE_CHARS/
-- MAX_REPLY_CHARS). mdshare_feedback already has RLS on and anon/authenticated revoked (migration
-- 009), so no grant statement is needed here (same note as every additive migration since 018).
--
-- Why: today an agent picking up a reader's feedback is invisible until it finishes (Riley's own
-- gap report, 2026-12-06 20:28 PST: "~4 min of silence" between submit and resolve). These four
-- columns let the owner's open page show that progress without a reload:
--   ack_at / ack_note   set by POST /api/doc?action=ack the moment an agent (activity:write) or
--                       the owner picks a submitted item up -- the page then shows a small inline
--                       "Kit 正在改…" chip under the highlighted passage, with ack_note if given.
--   reply / replied_at  set by POST /api/doc?action=resolve's existing `reply` field (optional,
--                       capped) -- the page then shows "Kit：<reply>" + "看新版 →" right under the
--                       passage, instead of only a resolved_in link elsewhere.
-- Applied with the Supabase management API by the agent, additive, per CLAUDE.md -- see this
-- task's own completion report for confirmation it was actually run against production.
-- The code tolerates a database that has not run this yet for the GET side (api/_lib/activity.js's
-- OPTIONAL_FEEDBACK_COLUMNS -> selectOwnedOptional(), the same C2a H1 lesson every other optional
-- column here already follows): GET ?action=feedback still 200s and simply omits these four
-- fields until this file has run. The two new WRITE actions (ack, and resolve's `reply`) are new
-- surface with no pre-existing behavior to preserve, so they are not given the same column-strip
-- write-side fallback insertOwnedOptional() gives inserts -- this migration is applied before the
-- code that writes through it ships, per the commit note.

ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS ack_at timestamptz;
ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS ack_note text;
ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS reply text;
ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS replied_at timestamptz;

CREATE INDEX IF NOT EXISTS mdshare_feedback_ack_idx ON mdshare_feedback (doc_id, ack_at) WHERE ack_at IS NOT NULL;
