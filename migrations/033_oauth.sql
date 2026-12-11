-- 033: remote MCP + OAuth 2.1 (projects/mdshare/remote-mcp-2026-12-10). Additive only, safe to
-- re-run: two new tables, four nullable columns on mdshare_agent_tokens, indexes. Applied via the
-- Supabase management API by the agent *before* the app code that selects these columns is
-- deployed (same order as every migration since 018).
--
-- An OAuth grant is an ordinary mdshare_agent_tokens row (so it resolves, scopes, owner-scopes and
-- revokes exactly like any agent token, and shows up in Settings -> API tokens): `token_hash` is the
-- CURRENT short-lived access token's SHA-256 and `expires_at` its expiry (1 hour). The refresh side
-- lives in the new nullable columns; every secret (access token, refresh token, authorization
-- code) is stored only as a SHA-256 hex digest, never raw (invariant "oauth-secrets-hashed").
--   oauth_client_id     the registered client this grant belongs to (null = an ordinary agent token)
--   refresh_family     random public id of the grant's refresh-token family; a refresh token is
--                       "mdr_<family>.<secret>". Any token of the family whose secret is not the CURRENT one
--                       is a replay (however many rotations ago) and revokes the whole grant (OAuth 2.1)
--   refresh_hash        SHA-256 of the CURRENT refresh secret (rotated on every use)
--   refresh_expires_at  when the refresh token (and so the grant) lapses; 30 days, sliding
ALTER TABLE mdshare_agent_tokens ADD COLUMN IF NOT EXISTS oauth_client_id    text;
ALTER TABLE mdshare_agent_tokens ADD COLUMN IF NOT EXISTS refresh_family     text;
ALTER TABLE mdshare_agent_tokens ADD COLUMN IF NOT EXISTS refresh_hash       text;
ALTER TABLE mdshare_agent_tokens ADD COLUMN IF NOT EXISTS refresh_expires_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS mdshare_agent_tokens_refresh_family_idx ON mdshare_agent_tokens (refresh_family) WHERE refresh_family IS NOT NULL;

-- Dynamically registered OAuth clients (RFC 7591). A registry, not user data: no owner_id. Public
-- clients only (PKCE, no client secret), so there is nothing secret in this table. `redirect_uris`
-- are the exact URIs the authorization endpoint will ever redirect to for this client.
-- `last_used_at` is set when a user approves the client; never-used rows older than a week are
-- purged opportunistically at registration time (api/_lib/oauth.js) so unauthenticated
-- registrations cannot fill the table.
CREATE TABLE IF NOT EXISTS mdshare_oauth_clients (
  client_id      text        PRIMARY KEY,
  client_name    text        NOT NULL CHECK (length(client_name) <= 100),
  redirect_uris  text[]      NOT NULL CHECK (cardinality(redirect_uris) BETWEEN 1 AND 5),
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz
);
ALTER TABLE mdshare_oauth_clients ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_oauth_clients FROM anon, authenticated;

-- Single-use authorization codes (5 minutes). `code_hash` is the SHA-256 of the code; the code
-- itself exists only in the redirect to the client. `used_at` is set by one atomic conditional
-- UPDATE (a second redemption finds it set and revokes the token `token_id` it produced).
CREATE TABLE IF NOT EXISTS mdshare_oauth_codes (
  code_hash       text        PRIMARY KEY,
  owner_id        bigint      NOT NULL REFERENCES mdshare_users (id),
  client_id       text        NOT NULL,
  redirect_uri    text        NOT NULL,
  code_challenge  text        NOT NULL,
  scopes          text[]      NOT NULL,
  resource        text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  used_at         timestamptz,
  token_id        text,
  replayed_at     timestamptz   -- set by a second redemption: the winner then revokes its own grant
);
CREATE INDEX IF NOT EXISTS mdshare_oauth_codes_owner_idx ON mdshare_oauth_codes (owner_id, created_at DESC);
ALTER TABLE mdshare_oauth_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_oauth_codes FROM anon, authenticated;
