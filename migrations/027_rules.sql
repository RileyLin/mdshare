-- 027: mdshare_rules ("corrections become rules" step 5, 2026-12-04). Additive only: one new
-- table, owner-scoped through api/_lib/tenant.js exactly like every other user table (migration
-- 013) -- no change to any existing table or column. RLS enabled with no anon/authenticated
-- grants, same as every table since migration 009 (invariant "migration-grants-locked"); the app
-- uses only the service key.
--
-- A rule is the durable, owner-approved outcome of repeated corrections (api/_lib/labels.js's
-- quick-label taps, migration 025) on an owner's own documents: text + category + scope, synced
-- to coding agents (Claude Code/Codex via MCP's get_rules) only when sync_to_agents is true --
-- Riley's own sync decision (rulebook/RULEBOOK.md: writing & communication rules sync, process
-- rules stay Kit-only). status moves proposed -> active|retired ONLY through the owner's own
-- answer to a :::question proposal card (api/_lib/rules.js applyRuleAnswers()) -- never through
-- an agent token, which can at most create a PROPOSAL (scope rules:propose) and never write
-- status/text/scope/sync_to_agents itself (see api/_lib/rules.js's header comment and
-- tests/rules.test.mjs "tokens can't write").
--
-- Single writer (api/_lib/rules.js, invariant "rules-single-writer" in
-- scripts/check-invariants.mjs, the same "one allowlisted writer" shape as mdshare_skins/
-- mdshare_doc_structure): no other module ever touches this table directly.
--
-- Adversarial review fixes (rules-2026-12-04/ADVERSARIAL-REVIEW-S5.md F1/F7/F8, applied here
-- in-place -- this migration has still never been applied anywhere, so editing it rather than
-- adding a 028 stays correct and the file stays idempotent, run twice or a hundred times):
--   proposals_root_id (F1): the id of the root of the ONE "Rule proposals" document version
--     family this owner's rules are ever proposed through (api/_lib/rules.js publishProposalsDoc()
--     stamps it on every still-proposed rule each time it re-versions that document). This -- not
--     `origin`, not a title string, not the 32-bit questionKey -- is what applyRuleAnswers() now
--     requires an answer's OWN document to belong to before it will ever apply it. NULL only
--     between a rule's insert and the same proposeRules() call's own publish step (same request);
--     applyRuleAnswers() skips a row with no stamp, never guesses.
--   The (owner_id, source_question_key) UNIQUE index (F7): the old comment on the OLD plain index
--     below claimed "question_key is unique per proposal... derived from the rule's own id, so
--     collisions are structurally impossible" -- false (api/_lib/rules.js's questionKeyFor() is
--     derived from (label, taskType) only, never the row's id); proposeRules() was
--     check-then-insert with no database-level backstop, and two concurrent calls (an owner click
--     racing a rules:propose token) proved it: 3 duplicate rows, 3 forked "Rule proposals"
--     document families. This index makes the second insert a 23505 instead, and
--     proposeRules() treats that as "already exists" exactly like its own pre-check.
--   CHECK mdshare_rules_sync_category_check (F8): `sync_to_agents` must always equal "this
--     category syncs" (api/_lib/rules.js syncForCategory(): writing/communication only) -- no
--     backfill, console UPDATE or future caller can ship a process/work rule to every coding
--     agent by mistake; listRulesForAgent() now also re-checks `category` itself as a second,
--     independent guard, so this isn't the only thing standing between a bad row and an agent.
--   Tightened scope CHECK (F8): the old `LIKE 'doc_type:%'` accepted an empty suffix
--     ('doc_type:'), which api/_lib/rules.js's own isValidRuleScope() already rejected -- the two
--     checks now agree.
--   owner_id REFERENCES mdshare_users (F8): every other per-owner table since 016/017/019/020/021
--     has this FK; mdshare_rules was missing it, so a row naming a non-existent owner_id was
--     silently accepted.
--
-- Run this manually against Supabase (the owner applies it -- NOT run by this change, per the
-- task's explicit "stop at a verified local branch, do not apply migrations" instruction, same
-- precedent as every migration since 018).

CREATE TABLE IF NOT EXISTS mdshare_rules (
  id text PRIMARY KEY,
  owner_id bigint NOT NULL REFERENCES mdshare_users (id),
  text text NOT NULL,
  category text NOT NULL,
  scope text NOT NULL DEFAULT 'global',
  sync_to_agents boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'proposed',
  source_feedback_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_question_key text,
  -- F1: the server-held id this rule's proposal card is actually bound to -- see the file-top
  -- comment. Written only by api/_lib/rules.js's publishProposalsDoc(); never set from a request.
  proposals_root_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  retired_at timestamptz,
  last_read_at timestamptz,
  read_count integer NOT NULL DEFAULT 0,
  violation_count integer NOT NULL DEFAULT 0,
  CONSTRAINT mdshare_rules_category_check CHECK (category IN ('writing', 'communication', 'process', 'work')),
  CONSTRAINT mdshare_rules_status_check CHECK (status IN ('proposed', 'active', 'retired')),
  -- scope: 'global' | 'doc_type:<x>' | 'project:<slug>', `<x>`/`<slug>` never empty -- validated
  -- more strictly still in api/_lib/rules.js (length + charset on the suffix); this CHECK pins
  -- the three shapes AND the non-empty suffix, so a direct SQL write (a backfill, a console
  -- query) can't silently store a fourth shape or an empty one.
  CONSTRAINT mdshare_rules_scope_check CHECK (scope = 'global' OR scope ~ '^(doc_type|project):.+$'),
  -- F8: sync_to_agents must always equal "category is writing or communication" -- the exact
  -- boolean api/_lib/rules.js's syncForCategory() computes; no row can ever disagree with it,
  -- however it was written.
  CONSTRAINT mdshare_rules_sync_category_check CHECK (sync_to_agents = (category IN ('writing', 'communication')))
);

CREATE INDEX IF NOT EXISTS mdshare_rules_owner_status_idx ON mdshare_rules (owner_id, status);
CREATE INDEX IF NOT EXISTS mdshare_rules_owner_sync_idx ON mdshare_rules (owner_id, sync_to_agents, status);
-- F7: ONE proposal per (owner, source_question_key), enforced by the database, not just by
-- proposeRules()'s own check-then-insert (see the file-top comment: that alone lost the race
-- under concurrency). Partial (WHERE ... IS NOT NULL) because seeded/legacy rows may have no
-- question_key at all (scripts/seed-rules.mjs) and must never conflict with each other.
CREATE UNIQUE INDEX IF NOT EXISTS mdshare_rules_owner_qkey_uniq ON mdshare_rules (owner_id, source_question_key) WHERE source_question_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS mdshare_rules_proposals_root_idx ON mdshare_rules (proposals_root_id) WHERE proposals_root_id IS NOT NULL;

ALTER TABLE mdshare_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_rules FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
