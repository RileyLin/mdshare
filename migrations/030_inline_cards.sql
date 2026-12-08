-- 030: inline answer cards ("select a passage, get an answer right there", 2026-12-07 — Riley
-- approved the design via 4 cards on /v/XAyxIkQ-bV, see
-- projects/mdshare/inline-answers-2026-12-07/flow.zh.md). Additive only: two new tables, no
-- change to any existing one. **NOT applied to any database by this change** — same explicit
-- "stop at a verified local branch" precedent every migration since 018 follows (see 027's own
-- header); the owner applies it via the Supabase management API before this branch ships.
--
--   1. mdshare_inline_cards: a saved explain-here answer, anchored to a passage by its quote text
--      + heading label (never a line number — the SAME "survive a new version" requirement
--      mdshare_rules/mdshare_doc_structure already solve differently; here it's solved by
--      keeping `root_id` (the document's version-family root, api/_lib/activity.js's
--      versionFields()/rootOf() convention) rather than a per-version doc id, so
--      api/_lib/inline-cards.js can re-anchor a card against WHATEVER version is currently being
--      read, and show it in "旧卡片" (api/_lib/inline-cards.js cardsForFamily()) once its quote no
--      longer appears in the current content, instead of silently losing it.
--      `source`: 'builtin' (the page's own on-demand model, seconds) or 'agent' (the writing
--      agent core-verified it, api/doc.js's `inlinecardupdate` v1.1 action) — the card's own
--      "当场生成"/"Kit 核实过" tag (flow.zh.md). `previous_answer`: one level of undo for "再具体点"
--      (regenerate in the same card) — kept server-side (not just client-side) so an undo
--      survives a reload. `is_public`: default false (Riley's own 2026-12-07 decision in
--      NORTH-STAR.md: "Saved cards are visible only to the owner by default; each card can be
--      made public on its own") — a public document still shows only this owner's `is_public`
--      cards to anyone who isn't the owner (api/_lib/inline-cards.js cardsForFamily()).
--   2. mdshare_inline_card_generates: bookkeeping only (no content), one row per explain-request
--      ATTEMPT (whether or not the model call succeeded), used only to count the owner's requests
--      in the last 24h for the daily quota — the SAME shape as mdshare_skin_generates/
--      mdshare_structure_generates (migrations 017/021).
--   3. mdshare_reserve_inline_card_generate(p_owner, p_max, p_id): the atomic per-owner advisory-
--      lock-then-count-then-insert reservation, the EXACT shape as 017's
--      mdshare_reserve_skin_generate / 021's mdshare_reserve_structure_generate — a plain
--      SELECT-count-then-INSERT in the caller is a proven race (adversarial review, 2026-12-01)
--      for the exact same quota shape. Not SECURITY DEFINER: runs as the caller, only
--      service_role may call it.
--
-- Single writer (api/_lib/inline-cards.js, invariant "inline-cards-single-writer" in
-- scripts/check-invariants.mjs, the same "one allowlisted writer" shape as mdshare_doc_structure/
-- mdshare_rules): no other module ever touches either table directly. RLS enabled with no
-- anon/authenticated grants, same as every table since migration 009 (invariant
-- "migration-grants-locked"); the app uses only the service key.
--
-- Pre-migration fallback (task's own explicit instruction, "the feature degrades off
-- gracefully"): api/_lib/inline-cards.js's reserveGeneration() is the FIRST thing every
-- card-creating path calls, before any OpenAI spend — on PostgREST's 404 PGRST205 ("Could not
-- find the table/function") it refuses with a plain 503, never a 500, and every LIST path
-- (cardsForFamily) degrades to "no cards" the same way api/_lib/rules.js's listRulesForAgent()
-- already does for mdshare_rules.

CREATE TABLE IF NOT EXISTS mdshare_inline_cards (
  id              text        PRIMARY KEY,
  owner_id        bigint      NOT NULL REFERENCES mdshare_users (id),
  doc_id          text        NOT NULL,
  root_id         text        NOT NULL,
  anchor_quote    text        NOT NULL,
  anchor_heading  text,
  -- F12 (adversarial review, 2026-12-07): the zero-based occurrence index of anchor_quote among
  -- every match under anchor_heading AT CREATION TIME -- disambiguates two cards whose anchor
  -- text (and heading) are identical duplicates elsewhere in the document (api/_lib/inline-
  -- cards.js's splitHeadedBlocks()/anchorStatus()), so re-anchoring never silently swaps two
  -- duplicate passages' cards.
  anchor_index    integer     NOT NULL DEFAULT 0,
  -- F12 (adversarial review, 2026-12-07): the full plain text of the block anchor_quote lived
  -- in at creation time -- the identity signature api/_lib/inline-cards.js's anchorStatus() uses
  -- to tell "the same occurrence, maybe lightly edited" apart from "a coincidental match
  -- elsewhere that happens to land at the same occurrence index" (a bare count can't tell those
  -- apart on its own -- the actual SHORT-CARD repro this column fixes).
  anchor_context  text,
  kind            text        NOT NULL,
  question        text,
  answer          text,
  previous_answer text,
  source          text        NOT NULL DEFAULT 'builtin',
  model           text,
  status          text        NOT NULL DEFAULT 'ok',
  vote            text,
  is_public       boolean     NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mdshare_inline_cards_kind_check CHECK (kind IN ('example', 'rephrase', 'expand', 'ask')),
  CONSTRAINT mdshare_inline_cards_source_check CHECK (source IN ('builtin', 'agent')),
  CONSTRAINT mdshare_inline_cards_status_check CHECK (status IN ('ok', 'error')),
  CONSTRAINT mdshare_inline_cards_vote_check CHECK (vote IS NULL OR vote IN ('up', 'down'))
);
CREATE INDEX IF NOT EXISTS mdshare_inline_cards_owner_root_idx ON mdshare_inline_cards (owner_id, root_id);
CREATE INDEX IF NOT EXISTS mdshare_inline_cards_owner_doc_idx ON mdshare_inline_cards (owner_id, doc_id);
ALTER TABLE mdshare_inline_cards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_inline_cards FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS mdshare_inline_card_generates (
  id         text        PRIMARY KEY,
  owner_id   bigint      NOT NULL REFERENCES mdshare_users (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mdshare_inline_card_generates_owner_idx ON mdshare_inline_card_generates (owner_id, created_at);
ALTER TABLE mdshare_inline_card_generates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_inline_card_generates FROM anon, authenticated;

-- F10 (adversarial review, 2026-12-07 "inline answers"): the FIRST version of this function
-- only made the DAILY cap atomic; the monthly soft cap was a separate, non-atomic SELECT in
-- api/_lib/inline-cards.js's reserveGeneration() (a plain count-then-decide with no lock), so N
-- callers racing at monthly_used = max-1 could all pass that check before any of them inserted a
-- bookkeeping row -- the exact "proven race" this migration's own header already called out for
-- the DAILY cap, just left open for the monthly one. Both counters now live inside the SAME
-- pg_advisory_xact_lock'd function, so a concurrent caller can never overshoot EITHER cap: the
-- monthly count is checked under the identical per-owner lock the daily count already used.
-- Also: this monthly count is a plain `count(*)` in SQL, never a row fetch capped at some
-- arbitrary limit -- the earlier app-level implementation fetched up to `MONTHLY_LIMIT + 1` ROWS
-- over PostgREST to count them client-side, which is not just slow but WRONG the moment
-- production's PostgREST `max_rows` default (commonly 1000) is lower than that limit: a
-- `limit=3001` request would silently come back truncated at 1000 rows, making `usedThisMonth`
-- max out at 1000 forever and the monthly cap effectively unreachable no matter how many
-- requests actually happened (the adversarial review's own "Not proven" section flagged exactly
-- this as unchecked against production; moving the count into Postgres with `count(*)` removes
-- the question entirely -- a database aggregate has no row-transfer cap).
-- Returns an integer, not a boolean, so the caller can tell WHICH cap was hit (0 = reserved,
-- 1 = daily cap reached, 2 = monthly cap reached) without a second round trip. Additive, like
-- every other function in this file (scripts/check-invariants.mjs migrations-additive check):
-- this migration has never been applied anywhere, so there is no OLD 3-argument version of this
-- function in any real database to drop -- the guard below (by name, same as the original
-- version of this function) is enough, and keeps this statement non-destructive the way CREATE
-- FUNCTION inside IF NOT EXISTS already is everywhere else in this file.
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mdshare_reserve_inline_card_generate' AND pronamespace = 'public'::regnamespace) THEN
    EXECUTE $fn$
      CREATE FUNCTION public.mdshare_reserve_inline_card_generate(p_owner bigint, p_max_day integer, p_max_month integer, p_id text)
      RETURNS integer
      LANGUAGE plpgsql VOLATILE
      SET search_path = public, pg_temp
      AS $body$
      DECLARE
        used_month integer;
        used_day integer;
      BEGIN
        IF p_owner IS NULL OR p_max_day IS NULL OR p_max_day <= 0 OR p_max_month IS NULL OR p_max_month <= 0 OR p_id IS NULL THEN
          RETURN 1;
        END IF;
        PERFORM pg_advisory_xact_lock(hashtext('mdshare_reserve_inline_card_generate:' || p_owner::text));
        SELECT count(*) INTO used_month FROM mdshare_inline_card_generates
          WHERE owner_id = p_owner AND created_at >= now() - interval '30 days';
        IF used_month >= p_max_month THEN
          RETURN 2;
        END IF;
        SELECT count(*) INTO used_day FROM mdshare_inline_card_generates
          WHERE owner_id = p_owner AND created_at >= now() - interval '24 hours';
        IF used_day >= p_max_day THEN
          RETURN 1;
        END IF;
        INSERT INTO mdshare_inline_card_generates (id, owner_id) VALUES (p_id, p_owner);
        RETURN 0;
      END
      $body$
    $fn$;
  END IF;
END
$mig$;

REVOKE ALL ON FUNCTION public.mdshare_reserve_inline_card_generate(bigint, integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdshare_reserve_inline_card_generate(bigint, integer, integer, text) TO service_role;

-- Widen mdshare_feedback's `source` check (025: page|chat|import|agent) to also allow `inline` --
-- the inline-answer-card signal row's own distinguishing value (api/_lib/activity.js's SOURCES
-- comment: a `source: 'inline'` feedback row is ALWAYS inform-intent, regardless of its kind/
-- label, so Kit is never asked to publish a new version for one of these -- unlike the identical
-- label tapped directly by a human, source 'page', which keeps meaning "please revise"). This is
-- additive to an EXISTING column's enum, the SAME drop-then-add-under-the-default-name pattern
-- 025 already used to widen `kind` -- idempotent, a re-run drops the already-widened constraint
-- and re-adds the identical one. `insertOwnedOptional()`'s existing CHECK-violation fallback
-- (tenant.js, the same one that already protects every OTHER new value on this column) means an
-- explain request's signal row simply fails to insert -- silently, best-effort, never failing the
-- explain response itself -- until this migration lands; the card itself is NEVER gated by this
-- CHECK (api/_lib/inline-cards.js's recordSignal() is deliberately isolated in its own try/catch,
-- after the card is already saved).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mdshare_feedback_source_check') THEN
    ALTER TABLE mdshare_feedback DROP CONSTRAINT mdshare_feedback_source_check;
  END IF;
END $$;
ALTER TABLE mdshare_feedback ADD CONSTRAINT mdshare_feedback_source_check
  CHECK (source IS NULL OR source IN ('page', 'chat', 'import', 'agent', 'inline'));

NOTIFY pgrst, 'reload schema';
