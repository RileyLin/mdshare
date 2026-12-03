-- 025: feedback labels + verdict bar (R1 of "corrections become rules", 2026-12-03, approved by
-- Riley 2026-12-03 12:24). Additive only: nullable columns on mdshare_feedback, a widened `kind`
-- check (old values kept, three new generic ones added) and two new small enum checks. No
-- backfill, no destructive statement. mdshare_feedback already has RLS on and anon/authenticated
-- revoked (migration 009), so no grant statement is needed here (invariant
-- "migration-grants-locked" is satisfied by that earlier statement, same as 018's note).
--
-- The label catalog itself (12 ids) is NOT a DB check: api/_lib/labels.js validates it, the same
-- place `collection`'s regex and `lang`'s two-value check live for other free-text/short-enum
-- columns, so adding a 13th label needs no migration. `verdict` and `source` ARE DB checks: the
-- plan fixes those enums for good (the verdict bar's three buttons, the four feedback origins).
--
-- Applied with the Supabase management API by the agent, additive, per CLAUDE.md -- but NOT by
-- this task (explicit instruction: "Do not apply it to any database (the parent applies it)").
-- The code is written to tolerate running against a database that has NOT applied this migration
-- yet (api/_lib/tenant.js insertOwnedOptional/selectOwnedOptional -- the C2a H1 lesson): an
-- ordinary feedback write or read still succeeds, it just doesn't carry the new columns until
-- this file is applied. tests/feedback-ship-safety.test.mjs proves it against a strict fake
-- Supabase that rejects the new columns outright.
--
-- H1 FOLLOW-UP (adversarial review fix, 2026-12-03): the column-strip tolerance above is NOT
-- enough on its own. Even with every optional column stripped, a row with kind IN ('label',
-- 'verdict', 'answer') still violates 009's OLD kind CHECK (only widened by THIS file, below)
-- until this migration actually runs -- real Postgres (and the e2e fake, via its checks option)
-- answers that with 23514, which used to propagate straight to a 500 per tap (one server_error
-- event each). api/_lib/activity.js's degradeFeedbackKind() (a second fallback tenant.js's
-- insertOwnedOptional() now also tries, on a CHECK violation specifically) folds the label/
-- verdict/answer into the OLD kind 'note''s own free text instead, so the row still writes.
-- tests/feedback-ship-safety.test.mjs's checks option models 009's real CHECK precisely and
-- proves this with two separate mutation tests (one per fallback).

ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS label text;
ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS label_tip text;
ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS verdict text;
ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS question_key text;
ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS answer jsonb;
ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS client text DEFAULT 'mdshare';
ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS agent_host text;
ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS agent_session text;
ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS task_type text;

CREATE INDEX IF NOT EXISTS mdshare_feedback_verdict_idx ON mdshare_feedback (doc_id, verdict) WHERE verdict IS NOT NULL;
CREATE INDEX IF NOT EXISTS mdshare_feedback_label_idx ON mdshare_feedback (label) WHERE label IS NOT NULL;

-- Widen the `kind` check (009: example | unclear | wrong | expand | note) to also allow `label`
-- (a quick label with no legacy kind mapping), `verdict` (the whole-document bar) and `answer`
-- (a :::question-card answer -- R2, a parallel agent's own feature, built against this same
-- contract). Drop-then-add under the table's default constraint name is idempotent: a re-run
-- drops the already-widened constraint and re-adds the identical one.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mdshare_feedback_kind_check') THEN
    ALTER TABLE mdshare_feedback DROP CONSTRAINT mdshare_feedback_kind_check;
  END IF;
END $$;
ALTER TABLE mdshare_feedback ADD CONSTRAINT mdshare_feedback_kind_check
  CHECK (kind IN ('example', 'unclear', 'wrong', 'expand', 'note', 'label', 'verdict', 'answer'));

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mdshare_feedback_verdict_check') THEN
    ALTER TABLE mdshare_feedback ADD CONSTRAINT mdshare_feedback_verdict_check
      CHECK (verdict IS NULL OR verdict IN ('approved', 'approved-with-notes', 'denied'));
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mdshare_feedback_source_check') THEN
    ALTER TABLE mdshare_feedback ADD CONSTRAINT mdshare_feedback_source_check
      CHECK (source IS NULL OR source IN ('page', 'chat', 'import', 'agent'));
  END IF;
END $$;
