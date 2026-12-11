// Reading modes' server contracts (migration 021, api/_lib/structure.js). Proven here:
//  - extractHeadings()/plainBody(): heading ids match render.js's own slug() algorithm, code
//    fences and frontmatter are stripped, long documents are capped.
//  - validateStructure(): anchors are indices resolved against the REAL heading list (never a
//    free-text id from the model), out-of-range/garbage anchors fall back to null, concept trees
//    are flattened to at most 2 levels and cycles/forward-refs can't happen, quiz questions
//    missing 4 options are dropped, every string field is clamped and angle-bracket-free.
//  - callOpenAI(): a stubbed fetch, no real network; gpt-4o-mini -> gpt-4o fallback on a model
//    error, no fallback on a timeout; offline when OPENAI_API_KEY is unset.
//  - the 2 doc.js actions: auth matrix (anon 401, owner 200, another user's own 404, an agent
//    token refused — no scope is wired to these actions by design), ownership gating, the daily
//    quota and its 429, caching (a second open reuses the cached row, no second OpenAI call), and
//    the owner-only generation rule (GET-equivalent embedding never lets a non-owner trigger it).
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, asUser, userCookie } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const db = await useFakeDb();
const ME = await asUser(1); // the paid-call path needs a principal for the spend ledger (launch P4)
test.after(() => db.close());

const { default: authHandler } = await import('../api/auth.js');
const { default: docHandler } = await import('../api/doc.js');
const { default: renderHandler } = await import('../api/render.js');
const structure = await import('../api/_lib/structure.js');

async function withOpenAI(openaiHandler, fn) {
  const prev = global.fetch;
  global.fetch = (url, opts) => (String(url).includes('/chat/completions') ? openaiHandler(url, opts) : prev(url, opts));
  try {
    return await fn();
  } finally {
    global.fetch = prev;
  }
}
const STRUCTURE_REPLY = {
  concepts: [
    { label: '硬件', summary: '专用芯片让单位算力更便宜', anchorIndex: 0, parentIndex: -1 },
    { label: '算法', summary: '量化和蒸馏降低计算量', anchorIndex: 1, parentIndex: -1 },
    { label: '量化', summary: '权重压缩到更低精度', anchorIndex: 1, parentIndex: 1 },
  ],
  quiz: [
    { q: '推理成本下降的主要驱动因素之一是什么？', options: ['硬件', '天气', '运气', '广告'], correct: 0, explanation: '硬件曲线最直接。', anchorIndex: 0 },
    { q: '量化做了什么？', options: ['压缩权重精度', '增加参数', '删除数据', '改变语言'], correct: 0, explanation: '量化压缩精度。', anchorIndex: 1 },
    { q: '第三题', options: ['A', 'B', 'C', 'D'], correct: 1, explanation: 'x', anchorIndex: -1 },
    { q: '第四题', options: ['A', 'B', 'C', 'D'], correct: 2, explanation: 'x', anchorIndex: -1 },
    { q: '第五题', options: ['A', 'B', 'C', 'D'], correct: 3, explanation: 'x', anchorIndex: -1 },
  ],
};
const fakeReply = (fields) => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ ...STRUCTURE_REPLY, ...fields }) } }] }) });

let ip = 0;
const nextIp = () => `10.9.0.${++ip % 250}`;
async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: nextIp() } }, res);
  return res;
}
const api = (method, action, { query, body, headers } = {}) => call(docHandler, { method, query: { action, ...query }, body, headers });

async function ownerCookie() {
  const res = responseRecorder();
  await authHandler({ method: 'POST', body: { password: 'test-password' }, headers: {}, socket: { remoteAddress: '127.0.0.61' } }, res);
  assert.equal(res.statusCode, 200);
  return res.headers['set-cookie'].split(';')[0];
}
const OWNER_COOKIE = await ownerCookie();
const asCookie = (c) => ({ cookie: c });
process.env.OPENAI_API_KEY = 'test-key';

async function seedDoc(markdown, extra = {}) {
  const id = `t${Math.random().toString(36).slice(2, 10)}`;
  db.sb.seed('mdshare_pastes', { id, owner_id: 1, content: markdown, is_public: false, pinned: false, created_at: new Date().toISOString(), ...extra });
  return id;
}

