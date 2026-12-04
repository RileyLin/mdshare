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
-- Run this manually against Supabase (the owner applies it -- NOT run by this change, per the
-- task's explicit "stop at a verified local branch, do not apply migrations" instruction, same
-- precedent as every migration since 018).

CREATE TABLE IF NOT EXISTS mdshare_rules (
  id text PRIMARY KEY,
  owner_id bigint NOT NULL,
  text text NOT NULL,
  category text NOT NULL,
  scope text NOT NULL DEFAULT 'global',
  sync_to_agents boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'proposed',
  source_feedback_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_question_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  retired_at timestamptz,
  last_read_at timestamptz,
  read_count integer NOT NULL DEFAULT 0,
  violation_count integer NOT NULL DEFAULT 0,
  CONSTRAINT mdshare_rules_category_check CHECK (category IN ('writing', 'communication', 'process', 'work')),
  CONSTRAINT mdshare_rules_status_check CHECK (status IN ('proposed', 'active', 'retired')),
  -- scope: 'global' | 'doc_type:<x>' | 'project:<slug>' -- validated more strictly in
  -- api/_lib/rules.js (length + charset on the suffix); this CHECK only pins the three shapes so
  -- a direct SQL write (a backfill, a console query) can't silently store a fourth.
  CONSTRAINT mdshare_rules_scope_check CHECK (scope = 'global' OR scope LIKE 'doc_type:%' OR scope LIKE 'project:%')
);

CREATE INDEX IF NOT EXISTS mdshare_rules_owner_status_idx ON mdshare_rules (owner_id, status);
CREATE INDEX IF NOT EXISTS mdshare_rules_owner_sync_idx ON mdshare_rules (owner_id, sync_to_agents, status);
-- One active rule per (owner, source_question_key) lineage lookup; question_key itself is unique
-- per proposal (api/_lib/rules.js derives it from the rule's own id, so collisions are
-- structurally impossible), this just makes the owner-answer lookup an index hit, not a scan.
CREATE INDEX IF NOT EXISTS mdshare_rules_question_key_idx ON mdshare_rules (source_question_key) WHERE source_question_key IS NOT NULL;

ALTER TABLE mdshare_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_rules FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
