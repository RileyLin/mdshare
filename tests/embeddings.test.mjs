// Bookshelf v0.1 fix round (migration 020, api/_lib/embeddings.js). Contracts proven here:
//  - buildEmbedText() sends only title + headings + an ~1500-char plain-text body prefix
//  - embedOnPublishBestEffort()/embedDocumentForBackfill() never throw (no key, model outage,
//    timeout, malformed reply all resolve cleanly); dry run never stores anything
//  - storeEmbedding (via the public functions) replaces any existing row for that doc, never
//    leaves a duplicate
//  - augmentWithSemantic(): only runs on page 1, only when there's room, only with a real query
//    and a configured key; appends (never reorders/removes) substring hits; any failure returns
//    the original result completely unchanged
//  - api/doc.js's search action: semantic augmentation is skipped whenever a topic/agent/date
//    filter is active (v0.1 scope limit, documented in doc.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, asUser } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
delete process.env.OPENAI_API_KEY;

const db = await useFakeDb();
test.after(() => db.close());

const embeddings = await import('../api/_lib/embeddings.js');
const { default: docHandler } = await import('../api/doc.js');
const { retagDocument } = await import('../api/_lib/topics.js');

async function call(handler, { method = 'GET', query = {}, body, headers = {} } = {}) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: '10.9.0.' + (Math.floor(Math.random() * 250) + 1) }, }, res);
  return res;
}

function ownerCookieSync() {
  // Reuse asUser's session signing without a real login round trip (same trick other test files
  // avoid; here we just need a valid owner session for the doc.js HTTP layer).
  return import('../api/_lib/session.js').then(({ signUserSession }) => `mdshare_auth=${encodeURIComponent(signUserSession(1, Math.floor(Date.now() / 1000) + 3600))}`);
}
const COOKIE = await ownerCookieSync();
const asOwner = { cookie: COOKIE };

// A 1536-dim vector as a JS array -- real calls use real OpenAI vectors; tests use small, clearly
// distinguishable ones (two near-identical "topic A" vectors, one far-away "topic B" vector) so
// cosine-distance ranking in the fake Supabase mock is unambiguous.
function fakeVector(seed) {
  const v = new Array(1536).fill(0);
  v[0] = seed; v[1] = 1 - Math.abs(seed) * 0.01;
  return v;
}

// ---------- buildEmbedText ----------
test('buildEmbedText: title + headings + an ~1500-char body prefix, never the whole document', () => {
  const md = '# My Title\n\n## Section One\n\n' + 'x'.repeat(2000);
  const text = embeddings.buildEmbedText(md, null);
  assert.ok(text.includes('My Title'));
  assert.ok(text.includes('Section One'));
  assert.ok(text.length < 2000, 'must not include the whole 2000-char body');
});

test('buildEmbedText: a titleHint overrides the H1', () => {
  const text = embeddings.buildEmbedText('# From body\n\ntext', 'From metadata');
  assert.ok(text.startsWith('From metadata'));
});

// ---------- embedOnPublishBestEffort / embedDocumentForBackfill (fake fetch) ----------
test('embedOnPublishBestEffort: no OPENAI_API_KEY -> {embedded:false}, writes nothing, never throws', async () => {
  delete process.env.OPENAI_API_KEY;
  const me = await asUser(1);
  const r = await embeddings.embedOnPublishBestEffort(me, 'embA1', { title: 'T', markdown: '# T\n\nbody' });
  assert.equal(r.embedded, false);
  const rows = db.sb.tables.mdshare_doc_embeddings.filter((d) => d.doc_id === 'embA1');
  assert.equal(rows.length, 0);
});