const SAMPLE_MD = `# AI 推理成本下降\n\n## 硬件\n硬件让每单位算力更便宜。\n\n## 算法\n量化和蒸馏降低了计算量。\n`;

// ---------- extractHeadings / plainBody ----------
test('extractHeadings: ids match the render.js slug algorithm (lowercase, CJK kept, spaces to dashes, de-duplicated)', () => {
  const hs = structure.extractHeadings('# Title\n\n## 硬件\ntext\n\n### Sub One\n\n## 硬件\nagain\n');
  assert.deepEqual(hs.map((h) => h.id), ['硬件', 'sub-one', '硬件-2']);
  assert.deepEqual(hs.map((h) => h.level), [2, 3, 2]);
});

test('extractHeadings: skips headings inside code fences, never throws on empty/garbage input', () => {
  const hs = structure.extractHeadings('## Real\n```\n## Fake\n```\n## Also Real\n');
  assert.deepEqual(hs.map((h) => h.text), ['Real', 'Also Real']);
  assert.deepEqual(structure.extractHeadings(''), []);
  assert.deepEqual(structure.extractHeadings(null), []);
  assert.deepEqual(structure.extractHeadings(undefined), []);
});

test('plainBody: strips frontmatter and code fences, caps length', () => {
  const body = structure.plainBody('---\nskin: warm\n---\n# T\n\n```js\nconsole.log(1)\n```\n\nreal text');
  assert.doesNotMatch(body, /skin: warm/);
  assert.doesNotMatch(body, /console\.log/);
  assert.match(body, /real text/);
  const long = structure.plainBody('x'.repeat(50000));
  assert.ok(long.length <= 9000);
});

// ---------- validateStructure ----------
test('validateStructure: anchors resolve to real heading ids; out-of-range/garbage anchors become null, never thrown', () => {
  const headings = [{ id: 'h0', text: 'A', level: 2 }, { id: 'h1', text: 'B', level: 2 }];
  const { concepts, quiz } = structure.validateStructure({
    concepts: [{ label: 'C1', summary: 'x', anchorIndex: 0, parentIndex: -1 }, { label: 'C2', summary: 'y', anchorIndex: 99, parentIndex: -1 }],
    quiz: [{ q: 'Q', options: ['a', 'b', 'c', 'd'], correct: 1, explanation: 'e', anchorIndex: 1 }, { q: 'Q2', options: ['a', 'b', 'c', 'd'], correct: 0, explanation: 'e', anchorIndex: -5 }],
  }, headings);
  assert.equal(concepts[0].anchor, 'h0');
  assert.equal(concepts[1].anchor, null, 'anchorIndex 99 is out of range: null, not a thrown error or a fabricated id');
  assert.equal(quiz[0].anchor, 'h1');
  assert.equal(quiz[1].anchor, null);
});

test('validateStructure: never throws on malformed/missing input', () => {
  assert.deepEqual(structure.validateStructure(null, []), { concepts: [], quiz: [], events: [], schemaVersion: 2 });
  assert.deepEqual(structure.validateStructure(undefined, undefined), { concepts: [], quiz: [], events: [], schemaVersion: 2 });
  assert.deepEqual(structure.validateStructure('not an object', []), { concepts: [], quiz: [], events: [], schemaVersion: 2 });
  const { concepts, quiz } = structure.validateStructure({ concepts: 'nope', quiz: 42 }, []);
  assert.deepEqual(concepts, []);
  assert.deepEqual(quiz, []);
});

