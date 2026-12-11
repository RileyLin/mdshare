// Launch P4 (2026-12-11): no outside user can make mdshare spend unbounded money. Every paid provider
// call passes api/_lib/spend.js -> migration 035's mdshare_reserve_spend (the fake database runs the same
// logic atomically). Proven here: each feature's per-user daily cap through its REAL call site, the
// global daily budget and its cutoff + once-a-day alert, the UTC reset, 10-way concurrency (no overshoot),
// user #1's exemption, the owner's stats view, and fail-closed behaviour.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, asUser, userCookie } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
process.env.OPENAI_API_KEY = 'test-key';
delete process.env.OPENAI_BASE_URL;
delete process.env.MDSHARE_DAILY_SPEND_CAP_USD;

const db = await useFakeDb();
test.after(() => db.close());

// OpenAI is stubbed in front of the fake database; every request that would have been billed is recorded.
const dbFetch = global.fetch;
const openaiCalls = [];
global.fetch = async (url, opts) => {
  if (!String(url).startsWith('https://api.openai.com/')) return dbFetch(url, opts);
  const body = JSON.parse(opts.body);
  openaiCalls.push({ url: String(url), model: body.model, body });
  const json = String(url).endsWith('/embeddings')
    ? { model: 'text-embedding-3-small', data: [{ embedding: new Array(1536).fill(0.01) }] }
    : { choices: [{ message: { content: body.response_format ? JSON.stringify({ topics: [], name: 'x' }) : 'An answer.' } }] };
  return { ok: true, status: 200, json: async () => json };
};

const spend = await import('../api/_lib/spend.js');
const inline = await import('../api/_lib/inline-cards.js');
const skins = await import('../api/_lib/skins.js');
const structure = await import('../api/_lib/structure.js');
const topics = await import('../api/_lib/topics.js');
const embeddings = await import('../api/_lib/embeddings.js');
const { default: docHandler } = await import('../api/doc.js');
const { Refused } = await import('../api/_lib/tenant.js');

const U2 = await asUser(2);
const U3 = await asUser(3);
const OWNER = await asUser(1);
const day = () => new Date().toISOString().slice(0, 10);
const reset = () => { db.sb.reset(); openaiCalls.length = 0; };
const rowsOf = (feature, d = day()) => db.sb.tables.mdshare_spend_feature_day.find((r) => r.day === d && r.feature === feature);
const totalMicro = (d = day()) => db.sb.tables.mdshare_spend_feature_day.filter((r) => r.day === d).reduce((n, r) => n + r.est_micro, 0);
const refusal = (status, re) => (e) => e instanceof Refused && e.status === status && re.test(e.message) && e.retryAfter > 0;
const events = (kind) => db.sb.tables.mdshare_events.filter((e) => e.kind === kind);
const alertDocs = () => db.sb.tables.mdshare_pastes.filter((p) => p.origin === 'agent:spend:system');

// ---------- estimates and config ----------
test('estimateMicro: grows with the request, covers the completion cap, is never zero, and prices an unknown model at the top row', () => {
  const small = spend.estimateMicro('gpt-4o-mini', 'x'.repeat(300), 400);
  const big = spend.estimateMicro('gpt-4o-mini', 'x'.repeat(30000), 400);
  assert.ok(big > small);
  assert.ok(small >= 400 * spend.PRICES_PER_M['gpt-4o-mini'].out, 'the completion cap is always paid for');
  assert.ok(spend.estimateMicro('gpt-4o', 'x', 400) > spend.estimateMicro('gpt-4o-mini', 'x', 400));
  assert.ok(spend.estimateMicro('some-new-model', 'x'.repeat(300), 400) >= spend.estimateMicro('gpt-4o', 'x'.repeat(300), 400), 'unknown models are priced like the most expensive known one, never free');
  assert.equal(spend.estimateMicro('text-embedding-3-small', '', 0), 1);
  assert.equal(spend.estimateMicro('gpt-4o-mini', '你'.repeat(300), 0), Math.ceil(300 * 3 / 3 * 0.15), 'a CJK character is 3 bytes, ~1 token: priced as such');
});

