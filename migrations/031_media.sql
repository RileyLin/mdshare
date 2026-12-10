-- 031: media (images/video) stored in a private Supabase Storage bucket, referenced from Markdown
-- via `media:<id>` and the new `:::gallery`/`:::video` blocks (projects/mdshare/media-2026-12-09).
-- Additive only: one new table, no change to any existing one. Applied via the Supabase
-- management API by the agent (same as every migration since 018) *before* the app code that
-- selects/inserts these columns is deployed.
--
-- `storage_path`: the object's path inside the `mdshare-media` bucket (api/_lib/storage.js is the
-- only writer of that bucket). Never user-controlled text -- api/_lib/media.js builds it from the
-- row's own id plus a server-chosen extension, so there is no path-traversal surface here (see
-- ADVERSARIAL.md "path traversal").
-- `status`: 'pending' (signed upload URL issued, finalize not yet called or bytes failed
-- verification) -> 'ready' (finalize verified the real bytes: magic number, size, allowlisted
-- mime). A 'pending' row older than 24h is an orphan (scripts/purge-orphaned-media.mjs, hourly
-- GitHub Action) -- nothing ever serves a 'pending' row (api/_lib/media.js's serve path only ever
-- selects status='ready').
-- `doc_id`: nullable -- an upload can be finalized before the agent/CLI knows which document will
-- reference it (mdshare-kit upload). Not a foreign key: mdshare_pastes/_diagrams/_archify are
-- three different tables and a doc_id is only ever used for the "delete this doc's media"
-- cascade and the orphan purge's "was this ever attached" check -- a dangling doc_id after its
-- document was deleted is harmless (the row itself is also deleted by that same cascade; see
-- api/_lib/media.js deleteMediaForDoc(), called from api/share.js's DELETE handler) and never
-- granted bytes to render.js/blocks.js, which authorize purely through isVisible() on the row
-- the current page is already fetching, never through doc_id.
-- `sha256`: hex of the FINALIZED bytes (api/_lib/media-sniff.js), recorded so a client that lost
-- its own copy can tell two uploads with the same id aren't about to silently diverge, and so a
-- support/abuse investigation can de-duplicate without re-downloading from storage.
-- Single writer (api/_lib/media.js, mirroring the "one allowlisted writer" shape mdshare_rules/
-- mdshare_doc_structure/mdshare_inline_cards already use) -- no other module ever touches this
-- table directly. RLS enabled with no anon/authenticated grants (invariant
-- "migration-grants-locked"); the app uses only the service key.

CREATE TABLE IF NOT EXISTS mdshare_media (
  id            text        PRIMARY KEY,
  owner_id      bigint      NOT NULL REFERENCES mdshare_users (id),
  doc_id        text,
  storage_path  text        NOT NULL,
  mime          text        NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/webm')),
  bytes         bigint      NOT NULL CHECK (bytes > 0),
  width         integer     CHECK (width IS NULL OR width > 0),
  height        integer     CHECK (height IS NULL OR height > 0),
  duration_ms   integer     CHECK (duration_ms IS NULL OR duration_ms > 0),
  sha256        text        CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  status        text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  finalized_at  timestamptz
);
ALTER TABLE mdshare_media ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_media FROM anon, authenticated;

-- Every scoped query filters owner_id first (api/_lib/tenant.js); the owner's "how much have I
-- used" quota sum (api/_lib/media.js) only ever counts status='ready' rows for one owner.
CREATE INDEX IF NOT EXISTS mdshare_media_owner_idx   ON mdshare_media (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS mdshare_media_doc_idx     ON mdshare_media (doc_id) WHERE doc_id IS NOT NULL;
-- The orphan purge's own scan: pending rows past the 24h window, oldest first, bounded by owner
-- is unnecessary there (it is a maintenance job using the service key directly, not a per-owner
-- scoped read) -- see scripts/purge-orphaned-media.mjs.
CREATE INDEX IF NOT EXISTS mdshare_media_pending_idx ON mdshare_media (created_at) WHERE status = 'pending';

NOTIFY pgrst, 'reload schema';