test('validateStructure: a concept tree is flattened to at most 2 levels, cycles and forward refs are impossible', () => {
  const headings = [];
  const { concepts } = structure.validateStructure({
    concepts: [
      { label: 'Root1', summary: '', anchorIndex: -1, parentIndex: -1 }, // 0
      { label: 'Child', summary: '', anchorIndex: -1, parentIndex: 0 }, // 1, child of 0
      { label: 'Grandchild', summary: '', anchorIndex: -1, parentIndex: 1 }, // 2: parent (1) already has a parent -> flattened to top-level
      { label: 'ForwardRef', summary: '', anchorIndex: -1, parentIndex: 5 }, // 3: parentIndex >= own index -> top-level
      { label: 'SelfRef', summary: '', anchorIndex: -1, parentIndex: 4 }, // 4: parentIndex === own index -> top-level
    ],
    quiz: [],
  }, headings);
  assert.equal(concepts[0].parent, null);
  assert.equal(concepts[1].parent, 'c0');
  assert.equal(concepts[2].parent, null, 'depth > 2 is flattened, not a 3-level chain');
  assert.equal(concepts[3].parent, null, 'a parentIndex pointing forward is dropped to top-level');
  assert.equal(concepts[4].parent, null, 'a parentIndex equal to its own index is dropped to top-level');
});

test('validateStructure: a quiz question with fewer than 4 real options is dropped, never padded with filler', () => {
  const { quiz } = structure.validateStructure({
    concepts: [],
    quiz: [
      { q: 'Good', options: ['a', 'b', 'c', 'd'], correct: 0, explanation: 'e', anchorIndex: -1 },
      { q: 'Bad', options: ['a', 'b'], correct: 0, explanation: 'e', anchorIndex: -1 },
      { q: 'Empty opts', options: ['', '', 'c', 'd'], correct: 0, explanation: 'e', anchorIndex: -1 },
    ],
  }, []);
  assert.equal(quiz.length, 1);
  assert.equal(quiz[0].q, 'Good');
});

// ---------- schema v2: events (时间线), relation/quote, back-compat ----------
test('validateStructure: schema v2 always stamps schemaVersion 2 and returns an events array', () => {
  const { events, schemaVersion } = structure.validateStructure({ concepts: [], quiz: [], events: [] }, []);
  assert.equal(schemaVersion, 2);
  assert.deepEqual(events, []);
});

test('validateStructure: events only anchor to REAL headings (by index), never a free-text id; a bad title drops the event, not the whole array', () => {
  const headings = [{ id: 'h0', text: 'A', level: 2 }, { id: 'h1', text: 'B', level: 2 }];
  const { events } = structure.validateStructure({
    concepts: [], quiz: [],
    events: [
      { date: '2024-01', title: 'Kickoff', gist: 'Started the project.', anchorIndex: 0 },
      { date: '2024-06', title: 'Mid-point', gist: 'No real heading for this one.', anchorIndex: 99 },
      { date: '2024-09', title: '', gist: 'A title-less event is dropped entirely.', anchorIndex: 1 },
    ],
  }, headings);
  assert.equal(events.length, 2, 'the title-less event is dropped, the other two survive');
  assert.equal(events[0].anchor, 'h0', 'a valid anchorIndex resolves to the real heading id');
  assert.equal(events[1].anchor, null, 'an out-of-range anchorIndex is null, never a fabricated id string');
  assert.equal(events[1].title, 'Mid-point');
});

test('validateStructure: events is capped at 12 and never throws on malformed/missing input', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ date: `d${i}`, title: `T${i}`, gist: 'g', anchorIndex: -1 }));
  const { events } = structure.validateStructure({ concepts: [], quiz: [], events: many }, []);
  assert.equal(events.length, 12);
  assert.deepEqual(structure.validateStructure({ concepts: [], quiz: [], events: 'nope' }, []).events, []);
  assert.deepEqual(structure.validateStructure({ concepts: [], quiz: [], events: null }, []).events, []);
  assert.deepEqual(structure.validateStructure(null, []).events, []);
});

test('validateStructure: events injection attempts are clamped/stripped the same way concepts/quiz are', () => {
  const { events } = structure.validateStructure({
    concepts: [], quiz: [],
    events: [{ date: '<b>2024</b>'.repeat(10), title: '<script>alert(1)</script>', gist: 'g'.repeat(500), anchorIndex: 'nope' }],
  }, []);
  assert.equal(events.length, 1);
  assert.ok(!events[0].title.includes('<') && !events[0].title.includes('>'));
  assert.ok(!events[0].date.includes('<'));
  assert.ok(events[0].gist.length <= 160);
  assert.equal(events[0].anchor, null);
});

