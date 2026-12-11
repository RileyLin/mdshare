-- 035: spend ledger (launch P4, 2026-12-11). Additive only, safe to re-run: three new tables, two new
-- functions created only if absent; only service_role may execute them; the tables are never
-- readable by anon/authenticated. No existing table or function is touched.
--
-- Why: every paid provider call (OpenAI chat + embeddings today; images through Monid after
-- agent/server-image merges) must pass one atomic gate before it leaves the server, so that no
-- outside user can make mdshare spend unbounded money. The gate does three things in ONE statement
-- block, under ONE global advisory lock, the same "count and write together" shape as 016
-- (mdshare_reserve_doc), 017/021 (skin/structure generate) and 030 (inline cards):
--   1. a GLOBAL daily budget: today's total estimated spend (all users, all providers) is the sum of
--      mdshare_spend_feature_day.est_micro. A call that would push the total past the cap is refused
--      and trips the day: mdshare_spend_trip gets one row (the first refusal/hit of the day), after
--      which every call by anyone but user #1 is refused until UTC midnight. The function returns
--      first_trip = true to exactly one caller per day, which writes the spend_cap_reached event and
--      the owner's Inbox alert (api/_lib/spend.js).
--   2. a PER-USER daily count per feature (mdshare_spend_user_day), only while calls < p_user_max.
--      User #1 (the owner) is never counted against a cap and never refused: his calls are still
--      recorded, so the day's total is the truth.
--   3. the ledger itself: est_micro is the ESTIMATED cost of the call in millionths of a US dollar,
--      computed by the caller from the real request size and the model's price (api/_lib/spend.js),
--      and rounded up. It is reserved BEFORE the provider is called, so concurrent callers can never
--      overshoot the cap: the lock serialises them and the check uses total + this call's estimate.
-- A "day" is the UTC date; counters reset by simply starting a new row, nothing is ever deleted.
-- Not SECURITY DEFINER: both functions run as the caller, and only service_role may call them.
-- mdshare_spend_user_day has no foreign key to mdshare_users on purpose (counters, no content): an
-- account delete never has to wait on it, and the rows can be purged by owner_id.
-- Applied with the Supabase management API by the agent (additive, per CLAUDE.md), after being
-- tested inside a rolled-back transaction.

CREATE TABLE IF NOT EXISTS mdshare_spend_feature_day (
  day           date    NOT NULL,
  feature       text    NOT NULL,
  calls         integer NOT NULL DEFAULT 0 CHECK (calls >= 0),
  est_micro     bigint  NOT NULL DEFAULT 0 CHECK (est_micro >= 0),
  denied_user   integer NOT NULL DEFAULT 0 CHECK (denied_user >= 0),
  denied_global integer NOT NULL DEFAULT 0 CHECK (denied_global >= 0),
  PRIMARY KEY (day, feature)
);
ALTER TABLE mdshare_spend_feature_day ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_spend_feature_day FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS mdshare_spend_user_day (
  owner_id  bigint  NOT NULL CHECK (owner_id >= 1),
  day       date    NOT NULL,
  feature   text    NOT NULL,
  calls     integer NOT NULL DEFAULT 0 CHECK (calls >= 0),
  est_micro bigint  NOT NULL DEFAULT 0 CHECK (est_micro >= 0),
  PRIMARY KEY (owner_id, day, feature)
);
ALTER TABLE mdshare_spend_user_day ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_spend_user_day FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS mdshare_spend_trip (
  day         date        PRIMARY KEY,
  tripped_at  timestamptz NOT NULL DEFAULT now(),
  total_micro bigint      NOT NULL CHECK (total_micro >= 0),
  cap_micro   bigint      NOT NULL CHECK (cap_micro > 0)
);
ALTER TABLE mdshare_spend_trip ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_spend_trip FROM anon, authenticated;

