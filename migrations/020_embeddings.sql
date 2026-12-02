-- 020: Semantic search (Bookshelf v0.1 fix round, 2026-12-01). Fixes the find-again benchmark's
-- real gap (benchmark/REPORT.md: 0/3 "I remember the gist, not the words" queries found anything,
-- because substring search -- old or new -- cannot match a phrase that isn't actually present).
-- Additive only, same shape as 019: one new table, indexes, one new read-only function, each
-- created only if absent; NOT applied to production by this change (LOCAL ONLY, per the task).
--
-- pgvector is ALREADY INSTALLED on this Supabase project (checked read-only before writing this:
-- `select * from pg_extension where extname='vector'` -> 0.8.0, in the `public` schema, which is
-- already on every function's search_path here -- no schema-qualification needed, unlike
-- pg_trgm's `extensions.gin_trgm_ops` in migration 011). CREATE EXTENSION IF NOT EXISTS below is
-- therefore a no-op on this project and only a safety net for a future project where it is not.
--
--   1. mdshare_doc_embeddings: one embedding per document (api/_lib/embeddings.js is the only
--      module that reads or writes it -- same "one allowlisted writer" shape as topics.js/
--      mdshare_topics, skins.js/mdshare_skins). `doc_id` is NOT a foreign key to mdshare_pastes.id
--      -- same shared-id-namespace pattern as mdshare_doc_topics.doc_id (019) and
--      mdshare_reads.doc_id (009). `model`/`dim` are stored alongside the vector so a FUTURE
--      embedding-model change can tell old rows apart instead of silently comparing incompatible
--      vectors (text-embedding-3-small is 1536-dim; a different model would need a new column or
--      a backfill, not a silent mix, but recording the model now makes that decision auditable
--      later rather than archaeological).
--   2. An HNSW cosine-distance index (pgvector >=0.5; this project has 0.8.0) so a semantic search
--      over ~1,700+ documents stays fast without a sequential scan.
--   3. mdshare_semantic_search_owned(p_owner, q_embedding, lim, exclude_ids): ranks this owner's
--      ALIVE documents by cosine distance to a query embedding, excluding ids the caller already
--      has from the trigram pass (api/_lib/search.js's mdshare_search_owned, migration 013, is
--      UNTOUCHED by this migration and this feature -- invariant "search-no-filter-injection"
--      requires exactly one fetch() in that file, so the semantic merge happens in a NEW module,
--      api/_lib/embeddings.js, with its OWN rpc call, never inside search.js). A NULL/absent
--      q_embedding is never passed by the app (api/_lib/embeddings.js only calls this function
--      when it already has a real embedding); the parameter has no default for the same reason
--      migration 013's p_owner has none -- a caller that forgets it should fail, not silently
--      match nothing.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS mdshare_doc_embeddings (
  doc_id     text        PRIMARY KEY,
  owner_id   bigint      NOT NULL REFERENCES mdshare_users (id),
  embedding  vector(1536) NOT NULL,
  model      text        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mdshare_doc_embeddings_owner_idx ON mdshare_doc_embeddings (owner_id);
CREATE INDEX IF NOT EXISTS mdshare_doc_embeddings_hnsw_idx ON mdshare_doc_embeddings
  USING hnsw (embedding vector_cosine_ops);
ALTER TABLE mdshare_doc_embeddings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_doc_embeddings FROM anon, authenticated;

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'mdshare_semantic_search_owned' AND pronamespace = 'public'::regnamespace) THEN
    EXECUTE $fn$
      CREATE FUNCTION public.mdshare_semantic_search_owned(p_owner bigint, q_embedding vector(1536), lim integer DEFAULT 10, exclude_ids text[] DEFAULT '{}')
      RETURNS TABLE (id text, title text, created_at timestamptz, expires_at timestamptz, pinned boolean,
                     is_public boolean, excerpt text, distance double precision)
      LANGUAGE sql STABLE
      SET search_path = public, pg_temp
      AS $body$
        SELECT p.id, p.title, p.created_at, p.expires_at, p.pinned, p.is_public,
               substr(p.content, 1, 720) AS excerpt,
               e.embedding <=> q_embedding AS distance
        FROM mdshare_doc_embeddings e
        JOIN mdshare_pastes p ON p.id = e.doc_id AND p.owner_id = e.owner_id
        WHERE e.owner_id = p_owner
          AND NOT (p.id = ANY (coalesce(exclude_ids, '{}')))
          AND (p.pinned IS TRUE OR p.expires_at IS NULL OR p.expires_at > now())
        ORDER BY e.embedding <=> q_embedding ASC
        LIMIT least(greatest(coalesce(lim, 10), 1), 50)
      $body$
    $fn$;
  END IF;
END
$mig$;

REVOKE ALL ON FUNCTION public.mdshare_semantic_search_owned(bigint, vector, integer, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mdshare_semantic_search_owned(bigint, vector, integer, text[]) TO service_role;

NOTIFY pgrst, 'reload schema';