test('validateStructure: a top-level concept always has an empty relation (no parent edge to label); a child concept keeps its relation, clamped and angle-bracket-free', () => {
  const { concepts } = structure.validateStructure({
    concepts: [
      { label: 'Root', summary: '', relation: 'should be ignored for a top-level concept', quote: '', anchorIndex: -1, parentIndex: -1 },
      { label: 'Child', summary: '', relation: '<b>causes</b>'.repeat(5), quote: 'the document literally says this', anchorIndex: -1, parentIndex: 0 },
    ],
    quiz: [],
  }, []);
  assert.equal(concepts[0].relation, '', 'a top-level concept never carries a relation label');
  assert.ok(!concepts[1].relation.includes('<') && !concepts[1].relation.includes('>'));
  assert.ok(concepts[1].relation.length <= 24);
  assert.equal(concepts[1].quote, 'the document literally says this');
});

test('validateStructure (back-compat): a v1-shaped reply with no relation/quote/events fields at all still validates cleanly', () => {
  const headings = [{ id: 'h0', text: 'A', level: 2 }];
  const { concepts, events, schemaVersion } = structure.validateStructure({
    concepts: [{ label: 'Old', summary: 'from before schema v2 existed', anchorIndex: 0, parentIndex: -1 }],
    quiz: [],
  }, headings);
  assert.equal(concepts[0].relation, '');
  assert.equal(concepts[0].quote, '');
  assert.deepEqual(events, []);
  assert.equal(schemaVersion, 2, 'validateStructure always produces the CURRENT schema version going forward');
});

test('structureForPage (back-compat): a cached row missing events/schema_version entirely (simulating a pre-migration-021 row) reads as zero events, schemaVersion 1, never throws', async () => {
  const id = await seedDoc(SAMPLE_MD, { is_public: true });
  const { readOwned } = await import('../api/_lib/tenant.js');
  const me = await asUser(1);
  const { row: docRow } = await readOwned('mdshare_pastes', me, id, 'id,content');
  const v1Payload = { content_hash: structure.contentHash(SAMPLE_MD), model: 'gpt-4o-mini', prompt: null, concepts: [{ id: 'c0', label: 'Old', summary: 's', anchor: null, parent: null }], quiz: [], updated_at: new Date().toISOString() };
  db.sb.seed('mdshare_doc_structure', { id, owner_id: 1, created_at: new Date().toISOString(), ...v1Payload });
  const page = await structure.structureForPage(docRow, id);
  assert.deepEqual(page.events, []);
  assert.equal(page.schemaVersion, 1);
  assert.equal(page.concepts[0].label, 'Old', 'the pre-existing v1 concepts still come through untouched');
});

test('validateStructure: injection attempts never pass through; angle brackets stripped, lengths clamped', () => {
  const { concepts, quiz } = structure.validateStructure({
    concepts: [{ label: '<script>alert(1)</script>', summary: 'x'.repeat(5000), anchorIndex: 'nope', parentIndex: 'nope' }],
    quiz: [{ q: '<img onerror=x>'.repeat(50), options: ['<a>', '<b>', '<c>', '<d>'], correct: 99, explanation: 'y'.repeat(5000), anchorIndex: NaN }],
  }, []);
  assert.ok(!concepts[0].label.includes('<') && !concepts[0].label.includes('>'));
  assert.ok(concepts[0].summary.length <= 220);
  assert.equal(concepts[0].anchor, null);
  assert.ok(!quiz[0].q.includes('<'));
  assert.ok(quiz[0].options.every((o) => !o.includes('<')));
  assert.ok(quiz[0].correct >= 0 && quiz[0].correct <= 3, `correct clamped into 0-3 (got ${quiz[0].correct})`);
  assert.ok(quiz[0].explanation.length <= 220);
});

