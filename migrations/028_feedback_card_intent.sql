-- 028: feedback card_intent (adversarial review fix, 2026-12-06, F1+F2 of
-- doc-endings-2026-12-06/ADVERSARIAL-REVIEW.md). Additive only: one nullable column on
-- mdshare_feedback, plus its own small enum CHECK. Idempotent (DO $$ guard, same pattern as
-- 025/026): safe to run twice.
--
-- Why: the "dynamic document endings" change (2026-12-06) stored a :::question card's own
-- declared `Intent:` (decision | improve | understanding | depth | rating | other) in
-- mdshare_feedback's EXISTING `verdict` column for `kind: 'answer'` rows, reusing it instead of
-- adding a new one (PLAN.md decision 10). That was wrong: migration 025 (applied to production
-- 2026-12-03) added `CHECK (verdict IS NULL OR verdict IN ('approved', 'approved-with-notes',
-- 'denied'))` on THIS SAME column -- so on production, writing `verdict: 'other'` (the default
-- when a :::question block has no `Intent:` line at all) violates that CHECK on every single
-- answer, which covers every fallback ending, every rule-proposal answer and every
-- author-written `:::question*` card. The review's repro (f1-verdict-check-pglite.mjs, run
-- against real Postgres via PGlite) confirms the exact 23514. See
-- doc-endings-2026-12-06/ADVERSARIAL-REVIEW.md F1/F2 for the full writeup and both probes.
--
-- Fix: a card's own declared Intent is its OWN concept (not an approval state, and not the
-- server-derived revise/inform `intent` field GET ?action=feedback already returns) -- it gets
-- its own column, `card_intent`, exposed in the API/MCP/watcher payloads under that exact name.
-- `verdict` is left NULL on every `kind: 'answer'` row again, exactly like every row that isn't
-- `kind: 'verdict'` already was before this feature existed.
--
-- Applied with the Supabase management API by the agent, additive, per CLAUDE.md -- but NOT by
-- this task (explicit instruction: the parent applies it). The code tolerates a database that
-- has not run this yet (api/_lib/activity.js's OPTIONAL_FEEDBACK_COLUMNS/degradeFeedbackRow --
-- the same C2a H1 lesson every other optional column in this table already follows): an answer
-- write still succeeds, it just doesn't carry `card_intent` until this file is applied.
-- tests/doc-endings-intent.test.mjs and tests/feedback-ship-safety.test.mjs prove this against a
-- strict fake Supabase that rejects the new column outright, and (as of this fix) a fake that
-- enforces the REAL 025-027 CHECK constraints by default -- the exact gap the review named as
-- the reason F1 passed verify/e2e in the first place.

ALTER TABLE mdshare_feedback ADD COLUMN IF NOT EXISTS card_intent text;

CREATE INDEX IF NOT EXISTS mdshare_feedback_card_intent_idx ON mdshare_feedback (doc_id, card_intent) WHERE card_intent IS NOT NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mdshare_feedback_card_intent_check') THEN
    ALTER TABLE mdshare_feedback ADD CONSTRAINT mdshare_feedback_card_intent_check
      CHECK (card_intent IS NULL OR card_intent IN ('decision', 'improve', 'understanding', 'depth', 'rating', 'other'));
  END IF;
END $$;