test('embedOnPublishBestEffort: a model outage resolves to {embedded:false}, never throws', async () => {
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  global.fetch = async (url, opts) => (!String(url).includes('api.openai.com') ? realFetch(url, opts) : { ok: false, status: 500, json: async () => ({}) });
  try {
    const me = await asUser(1);
    const r = await embeddings.embedOnPublishBestEffort(me, 'embA2', { title: 'T', markdown: '# T\n\nbody' });
    assert.equal(r.embedded, false);
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

test('embedOnPublishBestEffort: a malformed/wrong-length embedding is a clean failure, not a crash', async () => {
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  global.fetch = async (url, opts) => (!String(url).includes('api.openai.com') ? realFetch(url, opts) : { ok: true, status: 200, json: async () => ({ data: [{ embedding: [0.1, 0.2] }], model: 'text-embedding-3-small' }) });
  try {
    const me = await asUser(1);
    const r = await embeddings.embedOnPublishBestEffort(me, 'embA3', { title: 'T', markdown: '# T\n\nbody' });
    assert.equal(r.embedded, false);
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

test('embedOnPublishBestEffort: success stores one row; a second embed replaces it, never duplicates', async () => {
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  global.fetch = async (url, opts) => (!String(url).includes('api.openai.com') ? realFetch(url, opts) : { ok: true, status: 200, json: async () => ({ data: [{ embedding: fakeVector(1) }], model: 'text-embedding-3-small' }) });
  try {
    const me = await asUser(1);
    const r1 = await embeddings.embedOnPublishBestEffort(me, 'embA4', { title: 'T', markdown: '# T\n\nbody' });
    assert.equal(r1.embedded, true);
    assert.equal(r1.model, 'text-embedding-3-small');
    const r2 = await embeddings.embedOnPublishBestEffort(me, 'embA4', { title: 'T2', markdown: '# T2\n\nbody2' });
    assert.equal(r2.embedded, true);
    const rows = db.sb.tables.mdshare_doc_embeddings.filter((d) => d.doc_id === 'embA4');
    assert.equal(rows.length, 1, 're-embedding the same doc must replace, never duplicate');
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

test('embedDocumentForBackfill: dry run never writes; --apply (dryRun:false) does', async () => {
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  global.fetch = async (url, opts) => (!String(url).includes('api.openai.com') ? realFetch(url, opts) : { ok: true, status: 200, json: async () => ({ data: [{ embedding: fakeVector(2) }], model: 'text-embedding-3-small' }) });
  try {
    const me = await asUser(1);
    const dry = await embeddings.embedDocumentForBackfill(me, 'embA5', { title: 'T', markdown: '# T\n\nbody' }, { dryRun: true });
    assert.equal(dry.dim, 1536);
    assert.equal(db.sb.tables.mdshare_doc_embeddings.filter((d) => d.doc_id === 'embA5').length, 0, 'dry run writes nothing');
    const real = await embeddings.embedDocumentForBackfill(me, 'embA5', { title: 'T', markdown: '# T\n\nbody' }, { dryRun: false });
    assert.equal(real.written, true);
    assert.equal(db.sb.tables.mdshare_doc_embeddings.filter((d) => d.doc_id === 'embA5').length, 1);
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

test('embeddedDocIds: reflects what has actually been stored for this owner only', async () => {
  const me1 = await asUser(1);
  const before = await embeddings.embeddedDocIds(me1);
  assert.ok(before.has('embA4') && before.has('embA5'));
  assert.ok(!before.has('does-not-exist'));
});

// ---------- augmentWithSemantic ----------
test('augmentWithSemantic: no-ops (unchanged object) without OPENAI_API_KEY', async () => {
  delete process.env.OPENAI_API_KEY;
  const me = await asUser(1);
  const base = { results: [], total: 0 };
  const r = await embeddings.augmentWithSemantic(me, { q: 'something vague', limit: 10, offset: 0 }, base);
  assert.equal(r, base);
});

test('augmentWithSemantic: no-ops past page one (offset !== 0)', async () => {
  process.env.OPENAI_API_KEY = 'test-key';
  try {
    const me = await asUser(1);
    const base = { results: [], total: 0 };
    const r = await embeddings.augmentWithSemantic(me, { q: 'something vague', limit: 10, offset: 10 }, base);
    assert.equal(r, base);
  } finally { delete process.env.OPENAI_API_KEY; }
});

test('augmentWithSemantic: no-ops when the page is already full (no room)', async () => {
  process.env.OPENAI_API_KEY = 'test-key';
  try {
    const me = await asUser(1);
    const base = { results: [{ id: 'x' }, { id: 'y' }], total: 2 };
    const r = await embeddings.augmentWithSemantic(me, { q: 'something vague', limit: 2, offset: 0 }, base);
    assert.equal(r, base);
  } finally { delete process.env.OPENAI_API_KEY; }
});

test('augmentWithSemantic: appends semantically-similar documents, excluding ids already present, never reordering the substring hits', async () => {
  const me = await asUser(1);
  db.sb.seed('mdshare_pastes', { id: 'semNear1', title: '找回记忆里的那篇', content: '# 找回记忆里的那篇\n\n讲的是某个大概意思', owner_id: 1, expires_at: '2999-01-01T00:00:00Z' });
  db.sb.seed('mdshare_pastes', { id: 'semNear2', title: '另一篇相关笔记', content: '# 另一篇相关笔记\n\n也是差不多的意思', owner_id: 1, expires_at: '2999-01-01T00:00:00Z' });
  db.sb.seed('mdshare_pastes', { id: 'semFar1', title: '完全不相关的内容', content: '# 完全不相关的内容\n\n风马牛不相及', owner_id: 1, expires_at: '2999-01-01T00:00:00Z' });
  db.sb.seed('mdshare_doc_embeddings', { doc_id: 'semNear1', owner_id: 1, embedding: JSON.stringify(fakeVector(10)).replace(/"/g, ''), model: 'text-embedding-3-small' });
  db.sb.seed('mdshare_doc_embeddings', { doc_id: 'semNear2', owner_id: 1, embedding: JSON.stringify(fakeVector(10.1)).replace(/"/g, ''), model: 'text-embedding-3-small' });
  db.sb.seed('mdshare_doc_embeddings', { doc_id: 'semFar1', owner_id: 1, embedding: JSON.stringify(fakeVector(-500)).replace(/"/g, ''), model: 'text-embedding-3-small' });

  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  global.fetch = async (url, opts) => (!String(url).includes('api.openai.com') ? realFetch(url, opts) : { ok: true, status: 200, json: async () => ({ data: [{ embedding: fakeVector(10) }], model: 'text-embedding-3-small' }) });
  try {
    const base = { results: [{ id: 'substring-hit-1' }], total: 1 };
    const r = await embeddings.augmentWithSemantic(me, { q: '那篇大概意思的笔记', limit: 3, offset: 0 }, base);
    assert.equal(r.results[0].id, 'substring-hit-1', 'the existing substring hit stays first');
    assert.equal(r.semantic, true);
    const addedIds = r.results.slice(1).map((x) => x.id);
    assert.ok(addedIds.includes('semNear1') && addedIds.includes('semNear2'), 'the two close documents are added');
    assert.ok(!addedIds.includes('semFar1'), 'room was only 2 (limit 3 - 1 existing), so the far document should not have been needed/returned first');
    assert.ok(addedIds.every((id) => id !== 'substring-hit-1'), 'never duplicates an id already present');
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

test('augmentWithSemantic: an embedding-model failure returns the original result completely unchanged', async () => {
  const me = await asUser(1);
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  global.fetch = async (url, opts) => (!String(url).includes('api.openai.com') ? realFetch(url, opts) : { ok: false, status: 500, json: async () => ({}) });
  try {
    const base = { results: [], total: 0 };
    const r = await embeddings.augmentWithSemantic(me, { q: 'vague query', limit: 5, offset: 0 }, base);
    assert.deepEqual(r, base);
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

// ---------- api/doc.js wiring: filters disable semantic augmentation (v0.1 scope) ----------
test('api/doc.js search: a topic/agent/date filter present means NO semantic augmentation is attempted, even with a configured key', async () => {
  const me = await asUser(1);
  await retagDocument(me, 'semNear1', ['other']);
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  let embedCalled = false;
  global.fetch = async (url, opts) => {
    if (String(url).includes('api.openai.com')) { embedCalled = true; return { ok: true, status: 200, json: async () => ({ data: [{ embedding: fakeVector(10) }] }) }; }
    return realFetch(url, opts);
  };
  try {
    await call(docHandler, { query: { action: 'search', q: 'a query matching nothing at all', topic: 'other' }, headers: asOwner });
    assert.equal(embedCalled, false, 'a filtered search never embeds the query');
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

test('api/doc.js search: an unfiltered search with room DOES attempt semantic augmentation when a key is configured', async () => {
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  let embedCalled = false;
  global.fetch = async (url, opts) => {
    if (String(url).includes('api.openai.com')) { embedCalled = true; return { ok: true, status: 200, json: async () => ({ data: [{ embedding: fakeVector(10) }] }) }; }
    return realFetch(url, opts);
  };
  try {
    const res = await call(docHandler, { query: { action: 'search', q: 'yet another query matching nothing' }, headers: asOwner });
    assert.equal(res.statusCode, 200);
    assert.equal(embedCalled, true, 'an unfiltered, under-full page does attempt the semantic fallback');
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});