// ---------- callOpenAI (stubbed fetch; no real network) ----------
test('callOpenAI: offline (no OPENAI_API_KEY) never calls fetch', async () => {
  const key = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  let called = false;
  await withOpenAI(() => { called = true; return Promise.reject(new Error('should not be called')); }, async () => {
    await assert.rejects(() => structure.callOpenAI({ me: ME, body: 'x', headingList: '' }), (e) => e.kind === 'offline');
  });
  assert.equal(called, false);
  process.env.OPENAI_API_KEY = key;
});

test('callOpenAI: gpt-4o-mini succeeds, no fallback call is made', async () => {
  const calls = [];
  const { raw, model } = await withOpenAI((url, opts) => { calls.push(JSON.parse(opts.body)); return fakeReply({}); }, () => structure.callOpenAI({ me: ME, body: 'doc text', headingList: '0. H' }));
  assert.equal(model, 'gpt-4o-mini');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'gpt-4o-mini');
  assert.ok(Array.isArray(raw.concepts));
  assert.match(calls[0].messages[1].content, /doc text/);
});

test('callOpenAI: a model-level failure on gpt-4o-mini falls back to gpt-4o', async () => {
  const models = [];
  const { model } = await withOpenAI((url, opts) => {
    const body = JSON.parse(opts.body);
    models.push(body.model);
    if (body.model === 'gpt-4o-mini') return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    return Promise.resolve(fakeReply({}));
  }, () => structure.callOpenAI({ me: ME, body: 'x', headingList: '' }));
  assert.deepEqual(models, ['gpt-4o-mini', 'gpt-4o']);
  assert.equal(model, 'gpt-4o');
});

test('callOpenAI: a timeout is not retried with the fallback model', async () => {
  let calls = 0;
  await withOpenAI((url, opts) => { calls++; return new Promise((_, reject) => { opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))); }); }, async () => {
    await assert.rejects(() => structure.callOpenAI({ me: ME, body: 'x', headingList: '' }), (e) => e.kind === 'timeout');
  });
  assert.equal(calls, 1);
}, { timeout: 25000 });

test('callOpenAI: malformed JSON content is a "model" error, not a crash', async () => {
  await withOpenAI(() => Promise.resolve({ ok: true, json: async () => ({ choices: [{ message: { content: 'not json' } }] }) }), async () => {
    await assert.rejects(() => structure.callOpenAI({ me: ME, body: 'x', headingList: '' }), (e) => e.kind === 'model');
  });
});

test('callOpenAI: the request includes the one-sentence prompt and the heading list when given', async () => {
  const calls = [];
  await withOpenAI((url, opts) => { calls.push(JSON.parse(opts.body)); return fakeReply({}); }, () => structure.callOpenAI({ me: ME, body: 'doc', headingList: '0. 硬件', prompt: '出5道面试题' }));
  assert.match(calls[0].messages[1].content, /出5道面试题/);
  assert.match(calls[0].messages[1].content, /硬件/);
});

// ---------- doc.js actions: structuregenerate / quizresult ----------
test('structuregenerate/quizresult: anonymous is 401 on both', async () => {
  const id = await seedDoc(SAMPLE_MD);
  await withOpenAI(() => Promise.resolve(fakeReply({})), async () => {
    const gen = await api('POST', 'structuregenerate', { body: { id } });
    assert.equal(gen.statusCode, 401);
  });
  const res = await api('POST', 'quizresult', { body: { id, score: 1, total: 5 } });
  assert.equal(res.statusCode, 401);
});

test('structuregenerate: an agent token (any scope) is refused — no scope grants reading modes by design', async () => {
  const { createToken } = await import('../api/_lib/agent-tokens.js');
  const id = await seedDoc(SAMPLE_MD);
  const tok = await createToken(await asUser(1), { name: 't-modes', expiresInDays: 1, scopes: ['documents:read', 'documents:write', 'activity:read', 'activity:write'] });
  const bearer = { authorization: `Bearer ${tok.token}` };
  await withOpenAI(() => Promise.resolve(fakeReply({})), async () => {
    const gen = await api('POST', 'structuregenerate', { body: { id }, headers: bearer });
    assert.equal(gen.statusCode, 403);
  });
});