test('the global budget defaults to $5 and never turns into "no cap" for a missing, zero, negative or garbage value', () => {
  for (const v of [undefined, '', '0', '-3', 'abc', 'NaN']) {
    if (v === undefined) delete process.env.MDSHARE_DAILY_SPEND_CAP_USD; else process.env.MDSHARE_DAILY_SPEND_CAP_USD = v;
    assert.equal(spend.dailyCapMicro(), 5_000_000, `value ${JSON.stringify(v)}`);
  }
  process.env.MDSHARE_DAILY_SPEND_CAP_USD = '12.5';
  assert.equal(spend.dailyCapMicro(), 12_500_000);
  delete process.env.MDSHARE_DAILY_SPEND_CAP_USD;
});

test('every paid feature has a per-user daily cap, overridable per feature by env (a bad override falls back)', () => {
  assert.deepEqual(Object.keys(spend.FEATURES).sort(), ['embed_doc', 'embed_search', 'image', 'inline_answer', 'reading_modes', 'restyle', 'topic_tag']);
  for (const f of Object.keys(spend.FEATURES)) assert.ok(spend.userDailyCap(f) >= 1);
  process.env.MDSHARE_SPEND_USER_CAP_RESTYLE = '3';
  assert.equal(spend.userDailyCap('restyle'), 3);
  process.env.MDSHARE_SPEND_USER_CAP_RESTYLE = 'oops';
  assert.equal(spend.userDailyCap('restyle'), spend.FEATURES.restyle.userDaily);
  delete process.env.MDSHARE_SPEND_USER_CAP_RESTYLE;
});

// ---------- per-user caps, through each REAL call site (images: tests/image-gen.test.mjs) ----------
const SITES = {
  inline_answer: (me) => inline.callOpenAI({ me, quote: 'x', kind: 'example', section: 's' }),
  restyle: (me) => skins.callOpenAI({ me, prompt: 'warm paper' }),
  reading_modes: (me) => structure.callOpenAI({ me, body: 'text', headingList: '' }),
  topic_tag: (me) => topics.callTagger([], { title: 't', headings: [], bodyPrefix: 'b' }, me),
  embed_doc: (me) => embeddings.embedDocumentForBackfill(me, 'doc1', { title: 't', markdown: '# t\n\nbody' }, { dryRun: true }),
  embed_search: (me) => embeddings.augmentWithSemantic(me, { q: 'a query', limit: 5, offset: 0 }, { results: [], total: 0 }),
};
for (const feature of Object.keys(SITES)) {
  test(`${feature}: the per-user daily cap refuses call N+1 with a 429 that says when it resets, never reaches OpenAI, and does not touch another user`, async () => {
    reset();
    const envName = `MDSHARE_SPEND_USER_CAP_${feature.toUpperCase()}`;
    process.env[envName] = '3';
    try {
      for (let i = 0; i < 3; i++) await SITES[feature](U2);
      assert.equal(openaiCalls.length, 3);
      assert.equal(rowsOf(feature).calls, 3);
      if (feature === 'embed_search') {
        // best-effort by design: a refused semantic search leaves the substring result unchanged and calls nothing
        const before = { results: [], total: 0 };
        assert.equal(await SITES[feature](U2).then((r) => r.semantic), undefined);
        assert.equal(openaiCalls.length, 3);
        assert.deepEqual(await embeddings.augmentWithSemantic(U2, { q: 'a query', limit: 5, offset: 0 }, before), before);
      } else {
        await assert.rejects(() => SITES[feature](U2), refusal(429, /at most 3 per day\. It resets at 00:00 UTC \(in \d+/));
      }
      assert.equal(openaiCalls.length, 3, 'the refused call never reached the provider');
      assert.equal(rowsOf(feature).calls, 3, 'a refused call is not charged');
      assert.ok(rowsOf(feature).denied_user >= 1);
      await SITES[feature](U3); // another user is unaffected
      assert.equal(openaiCalls.length, 4);
    } finally { delete process.env[envName]; }
  });
}

test('the documented default per-user caps hold (no env): each feature refuses exactly at its number', async () => {
  reset();
  for (const [feature, f] of Object.entries(spend.FEATURES)) {
    for (let i = 0; i < f.userDaily; i++) await spend.reserveSpend(U2, feature, 5);
    await assert.rejects(() => spend.reserveSpend(U2, feature, 5), refusal(429, /Daily limit reached/), feature);
  }
});

test('a model fallback is a second outbound call and a second ledger entry', async () => {
  reset();
  const real = global.fetch;
  let n = 0;
  global.fetch = async (url, opts) => {
    if (String(url).startsWith('https://api.openai.com/') && n++ === 0) return { ok: false, status: 500, json: async () => ({}) };
    return real(url, opts);
  };
  try {
    const out = await inline.callOpenAI({ me: U2, quote: 'x', kind: 'example', section: 's' });
    assert.equal(out.model, 'gpt-4o');
    assert.equal(rowsOf('inline_answer').calls, 2);
  } finally { global.fetch = real; }
});

// ---------- no key, no ledger entry ----------
test('no OPENAI_API_KEY: nothing is reserved, nothing is called', async () => {
  reset();
  const key = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    await assert.rejects(() => SITES.inline_answer(U2), (e) => e.kind === 'offline');
    assert.equal(openaiCalls.length, 0);
    assert.equal(db.sb.tables.mdshare_spend_feature_day.length, 0);
  } finally { process.env.OPENAI_API_KEY = key; }
});

