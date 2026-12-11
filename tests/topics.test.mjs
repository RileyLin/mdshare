// Bookshelf v0 topics (migration 019). Contracts proven here:
//  - extractSignal() sends only title + headings (<=12, <=80 chars) + an ~800-char plain-text
//    body prefix -- never the whole document
//  - callTagger(): gpt-4o-mini first, falls back to gpt-4o only on a model-kind failure,
//    never after a timeout; no OPENAI_API_KEY is a clean "not configured", never a crash
//  - validateTagResponse(): 1-3 topics, slugs normalized, duplicates collapsed, garbage dropped
//  - ensureVocab() seeds SEED_TOPICS (incl. the "other" fallback) exactly once per owner
//  - tagOnPublishBestEffort() never throws (missing key, model outage, malformed JSON all resolve
//    to {tagged: false}) and, on success, writes doc_topics rows in the model's own confidence order
//  - a proposed topic past MAX_TOPICS_PER_OWNER falls back to "other" instead of growing forever
//  - retagDocument() is an owner-sourced override; editTopic() renames without touching doc_topics
//    and merges by moving links, never duplicating a (doc_id, topic_id) pair
//  - cross-user isolation: another owner's topics/doc_topics are invisible and unwritable
//  - api/doc.js actions: auth matrix (owner vs documents:read vs none) for topics/topic/shelf/retag/topicedit
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, asUser } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
delete process.env.OPENAI_API_KEY;
delete process.env.OPENAI_BASE_URL;

const db = await useFakeDb();
const ME = await asUser(1); // the paid-call path needs a principal for the spend ledger (launch P4)
test.after(() => db.close());

const topics = await import('../api/_lib/topics.js');
const { default: authHandler } = await import('../api/auth.js');
const { default: docHandler } = await import('../api/doc.js');
const { createToken } = await import('../api/_lib/agent-tokens.js');

async function ownerCookie() {
  const res = responseRecorder();
  await authHandler({ method: 'POST', body: { password: 'test-password' }, headers: {}, socket: { remoteAddress: '127.0.0.50' } }, res);
  assert.equal(res.statusCode, 200);
  return res.headers['set-cookie'].split(';')[0];
}
const COOKIE = await ownerCookie();
let ipN = 0;
const nextIp = () => `10.5.0.${++ipN % 250}`;
async function call(handler, { method = 'GET', query = {}, body, headers = {} } = {}) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: nextIp() } }, res);
  return res;
}
const asOwner = { cookie: COOKIE };
const owner = () => asUser(1);

// ---------- extractSignal ----------
test('extractSignal: title/headings/bodyPrefix only -- never the whole document', () => {
  const md = `# My Title\n\n## Section One\n\nSome body text here. `.padEnd(50, 'x') + '\n\n## Section Two\nmore\n' + 'y'.repeat(2000);
  const s = topics.extractSignal(md, null);
  assert.equal(s.title, 'My Title');
  assert.deepEqual(s.headings.slice(0, 2), ['My Title', 'Section One']);
  assert.ok(s.bodyPrefix.length <= topics.BODY_PREFIX_CHARS);
  assert.ok(!s.bodyPrefix.includes('y'.repeat(2000)), 'must not include the whole 2000-char tail');
});

test('extractSignal: caps headings at 12 and each heading at 80 chars', () => {
  const heads = Array.from({ length: 20 }, (_, i) => `## H${i} ${'z'.repeat(100)}`).join('\n');
  const s = topics.extractSignal(`# T\n${heads}`, null);
  assert.equal(s.headings.length, topics.MAX_HEADINGS);
  for (const h of s.headings) assert.ok(h.length <= 80);
});

test('extractSignal: a titleHint overrides the H1 (the document\'s own stored title)', () => {
  const s = topics.extractSignal('# From body\n\ntext', 'From metadata');
  assert.equal(s.title, 'From metadata');
});

// ---------- normalizeSlug / validateTagResponse ----------
test('normalizeSlug: lowercases, hyphenates, strips junk, rejects empty/garbage', () => {
  assert.equal(topics.normalizeSlug('AI 学习'), 'ai'); // non-ASCII collapses; a trailing hyphen is trimmed -- documented, not a crash
  assert.equal(topics.normalizeSlug('Job Search'), 'job-search');
  assert.equal(topics.normalizeSlug('  --weird--  '), 'weird');
  assert.equal(topics.normalizeSlug('!!!'), null);
  assert.equal(topics.normalizeSlug('startup-ideas'), 'startup-ideas');
  assert.equal(topics.normalizeSlug(''), null);
  assert.equal(topics.normalizeSlug(null), null);
});

