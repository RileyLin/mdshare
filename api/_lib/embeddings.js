// api/_lib/embeddings.js — Bookshelf v0.1 fix round (2026-12-01): semantic search over owner
// documents (migration 020). The only module that reads or writes mdshare_doc_embeddings (same
// "one allowlisted writer" shape as api/_lib/topics.js / mdshare_topics, api/_lib/skins.js /
// mdshare_skins -- "embeddings-single-writer-and-no-second-db-fetch" is this pattern's check).
//
// Data flow to OpenAI, stated plainly (same framing as topics.js's own header, REPORT.md repeats
// it): to EMBED a document (on publish, and in the backfill script), ONLY title + headings + the
// first ~1,500 characters of its plain-text body leave this server (buildEmbedText() below) --
// never the whole document. To SEARCH, only the query text the owner typed leaves this server, as
// an embeddings call -- never any document content. Both calls use OpenAI's
// text-embedding-3-small (1536 dimensions); the resulting VECTOR (not the text) is what reaches
// Supabase, and only Supabase's response (ranked ids/titles/excerpts of the owner's OWN documents)
// comes back. Best-effort throughout: a missing key, timeout, or malformed reply means "no
// semantic results" (search falls back to substring-only) or "not embedded yet" (publish/backfill)
// -- never a thrown error, never a failed or delayed publish or search.
import { insertOwned, deleteOwnedWhere, selectOwned, uidOf } from './tenant.js';
import { plainText, snippetFor } from './search.js';

export const EMBED_MODEL = 'text-embedding-3-small';
export const EMBED_DIM = 1536;
export const BODY_CHARS_FOR_EMBED = 1500; // task brief: "title + headings + first ~1,500 chars"
const TIMEOUT_MS = 12000;

class EmbedError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

// ---------- What leaves this server to EMBED a document (see the file-top comment) ----------
export function buildEmbedText(markdown, titleHint) {
  const src = String(markdown || '');
  const h1 = src.match(/^#\s+(.+)$/m);
  const headings = [...src.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => m[1].trim()).filter(Boolean).slice(0, 20);
  const bodyPrefix = plainText(src).slice(0, BODY_CHARS_FOR_EMBED);
  const title = ((titleHint && titleHint.trim()) || (h1 ? h1[1].trim() : '') || headings[0] || bodyPrefix.slice(0, 80) || 'Untitled').slice(0, 200);
  return [title, headings.join(' / '), bodyPrefix].filter(Boolean).join('\n\n');
}

// ---------- OpenAI embeddings call (fetch-based; unit tests stub global.fetch, same convention as
// api/_lib/topics.js's callTagger) ----------
async function embedOnce(text) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new EmbedError('offline', 'OpenAI is not configured on this server.');
  const url = `${process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1'}/embeddings`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  timer.unref?.();
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: EMBED_MODEL, input: String(text || '').slice(0, 8000) }),
      signal: controller.signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw new EmbedError('timeout', 'The embedding model timed out.');
    throw new EmbedError('offline', 'Could not reach the embedding model.');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new EmbedError('model', `Embedding model error (${res.status}).`);
  const body = await res.json().catch(() => null);
  const vector = body?.data?.[0]?.embedding;
  if (!Array.isArray(vector) || vector.length !== EMBED_DIM) throw new EmbedError('model', 'The embedding model returned something unusable.');
  return { vector, model: body.model || EMBED_MODEL, usage: body.usage || null };
}

// pgvector's text input format for a `vector(n)` column: "[0.1,0.2,...]" -- sent as a JSON STRING
// (not a JS array) so PostgREST casts it via the column's own type, never an app-side cast.
function vectorLiteral(vector) {
  return `[${vector.join(',')}]`;
}

// ---------- Writing one document's embedding ----------
async function storeEmbedding(me, docId, vector, model) {
  await deleteOwnedWhere('mdshare_doc_embeddings', me, `doc_id=eq.${encodeURIComponent(docId)}`);
  return insertOwned('mdshare_doc_embeddings', me, { doc_id: docId, embedding: vectorLiteral(vector), model }, { returning: true });
}