// ---------- global budget ----------
test('global daily budget: calls fit until the next one would pass the cap; then every paid feature is a 429 for everyone but user #1, the provider is never called, and the day is alerted exactly once', async () => {
  reset();
  process.env.MDSHARE_DAILY_SPEND_CAP_USD = '0.001'; // 1000 micro-dollars
  try {
    await spend.reserveSpend(U2, 'inline_answer', 400);
    await spend.reserveSpend(U3, 'restyle', 400);
    assert.equal(totalMicro(), 800);
    assert.equal(events('spend_cap_reached').length, 0, 'not reached yet');
    await assert.rejects(() => spend.reserveSpend(U2, 'inline_answer', 400), refusal(429, /AI features are paused for today.*00:00 UTC \(in \d+/));
    assert.equal(totalMicro(), 800, 'the refused call is not recorded as spend');
    // The cutoff is for everyone, on every feature, through the real call sites.
    for (const feature of Object.keys(SITES)) {
      const calls = openaiCalls.length;
      if (feature === 'embed_search') await SITES[feature](U3); // best-effort: skipped quietly
      else await assert.rejects(() => SITES[feature](U3), refusal(429, /paused for today/));
      assert.equal(openaiCalls.length, calls, `${feature}: no provider call after the cutoff`);
    }
    const U9 = await asUser(9);
    await assert.rejects(() => spend.reserveSpend(U9, 'topic_tag', 1), refusal(429, /paused for today/), 'even a 1 micro-dollar call');
    assert.equal(events('spend_cap_reached').length, 1, 'one event for the day, however many refusals');
    assert.equal(alertDocs().length, 1, 'one Inbox alert for the day');
    const doc = alertDocs()[0];
    assert.equal(doc.owner_id, 1);
    assert.equal(doc.is_public, false);
    assert.match(doc.title, /Daily AI budget reached/);
    assert.match(doc.content, /MDSHARE_DAILY_SPEND_CAP_USD/);
    assert.match(doc.content, /action=stats/);
    assert.equal(doc.doc_kind, 'report');
    assert.ok(db.sb.tables.mdshare_spend_trip.length === 1);
  } finally { delete process.env.MDSHARE_DAILY_SPEND_CAP_USD; }
});

test('reaching the cap exactly (not only exceeding it) turns the day off and alerts', async () => {
  reset();
  process.env.MDSHARE_DAILY_SPEND_CAP_USD = '0.001';
  try {
    await spend.reserveSpend(U2, 'inline_answer', 1000);
    assert.equal(events('spend_cap_reached').length, 1);
    await assert.rejects(() => spend.reserveSpend(U3, 'inline_answer', 1), refusal(429, /paused for today/));
  } finally { delete process.env.MDSHARE_DAILY_SPEND_CAP_USD; }
});

test('user #1 is never refused: not by the per-user cap, not after the global cutoff; his calls are still in the ledger', async () => {
  reset();
  process.env.MDSHARE_DAILY_SPEND_CAP_USD = '0.001';
  process.env.MDSHARE_SPEND_USER_CAP_INLINE_ANSWER = '2';
  try {
    for (let i = 0; i < 25; i++) await spend.reserveSpend(OWNER, 'inline_answer', 10);
    assert.equal(rowsOf('inline_answer').calls, 25, 'past the per-user cap of 2');
    await spend.reserveSpend(U2, 'restyle', 750); // 250 (owner) + 750 reaches the cap: trips the day
    await assert.rejects(() => spend.reserveSpend(U3, 'restyle', 1), refusal(429, /paused for today/));
    const before = openaiCalls.length;
    await SITES.inline_answer(OWNER); // the real call site, after the cutoff
    await SITES.restyle(OWNER);
    assert.equal(openaiCalls.length, before + 2);
    assert.ok(db.sb.tables.mdshare_spend_user_day.some((r) => r.owner_id === 1 && r.calls >= 26));
    assert.equal(totalMicro() > 1000, true, 'the owner is counted, so the total is true');
  } finally { delete process.env.MDSHARE_DAILY_SPEND_CAP_USD; delete process.env.MDSHARE_SPEND_USER_CAP_INLINE_ANSWER; }
});

// ---------- reset at UTC midnight ----------
test('everything resets at UTC midnight: counts, the cutoff, and the next day alerts again; yesterday stays in the ledger', async () => {
  reset();
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-11T23:59:30Z') });
  process.env.MDSHARE_DAILY_SPEND_CAP_USD = '0.001';
  process.env.MDSHARE_SPEND_USER_CAP_INLINE_ANSWER = '1';
  try {
    await spend.reserveSpend(U2, 'inline_answer', 100);
    await assert.rejects(() => spend.reserveSpend(U2, 'inline_answer', 100), (e) => e.status === 429 && /resets at 00:00 UTC \(in 1 min\)/.test(e.message) && e.retryAfter === 30);
    await spend.reserveSpend(U3, 'restyle', 900); // reaches the cap
    await assert.rejects(() => spend.reserveSpend(U3, 'restyle', 1), refusal(429, /paused for today/));
    assert.equal(events('spend_cap_reached').length, 1);

    mock.timers.setTime(Date.parse('2026-12-12T00:00:01Z'));
    await spend.reserveSpend(U2, 'inline_answer', 100); // user count is back to 0, budget is back
    await spend.reserveSpend(U3, 'restyle', 100);
    assert.equal(totalMicro('2026-12-12'), 200);
    assert.equal(totalMicro('2026-12-11'), 1000, "yesterday's ledger is kept");
    await spend.reserveSpend(U3, 'restyle', 800); // reaches the cap again today
    assert.equal(events('spend_cap_reached').length, 2, 'a new day alerts again');
    assert.equal(alertDocs().length, 2);
    await assert.rejects(() => spend.reserveSpend(U3, 'restyle', 1), refusal(429, /paused for today/));
  } finally { mock.timers.reset(); delete process.env.MDSHARE_DAILY_SPEND_CAP_USD; delete process.env.MDSHARE_SPEND_USER_CAP_INLINE_ANSWER; }
});

test('secondsToReset/resetsIn are exact to the UTC midnight', () => {
  assert.equal(spend.secondsToReset(Date.parse('2026-12-11T23:00:00Z')), 3600);
  assert.equal(spend.secondsToReset(Date.parse('2026-12-31T23:59:59Z')), 1);
  assert.equal(spend.resetsIn(Date.parse('2026-12-11T18:48:00Z')), '5 h 12 min');
  assert.equal(spend.resetsIn(Date.parse('2026-12-11T23:30:00Z')), '30 min');
});

// ---------- concurrency ----------
test('10 parallel calls from 10 users against a budget that fits 3 let exactly 3 through: the total never passes the cap, and exactly one alert is written', async () => {
  reset();
  process.env.MDSHARE_DAILY_SPEND_CAP_USD = '1'; // 1,000,000 micro-dollars
  try {
    const users = await Promise.all(Array.from({ length: 10 }, (_, i) => asUser(10 + i)));
    const results = await Promise.allSettled(users.map((u) => spend.reserveSpend(u, 'inline_answer', 300_000)));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 3);
    assert.equal(results.filter((r) => r.status === 'rejected' && r.reason.status === 429).length, 7);
    assert.ok(totalMicro() <= 1_000_000, `total ${totalMicro()} must not pass the cap`);
    assert.equal(totalMicro(), 900_000);
    assert.equal(events('spend_cap_reached').length, 1);
    assert.equal(alertDocs().length, 1);
  } finally { delete process.env.MDSHARE_DAILY_SPEND_CAP_USD; }
});

