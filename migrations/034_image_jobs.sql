-- 034: server-side AI illustrations (server-image-2026-12-11). Additive only, safe to re-run: one new
-- table + one atomic function. Applied with the Supabase management API before the code that uses it
-- ships (same precedent as 033); nothing reads it until the release.
--
--   mdshare_image_jobs: one row per `generate_image` request. api/_lib/image-gen.js is the only writer
--   (through api/_lib/tenant.js). It is the quota ledger, the cache and the per-call cost record:
--     status      pending -> ready (an image is stored as the user's media) | failed (no image; the
--                 Monid run did not produce a billed image) | stale (ready, but its media was deleted,
--                 so the same request may generate again) | lost (the provider billed the run but we could not
--                 keep the picture, e.g. the user's media space is full: it STILL counts against the quota,
--                 so a full media quota cannot be used to burn provider money for free)
--     cache_key   sha256 of (prompt, style, aspect, default model): identical requests share one job
--     model       the model of the attempt that is running / produced the image
--     cost_usd    what Monid billed for the run (run.cost.value), 0 for failed jobs
--     period_*    UTC month ('YYYY-MM') and day ('YYYY-MM-DD') the job was created in
--   A job stops counting against the quota the moment its status becomes 'failed'; there is no
--   separate counter to keep in sync, so a refund can neither be missed nor applied twice.
--   RLS on, no anon/authenticated grants (invariant "migration-grants-locked").
--
--   mdshare_start_image_job(...): ONE statement under a per-owner advisory lock (the shape of 017's
--   mdshare_reserve_skin_generate and 030's inline-card reservation): an existing pending/ready job with
--   the same cache_key is returned as a hit and counts nothing; otherwise the owner's non-failed jobs in
--   this UTC month and day are counted, refused when over the caps, else the job row is inserted.
--   p_max_month NULL means unlimited and is accepted for owner 1 only (G2); anyone else gets an error,
--   so a caller that forgets the limit can never create an unlimited user. Returns jsonb
--   {result: 'hit' | 'created' | 'month_cap' | 'day_cap', job_id, status, used_month, used_day}.
--   Not SECURITY DEFINER; only service_role may call it.

CREATE TABLE IF NOT EXISTS mdshare_image_jobs (
  id            text        PRIMARY KEY,
  owner_id      bigint      NOT NULL REFERENCES mdshare_users (id),
  status        text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed', 'stale', 'lost')),
  cache_key     text        NOT NULL CHECK (cache_key ~ '^[0-9a-f]{64}$'),
  style         text        NOT NULL CHECK (style IN ('ink', 'oil', 'paper')),
  aspect        text        NOT NULL CHECK (aspect IN ('16:9', '1:1', '4:3', '3:4', '9:16')),
  prompt        text        NOT NULL CHECK (char_length(prompt) BETWEEN 1 AND 1000),
  alt           text,
  doc_id        text,
  model         text        NOT NULL,
  attempt       smallint    NOT NULL DEFAULT 1,
  run_id        text,
  cost_usd      numeric(10, 6) NOT NULL DEFAULT 0,
  media_id      text,
  error_code    text,
  error_message text,
  seconds       numeric(8, 2),
  period_month  text        NOT NULL,
  period_day    text        NOT NULL,
  claim_at      timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE mdshare_image_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_image_jobs FROM anon, authenticated;

CREATE INDEX IF NOT EXISTS mdshare_image_jobs_owner_month_idx ON mdshare_image_jobs (owner_id, period_month);
CREATE INDEX IF NOT EXISTS mdshare_image_jobs_owner_day_idx ON mdshare_image_jobs (owner_id, period_day);
-- Identical requests share one job: at most one pending-or-ready job per (owner, cache_key).
CREATE UNIQUE INDEX IF NOT EXISTS mdshare_image_jobs_cache_uniq ON mdshare_image_jobs (owner_id, cache_key) WHERE status IN ('pending', 'ready');
CREATE INDEX IF NOT EXISTS mdshare_image_jobs_created_idx ON mdshare_image_jobs (created_at);

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mdshare_start_image_job' AND pronamespace = 'public'::regnamespace) THEN
    EXECUTE $fn$
      CREATE FUNCTION public.mdshare_start_image_job(
        p_owner bigint, p_id text, p_cache_key text, p_style text, p_aspect text, p_prompt text, p_alt text,
        p_doc_id text, p_model text, p_max_month integer, p_max_day integer
      )
      RETURNS jsonb
      LANGUAGE plpgsql VOLATILE
      SET search_path = public, pg_temp
      AS $body$
      DECLARE
        m text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
        d text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD');
        existing record;
        used_m integer;
        used_d integer;
      BEGIN
        IF p_owner IS NULL OR p_id IS NULL OR p_cache_key IS NULL OR p_max_day IS NULL OR p_max_day <= 0 THEN
          RAISE EXCEPTION 'mdshare_start_image_job: owner, id, cache key and a positive daily cap are required';
        END IF;
        IF p_max_month IS NULL AND p_owner <> 1 THEN
          RAISE EXCEPTION 'mdshare_start_image_job: only user 1 may be unlimited';
        END IF;
        IF p_max_month IS NOT NULL AND p_max_month <= 0 THEN
          RAISE EXCEPTION 'mdshare_start_image_job: the monthly cap must be positive';
        END IF;
        PERFORM pg_advisory_xact_lock(hashtext('mdshare_start_image_job:' || p_owner::text));
        SELECT id, status INTO existing FROM mdshare_image_jobs
          WHERE owner_id = p_owner AND cache_key = p_cache_key AND status IN ('pending', 'ready')
          ORDER BY created_at DESC LIMIT 1;
        IF FOUND THEN
          RETURN jsonb_build_object('result', 'hit', 'job_id', existing.id, 'status', existing.status);
        END IF;
        SELECT count(*) INTO used_m FROM mdshare_image_jobs WHERE owner_id = p_owner AND period_month = m AND status <> 'failed';
        SELECT count(*) INTO used_d FROM mdshare_image_jobs WHERE owner_id = p_owner AND period_day = d AND status <> 'failed';
        IF p_max_month IS NOT NULL AND used_m >= p_max_month THEN
          RETURN jsonb_build_object('result', 'month_cap', 'used_month', used_m, 'used_day', used_d);
        END IF;
        IF used_d >= p_max_day THEN
          RETURN jsonb_build_object('result', 'day_cap', 'used_month', used_m, 'used_day', used_d);
        END IF;
        INSERT INTO mdshare_image_jobs (id, owner_id, status, cache_key, style, aspect, prompt, alt, doc_id, model, period_month, period_day)
          VALUES (p_id, p_owner, 'pending', p_cache_key, p_style, p_aspect, p_prompt, p_alt, p_doc_id, p_model, m, d);
        RETURN jsonb_build_object('result', 'created', 'job_id', p_id, 'status', 'pending', 'used_month', used_m + 1, 'used_day', used_d + 1);
      END
      $body$
    $fn$;
  END IF;
END
$mig$;

REVOKE ALL ON FUNCTION public.mdshare_start_image_job(bigint, text, text, text, text, text, text, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdshare_start_image_job(bigint, text, text, text, text, text, text, text, text, integer, integer) TO service_role;

NOTIFY pgrst, 'reload schema';