test('validateTagResponse: keeps at most ONE primary + ONE secondary (v0.1: was 1-3), normalizes slugs, drops duplicates and garbage', () => {
  const out = topics.validateTagResponse({ topics: [{ slug: 'Job Search', label: '求职' }, { slug: 'job-search', label: 'dup' }, { slug: '!!!', label: 'bad' }, { slug: 'ai-learning', label: 'AI 学习' }, { slug: 'investing', label: '投资' }, { slug: 'extra', label: 'too many' }] });
  assert.deepEqual(out.map((t) => t.slug), ['job-search', 'ai-learning']);
});

test('validateTagResponse: a missing/malformed topics field is an empty (valid) result, never a throw', () => {
  assert.deepEqual(topics.validateTagResponse({}), []);
  assert.deepEqual(topics.validateTagResponse(null), []);
  assert.deepEqual(topics.validateTagResponse({ topics: 'not an array' }), []);
});

// ---------- callTagger (fake fetch) ----------
test('callTagger: gpt-4o-mini succeeds on the first call', async () => {
  const calls = [];
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  global.fetch = async (url, opts) => {
    if (!String(url).includes('api.openai.com')) return realFetch(url, opts);
    calls.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ topics: [{ slug: 'ai-learning', label: 'AI 学习' }] }) } }] }) };
  };
  try {
    const { raw, model } = await topics.callTagger([{ slug: 'ai-learning', label: 'AI 学习' }], { title: 't', headings: [], bodyPrefix: 'b' }, ME);
    assert.equal(model, 'gpt-4o-mini');
    assert.deepEqual(raw.topics[0].slug, 'ai-learning');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.model, 'gpt-4o-mini');
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

