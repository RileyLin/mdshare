-- 017: Restyle — one-sentence custom skins (2026-12-01). Additive only, safe to re-run: two new
-- tables, no change to any existing one.
--   1. mdshare_skins: a signed-in user's saved custom skins ("我的皮肤"). id text pk like other
--      content ids, owner_id scoped like every user table (api/_lib/tenant.js), name/prompt/base
--      plain columns, tokens jsonb (the validated, server-derived CSS token set — never raw model
--      output; see api/_lib/skins.js validateTokens()). Indexed on owner_id (listed newest first
--      per user, and capped at 50/user in application code).
--   2. mdshare_skin_generates: bookkeeping only (no content), one row per skin-generate ATTEMPT
--      (whether or not it was saved), used only to count a user's generations in the last 24h for
--      the daily quota (owner 200/day, others 20/day — api/_lib/skins.js reserveGeneration()).
--      Deliberately NOT the atomic mdshare_quota_usage/mdshare_reserve_doc machinery (016): that
--      exists because concurrent document creates are a cross-user isolation concern (ADV-MU-B 3);
--      a skin-generate quota is a cost ceiling on one user's own OpenAI spend, so a plain
--      check-then-act count (like every quota before 016) is an accepted, documented trade-off.
-- Neither table is reachable except through the service key (RLS on, no anon/authenticated grants,
-- same as every sibling table — invariant "migration-grants-locked").

CREATE TABLE IF NOT EXISTS mdshare_skins (
  id         text        PRIMARY KEY,
  owner_id   bigint      NOT NULL REFERENCES mdshare_users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  name       text        NOT NULL,
  prompt     text        NOT NULL,
  base       text        NOT NULL,
  tokens     jsonb       NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_skins_owner ON mdshare_skins (owner_id, created_at DESC);
ALTER TABLE mdshare_skins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_skins FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS mdshare_skin_generates (
  id         text        PRIMARY KEY,
  owner_id   bigint      NOT NULL REFERENCES mdshare_users (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_skin_generates_owner ON mdshare_skin_generates (owner_id, created_at);
ALTER TABLE mdshare_skin_generates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_skin_generates FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