test('structuregenerate: missing or not-owned id is 404 (same as a missing one)', async () => {
  const bad = await api('POST', 'structuregenerate', { body: { id: 'nope_xyz' }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(bad.statusCode, 404);
});

let docId;
test('structuregenerate -> embedded on the page -> cached (no second OpenAI call) -> quizresult happy path', async () => {
  docId = await seedDoc(SAMPLE_MD, { is_public: true });
  const calls = [];
  const gen = await withOpenAI((url, opts) => { calls.push(1); return fakeReply({ events: [{ date: '2024-01', title: 'Kickoff', gist: 'g', anchorIndex: 0 }] }); }, () => api('POST', 'structuregenerate', { body: { id: docId }, headers: asCookie(OWNER_COOKIE) }));
  assert.equal(gen.statusCode, 200);
  assert.equal(gen.body.concepts.length, 3);
  assert.equal(gen.body.quiz.length, 5);
  assert.equal(gen.body.stale, false);
  assert.equal(gen.body.schemaVersion, 2);
  assert.equal(gen.body.events.length, 1);
  assert.equal(gen.body.events[0].anchor, '硬件');
  assert.equal(calls.length, 1);

  // Embedded for the OWNER's own page view (no OpenAI call involved; structureForPage only reads
  // the cache).
  const ownerPage = await call(renderHandler, { query: { id: docId }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(ownerPage.statusCode, 200);
  assert.match(ownerPage.body, /"canGenerateModes":true/);
  assert.match(ownerPage.body, /"events":\[\{"date":"2024-01"/, 'the cached timeline events are embedded on the owner\'s own page too');
  assert.match(ownerPage.body, /"concepts":\[/);

  // A PUBLIC, ANONYMOUS viewer gets the same cached structure embedded, but canGenerateModes is
  // false — the "viewers can use a cached structure but not trigger generation" rule, enforced by
  // there being no path to call structuregenerate as this viewer (proven in a separate test below).
  const anonPage = await call(renderHandler, { query: { id: docId } });
  assert.equal(anonPage.statusCode, 200);
  assert.match(anonPage.body, /"canGenerateModes":false/);
  assert.match(anonPage.body, /硬件/, 'the cached concept label reaches a public viewer');

  const result = await api('POST', 'quizresult', { body: { id: docId, score: 4, total: 5, answers: [{ anchor: 'h0', correct: true }] }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(result.statusCode, 200);
  assert.ok(result.body.ok);
  const row = db.sb.tables.mdshare_quiz_results.find((r) => r.id === result.body.result.id);
  assert.equal(row.doc_id, docId);
  assert.equal(row.score, 4);
});

test('structuregenerate: a second generation (one-sentence reshape) overwrites the cached row, still one row per document', async () => {
  const before = db.sb.tables.mdshare_doc_structure.filter((r) => r.id === docId).length;
  assert.equal(before, 1);
  await withOpenAI(() => Promise.resolve(fakeReply({ quiz: STRUCTURE_REPLY.quiz.slice(0, 5) })), () => api('POST', 'structuregenerate', { body: { id: docId, prompt: '出5道面试会问的题' }, headers: asCookie(OWNER_COOKIE) }));
  const after = db.sb.tables.mdshare_doc_structure.filter((r) => r.id === docId).length;
  assert.equal(after, 1, 'still exactly one row for this document, not a second one');
  assert.equal(db.sb.tables.mdshare_doc_structure.find((r) => r.id === docId).prompt, '出5道面试会问的题');
});

test('structureForPage: after an edit the stale cache reaches ONLY the owner (flagged); every other viewer gets no reading modes (adversarial review F1: a stale cache can quote removed text)', async () => {
  const row = db.sb.tables.mdshare_pastes.find((p) => p.id === docId);
  row.content = row.content + '\n\n## 新增小节\n新内容。\n';
  const ownerPage = await call(renderHandler, { query: { id: docId }, headers: asCookie(OWNER_COOKIE) });
  assert.match(ownerPage.body, /"stale":true/, 'the owner still sees the cache, flagged stale, and can regenerate');
  const anonPage = await call(renderHandler, { query: { id: docId } });
  assert.equal(anonPage.statusCode, 200);
  assert.doesNotMatch(anonPage.body, /"stale":true/);
  assert.doesNotMatch(anonPage.body, /"concepts":\[/, 'no cached concepts are embedded for a non-owner once the document changed');
  const readerPreview = await call(renderHandler, { query: { id: docId, as: 'reader' }, headers: asCookie(OWNER_COOKIE) });
  assert.doesNotMatch(readerPreview.body, /"concepts":\[/, "the owner's ?as=reader preview shows what readers get");
});

test('F1 repro: a private line removed before publishing never reaches an anonymous reader through the quiz cache', async () => {
  const secret = '税前 412,000 美元的 Acme offer';
  const id = await seedDoc(`# 草稿\n\n## 硬件\n${secret}\n\n## 结论\n公开内容。\n`, { is_public: true });
  db.sb.seed('mdshare_doc_structure', { id, owner_id: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    content_hash: structure.contentHash(db.sb.tables.mdshare_pastes.find((p) => p.id === id).content), model: 'gpt-4o-mini', prompt: null,
    concepts: [{ id: 'c0', label: 'Offer', summary: secret, anchor: null, parent: null }], quiz: [], events: [], schema_version: 2 });
  db.sb.tables.mdshare_pastes.find((p) => p.id === id).content = '# 草稿\n\n## 结论\n公开内容。\n';
  const anonPage = await call(renderHandler, { query: { id } });
  assert.equal(anonPage.statusCode, 200);
  assert.ok(!anonPage.body.includes('412,000'), 'the removed private text must not be embedded for a reader');
});

test('F2: a failing reading-modes read (missing table, missing column, DB blip) renders the page without them, never a 500', async () => {
  const id = await seedDoc(SAMPLE_MD, { is_public: true });
  const prev = global.fetch;
  global.fetch = (url, opts) => (String(url).includes('/mdshare_doc_structure') ? Promise.resolve(new Response('{"message":"relation does not exist"}', { status: 404 })) : prev(url, opts));
  try {
    const anon = await call(renderHandler, { query: { id } });
    assert.equal(anon.statusCode, 200);
    const owner = await call(renderHandler, { query: { id }, headers: asCookie(OWNER_COOKIE) });
    assert.equal(owner.statusCode, 200);
  } finally { global.fetch = prev; }
});

test('F4: a failed save of a regenerated structure is an error, never a 200 with unsaved content', async () => {
  const id = await seedDoc(SAMPLE_MD, { is_public: true });
  await withOpenAI(() => fakeReply(), () => api('POST', 'structuregenerate', { body: { id }, headers: asCookie(OWNER_COOKIE) }));
  const prev = global.fetch;
  global.fetch = (url, opts) => (String(url).includes('/mdshare_doc_structure') && opts && opts.method === 'PATCH' ? Promise.resolve(new Response('boom', { status: 500 })) : prev(url, opts));
  try {
    const again = await withOpenAI(() => fakeReply(), () => api('POST', 'structuregenerate', { body: { id, prompt: '更难一点' }, headers: asCookie(OWNER_COOKIE) }));
    assert.equal(again.statusCode, 503);
  } finally { global.fetch = prev; }
});

test('F3: two concurrent first generations both succeed and leave exactly one row', async () => {
  const id = await seedDoc(SAMPLE_MD, { is_public: true });
  const [a, b] = await withOpenAI(() => fakeReply(), () => Promise.all([
    api('POST', 'structuregenerate', { body: { id }, headers: asCookie(OWNER_COOKIE) }),
    api('POST', 'structuregenerate', { body: { id }, headers: asCookie(OWNER_COOKIE) }),
  ]));
  assert.equal(a.statusCode, 200);
  assert.equal(b.statusCode, 200);
  assert.equal(db.sb.tables.mdshare_doc_structure.filter((r) => r.id === id).length, 1);
});

test('F5: non-string fields from a misbehaving model never crash validation', () => {
  const evil = { toString() { throw new Error('boom'); } };
  const headings = [{ id: 'h', text: 'H', level: 2 }];
  const out = structure.validateStructure({
    concepts: [{ label: evil, summary: ['x'], relation: {}, quote: evil, anchorIndex: 0, parentIndex: -1 }, { label: 42, summary: 's', relation: '', quote: '', anchorIndex: 0, parentIndex: -1 }],
    quiz: [{ q: evil, options: [evil, 'a', 'b', 'c'], correct: 0, explanation: evil, anchorIndex: 0 }],
    events: [{ date: evil, title: evil, gist: evil, anchorIndex: 0 }],
  }, headings);
  assert.ok(Array.isArray(out.concepts));
  assert.ok(out.concepts.some((c) => c.label === '42'));
});

test('F7: quizresult never stores more right answers than questions', async () => {
  const id = await seedDoc(SAMPLE_MD, { is_public: true });
  const r = await api('POST', 'quizresult', { body: { id, score: 999, total: 5, answers: [] }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(r.statusCode, 200);
  const row = db.sb.tables.mdshare_quiz_results.find((x) => x.id === r.body.result.id);
  assert.equal(row.score, 5);
});

test('reserveGeneration: the daily cap (50) is enforced and a 50th+1st attempt is a 429', async () => {
  const id = await seedDoc(SAMPLE_MD);
  const me = await asUser(1);
  for (let i = 0; i < 50; i++) db.sb.seed('mdshare_structure_generates', { id: `stg_seed_${i}`, owner_id: me.uid, created_at: new Date().toISOString() });
  await withOpenAI(() => Promise.resolve(fakeReply({})), async () => {
    const r = await api('POST', 'structuregenerate', { body: { id }, headers: asCookie(OWNER_COOKIE) });
    assert.equal(r.statusCode, 429, JSON.stringify(r.body));
  });
  db.sb.tables.mdshare_structure_generates = db.sb.tables.mdshare_structure_generates.filter((r) => !r.id.startsWith('stg_seed_'));
});

test('reserveGeneration: 10 concurrent callers racing for the last slot at 49/50 — exactly 1 succeeds', async () => {
  const me = await asUser(1);
  const existing = db.sb.tables.mdshare_structure_generates.filter((r) => r.owner_id === me.uid).length;
  for (let i = 0; i < 49 - existing; i++) db.sb.seed('mdshare_structure_generates', { id: `stg_race_${i}`, owner_id: me.uid, created_at: new Date().toISOString() });
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => structure.reserveGeneration(me)));
  const succeeded = results.filter((r) => r.status === 'fulfilled');
  assert.equal(succeeded.length, 1, `exactly one of 10 concurrent callers for the last slot succeeds (got ${succeeded.length})`);
  const rowsAfter = db.sb.tables.mdshare_structure_generates.filter((r) => r.owner_id === me.uid).length;
  assert.equal(rowsAfter, 50, `the cap holds exactly (got ${rowsAfter})`);
  db.sb.tables.mdshare_structure_generates = db.sb.tables.mdshare_structure_generates.filter((r) => !r.id.startsWith('stg_race_'));
});

test('cross-user isolation: user B cannot generate or read structure for user A\'s document', async () => {
  const net = { 'x-forwarded-for': '10.9.1.1' };
  const suRes = responseRecorder();
  await authHandler({ method: 'POST', query: { action: 'signup' }, body: { label: 'B' }, headers: net, socket: { remoteAddress: '10.9.1.1' } }, suRes);
  assert.equal(suRes.statusCode, 201);
  const bCookie = (await userCookie(suRes.body.user_id)).replace('mdshare_auth=', '');
  const asB = { cookie: `mdshare_auth=${bCookie}` };
  const aId = await seedDoc(SAMPLE_MD);
  const genB = await withOpenAI(() => Promise.resolve(fakeReply({})), () => api('POST', 'structuregenerate', { body: { id: aId }, headers: asB }));
  assert.equal(genB.statusCode, 404, "B generating for A's document gets 404, same as missing");
});

test('validateGenerateInput: prompt length is capped, missing prompt is fine', () => {
  const ok = structure.validateGenerateInput({ id: 'x' });
  assert.equal(ok.value.prompt, undefined);
  const long = structure.validateGenerateInput({ id: 'x', prompt: 'y'.repeat(300) });
  assert.ok(long.error);
});