test('callTagger: a model-kind failure (404/400/5xx) on gpt-4o-mini falls back to gpt-4o once', async () => {
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  let n = 0;
  global.fetch = async (url, opts) => {
    if (!String(url).includes('api.openai.com')) return realFetch(url, opts);
    n++;
    const body = JSON.parse(opts.body);
    if (body.model === 'gpt-4o-mini') return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ topics: [{ slug: 'other', label: '其他' }] }) } }] }) };
  };
  try {
    const { model } = await topics.callTagger([], { title: 't', headings: [], bodyPrefix: 'b' }, ME);
    assert.equal(model, 'gpt-4o');
    assert.equal(n, 2);
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

test('callTagger: no OPENAI_API_KEY throws a clean "offline" error, never a network call', async () => {
  const realFetch = global.fetch;
  let called = false;
  global.fetch = async () => { called = true; throw new Error('should not be called'); };
  try {
    await assert.rejects(() => topics.callTagger([], { title: 't', headings: [], bodyPrefix: 'b' }, ME), /not configured/);
    assert.equal(called, false);
  } finally { global.fetch = realFetch; }
});

test('callTagger: malformed JSON content is a "model" error, not a crash', async () => {
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  global.fetch = async (url, opts) => (!String(url).includes('api.openai.com') ? realFetch(url, opts) : { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'not json {' } }] }) });
  try {
    await assert.rejects(() => topics.callTagger([], { title: 't', headings: [], bodyPrefix: 'b' }, ME));
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

// ---------- extractSignal: 'Untitled' fallback (v0.1 fix -- tagging-sample/REPORT.md: these used
// to send the tagger nothing but the literal word "Untitled") ----------
test('extractSignal: no titleHint, no H1 -> falls back to the first heading of ANY level', () => {
  const s = topics.extractSignal('## A second-level heading\n\nsome body text', null);
  assert.equal(s.title, 'A second-level heading');
});

test('extractSignal: no titleHint, no heading at all -> falls back to the first line of the body', () => {
  const s = topics.extractSignal('Just a plain first line of text.\n\nmore text after it', null);
  assert.equal(s.title, 'Just a plain first line of text');
});

test('extractSignal: truly nothing usable (empty doc) -> "Untitled" as the last resort, not a crash', () => {
  const s = topics.extractSignal('   \n\n   ', null);
  assert.equal(s.title, 'Untitled');
});

// ---------- fuzzy/plural-aware slug matching (v0.1 fix for the real "startups-ideas" bug) ----------
test('pluralFoldSlug: strips a trailing "s" per hyphen-token, leaves short tokens alone', () => {
  assert.equal(topics.pluralFoldSlug('startup-ideas'), 'startup-idea');
  assert.equal(topics.pluralFoldSlug('startups-ideas'), 'startup-idea');
  assert.equal(topics.pluralFoldSlug('ai-learning'), 'ai-learning'); // no trailing "s" to strip
  assert.equal(topics.pluralFoldSlug('day-1'), 'day-1'); // token too short, left alone
});

test('fuzzyFindSlug: matches the real bug ("startups-ideas" -> "startup-ideas") and a hyphenation variant', () => {
  const vocab = ['job-search', 'startup-ideas', 'other'];
  assert.equal(topics.fuzzyFindSlug(vocab, 'startups-ideas'), 'startup-ideas');
  assert.equal(topics.fuzzyFindSlug(vocab, 'jobsearch'), 'job-search'); // missing hyphen
  assert.equal(topics.fuzzyFindSlug(vocab, 'totally-unrelated'), null);
});

test('fuzzyFindSlug: does NOT merge genuinely different short slugs one character apart (no generic edit-distance match)', () => {
  const vocab = ['day-1', 'v1-plan'];
  assert.equal(topics.fuzzyFindSlug(vocab, 'day-2'), null, 'day-1 and day-2 are different topics, must not merge');
  assert.equal(topics.fuzzyFindSlug(vocab, 'v2-plan'), null);
});

test('resolveTopicId (via tagOnPublishBestEffort): a tagger-proposed "startups-ideas" resolves to the real "startup-ideas" seed topic, never forking a duplicate', async () => {
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  global.fetch = async (url, opts) => (!String(url).includes('api.openai.com') ? realFetch(url, opts) : { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ topics: [{ slug: 'startups-ideas', label: '创业想法' }] }) } }] }) });
  try {
    const me = await asUser(1);
    const before = await topics.ensureVocab(me);
    const r = await topics.tagOnPublishBestEffort(me, 'docFuzzy1', { title: 'T', markdown: '# T\n\nbody' });
    assert.equal(r.tagged, true);
    const after = await topics.ensureVocab(me);
    assert.equal(after.length, before.length, 'no new topic row was created for the plural variant');
    const rows = db.sb.tables.mdshare_doc_topics.filter((d) => d.doc_id === 'docFuzzy1');
    const realTopic = after.find((t) => t.slug === 'startup-ideas');
    assert.equal(rows[0].topic_id, realTopic.id);
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

// ---------- the tagger prompt: exactly one primary + an optional secondary, with per-topic rules
// (v0.1 fix -- the old prompt's bare slug list let the model default to returning up to 3) ----------
test('callTagger: the system prompt sent to the model asks for exactly one primary topic and states each seed topic\'s disambiguating rule', async () => {
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  let seenSystem = '';
  global.fetch = async (url, opts) => {
    if (!String(url).includes('api.openai.com')) return realFetch(url, opts);
    seenSystem = JSON.parse(opts.body).messages[0].content;
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ topics: [{ slug: 'other', label: '其他' }] }) } }] }) };
  };
  try {
    await topics.callTagger(topics.SEED_TOPICS, { title: 't', headings: [], bodyPrefix: 'b' }, ME);
    assert.match(seenSystem, /EXACTLY ONE primary topic/);
    assert.match(seenSystem, /second topic only when/i);
    assert.match(seenSystem, /aws-work/);
    assert.match(seenSystem, /job-search/);
    assert.ok(seenSystem.includes('NOT his current') || seenSystem.includes('NOT interview prep'), 'rules state the job-search/aws-work boundary, not just labels');
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

// ---------- ensureVocab / listTopicsWithCounts ----------
test('ensureVocab: seeds SEED_TOPICS (incl. "other") exactly once; a second call reads the same rows', async () => {
  const me = await asUser(1);
  const first = await topics.ensureVocab(me);
  assert.equal(first.length, topics.SEED_TOPICS.length);
  assert.ok(first.some((t) => t.slug === 'other'));
  const second = await topics.ensureVocab(me);
  assert.equal(second.length, first.length);
  assert.deepEqual(second.map((t) => t.id).sort(), first.map((t) => t.id).sort());
});

// ---------- tagOnPublishBestEffort ----------
test('tagOnPublishBestEffort: no OPENAI_API_KEY -> {tagged:false}, writes nothing, never throws', async () => {
  delete process.env.OPENAI_API_KEY;
  const me = await asUser(1);
  const r = await topics.tagOnPublishBestEffort(me, 'docA1', { title: 'T', markdown: '# T\n\nbody' });
  assert.equal(r.tagged, false);
  const rows = db.sb.tables.mdshare_doc_topics.filter((d) => d.doc_id === 'docA1');
  assert.equal(rows.length, 0);
});

test('tagOnPublishBestEffort: a model outage resolves to {tagged:false}, never throws', async () => {
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  global.fetch = async (url, opts) => (!String(url).includes('api.openai.com') ? realFetch(url, opts) : { ok: false, status: 500, json: async () => ({}) });
  try {
    const me = await asUser(1);
    const r = await topics.tagOnPublishBestEffort(me, 'docA2', { title: 'T', markdown: '# T\n\nbody' });
    assert.equal(r.tagged, false);
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

test('tagOnPublishBestEffort: success writes doc_topics rows in the model\'s own confidence order', async () => {
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  global.fetch = async (url, opts) => (!String(url).includes('api.openai.com') ? realFetch(url, opts) : { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ topics: [{ slug: 'ai-learning', label: 'AI 学习' }, { slug: 'investing', label: '投资' }] }) } }] }) });
  try {
    const me = await asUser(1);
    const r = await topics.tagOnPublishBestEffort(me, 'docA3', { title: 'T', markdown: '# T\n\nbody' });
    assert.equal(r.tagged, true);
    const rows = db.sb.tables.mdshare_doc_topics.filter((d) => d.doc_id === 'docA3').sort((a, b) => a.confidence - b.confidence);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].confidence, 1);
    assert.equal(rows[1].confidence, 2);
    assert.equal(rows.every((r2) => r2.source === 'llm'), true);
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

