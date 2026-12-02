-- 020: Reading modes (layer 4, 2026-12-01) — 概念图 (concept map) and 考考我 (quiz) as reading
-- modes INSIDE the reader, not share artifacts (owner decision, 2026-12-01: "the wow has to come
-- from the reading experience itself"). Additive only, safe to re-run: three new tables, one new
-- function, no change to any existing table.
--
-- Migration numbering note: migration 019 was taken (locally, not yet on origin/main) by the
-- Bookshelf agent's `agent/bookshelf-v0` branch ("Bookshelf v0: topics backend"). This file is
-- 020 to avoid a collision when both branches eventually merge; whichever branch merges second
-- should re-check `migrations/` on `main` and renumber if the other already landed first.
--
--   1. mdshare_doc_structure: one cached "structure" extraction per document (same id as its
--      mdshare_pastes row — a document's structure is 1:1 with the document, like a derived
--      view, not its own entity with its own id). owner_id scoped like every user table
--      (api/_lib/tenant.js). concepts/quiz are jsonb (the validated, server-derived shape only —
--      see api/_lib/structure.js validateStructure(); never raw model output).
--      content_hash detects a doc edited after its structure was cached (api/_lib/structure.js
--      marks it `stale`; the owner can regenerate, a public viewer still reads the stale cache
--      rather than nothing). prompt is the last one-sentence instruction used to shape the quiz
--      (null until the owner has ever used it).
--   2. mdshare_structure_generates: bookkeeping only (no content), one row per generate ATTEMPT,
--      used only to count a user's generations in the last 24h for the daily quota — the same
--      shape as mdshare_skin_generates (migration 017).
--   3. mdshare_reserve_structure_generate(p_owner, p_max, p_id): the same atomic
--      count-then-insert-under-an-advisory-lock shape as 017's mdshare_reserve_skin_generate
--      (that one's race — 10 concurrent callers at 199/200 all succeeding — is exactly the bug
--      this shape exists to prevent; no reason to re-risk it for a second quota).
--   4. mdshare_quiz_results: the owner's own quiz attempts (one row per finished attempt, not
--      upserted — "what to reread" wants history, not just a latest score), for the later
--      "读之后/复习" feature. Written through api/_lib/activity.js's activityWrite() like
--      mdshare_reads/mdshare_feedback (ACTIVITY_TABLES), not through structure.js.
-- None of the four is reachable except through the service key (RLS on, no anon/authenticated
-- grants, same as every sibling table — invariant "migration-grants-locked").
-- NOT APPLIED TO PRODUCTION by this change (LOCAL ONLY task scope, same precedent as migration
-- 018): the agent wrote this file, re-runnable, but did not call the Supabase management API.

CREATE TABLE IF NOT EXISTS mdshare_doc_structure (
  id           text        PRIMARY KEY REFERENCES mdshare_pastes (id) ON DELETE CASCADE,
  owner_id     bigint      NOT NULL REFERENCES mdshare_users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  content_hash text        NOT NULL,
  model        text        NOT NULL,
  prompt       text,
  concepts     jsonb       NOT NULL DEFAULT '[]'::jsonb,
  quiz         jsonb       NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_doc_structure_owner ON mdshare_doc_structure (owner_id, updated_at DESC);
ALTER TABLE mdshare_doc_structure ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_doc_structure FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS mdshare_structure_generates (
  id         text        PRIMARY KEY,
  owner_id   bigint      NOT NULL REFERENCES mdshare_users (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_structure_generates_owner ON mdshare_structure_generates (owner_id, created_at);
ALTER TABLE mdshare_structure_generates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_structure_generates FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS mdshare_quiz_results (
  id         text        PRIMARY KEY,
  owner_id   bigint      NOT NULL REFERENCES mdshare_users (id),
  doc_id     text        NOT NULL REFERENCES mdshare_pastes (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  score      integer     NOT NULL,
  total      integer     NOT NULL,
  answers    jsonb       NOT NULL DEFAULT '[]'::jsonb,
  prompt     text
);
CREATE INDEX IF NOT EXISTS idx_quiz_results_owner_doc ON mdshare_quiz_results (owner_id, doc_id, created_at DESC);
ALTER TABLE mdshare_quiz_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_quiz_results FROM anon, authenticated;

-- Same shape as migrations/017_skins.sql's mdshare_reserve_skin_generate: an advisory lock scoped
-- to this owner, then count-the-last-24h + insert in one statement, so concurrent callers for the
-- same owner can never all see "under the cap" and all succeed.
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mdshare_reserve_structure_generate' AND pronamespace = 'public'::regnamespace) THEN
    EXECUTE $fn$
      CREATE FUNCTION public.mdshare_reserve_structure_generate(p_owner bigint, p_max integer, p_id text)
      RETURNS boolean
      LANGUAGE plpgsql VOLATILE
      SET search_path = public, pg_temp
      AS $body$
      DECLARE
        used integer;
      BEGIN
        IF p_owner IS NULL OR p_max IS NULL OR p_max <= 0 OR p_id IS NULL THEN
          RETURN false;
        END IF;
        PERFORM pg_advisory_xact_lock(hashtext('mdshare_reserve_structure_generate:' || p_owner::text));
        SELECT count(*) INTO used FROM mdshare_structure_generates
          WHERE owner_id = p_owner AND created_at >= now() - interval '24 hours';
        IF used >= p_max THEN
          RETURN false;
        END IF;
        INSERT INTO mdshare_structure_generates (id, owner_id) VALUES (p_id, p_owner);
        RETURN true;
      END
      $body$
    $fn$;
  END IF;
END
$mig$;

REVOKE ALL ON FUNCTION public.mdshare_reserve_structure_generate(bigint, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdshare_reserve_structure_generate(bigint, integer, text) TO service_role;

NOTIFY pgrst, 'reload schema';
