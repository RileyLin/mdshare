-- 019: Topics (Bookshelf v0, 2026-12-01). Owner-approved direction: LLM tagging over cognee for
-- v0 ("simple LLM tagging... owner chose this over cognee for v0"). Each document gets 1-3 topics
-- from a small, owner-scoped controlled vocabulary the tagger (api/_lib/topics.js) may extend only
-- by proposing a new slug/label pair, capped (MAX_TOPICS_PER_OWNER); beyond the cap a proposal
-- falls back to the catch-all "other" topic every owner is seeded with. The owner can rename or
-- merge topics in the Bookshelf UI (api/doc.js action=topicedit) without touching this schema.
-- Additive only: two new tables, no change to any existing one. RLS on, anon/authenticated
-- revoked, same shape as every sibling user table (invariant "migration-grants-locked"). NOT
-- APPLIED TO PRODUCTION BY THIS CHANGE, per the task's LOCAL ONLY instruction: written and
-- re-runnable, applied later (by the owner, or an agent with explicit go-ahead) with the Supabase
-- management API, the same way migration 018 was left unapplied.
--
--   1. mdshare_topics: one owner's vocabulary. `slug` is the stable identifier app code and
--      mdshare_doc_topics reference; `label` is the human-facing (often Chinese) name the owner
--      sees and can rename freely without touching any doc_topics row or re-tagging anything.
--      `is_seed` marks the starting vocabulary (api/_lib/topics.js SEED_TOPICS, v0.1-rebuilt from
--      a real sample of ~320 of Riley's titles -- 求职/AI 模型学习课/AWS 工作/创业想法/mdshare 产品/
--      OpenClaw agent 搭建/投资/生活财务 -- plus the always-present "other" catch-all) vs one the
--      tagger proposed or the owner added by hand.
--   2. mdshare_doc_topics: which documents (mdshare_pastes only, v0 -- diagrams/archify are not
--      tagged) carry which topics. `source` distinguishes an LLM tag from an owner override
--      (retag); `confidence` is the model's own 1-3 rank within that one document's answer (1 =
--      the topic it listed first), so the UI can show the strongest topic first without a second
--      model call. `doc_id` is NOT a foreign key to mdshare_pastes.id -- same pattern as
--      mdshare_reads.doc_id / mdshare_feedback.doc_id (migration 009): content ids are a shared
--      namespace across content tables, not owned by one table's FK.
CREATE TABLE IF NOT EXISTS mdshare_topics (
  id         text        PRIMARY KEY,            -- tpc_<nanoid>
  owner_id   bigint      NOT NULL REFERENCES mdshare_users (id),
  slug       text        NOT NULL,
  label      text        NOT NULL,
  is_seed    boolean     NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, slug)
);
ALTER TABLE mdshare_topics ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_topics FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS mdshare_doc_topics (
  doc_id     text        NOT NULL,
  owner_id   bigint      NOT NULL REFERENCES mdshare_users (id),
  topic_id   text        NOT NULL REFERENCES mdshare_topics (id) ON DELETE CASCADE,
  confidence smallint    NOT NULL DEFAULT 1 CHECK (confidence BETWEEN 1 AND 3),
  source     text        NOT NULL DEFAULT 'llm' CHECK (source IN ('llm', 'owner')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (doc_id, topic_id)
);
CREATE INDEX IF NOT EXISTS mdshare_doc_topics_owner_topic_idx ON mdshare_doc_topics (owner_id, topic_id);
CREATE INDEX IF NOT EXISTS mdshare_doc_topics_doc_idx ON mdshare_doc_topics (doc_id);
ALTER TABLE mdshare_doc_topics ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mdshare_doc_topics FROM anon, authenticated;