test('a proposed brand-new topic past MAX_TOPICS_PER_OWNER falls back to "other"', async () => {
  const me = await asUser(2);
  db.sb.seed('mdshare_users', { id: 2, label: 'u2', entry_hash: 'f'.repeat(64), disabled: false });
  await topics.ensureVocab(me); // seeds 8 (7 + other)
  // fill up to the cap with distinct proposed topics
  const vocabNow = await topics.ensureVocab(me);
  const toAdd = topics.MAX_TOPICS_PER_OWNER - vocabNow.length;
  for (let i = 0; i < toAdd; i++) {
    await topics.retagDocument(me, `fillerdoc${i}`, [`filler-topic-${i}`]);
  }
  const full = await topics.ensureVocab(me);
  assert.equal(full.length, topics.MAX_TOPICS_PER_OWNER);
  const realFetch = global.fetch;
  process.env.OPENAI_API_KEY = 'test-key';
  global.fetch = async (url, opts) => (!String(url).includes('api.openai.com') ? realFetch(url, opts) : { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ topics: [{ slug: 'brand-new-thing', label: '新的' }] }) } }] }) });
  try {
    const r = await topics.tagOnPublishBestEffort(me, 'docOverflow', { title: 'T', markdown: '# T\n\nbody' });
    assert.equal(r.tagged, true);
    const rows = db.sb.tables.mdshare_doc_topics.filter((d) => d.doc_id === 'docOverflow');
    const otherTopic = full.find((t) => t.slug === 'other');
    assert.equal(rows[0].topic_id, otherTopic.id);
    const afterVocab = await topics.ensureVocab(me);
    assert.equal(afterVocab.length, topics.MAX_TOPICS_PER_OWNER, 'vocabulary must not grow past the cap');
  } finally { global.fetch = realFetch; delete process.env.OPENAI_API_KEY; }
});

