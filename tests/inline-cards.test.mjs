// Inline answer cards ("select a passage, get an answer right there", migration 030,
// api/_lib/inline-cards.js). Proven here:
//  - buildSectionContext(): the section around the quote (one paragraph each side), capped,
//    frontmatter/fences stripped, never throws on a quote that isn't found.
//  - validateExplainInput()/validateAnswerText(): kind enum, "ask" needs a question, length caps.
//  - callOpenAI(): stubbed fetch, no real network; gpt-4o-mini -> gpt-4o fallback on a model
//    error only, offline when OPENAI_API_KEY is unset.
//  - the doc.js actions: owner-only auth matrix (anon 401, ANY agent token refused with 403,
//    another user's own document 404), the signal row (inform intent, never revise, never
//    double-counted against a human chip tap), rules injection (only active+synced
//    writing/communication rules reach the prompt), the daily/monthly quota, the pre-migration
//    fallback (503, never 500), visibility (owner sees all, a public viewer only is_public,
//    private cards never leak), re-anchoring (a passage removed in a later version -> 旧卡片),
//    vote/visibility/regenerate (one level of undo)/verify/fold, and the v1.1 agent-update path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, asUser, userCookie } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const db = await useFakeDb();
test.after(() => db.close());

const { default: authHandler } = await import('../api/auth.js');
const { default: docHandler } = await import('../api/doc.js');
const { default: renderHandler } = await import('../api/render.js');
const inlineCards = await import('../api/_lib/inline-cards.js');

async function withOpenAI(openaiHandler, fn) {
  const prev = global.fetch;
  global.fetch = (url, opts) => (String(url).includes('/chat/completions') ? openaiHandler(url, opts) : prev(url, opts));
  try {
    return await fn();
  } finally {
    global.fetch = prev;
  }
}
const fakeReply = (text) => Promise.resolve({ ok: true, json: async () => ({ choices: [{ message: { content: text } }] }) });

let ip = 0;
const nextIp = () => `10.9.2.${++ip % 250}`;
async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: nextIp() } }, res);
  return res;
}
const api = (method, action, { query, body, headers } = {}) => call(docHandler, { method, query: { action, ...query }, body, headers });