test('10 parallel calls whose estimates are tiny against a budget that is reached exactly overshoot by at most one call', async () => {
  reset();
  process.env.MDSHARE_DAILY_SPEND_CAP_USD = '0.001';
  try {
    const users = await Promise.all(Array.from({ length: 10 }, (_, i) => asUser(30 + i)));
    const results = await Promise.allSettled(users.map((u) => spend.reserveSpend(u, 'restyle', 400)));
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    assert.equal(ok, 2);
    assert.ok(totalMicro() <= 1000 + 400, 'never more than one call over');
  } finally { delete process.env.MDSHARE_DAILY_SPEND_CAP_USD; }
});

test('10 parallel calls by ONE user against a per-user cap of 3 let exactly 3 through', async () => {
  reset();
  process.env.MDSHARE_SPEND_USER_CAP_TOPIC_TAG = '3';
  try {
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => spend.reserveSpend(U2, 'topic_tag', 5)));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 3);
    assert.equal(rowsOf('topic_tag').calls, 3);
  } finally { delete process.env.MDSHARE_SPEND_USER_CAP_TOPIC_TAG; }
});

// ---------- fail closed ----------
test('an unreachable ledger refuses the paid call with a 503 and never reaches the provider', async () => {
  reset();
  const url = process.env.SUPABASE_URL;
  process.env.SUPABASE_URL = 'http://127.0.0.1:1';
  try {
    await assert.rejects(() => SITES.inline_answer(U2), (e) => e instanceof Refused && e.status === 503);
    assert.equal(openaiCalls.length, 0);
    // best-effort paths just skip
    assert.deepEqual(await embeddings.augmentWithSemantic(U2, { q: 'a query', limit: 5, offset: 0 }, { results: [], total: 0 }), { results: [], total: 0 });
    assert.equal(openaiCalls.length, 0);
  } finally { process.env.SUPABASE_URL = url; }
});