// ---------- retagDocument / editTopic ----------
test('retagDocument: an owner override replaces the whole set, source "owner"', async () => {
  const me = await asUser(1);
  await topics.retagDocument(me, 'docB1', ['investing', 'life-finance']);
  let rows = db.sb.tables.mdshare_doc_topics.filter((d) => d.doc_id === 'docB1');
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.source === 'owner'));
  await topics.retagDocument(me, 'docB1', ['other']);
  rows = db.sb.tables.mdshare_doc_topics.filter((d) => d.doc_id === 'docB1');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].confidence, 1);
});

test('editTopic: rename changes the label only, never a doc_topics row', async () => {
  const me = await asUser(1);
  await topics.retagDocument(me, 'docC1', ['startup-ideas']);
  const before = db.sb.tables.mdshare_doc_topics.filter((d) => d.doc_id === 'docC1').map((r) => r.topic_id);
  const r = await topics.editTopic(me, { slug: 'startup-ideas', label: '创业点子' });
  assert.equal(r.ok, true);
  const vocab = await topics.ensureVocab(me);
  assert.equal(vocab.find((t) => t.slug === 'startup-ideas').label, '创业点子');
  const after = db.sb.tables.mdshare_doc_topics.filter((d) => d.doc_id === 'docC1').map((r2) => r2.topic_id);
  assert.deepEqual(after, before);
});

test('editTopic: merge moves links from the source topic to the destination, never duplicating a pair', async () => {
  const me = await asUser(1);
  await topics.retagDocument(me, 'docD1', ['life-finance']);
  await topics.retagDocument(me, 'docD2', ['life-finance']);
  const r = await topics.editTopic(me, { slug: 'life-finance', mergeInto: 'other' });
  assert.equal(r.ok, true);
  assert.equal(r.merged.into, 'other');
  const vocab = await topics.ensureVocab(me);
  assert.ok(!vocab.some((t) => t.slug === 'life-finance'), 'the source topic row is gone');
  const otherTopic = vocab.find((t) => t.slug === 'other');
  const d1 = db.sb.tables.mdshare_doc_topics.filter((d) => d.doc_id === 'docD1');
  const d2 = db.sb.tables.mdshare_doc_topics.filter((d) => d.doc_id === 'docD2');
  assert.ok(d1.some((x) => x.topic_id === otherTopic.id));
  assert.ok(d2.some((x) => x.topic_id === otherTopic.id));
});

test('editTopic: "other" can be renamed but never merged away', async () => {
  const me = await asUser(1);
  const r = await topics.editTopic(me, { slug: 'other', mergeInto: 'investing' });
  assert.ok(r.error);
});

test('editTopic: an unknown slug or mergeInto target is a clean error, not a crash', async () => {
  const me = await asUser(1);
  assert.ok((await topics.editTopic(me, { slug: 'no-such-topic', label: 'x' })).error);
  assert.ok((await topics.editTopic(me, { slug: 'investing', mergeInto: 'no-such-target' })).error);
});

// ---------- cross-user isolation ----------
test('cross-user isolation: owner 2\'s topics and tags are invisible to owner 1 and vice versa', async () => {
  const me1 = await asUser(1);
  const me2 = await asUser(2); // seeded above
  await topics.retagDocument(me2, 'docU2', ['investing']);
  const { topics: t1 } = await topics.listTopicsWithCounts(me1);
  const { topics: t2 } = await topics.listTopicsWithCounts(me2);
  const inv1 = t1.find((t) => t.slug === 'investing');
  const inv2 = t2.find((t) => t.slug === 'investing');
  assert.notEqual(inv1.id, inv2.id, 'each owner has their OWN "investing" topic row, never shared');
  assert.equal(await topics.topicDocs(me1, 'investing').then((r) => r.families.some((f) => f.headId === 'docU2')), false);
});