-- mdshare_reserve_spend(p_owner, p_feature, p_est_micro, p_user_max, p_cap_micro) -> jsonb
--   code 0 = reserved (recorded in the ledger), 1 = this user's daily cap for the feature,
--   2 = the global daily budget is used up (everyone but user #1), 3 = bad arguments (refused).
--   Always also: first_trip (true for exactly one call per UTC day), total_micro (today, after this
--   call when reserved), cap_micro, and for code 1 used + max.
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mdshare_reserve_spend' AND pronamespace = 'public'::regnamespace) THEN
    EXECUTE $fn$
      CREATE FUNCTION public.mdshare_reserve_spend(p_owner bigint, p_feature text, p_est_micro bigint, p_user_max integer, p_cap_micro bigint)
      RETURNS jsonb
      LANGUAGE plpgsql VOLATILE
      SET search_path = public, pg_temp
      AS $body$
      DECLARE
        v_day date := (now() AT TIME ZONE 'utc')::date;
        v_total bigint;
        v_tripped boolean;
        v_first boolean := false;
        v_used integer;
        v_rows integer;
      BEGIN
        IF p_owner IS NULL OR p_owner < 1
           OR p_feature IS NULL OR p_feature !~ '^[a-z][a-z0-9_]{0,39}$'
           OR p_est_micro IS NULL OR p_est_micro < 0 OR p_est_micro > 100000000
           OR p_user_max IS NULL OR p_user_max <= 0
           OR p_cap_micro IS NULL OR p_cap_micro <= 0 THEN
          RETURN jsonb_build_object('code', 3, 'first_trip', false);
        END IF;
        -- One reservation at a time, across every user and feature; released when the call ends.
        PERFORM pg_advisory_xact_lock(hashtext('mdshare_reserve_spend')::bigint);
        SELECT COALESCE(sum(est_micro), 0) INTO v_total FROM mdshare_spend_feature_day WHERE day = v_day;
        SELECT EXISTS (SELECT 1 FROM mdshare_spend_trip WHERE day = v_day) INTO v_tripped;

        IF p_owner <> 1 THEN
          IF v_tripped OR v_total + p_est_micro > p_cap_micro THEN
            IF NOT v_tripped THEN
              INSERT INTO mdshare_spend_trip (day, total_micro, cap_micro) VALUES (v_day, v_total, p_cap_micro)
                ON CONFLICT (day) DO NOTHING;
              GET DIAGNOSTICS v_rows = ROW_COUNT;
              v_first := v_rows > 0;
            END IF;
            INSERT INTO mdshare_spend_feature_day AS f (day, feature, denied_global) VALUES (v_day, p_feature, 1)
              ON CONFLICT (day, feature) DO UPDATE SET denied_global = f.denied_global + 1;
            RETURN jsonb_build_object('code', 2, 'first_trip', v_first, 'total_micro', v_total, 'cap_micro', p_cap_micro);
          END IF;
          INSERT INTO mdshare_spend_user_day AS u (owner_id, day, feature, calls, est_micro) VALUES (p_owner, v_day, p_feature, 1, p_est_micro)
            ON CONFLICT (owner_id, day, feature) DO UPDATE SET calls = u.calls + 1, est_micro = u.est_micro + EXCLUDED.est_micro
            WHERE u.calls < p_user_max
            RETURNING u.calls INTO v_used;
          IF v_used IS NULL THEN
            INSERT INTO mdshare_spend_feature_day AS f (day, feature, denied_user) VALUES (v_day, p_feature, 1)
              ON CONFLICT (day, feature) DO UPDATE SET denied_user = f.denied_user + 1;
            RETURN jsonb_build_object('code', 1, 'first_trip', false, 'max', p_user_max, 'total_micro', v_total, 'cap_micro', p_cap_micro);
          END IF;
        ELSE
          -- User #1: never counted against a cap, never refused; still recorded so the total is true.
          INSERT INTO mdshare_spend_user_day AS u (owner_id, day, feature, calls, est_micro) VALUES (p_owner, v_day, p_feature, 1, p_est_micro)
            ON CONFLICT (owner_id, day, feature) DO UPDATE SET calls = u.calls + 1, est_micro = u.est_micro + EXCLUDED.est_micro;
        END IF;

        INSERT INTO mdshare_spend_feature_day AS f (day, feature, calls, est_micro) VALUES (v_day, p_feature, 1, p_est_micro)
          ON CONFLICT (day, feature) DO UPDATE SET calls = f.calls + 1, est_micro = f.est_micro + EXCLUDED.est_micro;
        v_total := v_total + p_est_micro;
        -- Reaching the budget (not only exceeding it) turns the day off for everyone but user #1.
        IF v_total >= p_cap_micro AND NOT v_tripped THEN
          INSERT INTO mdshare_spend_trip (day, total_micro, cap_micro) VALUES (v_day, v_total, p_cap_micro)
            ON CONFLICT (day) DO NOTHING;
          GET DIAGNOSTICS v_rows = ROW_COUNT;
          v_first := v_rows > 0;
        END IF;
        RETURN jsonb_build_object('code', 0, 'first_trip', v_first, 'total_micro', v_total, 'cap_micro', p_cap_micro);
      END
      $body$
    $fn$;
  END IF;
END
$mig$;

-- mdshare_spend_report(p_day) -> jsonb: the owner's view (api/doc.js ?action=stats, user #1 only):
-- today's total and per-feature spend + refusals, the ten biggest users, the trip row, and the
-- last seven days' totals. Read-only (STABLE).
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mdshare_spend_report' AND pronamespace = 'public'::regnamespace) THEN
    EXECUTE $fn$
      CREATE FUNCTION public.mdshare_spend_report(p_day date)
      RETURNS jsonb
      LANGUAGE sql STABLE
      SET search_path = public, pg_temp
      AS $body$
        SELECT jsonb_build_object(
          'day', COALESCE(p_day, (now() AT TIME ZONE 'utc')::date),
          'total_micro', COALESCE((SELECT sum(est_micro) FROM mdshare_spend_feature_day WHERE day = COALESCE(p_day, (now() AT TIME ZONE 'utc')::date)), 0),
          'tripped_at', (SELECT tripped_at FROM mdshare_spend_trip WHERE day = COALESCE(p_day, (now() AT TIME ZONE 'utc')::date)),
          'features', COALESCE((SELECT jsonb_agg(jsonb_build_object('feature', feature, 'calls', calls, 'est_micro', est_micro, 'denied_user', denied_user, 'denied_global', denied_global) ORDER BY est_micro DESC, feature)
                                FROM mdshare_spend_feature_day WHERE day = COALESCE(p_day, (now() AT TIME ZONE 'utc')::date)), '[]'::jsonb),
          'top_users', COALESCE((SELECT jsonb_agg(jsonb_build_object('user_id', owner_id, 'calls', calls, 'est_micro', est_micro) ORDER BY est_micro DESC, owner_id)
                                 FROM (SELECT owner_id, sum(calls)::bigint AS calls, sum(est_micro)::bigint AS est_micro FROM mdshare_spend_user_day
                                       WHERE day = COALESCE(p_day, (now() AT TIME ZONE 'utc')::date) GROUP BY owner_id ORDER BY 3 DESC, 1 LIMIT 10) t), '[]'::jsonb),
          'recent_days', COALESCE((SELECT jsonb_agg(jsonb_build_object('day', day, 'est_micro', est_micro) ORDER BY day DESC)
                                   FROM (SELECT day, sum(est_micro)::bigint AS est_micro FROM mdshare_spend_feature_day
                                         WHERE day > COALESCE(p_day, (now() AT TIME ZONE 'utc')::date) - 7 AND day <= COALESCE(p_day, (now() AT TIME ZONE 'utc')::date) GROUP BY day) t), '[]'::jsonb)
        )
      $body$
    $fn$;
  END IF;
END
$mig$;

REVOKE ALL ON FUNCTION public.mdshare_reserve_spend(bigint, text, bigint, integer, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdshare_reserve_spend(bigint, text, bigint, integer, bigint) TO service_role;
REVOKE ALL ON FUNCTION public.mdshare_spend_report(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdshare_spend_report(date) TO service_role;

NOTIFY pgrst, 'reload schema';
