-- 022: Reading modes schema v2 (2026-12-01 v2 pass) — adds 时间线 (timeline) events to the same
-- cached extraction mdshare_doc_structure already stores (migration 021), SAME OpenAI call, no
-- new table. Additive only, safe to re-run on an already-migrated or already-v2 database.
--
--   - events jsonb: 0-12 validated timeline events (date/phase label, title, one-line gist, a
--     real heading anchor or null), same "server-derived shape only, never raw model output"
--     contract as concepts/quiz (api/_lib/structure.js validateStructure()). Empty array for any
--     document without real chronological/phase structure (most documents) — the client reads
--     "no events" as "this reading mode isn't offered", not an error.
--   - schema_version integer: 1 for every row written before this pass (concepts/quiz only,
--     no events column was read or written then), 2 from here on. A DEFAULT of 1 on the new
--     column means every row that already exists the moment this migration runs is correctly
--     marked v1 automatically — no backfill UPDATE needed, no need to distinguish "run before
--     this migration" from "run after, but as an old client" by any means other than the data
--     the row itself already carries (an old row simply has no events; a new row the server has
--     already written always carries its own, current schema_version).
--
-- Backward compatibility (api/_lib/structure.js, tests/structure.test.mjs
-- "schema v2 ... back-compat"): getStructure()/structureForPage() both read `events` and
-- `schema_version` with `|| []` / `|| 1` fallbacks, so a v1 row (or, in a unit test, a plain JS
-- object missing these keys entirely, simulating a pre-migration cached row) is read exactly like
-- an empty-events v2 row would be — a client never sees `undefined`, never throws, and the
-- concept-map / quiz reading modes this task did not touch keep working unchanged on old rows.
--
-- NOT APPLIED TO PRODUCTION by this change (LOCAL ONLY task scope, same precedent as 018/021).

ALTER TABLE mdshare_doc_structure
  ADD COLUMN IF NOT EXISTS events jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS schema_version integer NOT NULL DEFAULT 1;

NOTIFY pgrst, 'reload schema';
