-- 026: draft status for feedback (R3 "submit flow", 2026-12-03). Additive only: widens the
-- `status` CHECK (009: open|resolved|dismissed) to add 'draft'. Copies 025's idempotent
-- drop-then-add pattern (safe to run twice). mdshare_feedback already has RLS on and anon/
-- authenticated revoked (migration 009); no grant statement needed here.
--
-- Why: the owner's interactive annotation session (quick-label chips, the verdict bar, a
-- question-card answer) now saves every tap as a DRAFT as it happens (so nothing is ever lost),
-- and only becomes real "feedback the agent will see" once the owner taps the submit bar
-- (POST ?action=feedback {submit:true, doc}), which flips every draft row for that document to
-- 'open' in one request. A CLI/MCP/agent-side caller that never sends `draft: true` is completely
-- unaffected -- it keeps getting `status: 'open'` immediately, exactly as before this file.
--
-- Not applied by this task (explicit instruction: stop at a verified local branch). The app
-- tolerates a database that has not run this yet: api/_lib/activity.js's degradeFeedbackRow()
-- (tenant.js's insertOwnedOptional() degrade callback, generalized in this same round to also
-- know which optional columns were already stripped) folds a `status: 'draft'` write back to
-- 'open' on the OLD CHECK's 23514 -- "pre-migration fallback: behave exactly as today, saving
-- straight to open." Proven against the strict fake-supabase `checks` mode in
-- tests/feedback-draft-submit.test.mjs, with a mutation proof that the fallback is load-bearing.

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mdshare_feedback_status_check') THEN
    ALTER TABLE mdshare_feedback DROP CONSTRAINT mdshare_feedback_status_check;
  END IF;
END $$;
ALTER TABLE mdshare_feedback ADD CONSTRAINT mdshare_feedback_status_check
  CHECK (status IN ('draft', 'open', 'resolved', 'dismissed'));