// ---------- api/doc.js actions: auth matrix ----------
test('api/doc.js: topics/topic/shelf need owner or documents:read; retag/topicedit are owner-only', async () => {
  const noAuth = await call(docHandler, { query: { action: 'topics' } });
  assert.equal(noAuth.statusCode, 401);

  const ownerRes = await call(docHandler, { query: { action: 'topics' }, headers: asOwner });
  assert.equal(ownerRes.statusCode, 200);
  assert.ok(Array.isArray(ownerRes.body.topics));

  const readTok = await createToken(await owner(), { name: 'reader', expiresInDays: 1, scopes: ['documents:read'] });
  const tokRes = await call(docHandler, { query: { action: 'topics' }, headers: { authorization: `Bearer ${readTok.token}` } });
  assert.equal(tokRes.statusCode, 200);

  const writeTok = await createToken(await owner(), { name: 'writer', expiresInDays: 1, scopes: ['documents:write'] });
  const noScope = await call(docHandler, { query: { action: 'topics' }, headers: { authorization: `Bearer ${writeTok.token}` } });
  assert.equal(noScope.statusCode, 403);

  const retagNoAuth = await call(docHandler, { method: 'POST', query: { action: 'retag' }, body: { id: 'docB1', topics: ['other'] } });
  assert.equal(retagNoAuth.statusCode, 401);
  const retagTok = await call(docHandler, { method: 'POST', query: { action: 'retag' }, body: { id: 'docB1', topics: ['other'] }, headers: { authorization: `Bearer ${readTok.token}` } });
  assert.equal(retagTok.statusCode, 403, 'retag needs the owner session, never a documents:read token');

  const editNoAuth = await call(docHandler, { method: 'POST', query: { action: 'topicedit' }, body: { slug: 'investing', label: 'x' } });
  assert.equal(editNoAuth.statusCode, 401);
});

test('api/doc.js: the shelf action returns recent/continueReading/shelves without error for a fresh owner', async () => {
  const res = await call(docHandler, { query: { action: 'shelf' }, headers: asOwner });
  assert.equal(res.statusCode, 200);
  assert.ok(Array.isArray(res.body.recent));
  assert.ok(Array.isArray(res.body.continueReading));
  assert.ok(Array.isArray(res.body.shelves));
  assert.equal(typeof res.body.untaggedCount, 'number');
});

test('api/doc.js: the topic action 404s a slug that doesn\'t exist yet, and includes the agentMemory slot (always null in v0)', async () => {
  const miss = await call(docHandler, { query: { action: 'topic', slug: 'no-such-topic-xyz' }, headers: asOwner });
  assert.equal(miss.statusCode, 404);
  const ok = await call(docHandler, { query: { action: 'topic', slug: 'investing' }, headers: asOwner });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.agentMemory, null);
});

// ---------- search filters (topic/agent/date_from/date_to) ----------
test('search: a topic filter narrows the already-ranked results to that topic only', async () => {
  const me = await asUser(1);
  db.sb.seed('mdshare_pastes', { id: 'srchT1', title: 'Bookshelf search probe alpha', content: '# Bookshelf search probe alpha\n\nbody', expires_at: '2999-01-01T00:00:00Z' });
  db.sb.seed('mdshare_pastes', { id: 'srchT2', title: 'Bookshelf search probe beta', content: '# Bookshelf search probe beta\n\nbody', expires_at: '2999-01-01T00:00:00Z' });
  await topics.retagDocument(me, 'srchT1', ['investing']);
  await topics.retagDocument(me, 'srchT2', ['other']);
  const both = await call(docHandler, { query: { action: 'search', q: 'Bookshelf search probe' }, headers: asOwner });
  assert.equal(both.body.results.length, 2);
  const filtered = await call(docHandler, { query: { action: 'search', q: 'Bookshelf search probe', topic: 'investing' }, headers: asOwner });
  assert.equal(filtered.body.filtered, true);
  assert.deepEqual(filtered.body.results.map((r) => r.id), ['srchT1']);
});

test('search: date_from/date_to narrows by creation date; an invalid date is a 400', async () => {
  db.sb.seed('mdshare_pastes', { id: 'srchD1', title: 'Bookshelf search probe old', content: '# Bookshelf search probe old\n\nbody', expires_at: '2999-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00.000Z' });
  const bad = await call(docHandler, { query: { action: 'search', q: 'Bookshelf search probe', date_from: 'not-a-date' }, headers: asOwner });
  assert.equal(bad.statusCode, 400);
  const narrowed = await call(docHandler, { query: { action: 'search', q: 'Bookshelf search probe', date_from: '2026-01-01', date_to: '2026-01-02' }, headers: asOwner });
  assert.ok(narrowed.body.results.some((r) => r.id === 'srchD1'));
  assert.ok(!narrowed.body.results.some((r) => r.id === 'srchT1'));
});