test('a malformed ledger request is refused before it is sent (bad feature, negative estimate)', async () => {
  const { reserveSpend } = await import('../api/_lib/tenant.js');
  await assert.rejects(() => reserveSpend(2, 'Bad Feature', 1, 1, 1));
  await assert.rejects(() => reserveSpend(2, 'restyle', -1, 1, 1));
  await assert.rejects(() => reserveSpend(2, 'restyle', 1.5, 1, 1));
  await assert.rejects(() => reserveSpend(0, 'restyle', 1, 1, 1));
  await assert.rejects(() => spend.reserveSpend(U2, 'not_a_feature', 1), /unknown feature/);
});

// ---------- the owner's view ----------
async function stats(headers) {
  const res = responseRecorder();
  await docHandler({ method: 'GET', query: { action: 'stats' }, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: '10.8.0.' + (1 + Math.floor(Math.random() * 200)) } }, res);
  return res;
}
test("owner stats: today's spend by feature, refusals, top users and the budget; non-owners get nothing", async () => {
  reset();
  process.env.MDSHARE_DAILY_SPEND_CAP_USD = '1';
  process.env.MDSHARE_SPEND_USER_CAP_RESTYLE = '1';
  try {
    await spend.reserveSpend(U2, 'inline_answer', 250_000);
    await spend.reserveSpend(U2, 'restyle', 100_000);
    await assert.rejects(() => spend.reserveSpend(U2, 'restyle', 100_000), /Daily limit reached/);
    await spend.reserveSpend(OWNER, 'embed_doc', 50);
    const ownerRes = await stats({ cookie: await userCookie(1) });
    assert.equal(ownerRes.statusCode, 200, JSON.stringify(ownerRes.body));
    const s = ownerRes.body.spend;
    assert.equal(s.day_utc, day());
    assert.equal(s.cap_usd, 1);
    assert.equal(s.total_usd, 0.3501); // 350,050 micro-dollars, 4 decimals
    assert.equal(s.remaining_usd, 0.65);
    assert.equal(s.cap_reached, false);
    assert.equal(s.by_feature[0].feature, 'inline_answer');
    assert.equal(s.by_feature[0].est_usd, 0.25);
    const restyle = s.by_feature.find((f) => f.feature === 'restyle');
    assert.deepEqual([restyle.calls, restyle.refused_user_cap, restyle.per_user_daily_cap], [1, 1, 1]);
    assert.equal(s.top_users[0].user_id, 2);
    assert.ok(s.resets_in_seconds > 0 && s.resets_in_seconds <= 86400);
    assert.equal(s.recent_days[0].day, day());
    assert.equal(JSON.stringify(ownerRes.body).includes('token'), false);
    const other = await stats({ cookie: await userCookie(2) });
    assert.ok([401, 403].includes(other.statusCode), `a non-owner is refused (got ${other.statusCode})`);
    assert.equal(other.body.spend, undefined);
    const anon = await stats({});
    assert.ok([401, 403].includes(anon.statusCode));
  } finally { delete process.env.MDSHARE_DAILY_SPEND_CAP_USD; delete process.env.MDSHARE_SPEND_USER_CAP_RESTYLE; }
});

