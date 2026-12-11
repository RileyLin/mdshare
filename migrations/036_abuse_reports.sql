-- 036: abuse reports on public pages (projects/mdshare/launch-2026-12-11/p2-abuse). Additive only,
-- safe to re-run: one new table, three indexes, no change to any existing one. Apply before the app
-- code that inserts into it ships (035 is left free for the other launch workers; 034 is
-- server-image's).
--
-- Who owns a row: the SITE OWNER (user #1), the person who receives reports and decides. An
-- anonymous reporter inserts it through tenant.js's insert-only principal; only user #1's own
-- session ever reads it (api/_lib/tenant.js openAbuseReports()). `author_id` is the reported
-- document's own owner at report time (the kill switch needs it); not a foreign key, because the
-- account may be deleted later and the report should survive that.
-- No raw IP address is stored: `ip_hash` is a keyed HMAC of the reporter's address (IPv6 collapsed to
-- its /64), enough to count DISTINCT reporters and to rate-limit, not enough to recover the address.
-- `status`: open -> taken_down (owner clicked Unpublish) | auto_unpublished (3 distinct IPs in 24h)
-- | dismissed (owner decided the page is fine). Only 'open' rows count toward the threshold.
-- Single writer (api/_lib/abuse.js, through the four abuse functions in tenant.js). RLS on, no
-- anon/authenticated grants (invariant "migration-grants-locked"); the app uses only the service key.
CREATE TABLE IF NOT EXISTS mdshare_abuse_reports (
  id          text        PRIMARY KEY,
  owner_id    bigint      NOT NULL REFERENCES mdshare_users (id),
  doc_kind    text        NOT NULL CHECK (doc_kind IN ('paste', 'diagram', 'archify')),
  doc_id      text        NOT NULL CHECK (length(doc_id) <= 64),
  author_id   bigint,
  reason      text        NOT NULL CHECK (reason IN ('spam', 'phishing', 'illegal', 'harassment', 'other')),
  note        text        CHECK (note IS NULL OR length(note) <= 500),
  ip_hash     text        NOT NULL CHECK (length(ip_hash) <= 64),
  status      text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'taken_down', 'auto_unpublished', 'dismissed')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  handled_at  timestamptz
);
ALTER TABLE mdshare_abuse_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_abuse_reports FROM anon, authenticated;

-- The owner's Inbox (newest first), the per-document threshold count, and the per-IP daily cap.
CREATE INDEX IF NOT EXISTS mdshare_abuse_reports_owner_idx ON mdshare_abuse_reports (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS mdshare_abuse_reports_doc_idx   ON mdshare_abuse_reports (doc_kind, doc_id, created_at DESC);
CREATE INDEX IF NOT EXISTS mdshare_abuse_reports_ip_idx    ON mdshare_abuse_reports (ip_hash, created_at DESC);
-- One OPEN report per reporter (keyed hash) per document: parallel posts of the same report, which the
-- application's check-then-insert cannot stop, collapse into one row instead of flooding the Inbox and the
-- 200-row threshold window (adversarial review 2026-12-12).
CREATE UNIQUE INDEX IF NOT EXISTS mdshare_abuse_reports_one_open_uniq ON mdshare_abuse_reports (ip_hash, doc_kind, doc_id) WHERE status = 'open';

NOTIFY pgrst, 'reload schema';