// The publish-time hook (api/share.js), mirroring tagOnPublishBestEffort() exactly: never throws,
// resolves to {embedded:false} for any failure (no key, model outage, timeout, malformed reply).
export async function embedOnPublishBestEffort(me, docId, { title, markdown }) {
  if (!process.env.OPENAI_API_KEY) return { embedded: false, reason: 'not configured' };
  try {
    const text = buildEmbedText(markdown, title);
    const { vector, model } = await embedOnce(text);
    await storeEmbedding(me, docId, vector, model);
    return { embedded: true, model };
  } catch (e) {
    return { embedded: false, reason: e?.message || 'unknown error' };
  }
}

// The backfill script's per-document call (scripts/backfill-embeddings.mjs) -- same path, explicit
// so the script's dry-run can report what WOULD be written without actually storing anything.
export async function embedDocumentForBackfill(me, docId, { title, markdown }, { dryRun } = {}) {
  const text = buildEmbedText(markdown, title);
  const { vector, model } = await embedOnce(text);
  if (dryRun) return { docId, model, dim: vector.length };
  await storeEmbedding(me, docId, vector, model);
  return { docId, model, dim: vector.length, written: true };
}

// Which of this owner's documents already have an embedding (backfill candidate exclusion; one
// selectOwned, same shape as topics.js's docIdsForTopic()).
export async function embeddedDocIds(me) {
  const rows = await selectOwned('mdshare_doc_embeddings', me, 'select=doc_id&limit=10000');
  return new Set(rows.map((r) => r.doc_id));
}

// ---------- Semantic search (the one Supabase call this module makes; "embeddings-single-writer-
// and-no-second-db-fetch" pins this to exactly one Supabase URL, the literal rpc call below) ----
async function semanticSearchRpc(me, embeddingLiteral, { limit, excludeIds }) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/mdshare_semantic_search_owned`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_owner: uidOf(me), q_embedding: embeddingLiteral, lim: limit, exclude_ids: excludeIds }),
  });
  if (!res.ok) return { dbError: true };
  const rows = await res.json().catch(() => null);
  return Array.isArray(rows) ? { rows } : { dbError: true };
}

const toResult = (r, q) => ({
  id: r.id,
  title: r.title || 'Untitled',
  snippet: snippetFor(r.excerpt, q),
  created_at: r.created_at || null,
  kept: r.pinned === true || (typeof r.expires_at === 'string' && r.expires_at >= '2099'),
  is_public: r.is_public === true,
  expires_at: r.expires_at || null,
  kind: 'paste',
  url: `/v/${encodeURIComponent(r.id)}`,
  semantic: true,
});

// Fills the remaining room in a substring search result with semantically-similar documents, when
// there IS room (the page isn't already full) and semantic search is configured. Exact phrase
// hits always come first (unchanged, from api/_lib/search.js): this only APPENDS, never reorders
// or removes a substring hit, and never makes a second call when the page is already full (no
// embedding call for a query that already found plenty). Best-effort: any failure (no key, model
// outage, timeout, malformed reply) returns `searchResult` completely unchanged.
//
// v0.1 scope, stated plainly: only page one (offset === 0) is augmented -- paging INTO the
// semantic tail is not implemented (same "a v0 shape, not a bug" framing as search.js's own
// documented topic/agent/date filter limitation). A query under 2 characters is never embedded
// (not worth the call; substring search already covers it or returns nothing meaningful either
// way).
export async function augmentWithSemantic(me, { q, limit, offset }, searchResult) {
  if (offset !== 0 || !process.env.OPENAI_API_KEY) return searchResult;
  const room = limit - (searchResult.results?.length || 0);
  if (room <= 0 || String(q || '').trim().length < 2) return searchResult;
  try {
    const { vector } = await embedOnce(String(q).trim());
    const excludeIds = (searchResult.results || []).map((r) => r.id);
    const r = await semanticSearchRpc(me, vectorLiteral(vector), { limit: room, excludeIds });
    if (r.dbError || !r.rows?.length) return searchResult;
    const extra = r.rows.map((row) => toResult(row, q));
    return { ...searchResult, results: [...(searchResult.results || []), ...extra], total: (searchResult.total || 0) + extra.length, semantic: true };
  } catch {
    return searchResult;
  }
}