// ---------- the alert document cannot be forged ----------
test('no create can plant a look-alike spend alert: the reserved origin is refused for a cookie create', async () => {
  reset();
  const { default: share } = await import('../api/share.js');
  const res = responseRecorder();
  await share({ method: 'POST', query: {}, headers: { host: 'localhost:3000', cookie: await userCookie(1) }, body: { markdown: '# fake alert', origin: 'agent:spend:system' }, socket: { remoteAddress: '10.7.0.1' } }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const row = db.sb.tables.mdshare_pastes.find((p) => p.content === '# fake alert');
  assert.ok(row);
  assert.notEqual(row.origin, 'agent:spend:system');
});

// ---------- review: anonymous publishing must not become an unledgered, exempt paid path ----------
// An anonymous create is filed under user #1's id but is not user #1 (its principal cannot read or be exempt).
// If it could reach the ledger it would never be refused by the per-user cap OR the global budget.
test('an anonymous publish makes no paid call and is never booked as user #1; a signed-in publish is ledgered under its own user', async () => {
  reset();
  const { default: share } = await import('../api/share.js');
  if (!db.sb.tables.mdshare_users.some((u) => u.id === 2)) db.sb.tables.mdshare_users.push({ id: 2, created_at: new Date().toISOString(), label: 'u2', entry_hash: null, disabled: false, quota_docs_per_day: 200, quota_bytes: 524288, sessions_valid_after: null });
  const body = { markdown: `# Anonymous note\n\n${'A paragraph about gardens and soil. '.repeat(20)}` };
  const anon = responseRecorder();
  await share({ method: 'POST', query: {}, headers: { host: 'localhost:3000' }, body, socket: { remoteAddress: '10.7.9.1' } }, anon);
  assert.equal(anon.statusCode, 200, JSON.stringify(anon.body));
  assert.equal(openaiCalls.length, 0, 'no OpenAI call for an anonymous create');
  assert.equal(db.sb.tables.mdshare_spend_user_day.length, 0, 'nothing booked to user #1 (or anyone)');
  const named = responseRecorder();
  await share({ method: 'POST', query: {}, headers: { host: 'localhost:3000', cookie: await userCookie(2) }, body, socket: { remoteAddress: '10.7.9.2' } }, named);
  assert.equal(named.statusCode, 200, JSON.stringify(named.body));
  assert.ok(openaiCalls.length >= 1, 'a signed-in publish is tagged/embedded');
  assert.ok(db.sb.tables.mdshare_spend_user_day.length >= 1 && db.sb.tables.mdshare_spend_user_day.every((r) => r.owner_id === 2), 'booked to user 2 only');
});