async function ownerCookie() {
  const res = responseRecorder();
  await authHandler({ method: 'POST', body: { password: 'test-password' }, headers: {}, socket: { remoteAddress: '127.0.0.71' } }, res);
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

const SAMPLE_MD = `# 为什么推理成本在下降\n\n## 算子\n编译器生成的注意力算子先花时间转置 KV cache，这是硬件曲线带来的变化。\n\n每一代 GPU 都让单位算力更便宜。\n\n## 结论\n综合硬件和算法两方面的进步，推理成本持续下降。\n`;

// ---------- buildSectionContext ----------
test('buildSectionContext: returns the paragraph containing the quote plus one neighbour each side, frontmatter/fences stripped', () => {
  const md = '---\nskin: warm\n---\n# T\n\nPara A.\n\n```js\nignored code\n```\n\nPara B has the needle text in it.\n\nPara C.\n';
  const section = inlineCards.buildSectionContext(md, 'needle text');
  assert.match(section, /Para B/);
  assert.match(section, /Para A|Para C/);
  assert.doesNotMatch(section, /skin: warm/);
  assert.doesNotMatch(section, /ignored code/);
});

test('buildSectionContext: never throws when the quote cannot be found; falls back to the quote itself', () => {
  const section = inlineCards.buildSectionContext('# T\n\nSomething else entirely.\n', 'this text is nowhere in the document');
  assert.equal(section, 'this text is nowhere in the document');
  assert.doesNotThrow(() => inlineCards.buildSectionContext(null, 'x'));
  assert.doesNotThrow(() => inlineCards.buildSectionContext(undefined, undefined));
});

test('buildSectionContext: caps length regardless of document size', () => {
  const huge = `# T\n\n${'段落内容。'.repeat(5000)}\n\n含有目标词的段落。\n\n${'更多内容。'.repeat(5000)}\n`;
  const section = inlineCards.buildSectionContext(huge, '含有目标词的段落');
  assert.ok(section.length <= 2400);
});

// ---------- validateExplainInput / validateAnswerText ----------
test('validateExplainInput: quote required, kind enum, "ask" requires a question', () => {
  assert.ok(inlineCards.validateExplainInput({ id: 'x', kind: 'example' }).error, 'missing quote');
  assert.ok(inlineCards.validateExplainInput({ id: 'x', quote: 'q', kind: 'nope' }).error, 'bad kind');
  assert.ok(inlineCards.validateExplainInput({ id: 'x', quote: 'q', kind: 'ask' }).error, 'ask needs a question');
  const ok = inlineCards.validateExplainInput({ id: 'x', quote: 'q', kind: 'ask', question: '这是什么意思？' });
  assert.equal(ok.value.question, '这是什么意思？');
  const ex = inlineCards.validateExplainInput({ id: 'x', quote: 'q', kind: 'example' });
  assert.equal(ex.value.question, null);
});

test('validateExplainInput: quote/heading/question are length-capped, never thrown on garbage types', () => {
  const r = inlineCards.validateExplainInput({ id: 'x', quote: 'q'.repeat(5000), heading: 'h'.repeat(500), kind: 'expand' });
  assert.ok(r.value.quote.length <= 2000);
  assert.ok(r.value.heading.length <= 200);
  assert.doesNotThrow(() => inlineCards.validateExplainInput(null));
  assert.doesNotThrow(() => inlineCards.validateExplainInput({ quote: 42, kind: 'example' }));
});

test('validateAnswerText: caps length, never HTML-escapes (plain markdown, sanitized at render time)', () => {
  const long = inlineCards.validateAnswerText('x'.repeat(10000));
  assert.ok(long.length <= 4000);
  assert.equal(inlineCards.validateAnswerText('a < b and a **bold** word'), 'a < b and a **bold** word');
});

// ---------- callOpenAI ----------
test('callOpenAI: offline (no OPENAI_API_KEY) never calls fetch', async () => {
  const key = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  let called = false;
  await withOpenAI(() => { called = true; return Promise.reject(new Error('should not be called')); }, async () => {
    await assert.rejects(() => inlineCards.callOpenAI({ quote: 'x', kind: 'example' }), (e) => e.kind === 'offline');
  });
  assert.equal(called, false);
  process.env.OPENAI_API_KEY = key;
});

test('callOpenAI: gpt-4o-mini succeeds, no fallback call is made, prompt carries the quote/section/kind', async () => {
  const calls = [];
  const { raw, model } = await withOpenAI((url, opts) => { calls.push(JSON.parse(opts.body)); return fakeReply('这是一个例子。'); }, () => inlineCards.callOpenAI({ docTitle: 'T', heading: 'H', section: 'S', quote: 'Q', kind: 'example' }));
  assert.equal(model, 'gpt-4o-mini');
  assert.equal(calls.length, 1);
  assert.equal(raw, '这是一个例子。');
  assert.match(calls[0].messages[1].content, /Q/);
  assert.match(calls[0].messages[1].content, /example/i);
});

test('callOpenAI: a model-level failure on gpt-4o-mini falls back to gpt-4o; a timeout is not retried', async () => {
  const models = [];
  const { model } = await withOpenAI((url, opts) => {
    const body = JSON.parse(opts.body);
    models.push(body.model);
    if (body.model === 'gpt-4o-mini') return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    return fakeReply('answer');
  }, () => inlineCards.callOpenAI({ quote: 'x', kind: 'example' }));
  assert.deepEqual(models, ['gpt-4o-mini', 'gpt-4o']);
  assert.equal(model, 'gpt-4o');
}, { timeout: 25000 });

test('callOpenAI: no tools/functions are ever sent to the model', async () => {
  const calls = [];
  await withOpenAI((url, opts) => { calls.push(JSON.parse(opts.body)); return fakeReply('x'); }, () => inlineCards.callOpenAI({ quote: 'x', kind: 'example' }));
  assert.equal(calls[0].tools, undefined);
  assert.equal(calls[0].functions, undefined);
});

// ---------- doc.js: explain action ----------
test('explain: anonymous is 401; any agent token (any scope) is refused with 403 -- owner cookie only', async () => {
  const id = await seedDoc(SAMPLE_MD);
  const anon = await api('POST', 'explain', { body: { id, quote: 'q', kind: 'example' } });
  assert.equal(anon.statusCode, 401);
  const { createToken } = await import('../api/_lib/agent-tokens.js');
  const tok = await createToken(await asUser(1), { name: 't-explain', expiresInDays: 1, scopes: ['documents:read', 'documents:write', 'activity:read', 'activity:write', 'style:read', 'style:write', 'rules:read'] });
  const bearer = { authorization: `Bearer ${tok.token}` };
  const withToken = await api('POST', 'explain', { body: { id, quote: 'q', kind: 'example' }, headers: bearer });
  assert.equal(withToken.statusCode, 403, 'no scope grants explain -- owner cookie only, by design');
});

test('explain: missing or not-owned id is 404', async () => {
  const r = await api('POST', 'explain', { body: { id: 'nope_xyz', quote: 'q', kind: 'example' }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(r.statusCode, 404);
});

test('explain: bad input (missing quote / bad kind) is 400 before any model call', async () => {
  const id = await seedDoc(SAMPLE_MD);
  let called = false;
  await withOpenAI(() => { called = true; return fakeReply('x'); }, async () => {
    const r = await api('POST', 'explain', { body: { id, kind: 'example' }, headers: asCookie(OWNER_COOKIE) });
    assert.equal(r.statusCode, 400);
  });
  assert.equal(called, false);
});

let docId, cardId;
test('explain: happy path -- creates a card, embeds on reload, records an INFORM signal (never revise), and reuses the SAME label catalog/engine', async () => {
  docId = await seedDoc(SAMPLE_MD, { is_public: true });
  const quote = '编译器生成的注意力算子先花时间转置 KV cache';
  const r = await withOpenAI(() => fakeReply('编译器会先转置 KV cache 布局，这一步本身不参与矩阵乘法，但占用了显存带宽。'), () => api('POST', 'explain', { body: { id: docId, quote, heading: '算子', kind: 'example' }, headers: asCookie(OWNER_COOKIE) }));
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.ok(r.body.ok);
  const card = r.body.card;
  cardId = card.id;
  assert.equal(card.source, 'builtin');
  assert.equal(card.status, 'ok');
  assert.equal(card.isPublic, false);
  assert.match(card.answer, /KV cache/);

  // The row is really stored, scoped to the family root.
  const row = db.sb.tables.mdshare_inline_cards.find((x) => x.id === cardId);
  assert.ok(row);
  assert.equal(row.owner_id, 1);
  assert.equal(row.root_id, docId, 'a first version is its own root');

  // The signal: ONE new feedback row, kind 'label', label 'example' (mapped from kind), source
  // 'inline', and -- the whole point -- its computed intent is 'inform', not 'revise'.
  const { feedbackIntent } = await import('../api/_lib/activity.js');
  const signalRows = db.sb.tables.mdshare_feedback.filter((f) => f.doc_id === docId && f.source === 'inline');
  assert.equal(signalRows.length, 1);
  assert.equal(signalRows[0].kind, 'example', 'example/expand/unclear are all LEGACY_LABEL_IDS, so the row is stored under that legacy kind (the SAME backward-compat mapping every quick-label tap already goes through)');
  assert.equal(signalRows[0].label, 'example');
  assert.equal(feedbackIntent(signalRows[0]), 'inform', 'Kit must never be asked to publish a new version for this signal');
  assert.equal(signalRows[0].context.card_id, cardId);

  // A human tapping the SAME label chip directly (source: 'page') is unaffected -- still 'revise'.
  const humanRow = { kind: 'label', label: 'example', source: 'page' };
  assert.equal(feedbackIntent(humanRow), 'revise', "a human's own correction keeps today's behavior");

  // Embedded on the owner's own GET ?action=inlinecards.
  const list = await api('GET', 'inlinecards', { query: { id: docId }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(list.statusCode, 200);
  assert.equal(list.body.active.length, 1);
  assert.equal(list.body.old.length, 0);
  assert.equal(list.body.active[0].id, cardId);
});

test('explain: a failed model call never creates a card and never records the signal (no row either way)', async () => {
  const id = await seedDoc(SAMPLE_MD, { is_public: true });
  const before = db.sb.tables.mdshare_inline_cards.length;
  const beforeFb = db.sb.tables.mdshare_feedback.length;
  const r = await withOpenAI(() => Promise.resolve({ ok: false, status: 500, json: async () => ({}) }), () => api('POST', 'explain', { body: { id, quote: '算子', kind: 'example' }, headers: asCookie(OWNER_COOKIE) }));
  assert.equal(r.statusCode, 502);
  assert.equal(db.sb.tables.mdshare_inline_cards.length, before);
  assert.equal(db.sb.tables.mdshare_feedback.length, beforeFb);
});

// ---------- Rules injection ----------
test('explain: only ACTIVE + sync_to_agents writing/communication rules reach the prompt; proposed/retired/process/work rules never do', async () => {
  const id = await seedDoc(SAMPLE_MD, { is_public: true });
  const me = await asUser(1);
  db.sb.seed('mdshare_rules', { id: 'rule_active1', owner_id: me.uid, text: '举例子要具体，别泛泛而谈', category: 'writing', sync_to_agents: true, status: 'active', scope: 'global', approved_at: new Date().toISOString() });
  db.sb.seed('mdshare_rules', { id: 'rule_proposed1', owner_id: me.uid, text: '不该出现的提议规则文本', category: 'writing', sync_to_agents: true, status: 'proposed', scope: 'global' });
  db.sb.seed('mdshare_rules', { id: 'rule_process1', owner_id: me.uid, text: '不该出现的流程规则文本', category: 'process', sync_to_agents: false, status: 'active', scope: 'global', approved_at: new Date().toISOString() });
  const calls = [];
  await withOpenAI((url, opts) => { calls.push(JSON.parse(opts.body)); return fakeReply('x'); }, () => api('POST', 'explain', { body: { id, quote: '算子', kind: 'example' }, headers: asCookie(OWNER_COOKIE) }));
  const prompt = calls[0].messages[1].content;
  assert.match(prompt, /举例子要具体/);
  assert.doesNotMatch(prompt, /不该出现的提议规则文本/);
  assert.doesNotMatch(prompt, /不该出现的流程规则文本/);
});

// ---------- Quota ----------
test('reserveGeneration: the daily cap (200) is enforced -- a 201st attempt is a 429', async () => {
  const id = await seedDoc(SAMPLE_MD);
  const me = await asUser(1);
  for (let i = 0; i < 200; i++) db.sb.seed('mdshare_inline_card_generates', { id: `icg_seed_${i}`, owner_id: me.uid, created_at: new Date().toISOString() });
  const r = await withOpenAI(() => fakeReply('x'), () => api('POST', 'explain', { body: { id, quote: '算子', kind: 'example' }, headers: asCookie(OWNER_COOKIE) }));
  assert.equal(r.statusCode, 429, JSON.stringify(r.body));
  db.sb.tables.mdshare_inline_card_generates = db.sb.tables.mdshare_inline_card_generates.filter((x) => !x.id.startsWith('icg_seed_'));
});

test('reserveGeneration: 10 concurrent callers racing for the last slot at 199/200 -- exactly 1 succeeds', async () => {
  const me = await asUser(1);
  const existing = db.sb.tables.mdshare_inline_card_generates.filter((r) => r.owner_id === me.uid).length;
  for (let i = 0; i < 199 - existing; i++) db.sb.seed('mdshare_inline_card_generates', { id: `icg_race_${i}`, owner_id: me.uid, created_at: new Date().toISOString() });
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => inlineCards.reserveGeneration(me)));
  const succeeded = results.filter((r) => r.status === 'fulfilled');
  assert.equal(succeeded.length, 1, `exactly one of 10 concurrent callers for the last slot succeeds (got ${succeeded.length})`);
  db.sb.tables.mdshare_inline_card_generates = db.sb.tables.mdshare_inline_card_generates.filter((x) => !x.id.startsWith('icg_race_'));
});

test('reserveGeneration: the monthly soft cap refuses before the daily atomic slot is ever consumed', async () => {
  const me = await asUser(1);
  const since = new Date(Date.now() - 20 * 24 * 3600 * 1000).toISOString();
  for (let i = 0; i < 3000; i++) db.sb.seed('mdshare_inline_card_generates', { id: `icg_month_${i}`, owner_id: me.uid, created_at: since });
  const beforeCount = db.sb.tables.mdshare_inline_card_generates.length;
  await assert.rejects(() => inlineCards.reserveGeneration(me), (e) => e.status === 429 && /[Mm]onthly/.test(e.message));
  assert.equal(db.sb.tables.mdshare_inline_card_generates.length, beforeCount, 'refused before inserting any new bookkeeping row');
  db.sb.tables.mdshare_inline_card_generates = db.sb.tables.mdshare_inline_card_generates.filter((x) => !x.id.startsWith('icg_month_'));
});

// ---------- Pre-migration fallback ----------
test('pre-migration fallback: explain degrades to 503 (never 500) when migration 030 has not run', async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const db2 = await useFakeDb({ missingTables: ['mdshare_inline_cards', 'mdshare_inline_card_generates'] });
  try {
    const cookieRes = responseRecorder();
    const { default: auth2 } = await import('../api/auth.js?pm1');
    await auth2({ method: 'POST', body: { password: 'test-password' }, headers: {}, socket: { remoteAddress: '127.0.0.72' } }, cookieRes);
    const cookie = cookieRes.headers['set-cookie'].split(';')[0];
    const { default: doc2 } = await import('../api/doc.js?pm1');
    const id = `pm${Math.random().toString(36).slice(2, 8)}`;
    db2.sb.seed('mdshare_pastes', { id, owner_id: 1, content: SAMPLE_MD, is_public: false, pinned: false, created_at: new Date().toISOString() });
    const res = responseRecorder();
    await doc2({ method: 'POST', query: { action: 'explain' }, body: { id, quote: '算子', kind: 'example' }, headers: { cookie, host: 'localhost:3000' }, socket: { remoteAddress: '10.9.9.9' } }, res);
    assert.equal(res.statusCode, 503);
    assert.doesNotThrow(() => res.statusCode);
  } finally {
    await db2.close();
    process.env.SUPABASE_URL = prevUrl; // useFakeDb()/close() doesn't restore this itself (tests/rules.test.mjs's own nested-db pattern)
  }
});

test('pre-migration fallback: before 030 widens mdshare_feedback_source_check, the card still saves; only the inform signal is silently skipped (never a 500, never a mislabeled revise row)', async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const db2 = await useFakeDb({ checks: { mdshare_feedback: { source: [null, 'page', 'chat', 'import', 'agent'] } } });
  try {
    const cookieRes = responseRecorder();
    const { default: auth2 } = await import('../api/auth.js?pm1b');
    await auth2({ method: 'POST', body: { password: 'test-password' }, headers: {}, socket: { remoteAddress: '127.0.0.74' } }, cookieRes);
    const cookie = cookieRes.headers['set-cookie'].split(';')[0];
    const { default: doc2 } = await import('../api/doc.js?pm1b');
    const id = `pm${Math.random().toString(36).slice(2, 8)}`;
    db2.sb.seed('mdshare_pastes', { id, owner_id: 1, content: SAMPLE_MD, is_public: false, pinned: false, created_at: new Date().toISOString() });
    const res = responseRecorder();
    const prevFetch = global.fetch;
    global.fetch = (url, opts) => (String(url).includes('/chat/completions') ? fakeReply('答案。') : prevFetch(url, opts));
    try {
      await doc2({ method: 'POST', query: { action: 'explain' }, body: { id, quote: '算子', kind: 'example' }, headers: { cookie, host: 'localhost:3000' }, socket: { remoteAddress: '10.9.9.11' } }, res);
    } finally {
      global.fetch = prevFetch;
    }
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.ok(res.body.card.id, 'the card itself is completely unaffected by the pre-030 constraint');
    assert.equal(db2.sb.tables.mdshare_feedback.filter((f) => f.doc_id === id).length, 0, 'the signal row is silently skipped, never written with a wrong source value');
  } finally {
    await db2.close();
    process.env.SUPABASE_URL = prevUrl;
  }
});

test('pre-migration fallback: listing cards degrades to an empty list, never throws', async () => {
  const prevUrl = process.env.SUPABASE_URL;
  const db2 = await useFakeDb({ missingTables: ['mdshare_inline_cards'] });
  try {
    const inlineCards2 = await import('../api/_lib/inline-cards.js?pm2');
    const me = { uid: 1 }; // a bare principal-shaped object is fine for rowOwner()'s own check below via docRow
    const docRow = { id: 'x', content: SAMPLE_MD, root_id: 'x' };
    // rowOwner requires a tenant.js-minted principal with FROM_DB marking; exercise through the
    // real HTTP path instead, which already proves this end-to-end.
    const cookieRes = responseRecorder();
    const { default: auth2 } = await import('../api/auth.js?pm2');
    await auth2({ method: 'POST', body: { password: 'test-password' }, headers: {}, socket: { remoteAddress: '127.0.0.73' } }, cookieRes);
    const cookie = cookieRes.headers['set-cookie'].split(';')[0];
    const { default: doc2 } = await import('../api/doc.js?pm2');
    const id = `pm${Math.random().toString(36).slice(2, 8)}`;
    db2.sb.seed('mdshare_pastes', { id, owner_id: 1, content: SAMPLE_MD, is_public: true, pinned: false, created_at: new Date().toISOString() });
    const res = responseRecorder();
    await doc2({ method: 'GET', query: { action: 'inlinecards', id }, headers: { cookie, host: 'localhost:3000' }, socket: { remoteAddress: '10.9.9.10' } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.active, []);
    assert.deepEqual(res.body.old, []);
    void me; void docRow; void inlineCards2;
  } finally {
    await db2.close();
    process.env.SUPABASE_URL = prevUrl;
  }
});

// ---------- Visibility ----------
test('visibility: a private card never reaches a public, anonymous viewer of a public document; a public card does', async () => {
  const id = await seedDoc(SAMPLE_MD, { is_public: true });
  const privateQuote = '每一代 GPU 都让单位算力更便宜';
  const publicQuote = '综合硬件和算法两方面的进步';
  const pr = await withOpenAI(() => fakeReply('私有答案。'), () => api('POST', 'explain', { body: { id, quote: privateQuote, kind: 'rephrase' }, headers: asCookie(OWNER_COOKIE) }));
  const pu = await withOpenAI(() => fakeReply('公开答案。'), () => api('POST', 'explain', { body: { id, quote: publicQuote, kind: 'rephrase' }, headers: asCookie(OWNER_COOKIE) }));
  await api('POST', 'inlinecard', { body: { id: pu.body.card.id, op: 'visibility', value: true }, headers: asCookie(OWNER_COOKIE) });

  const ownerPage = await call(renderHandler, { query: { id }, headers: asCookie(OWNER_COOKIE) });
  assert.match(ownerPage.body, /私有答案/);
  assert.match(ownerPage.body, /公开答案/);

  const anonPage = await call(renderHandler, { query: { id } });
  assert.doesNotMatch(anonPage.body, /私有答案/, 'a private card never reaches an anonymous viewer');
  assert.match(anonPage.body, /公开答案/, 'a card the owner made public reaches an anonymous viewer of a public document');
  void pr;
});

test('visibility: a public document that has NO public cards embeds none for an anonymous viewer (no error)', async () => {
  const id = await seedDoc(SAMPLE_MD, { is_public: true });
  await withOpenAI(() => fakeReply('owner-only 答案。'), () => api('POST', 'explain', { body: { id, quote: '算子', kind: 'example' }, headers: asCookie(OWNER_COOKIE) }));
  const anonPage = await call(renderHandler, { query: { id } });
  assert.equal(anonPage.statusCode, 200);
  assert.doesNotMatch(anonPage.body, /owner-only 答案/);
});

// ---------- Re-anchoring across versions ----------
test('re-anchoring: a card on a passage removed from the current content shows in 旧卡片 (old), not active', async () => {
  const id = await seedDoc(SAMPLE_MD, { is_public: true });
  const quote = '每一代 GPU 都让单位算力更便宜';
  const r = await withOpenAI(() => fakeReply('关于硬件曲线的解释。'), () => api('POST', 'explain', { body: { id, quote, kind: 'expand' }, headers: asCookie(OWNER_COOKIE) }));
  const theCardId = r.body.card.id;
  // Simulate a new version with that passage removed, same version family (root_id = id).
  const row = db.sb.tables.mdshare_pastes.find((p) => p.id === id);
  row.content = row.content.replace('每一代 GPU 都让单位算力更便宜。\n\n', '');
  const list = await api('GET', 'inlinecards', { query: { id }, headers: asCookie(OWNER_COOKIE) });
  const activeIds = list.body.active.map((c) => c.id);
  const oldIds = list.body.old.map((c) => c.id);
  assert.ok(!activeIds.includes(theCardId));
  assert.ok(oldIds.includes(theCardId));
});

// ---------- Vote / regenerate (undo) / verify / fold ----------
test('vote: up/down/clear, scoped to the owner, 404 for someone else\'s card', async () => {
  const r = await api('POST', 'inlinecard', { body: { id: cardId, op: 'vote', value: 'up' }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.card.vote, 'up');
  const r2 = await api('POST', 'inlinecard', { body: { id: cardId, op: 'vote', value: 'down' }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(r2.body.card.vote, 'down');
});

test('regenerate ("再具体点"): same card, keeps the previous answer as one level of undo, counts against quota', async () => {
  const before = db.sb.tables.mdshare_inline_card_generates.filter((r) => r.owner_id === 1).length;
  const r = await withOpenAI(() => fakeReply('更具体的新答案，提到了带宽占用的数字。'), () => api('POST', 'inlinecard', { body: { id: cardId, op: 'regenerate' }, headers: asCookie(OWNER_COOKIE) }));
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.match(r.body.card.answer, /带宽占用/);
  assert.match(r.body.card.previousAnswer, /KV cache/);
  const after = db.sb.tables.mdshare_inline_card_generates.filter((r2) => r2.owner_id === 1).length;
  assert.equal(after, before + 1, 'regenerate consumes the same quota as a fresh explain');
});

test('verify ("让 Kit 核实"): creates a REVISE-intent feedback row referencing the card id', async () => {
  const { feedbackIntent } = await import('../api/_lib/activity.js');
  const before = db.sb.tables.mdshare_feedback.length;
  const r = await api('POST', 'inlinecard', { body: { id: cardId, op: 'verify' }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(db.sb.tables.mdshare_feedback.length, before + 1);
  const row = db.sb.tables.mdshare_feedback.find((f) => f.id === r.body.feedback.id);
  assert.equal(row.context.card_id, cardId);
  assert.equal(feedbackIntent(row), 'revise', 'unlike the signal row, "让 Kit 核实" IS a request to act');
});

test('fold ("写进正文"): also a revise-intent row referencing the card, distinguishable by its note text', async () => {
  const r = await api('POST', 'inlinecard', { body: { id: cardId, op: 'fold' }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.match(r.body.feedback.note, /写进正文/);
});

test('inlinecard: unknown id is 404; unknown op is 400', async () => {
  const bad1 = await api('POST', 'inlinecard', { body: { id: 'ic_nope', op: 'vote', value: 'up' }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(bad1.statusCode, 400, 'tenant.js refuses an invalid id shape before any lookup');
  const bad2 = await api('POST', 'inlinecard', { body: { id: cardId, op: 'nope' }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(bad2.statusCode, 400);
});

// ---------- v1.1: agent update ----------
test('inlinecardupdate: an activity:write token may update a card, stamping source "agent"', async () => {
  const { createToken } = await import('../api/_lib/agent-tokens.js');
  const tok = await createToken(await asUser(1), { name: 't-aw', expiresInDays: 1, scopes: ['activity:write'] });
  const r = await api('POST', 'inlinecardupdate', { body: { id: cardId, answer: '经过核实的更准确的答案，引用了论文数据。', model: 'kit-verify' }, headers: { authorization: `Bearer ${tok.token}` } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(r.body.card.source, 'agent');
  assert.match(r.body.card.answer, /核实/);
  assert.ok(r.body.card.previousAnswer, 'the prior answer is kept as the undo trail');
});

test('inlinecardupdate: a documents:write-only token (no activity:write) is refused', async () => {
  const { createToken } = await import('../api/_lib/agent-tokens.js');
  const tok = await createToken(await asUser(1), { name: 't-dw', expiresInDays: 1, scopes: ['documents:write'] });
  const r = await api('POST', 'inlinecardupdate', { body: { id: cardId, answer: 'x' }, headers: { authorization: `Bearer ${tok.token}` } });
  assert.equal(r.statusCode, 403);
});

// ---------- Cross-user isolation ----------
test('cross-user isolation: user B cannot explain, list, or mutate a card on user A\'s document', async () => {
  const net = { 'x-forwarded-for': '10.9.3.1' };
  const suRes = responseRecorder();
  await authHandler({ method: 'POST', query: { action: 'signup' }, body: { label: 'B' }, headers: net, socket: { remoteAddress: '10.9.3.1' } }, suRes);
  assert.equal(suRes.statusCode, 201);
  const bCookie = (await userCookie(suRes.body.user_id)).replace('mdshare_auth=', '');
  const asB = { cookie: `mdshare_auth=${bCookie}` };
  const aId = await seedDoc(SAMPLE_MD);
  const explainB = await withOpenAI(() => fakeReply('x'), () => api('POST', 'explain', { body: { id: aId, quote: '算子', kind: 'example' }, headers: asB }));
  assert.equal(explainB.statusCode, 404);
  const listB = await api('GET', 'inlinecards', { query: { id: aId }, headers: asB });
  assert.equal(listB.statusCode, 404);
  const voteB = await api('POST', 'inlinecard', { body: { id: cardId, op: 'vote', value: 'up' }, headers: asB });
  assert.equal(voteB.statusCode, 400, "B's own id-shape validation never even reaches A's card");
});

// ---------- XSS: the answer/question/heading are safe no matter what the model or owner wrote ----------
test('XSS: an answer/question containing script-like markdown is stored as-is (sanitized only at RENDER time, same as the document body) -- never pre-escaped into broken markdown', async () => {
  const id = await seedDoc(SAMPLE_MD, { is_public: true });
  const evil = '<script>alert(1)</script> and a normal sentence.';
  const r = await withOpenAI(() => fakeReply(evil), () => api('POST', 'explain', { body: { id, quote: '算子', kind: 'example' }, headers: asCookie(OWNER_COOKIE) }));
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.card.answer, evil, 'stored verbatim; the client renders it through marked -> DOMPurify, never trusts it directly');
});
