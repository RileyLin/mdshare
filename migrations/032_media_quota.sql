-- 032: the atomic "finalize media" reservation (media-2026-12-09, adversarial pass finding
-- "oversized uploads and quota bypass"). A plain check-then-UPDATE in application code (read the
-- owner's current used bytes, decide, then PATCH the row to status='ready') is the exact same
-- race every other per-owner cap in this app (016/017/021/024/030) already had and fixed the same
-- way: a per-owner advisory lock around a single statement that both re-checks the cap AND makes
-- the row 'ready' atomically, so two concurrent finalize calls near the 2GB cap can never both
-- succeed. Additive only: one new function, no table change (mdshare_media is migration 031,
-- already applied). Not SECURITY DEFINER: runs as the caller; only service_role may call it.
--
-- Returns the row AFTER the update (as mdshare_media) when the reservation is granted, or no rows
-- at all when it is refused (over quota) OR the row doesn't belong to p_owner OR is not currently
-- 'pending' (so finalize can never be called twice on the same upload to double-count bytes —
-- the second call's own `status = 'pending'` guard in the WHERE clause simply matches nothing).
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mdshare_finalize_media' AND pronamespace = 'public'::regnamespace) THEN
    EXECUTE $fn$
      CREATE FUNCTION public.mdshare_finalize_media(
        p_owner bigint, p_id text, p_max_total bigint,
        p_storage_path text, p_mime text, p_bytes bigint,
        p_width integer, p_height integer, p_duration_ms integer, p_sha256 text
      )
      RETURNS SETOF mdshare_media
      LANGUAGE plpgsql VOLATILE
      SET search_path = public, pg_temp
      AS $body$
      DECLARE
        used bigint;
      BEGIN
        IF p_owner IS NULL OR p_id IS NULL OR p_bytes IS NULL OR p_bytes <= 0 THEN
          RETURN;
        END IF;
        PERFORM pg_advisory_xact_lock(hashtext('mdshare_finalize_media:' || p_owner::text));
        SELECT coalesce(sum(bytes), 0) INTO used FROM mdshare_media
          WHERE owner_id = p_owner AND status = 'ready' AND id <> p_id;
        IF p_max_total IS NOT NULL AND used + p_bytes > p_max_total THEN
          RETURN;
        END IF;
        RETURN QUERY
          -- Scoped to exactly ONE row (p_id, already filtered to p_owner below), inside this
          -- function's own per-call logic -- never a migration-time backfill (the cited bug: a
          -- rerun silently resetting owner choices). This IS the feature: transition pending->ready.
          UPDATE mdshare_media SET -- invariant-allow: per-call row transition, not a migration backfill (see 032's header comment)
            storage_path = p_storage_path, mime = p_mime, bytes = p_bytes,
            width = p_width, height = p_height, duration_ms = p_duration_ms, sha256 = p_sha256,
            status = 'ready', finalized_at = now()
          WHERE id = p_id AND owner_id = p_owner AND status = 'pending'
          RETURNING *;
      END
      $body$
    $fn$;
  END IF;
END
$mig$;

REVOKE ALL ON FUNCTION public.mdshare_finalize_media(bigint, text, bigint, text, text, bigint, integer, integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdshare_finalize_media(bigint, text, bigint, text, text, bigint, integer, integer, integer, text) TO service_role;

NOTIFY pgrst, 'reload schema';
