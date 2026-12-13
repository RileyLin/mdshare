-- 037: durable sign-up gate (launch P5 review, 2026-12-12). Additive only, safe to re-run: two new tables,
-- one new function created only if absent; only service_role may execute it; the tables are never readable by
-- anon/authenticated. No existing table or function is touched.
--
-- Why: the sign-up rate limit (5 an hour per address) lived in memory per serverless instance, so a script that
-- reached several instances (or waited for a cold start) could take all 50 beta seats. The home page's one-click
-- "Get started" makes that worth closing. This moves the count into SQL, the same "count and write together under
-- one advisory lock" shape as 016 (mdshare_signup_user, mdshare_reserve_doc), 035 (mdshare_reserve_spend):
--   1. a per-network limit: p_ip_max sign-ups in any sliding hour for one p_ip_hash. The caller sends a KEYED
--      hash of the address (HMAC under the server's key, IPv6 reduced to its /64), never the address itself;
--      the function only accepts 64 hex characters, so a raw address can not be stored by mistake.
--   2. a GLOBAL ceiling: p_global_max sign-ups in any sliding hour, whoever they come from. A burst that fills the
--      beta (50 seats) through many addresses needs hours instead of minutes, and the owner is told.
--   3. mdshare_signup_alerts: one row per UTC hour in which the ceiling refused someone. The function reports
--      first_trip = true to exactly one caller per hour; that caller writes the owner's Inbox alert.
-- Only ALLOWED sign-ups are recorded (a refused attempt writes nothing, so a flood cannot grow the table or extend
-- its own lockout), and the ceiling bounds the table to at most p_global_max rows an hour (480 a day at the default
-- 20); nothing is ever deleted here (migrations are additive-only), a later purge of rows older than a day is safe.
-- Returns jsonb: code 0 = allowed (recorded), 1 = this network is at its limit, 2 = the global ceiling is used up,
-- 3 = bad arguments (refused); retry_after seconds for 1 and 2; first_trip; used / ceiling for 2.
-- Not SECURITY DEFINER: runs as the caller, and only service_role may call it.
-- Applied with the Supabase management API by the agent (additive, per CLAUDE.md), after being tested inside a
-- rolled-back transaction.

CREATE TABLE IF NOT EXISTS mdshare_signup_hits (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ip_hash text        NOT NULL CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mdshare_signup_hits_at_idx ON mdshare_signup_hits (at);
CREATE INDEX IF NOT EXISTS mdshare_signup_hits_ip_idx ON mdshare_signup_hits (ip_hash, at);
ALTER TABLE mdshare_signup_hits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_signup_hits FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS mdshare_signup_alerts (
  hour_start timestamptz PRIMARY KEY,
  hits       integer     NOT NULL CHECK (hits >= 0),
  ceiling    integer     NOT NULL CHECK (ceiling > 0),
  alerted_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE mdshare_signup_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_signup_alerts FROM anon, authenticated;

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mdshare_signup_gate' AND pronamespace = 'public'::regnamespace) THEN
    EXECUTE $fn$
      CREATE FUNCTION public.mdshare_signup_gate(p_ip_hash text, p_ip_max integer, p_global_max integer)
      RETURNS jsonb
      LANGUAGE plpgsql VOLATILE
      SET search_path = public, pg_temp
      AS $body$
      DECLARE
        v_now timestamptz := now();
        v_since timestamptz := now() - interval '1 hour';
        v_ip_n integer;
        v_global_n integer;
        v_free_at timestamptz;
        v_first boolean := false;
        v_rows integer;
      BEGIN
        IF p_ip_hash IS NULL OR p_ip_hash !~ '^[0-9a-f]{64}$'
           OR p_ip_max IS NULL OR p_ip_max <= 0 OR p_global_max IS NULL OR p_global_max <= 0 THEN
          RETURN jsonb_build_object('code', 3, 'first_trip', false);
        END IF;
        -- One sign-up decision at a time, across every network; released when the call ends.
        PERFORM pg_advisory_xact_lock(hashtext('mdshare_signup_gate')::bigint);

        SELECT count(*) INTO v_ip_n FROM mdshare_signup_hits WHERE ip_hash = p_ip_hash AND at > v_since;
        IF v_ip_n >= p_ip_max THEN
          -- Free again when the hit that puts this network over the limit leaves the hour.
          SELECT at INTO v_free_at FROM mdshare_signup_hits WHERE ip_hash = p_ip_hash AND at > v_since
            ORDER BY at OFFSET (v_ip_n - p_ip_max) LIMIT 1;
          RETURN jsonb_build_object('code', 1, 'first_trip', false,
            'retry_after', GREATEST(1, ceil(extract(epoch FROM (v_free_at + interval '1 hour' - v_now)))::integer));
        END IF;

        SELECT count(*) INTO v_global_n FROM mdshare_signup_hits WHERE at > v_since;
        IF v_global_n >= p_global_max THEN
          SELECT at INTO v_free_at FROM mdshare_signup_hits WHERE at > v_since
            ORDER BY at OFFSET (v_global_n - p_global_max) LIMIT 1;
          INSERT INTO mdshare_signup_alerts (hour_start, hits, ceiling) VALUES (date_trunc('hour', v_now), v_global_n, p_global_max)
            ON CONFLICT (hour_start) DO NOTHING;
          GET DIAGNOSTICS v_rows = ROW_COUNT;
          v_first := v_rows > 0;
          RETURN jsonb_build_object('code', 2, 'first_trip', v_first, 'used', v_global_n, 'ceiling', p_global_max,
            'retry_after', GREATEST(1, ceil(extract(epoch FROM (v_free_at + interval '1 hour' - v_now)))::integer));
        END IF;

        INSERT INTO mdshare_signup_hits (ip_hash, at) VALUES (p_ip_hash, v_now);
        RETURN jsonb_build_object('code', 0, 'first_trip', false, 'used', v_global_n + 1, 'ceiling', p_global_max);
      END
      $body$
    $fn$;
  END IF;
END
$mig$;

REVOKE ALL ON FUNCTION public.mdshare_signup_gate(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdshare_signup_gate(text, integer, integer) TO service_role;

NOTIFY pgrst, 'reload schema';
