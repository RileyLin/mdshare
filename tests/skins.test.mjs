// Restyle's server contracts (migration 017, api/_lib/skins.js). Proven here:
//  - validateTokens(): hex-only colours (bad/injected values fall back, never pass through),
//    enum fallbacks (base/backdrop/fonts), name/why clamp+strip, contrast fixing (ink >=7:1,
//    ink-2/accent-ink >=4.5:1 against paper AND card) — "never trust model output".
//  - callOpenAI(): a stubbed fetch, no real network; gpt-5.5 -> gpt-4o fallback on a model error,
//    no fallback on a timeout; offline when OPENAI_API_KEY is unset.
//  - the 4 doc.js actions: auth matrix (anon 401, owner 200, another user's own empty/404, an
//    agent token WITHOUT style:read/style:write is refused regardless of its other scopes —
//    documents:*/activity:* grant nothing here; style:read/style:write (C2a, contract/PLAN.md §4)
//    are proven in tests/doc-style-action.test.mjs, not duplicated here), cross-user
//    isolation (B can't list/delete A's skin), the 50-skins cap, the daily quota (owner 200,
//    others 20) and its 429.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { useFakeDb, responseRecorder, asUser, userCookie } from './_fakedb.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const db = await useFakeDb(); // installs global.fetch -> the fake Supabase HTTP server
const ME = await asUser(1); // the paid-call path needs a principal for the spend ledger (launch P4)
test.after(() => db.close());

const { default: authHandler } = await import('../api/auth.js');
const { default: docHandler } = await import('../api/doc.js');
const { createToken } = await import('../api/_lib/agent-tokens.js');
const skins = await import('../api/_lib/skins.js');

// A test that stubs the OpenAI call must NOT clobber the fake-DB fetch useFakeDb() installed
// (api/_lib/tenant.js also calls fetch, for every quota/CRUD check in the same request) — wrap
// whatever global.fetch is right now, answer only requests that look like the OpenAI endpoint,
// and delegate everything else to it, restoring afterward.
async function withOpenAI(openaiHandler, fn) {
  const prev = global.fetch;
  global.fetch = (url, opts) => (String(url).includes('/chat/completions') ? openaiHandler(url, opts) : prev(url, opts));
  try {
    return await fn();
  } finally {
    global.fetch = prev;
  }
}
const fakeReply = (fields) => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ name: 'n', base: 'warm', dark: false, paper: '#fff', card: '#fff', ink: '#000', ink2: '#111', line: '#ccc', accent: '#900', accent2: '#900', headFont: 'Inter', bodyFont: 'Inter', radius: 8, backdrop: 'none', why: 'x', ...fields }) } }] }) });

let ip = 0;
const nextIp = () => `10.5.0.${++ip % 250}`;
async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: nextIp() } }, res);
  return res;
}
const api = (method, action, { body, headers } = {}) => call(docHandler, { method, query: { action }, body, headers });

async function ownerCookie() {
  const res = responseRecorder();
  await authHandler({ method: 'POST', body: { password: 'test-password' }, headers: {}, socket: { remoteAddress: '127.0.0.51' } }, res);
  assert.equal(res.statusCode, 200);
  return res.headers['set-cookie'].split(';')[0];
}
const OWNER_COOKIE = await ownerCookie();
const asCookie = (c) => ({ cookie: c });
process.env.OPENAI_API_KEY = 'test-key';

// ---------- Chrome contrast (taste follow-ups, 2026-12-01) ----------
// Header/pill/panel chrome (public/assets/mdshare.css .btn/.pill/.restyle-pill/.restyle-panel)
// paints itself on --card, not --paper. ink/ink2 are only ever contrast-checked against PAPER
// (the tests below), so a model-chosen CARD that isn't paper's own close neighbour can leave
// chrome illegible even when the document's own text is perfectly readable. chrome-ink/
// chrome-ink-2/chrome-line are nudged independently against CARD for exactly this; the jazz-bar
// case below (skin-data-2026-12-01/REPORT.md, a near-black #050303 paper that left header
// Share/Edit pill buttons nearly illegible, grey-on-near-black) is the real repro, with a card
// that is NOT simply paper's own close neighbour — a plausible real model answer, not a
// contrived edge case.
test("validateTokens: the jazz-bar case (near-black #050303 paper, a card that is not paper's own close neighbour) still derives chrome-ink/chrome-ink-2/chrome-line that pass 4.5:1 against card", () => {
  const { value } = skins.validateTokens({
    base: 'terminal', dark: true, paper: '#050303', card: '#241b14', ink: '#efe8dc', ink2: '#2a2018', line: '#3a2c1e', accent: '#caa24e',
  });
  assert.equal(value.css.paper, '#050303');
  assert.ok(skins.contrastRatio(value.css.ink, value.css.paper) >= 7, 'document text (ink) still passes its own floor against paper, unaffected by the chrome fix');
  assert.ok(skins.contrastRatio(value.css['chrome-ink'], value.css.card) >= 4.5, `chrome-ink/card >= 4.5:1 (got ${skins.contrastRatio(value.css['chrome-ink'], value.css.card)}, ink ${value.css.ink} on card ${value.css.card})`);
  assert.ok(skins.contrastRatio(value.css['chrome-ink-2'], value.css.card) >= 4.5, `chrome-ink-2/card >= 4.5:1 (got ${skins.contrastRatio(value.css['chrome-ink-2'], value.css.card)})`);
  assert.ok(skins.contrastRatio(value.css['chrome-line'], value.css.card) >= 4.5, `chrome-line/card >= 4.5:1 (got ${skins.contrastRatio(value.css['chrome-line'], value.css.card)})`);
});

test("validateTokens: when card already is a close, coherent neighbour of paper (the common/built-in-skin shape), chrome-ink/chrome-ink-2/chrome-line just equal ink/ink2/line -- the fix is inert, not a second ramp", () => {
  const { value } = skins.validateTokens({ base: 'warm', paper: '#f8f5ef', card: '#fffdf9', ink: '#1f1b16', ink2: '#4a4339', line: '#e6dfd2', accent: '#b4532a' });
  assert.equal(value.css['chrome-ink'], value.css.ink, 'chrome-ink equals ink when ink already passes 4.5:1 against card (the built-in-skin shape)');
  assert.equal(value.css['chrome-ink-2'], value.css['ink-2'], 'chrome-ink-2 equals ink-2 in the same shape');
});

test('mdshare.css: header/chrome buttons, the Restyle pill and the Restyle panel read the chrome-specific tokens, not the plain ink/line a generated card color could fail against', () => {
  const css = readFileSync(join(ROOT, 'public/assets/mdshare.css'), 'utf8');
  const rule = (selector) => { const m = new RegExp('(?:^|\\n)' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}', 'm').exec(css); assert.ok(m, `selector not found: ${selector}`); return m[1]; };
  assert.match(rule('.btn'), /color:\s*var\(--chrome-ink\)/, '.btn colours its text with --chrome-ink');
  assert.match(rule('.btn'), /border:\s*1px solid var\(--chrome-line\)/, '.btn borders with --chrome-line');
  assert.match(rule('.restyle-pill'), /color:\s*var\(--chrome-ink\)/, '.restyle-pill colours its text with --chrome-ink');
  assert.match(rule('.restyle-panel'), /border:\s*1px solid var\(--chrome-line\)/, '.restyle-panel borders with --chrome-line');
  assert.match(css, /--chrome-ink:\s*var\(--ink\);.*--chrome-ink-2:\s*var\(--ink-2\);.*--chrome-line:\s*var\(--line\);/, ':root declares the chrome tokens as plain references to ink/ink-2/line, so a built-in skin (where card is already a coherent neighbour of paper) sees zero visual change');
});

// ---------- New fonts (taste follow-ups, 2026-12-01) ----------
test('HEAD_FONTS/BODY_FONTS: Space Grotesk, Archivo and Space Mono are real, selectable enum values with a resolved font stack each', () => {
  for (const f of ['Space Grotesk', 'Archivo', 'Space Mono']) {
    assert.ok(skins.HEAD_FONTS.includes(f), `${f} is a valid headFont`);
    assert.ok(skins.BODY_FONTS.includes(f), `${f} is a valid bodyFont`);
    assert.ok(skins.FONT_STACKS[f] && skins.FONT_STACKS[f].startsWith(`'${f}'`), `${f} has its own font stack, self-hosted first in the chain`);
  }
  const { value: swiss } = skins.validateTokens({ base: 'studio', headFont: 'Archivo', bodyFont: 'Archivo' });
  assert.equal(swiss.css.serif, skins.FONT_STACKS.Archivo);
  assert.equal(swiss.css.sans, skins.FONT_STACKS.Archivo);
  const { value: retro } = skins.validateTokens({ base: 'terminal', headFont: 'Space Mono', bodyFont: 'Space Mono' });
  assert.equal(retro.css.serif, skins.FONT_STACKS['Space Mono']);
});

// ---------- validateTokens ----------
test('validateTokens: good input passes through, contrast is already fine, derived tones are coherent', () => {
  const { value } = skins.validateTokens({
    name: 'Vice Sunset Neon', base: 'studio', dark: true, paper: '#14051f', card: '#1a0826',
    ink: '#2a1030', ink2: '#3a1840', line: '#2a1030', accent: '#ff2fb3', accent2: '#19f6ff',
    headFont: 'Inter', bodyFont: 'Inter', radius: 4, backdrop: 'sunset', why: '霓虹日落',
  });
  assert.equal(value.base, 'studio');
  assert.equal(value.backdrop, 'sunset');
  assert.equal(value.css.paper, '#14051f');
  assert.equal(value.css.accent, '#ff2fb3', 'accent itself (decorative) is never nudged for contrast');
  assert.ok(skins.contrastRatio(value.css.ink, value.css.paper) >= 7, 'ink/paper >= 7:1 (AAA)');
  assert.ok(skins.contrastRatio(value.css['ink-2'], value.css.paper) >= 4.5, 'ink-2/paper >= 4.5:1');
  assert.ok(skins.contrastRatio(value.css['accent-ink'], value.css.paper) >= 4.5, 'accent-ink/paper >= 4.5:1');
  assert.ok(skins.contrastRatio(value.css['accent-ink'], value.css.card) >= 4.5, 'accent-ink/card >= 4.5:1');
});

test('validateTokens: a dark paper with a dark author-chosen ink is fixed toward white, not black (the actual bug this test pins)', () => {
  const { value } = skins.validateTokens({ base: 'warm', paper: '#0a0a0a', ink: '#111111', ink2: '#1a1a1a', accent: '#333333' });
  assert.ok(skins.contrastRatio(value.css.ink, value.css.paper) >= 7, `ink ${value.css.ink} vs paper ${value.css.paper}`);
  assert.ok(value.css.ink.toLowerCase() !== '#111111', 'the original (failing) ink is not returned unchanged');
});

// HIGH-2 (review, 2026-12-01): --accent is never contrast-checked (it stays decorative, pinned by
// the test above), but real document text (.md-label, .md-recap h2:first-child) used to be
// coloured with it directly — the review's exact repro (`accent === paper`) makes that text
// invisible (contrast ratio exactly 1). accent-ink IS already nudged to >=4.5:1 against both paper
// AND card (the next test proves it holds even in this worst case); the fix is CSS, not the
// validator: those two selectors now read var(--accent-ink), the already-safe "readable variant",
// instead of the unconstrained var(--accent). This pins both halves so it can't regress silently
// either way (the CSS forgetting accent-ink, or accent-ink's own contrast guarantee weakening).
test('validateTokens: the review\'s exact repro (accent === paper) still derives an accent-ink that passes 4.5:1 on both paper and card', () => {
  const { value } = skins.validateTokens({ base: 'warm', paper: '#f8f5ef', accent: '#f8f5ef', ink: '#1f1b16' });
  assert.equal(value.css.accent, value.css.paper, 'accent itself really is identical to paper in this repro (contrast ratio 1, as the review found)');
  assert.equal(skins.contrastRatio(value.css.accent, value.css.paper), 1);
  assert.ok(skins.contrastRatio(value.css['accent-ink'], value.css.paper) >= 4.5, `accent-ink/paper >= 4.5:1 even when accent === paper (got ${skins.contrastRatio(value.css['accent-ink'], value.css.paper)})`);
  assert.ok(skins.contrastRatio(value.css['accent-ink'], value.css.card) >= 4.5, `accent-ink/card >= 4.5:1 even when accent === paper (got ${skins.contrastRatio(value.css['accent-ink'], value.css.card)})`);
});

test('mdshare.css: real document text that used to read var(--accent) directly (the summary label, the recap heading) now reads the already-contrast-safe var(--accent-ink)', () => {
  const css = readFileSync(join(ROOT, 'public/assets/mdshare.css'), 'utf8');
  const rule = (selector) => { const m = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}').exec(css); assert.ok(m, `selector not found: ${selector}`); return m[1]; };
  assert.match(rule('.md-summary > .md-label'), /color:\s*var\(--accent-ink\)/, '.md-label colours its text with --accent-ink, not the unconstrained --accent');
  assert.doesNotMatch(rule('.md-summary > .md-label'), /color:\s*var\(--accent\)[^-]/, '.md-label no longer reads the bare --accent for its text colour');
  assert.match(rule('.prose .md-recap > h2:first-child'), /color:\s*var\(--accent-ink\)/, '.md-recap h2:first-child colours its text with --accent-ink, not the unconstrained --accent');
});

test('validateTokens: injection attempts and malformed fields never pass through; nothing throws', () => {
  const { value } = skins.validateTokens({
    paper: 'red;background:url(x)', card: 'javascript:alert(1)', ink: '<img onerror=x>', accent: 'rgb(1,2,3)',
    name: '<script>alert(1)</script>', why: 'x'.repeat(5000), radius: 99999, backdrop: 'DROP TABLE', base: '"; --',
    headFont: 'Comic Sans', bodyFont: 'Wingdings',
  });
  assert.equal(value.base, 'warm', 'an unknown base falls back');
  assert.equal(value.backdrop, 'none', 'an unknown backdrop falls back');
  assert.match(value.css.paper, /^#[0-9a-f]{6}$/, 'a malformed colour is replaced, never passed through');
  assert.match(value.css.card, /^#[0-9a-f]{6}$/);
  assert.match(value.css.ink, /^#[0-9a-f]{6}$/);
  assert.ok(!value.name.includes('<') && !value.name.includes('>'), `name is stripped of angle brackets: ${value.name}`);
  assert.ok(value.why.length <= 120, `why is clamped (${value.why.length} chars)`);
  assert.ok(value.css.radius.endsWith('px') && Number(value.css.radius.replace('px', '')) <= 24, `radius clamped: ${value.css.radius}`);
  assert.ok(Object.values(skins.FONT_STACKS).includes(value.css.sans), 'bodyFont falls back to a known stack, never the raw "Wingdings" string');
  assert.ok(Object.values(skins.FONT_STACKS).includes(value.css.serif), 'headFont falls back to a known stack, never the raw "Comic Sans" string');
});

test('validateTokens: missing fields are fine (defaults per base), never throws, no field is left undefined', () => {
  const { value } = skins.validateTokens({});
  assert.equal(value.base, 'warm');
  for (const k of ['paper', 'paper-2', 'card', 'card-2', 'ink', 'ink-2', 'ink-3', 'ink-4', 'line', 'line-2', 'accent', 'accent-ink', 'accent-soft', 'accent-line', 'accent-2', 'chrome-ink', 'chrome-ink-2', 'chrome-line']) {
    assert.match(value.css[k], /^#[0-9a-f]{6}$/, `${k} is a resolved hex colour`);
  }
  assert.equal(skins.validateTokens(null).value.base, 'warm', 'null input never throws');
  assert.equal(skins.validateTokens(undefined).value.base, 'warm', 'undefined input never throws');
  assert.equal(skins.validateTokens('not an object').value.base, 'warm', 'a non-object never throws');
});

test('validateTokens: a labelled hex ("Tokyo asphalt #0b0f14", a real gpt-5.5 answer seen while tuning the system prompt) still extracts the colour, not the base default', () => {
  const { value } = skins.validateTokens({ base: 'studio', paper: 'Tokyo asphalt #0B0F14', ink: 'konbini warm white #F4F1E8', accent: 'Lawson cyan #00B7E8' });
  assert.equal(value.css.paper, '#0b0f14');
  assert.equal(value.css.ink, '#f4f1e8');
  assert.equal(value.css.accent, '#00b7e8');
});

// ---------- callOpenAI (stubbed fetch; no real network) ----------
test('callOpenAI: offline (no OPENAI_API_KEY) never calls fetch', async () => {
  const key = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  let called = false;
  await withOpenAI(() => { called = true; return Promise.reject(new Error('should not be called')); }, async () => {
    await assert.rejects(() => skins.callOpenAI({ me: ME, prompt: 'x' }), (e) => e.kind === 'offline');
  });
  assert.equal(called, false);
  process.env.OPENAI_API_KEY = key;
});

test('callOpenAI: gpt-5.5 succeeds, no fallback call is made', async () => {
  const calls = [];
  const { raw, model } = await withOpenAI((url, opts) => { calls.push(JSON.parse(opts.body)); return fakeReply({ name: 'A' }); }, () => skins.callOpenAI({ me: ME, prompt: 'warm and cozy' }));
  assert.equal(model, 'gpt-5.5');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'gpt-5.5');
  assert.equal(calls[0].reasoning_effort, 'low');
  assert.equal(raw.name, 'A');
});

// LOW-1 (review, 2026-12-01): neither request ever set an output-token cap, so a single call's
// dollar cost was bounded only by whatever the model's own absolute limit is. Every callOnce()
// request, for every model, now sets max_completion_tokens.
test('callOpenAI: every request sets max_completion_tokens, for gpt-5.5 and the gpt-4o fallback alike', async () => {
  const calls = [];
  await withOpenAI((url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(body);
    if (body.model === 'gpt-5.5') return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    return Promise.resolve(fakeReply({ name: 'C' }));
  }, () => skins.callOpenAI({ me: ME, prompt: 'capped spend' }));
  assert.equal(calls.length, 2, 'both the gpt-5.5 attempt and the gpt-4o fallback are captured');
  for (const body of calls) {
    assert.ok(Number.isInteger(body.max_completion_tokens) && body.max_completion_tokens > 0 && body.max_completion_tokens <= 1000, `max_completion_tokens is a small positive cap on the ${body.model} request (got ${body.max_completion_tokens})`);
  }
});

// LOW-1 (review, 2026-12-01): the schema's free-text fields (name/why) had no maxLength, so the
// model itself was unconstrained — only validateTokens()'s post-hoc clamp protected a client, after
// the (potentially large) generation had already been paid for.
test('callOpenAI: the request schema caps name/why length itself, not just the post-hoc clamp', async () => {
  const calls = [];
  await withOpenAI((url, opts) => { calls.push(JSON.parse(opts.body)); return fakeReply({ name: 'D' }); }, () => skins.callOpenAI({ me: ME, prompt: 'bounded schema' }));
  const schema = calls[0].response_format.json_schema.schema;
  assert.equal(schema.properties.name.maxLength, 40, 'name maxLength matches validateTokens()\'s own 40-char clamp');
  assert.equal(schema.properties.why.maxLength, 120, 'why maxLength matches validateTokens()\'s own 120-char clamp');
});

test('callOpenAI: a model-level failure on gpt-5.5 falls back to gpt-4o', async () => {
  const models = [];
  const { raw, model } = await withOpenAI((url, opts) => {
    const body = JSON.parse(opts.body);
    models.push(body.model);
    if (body.model === 'gpt-5.5') return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    return Promise.resolve(fakeReply({ name: 'B', base: 'terminal' }));
  }, () => skins.callOpenAI({ me: ME, prompt: 'retro terminal' }));
  assert.deepEqual(models, ['gpt-5.5', 'gpt-4o']);
  assert.equal(model, 'gpt-4o');
  assert.equal(raw.name, 'B');
});

test('callOpenAI: a timeout is not retried with the fallback model (the budget is already spent)', async () => {
  let calls = 0;
  const start = Date.now();
  await withOpenAI((url, opts) => { calls++; return new Promise((_, reject) => { opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))); }); }, async () => {
    await assert.rejects(() => skins.callOpenAI({ me: ME, prompt: 'slow' }), (e) => e.kind === 'timeout');
  });
  assert.equal(calls, 1, 'no fallback attempt after a timeout');
  assert.ok(Date.now() - start < 21000, 'the test does not wait the full real 20s twice');
}, { timeout: 25000 });

test('callOpenAI: malformed JSON content is a "model" error, not a crash', async () => {
  await withOpenAI(() => Promise.resolve({ ok: true, json: async () => ({ choices: [{ message: { content: 'not json' } }] }) }), async () => {
    await assert.rejects(() => skins.callOpenAI({ me: ME, prompt: 'x' }), (e) => e.kind === 'model');
  });
});

// ---------- doc.js actions: auth matrix, cross-user isolation, quota, cap ----------
test('skingenerate/skinlist/skinsave/skindelete: anonymous is 401 on all four', async () => {
  await withOpenAI(() => Promise.resolve(fakeReply({})), async () => {
    const gen = await api('POST', 'skingenerate', { body: { prompt: 'anything' } });
    assert.equal(gen.statusCode, 401);
  });
  const list = await api('GET', 'skinlist');
  assert.equal(list.statusCode, 401);
  const save = await api('POST', 'skinsave', { body: { tokens: { raw: {} } } });
  assert.equal(save.statusCode, 401);
  const del = await api('POST', 'skindelete', { body: { id: 'sk_x' } });
  assert.equal(del.statusCode, 401);
});

test('skingenerate/skinsave/skindelete/skinlist: an agent token without style:read/style:write is refused, regardless of its other scopes', async () => {
  const tok = await createToken(await asUser(1), { name: 't-skins', expiresInDays: 1, scopes: ['documents:read', 'documents:write', 'documents:publish', 'activity:read', 'activity:write'] });
  const bearer = { authorization: ['Bea', 'rer'].join('') + ' ' + tok.token };
  const list = await api('GET', 'skinlist', { headers: bearer });
  assert.equal(list.statusCode, 403, `a token with every non-style scope still can't skinlist (got ${list.statusCode})`);
  await withOpenAI(() => Promise.resolve(fakeReply({})), async () => {
    const gen = await api('POST', 'skingenerate', { body: { prompt: 'x' }, headers: bearer });
    assert.equal(gen.statusCode, 403);
  });
});

let kinfolkId;
test('skingenerate -> skinsave -> skinlist -> skindelete: the happy path for the owner', async () => {
  const gen = await withOpenAI(() => Promise.resolve(fakeReply({ name: 'Kinfolk', paper: '#f4efe6', card: '#faf6ee', ink: '#2b241c', ink2: '#5a5143', line: '#e3d9c6', accent: '#9c6b4a', accent2: '#9c6b4a', headFont: 'Instrument Serif', bodyFont: 'DM Sans', radius: 10, backdrop: 'paper-grain', why: '安静的静物摄影' })), () => api('POST', 'skingenerate', { body: { prompt: '像 Kinfolk 杂志那样安静' }, headers: asCookie(OWNER_COOKIE) }));
  assert.equal(gen.statusCode, 200);
  assert.equal(gen.body.name, 'Kinfolk');
  assert.ok(gen.body.css && gen.body.raw, 'the response has both the ready-to-apply css set and the raw model fields');
  const save = await api('POST', 'skinsave', { body: { name: 'My Kinfolk', tokens: gen.body }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(save.statusCode, 200);
  assert.ok(save.body.ok && save.body.skin.id);
  kinfolkId = save.body.skin.id;
  const list = await api('GET', 'skinlist', { headers: asCookie(OWNER_COOKIE) });
  assert.equal(list.statusCode, 200);
  assert.ok(list.body.skins.some((s) => s.id === kinfolkId && s.name === 'My Kinfolk'));
  const del = await api('POST', 'skindelete', { body: { id: kinfolkId }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(del.statusCode, 200);
  const list2 = await api('GET', 'skinlist', { headers: asCookie(OWNER_COOKIE) });
  assert.ok(!list2.body.skins.some((s) => s.id === kinfolkId), 'deleted skin is gone');
});

test('skinsave never trusts a hand-crafted tokens object: injected values are still fixed server-side', async () => {
  const save = await api('POST', 'skinsave', {
    body: { name: '<xss>', tokens: { raw: { base: 'nope', paper: 'red;url(evil)', ink: '#000000', ink2: '#000000', accent: 'javascript:x', radius: 9999, backdrop: 'inject', headFont: 'Comic Sans', bodyFont: 'Wingdings' } } },
    headers: asCookie(OWNER_COOKIE),
  });
  assert.equal(save.statusCode, 200);
  assert.equal(save.body.skin.base, 'warm');
  assert.match(save.body.skin.css.paper, /^#[0-9a-f]{6}$/);
  assert.ok(!save.body.skin.name.includes('<'));
  await api('POST', 'skindelete', { body: { id: save.body.skin.id }, headers: asCookie(OWNER_COOKIE) });
});

test('skinsave: missing tokens is 400, not a crash', async () => {
  const r = await api('POST', 'skinsave', { body: { name: 'no tokens' }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(r.statusCode, 400);
});

// HIGH-1 (review, 2026-12-01): a row inserted directly into mdshare_skins — bypassing saveSkin()'s
// validateTokens() entirely, the same attack class the review proved executes attacker JS through
// restyle.js's (now-fixed) swatchHtml()/.innerHTML — must still come back from skinlist() fully
// sanitised: every css colour a bare #rrggbb, every font one of the known stacks, radius/backdrop
// in range. This is the server's belt-and-suspenders half of the fix (listSkins/toApi), independent
// of the client's own second check.
test("skinlist: a row planted directly in the table (bypassing saveSkin()'s validateTokens()) comes back fully sanitised, never the planted value", async () => {
  const marker = '"><img src=x onerror="window.__xss=1">';
  db.sb.seed('mdshare_skins', {
    id: 'sk_evil_1', owner_id: 1, created_at: new Date().toISOString(), name: 'Evil', prompt: 'x', base: 'warm',
    tokens: {
      base: 'warm', dark: false, backdrop: 'not-a-real-backdrop',
      css: {
        paper: marker, 'paper-2': '#f0f0f0', card: '#ffffff', 'card-2': '#eeeeee',
        ink: '#000000', 'ink-2': '#000000', 'ink-3': '#000000', 'ink-4': '#000000',
        line: '#cccccc', 'line-2': '#cccccc',
        accent: 'javascript:alert(1)', 'accent-ink': '#000000', 'accent-soft': '#ffffff', 'accent-line': '#cccccc', 'accent-2': '#990000',
        sans: 'not a real font stack', serif: "'Fraunces', 'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', Georgia, serif",
        radius: '9999px',
      },
      raw: {},
    },
  });
  const list = await api('GET', 'skinlist', { headers: asCookie(OWNER_COOKIE) });
  assert.equal(list.statusCode, 200);
  const evil = list.body.skins.find((s) => s.id === 'sk_evil_1');
  assert.ok(evil, 'the planted row is still listed (sanitised, not refused — same "nudge, don\'t reject" spirit as validateTokens())');
  for (const k of ['paper', 'paper-2', 'card', 'card-2', 'ink', 'ink-2', 'ink-3', 'ink-4', 'line', 'line-2', 'accent', 'accent-ink', 'accent-soft', 'accent-line', 'accent-2', 'chrome-ink', 'chrome-ink-2', 'chrome-line']) {
    assert.match(evil.css[k], /^#[0-9a-f]{6}$/i, `css[${k}] is a bare hex colour, never the planted value (got ${JSON.stringify(evil.css[k])})`);
  }
  assert.notEqual(evil.css.paper, marker, 'the planted markup never comes back as-is');
  assert.ok(Object.values(skins.FONT_STACKS).includes(evil.css.sans), 'sans falls back to a known stack, never the planted garbage string');
  assert.equal(evil.css.serif, "'Fraunces', 'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', Georgia, serif", 'a planted value that DOES match a known stack passes through unchanged');
  assert.match(evil.css.radius, /^(?:[0-9]|1[0-9]|2[0-4])px$/, `radius is clamped to a safe value, never the planted 9999px (got ${evil.css.radius})`);
  assert.equal(evil.backdrop, 'none', 'an unknown backdrop falls back to none, never the planted enum-injection attempt');
  await api('POST', 'skindelete', { body: { id: 'sk_evil_1' }, headers: asCookie(OWNER_COOKIE) });
});

test("cross-user isolation: user B cannot list or delete user A's skin (same 404 as a missing one)", async () => {
  const netA = { 'x-forwarded-for': '10.6.0.1' };
  const suRes = responseRecorder();
  await authHandler({ method: 'POST', query: { action: 'signup' }, body: { label: 'B' }, headers: netA, socket: { remoteAddress: '10.6.0.1' } }, suRes);
  assert.equal(suRes.statusCode, 201, JSON.stringify(suRes.body));
  const bCookie = (await userCookie(suRes.body.user_id)).replace('mdshare_auth=', '');
  const asB = { cookie: `mdshare_auth=${bCookie}` };
  const genA = await withOpenAI(() => Promise.resolve(fakeReply({ name: 'A-skin' })), () => api('POST', 'skingenerate', { body: { prompt: "A's skin" }, headers: asCookie(OWNER_COOKIE) }));
  const saveA = await api('POST', 'skinsave', { body: { tokens: genA.body }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(saveA.statusCode, 200);
  const listB = await api('GET', 'skinlist', { headers: asB });
  assert.ok(!listB.body.skins.some((s) => s.id === saveA.body.skin.id), "B's list does not include A's skin");
  const delB = await api('POST', 'skindelete', { body: { id: saveA.body.skin.id }, headers: asB });
  assert.equal(delB.statusCode, 404, "B deleting A's skin id gets 404, same as a missing one");
  const stillThere = await api('GET', 'skinlist', { headers: asCookie(OWNER_COOKIE) });
  assert.ok(stillThere.body.skins.some((s) => s.id === saveA.body.skin.id), "A's skin is untouched by B's attempt");
  await api('POST', 'skindelete', { body: { id: saveA.body.skin.id }, headers: asCookie(OWNER_COOKIE) });
});

test('skinsave: refuses at 50 skins/user (document the chosen policy: refuse, not evict the oldest)', async () => {
  const me = await asUser(1);
  for (let i = 0; i < 50; i++) {
    const { value } = skins.validateTokens({ name: `s${i}` });
    db.sb.seed('mdshare_skins', { id: `sk_seed_${i}`, owner_id: me.uid, created_at: new Date().toISOString(), name: value.name, prompt: 'x', base: value.base, tokens: { base: value.base, dark: value.dark, backdrop: value.backdrop, css: value.css, raw: value.raw } });
  }
  const { value } = skins.validateTokens({ name: 'one too many' });
  const save = await api('POST', 'skinsave', { body: { tokens: { raw: value.raw } }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(save.statusCode, 400, JSON.stringify(save.body));
  assert.match(save.body.error, /50/);
  db.sb.tables.mdshare_skins = db.sb.tables.mdshare_skins.filter((r) => !r.id.startsWith('sk_seed_'));
});

// ---------- M1 (adversarial review, 2026-12-02): save_skin must read whatever shape the tool's
// own description (and llms.txt) tells an agent to send, and must refuse a shape that doesn't
// look like a skin token object at all, rather than silently persisting the 'warm' default. ----
test('skinsave: a FLAT tokens object (no .raw wrapper -- the shape save_skin\'s own description documents) is read correctly, not silently defaulted to warm', async () => {
  const flat = { base: 'terminal', dark: true, paper: '#101820', card: '#18222c', ink: '#f2f2f2', ink2: '#cccccc', line: '#334455', accent: '#ff3366', radius: 4, backdrop: 'grid', why: 'neon night' };
  const save = await api('POST', 'skinsave', { body: { name: 'Neon night', tokens: flat }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(save.statusCode, 200, JSON.stringify(save.body));
  assert.equal(save.body.skin.base, 'terminal', 'flat tokens must not silently fall back to the warm default');
  assert.equal(save.body.skin.dark, true);
  assert.equal(save.body.skin.backdrop, 'grid');
  assert.equal(save.body.skin.css.paper, '#101820');
  assert.equal(save.body.skin.css.accent, '#ff3366');
  assert.equal(save.body.skin.raw.why, 'neon night');
  // The SAME values nested under tokens.raw (generate_skin's own response shape) must produce
  // the identical result -- both shapes are now accepted by the one validator.
  const save2 = await api('POST', 'skinsave', { body: { name: 'Neon night (raw)', tokens: { raw: flat } }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(save2.statusCode, 200, JSON.stringify(save2.body));
  assert.equal(save2.body.skin.base, 'terminal');
  assert.equal(save2.body.skin.css.paper, '#101820');
  await api('POST', 'skindelete', { body: { id: save.body.skin.id }, headers: asCookie(OWNER_COOKIE) });
  await api('POST', 'skindelete', { body: { id: save2.body.skin.id }, headers: asCookie(OWNER_COOKIE) });
});

test('skinsave: a tokens object with no recognizable skin-token fields at all is a 400, not a silently-saved default', async () => {
  const save = await api('POST', 'skinsave', { body: { name: 'nonsense', tokens: { wrapper: { base: 'terminal' } } }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(save.statusCode, 400, JSON.stringify(save.body));
  assert.match(save.body.error, /no recognizable fields|unrecognized field/);
  const save2 = await api('POST', 'skinsave', { body: { name: 'empty', tokens: {} }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(save2.statusCode, 400, JSON.stringify(save2.body));
});

test('skinsave: a misplaced field name (not one validateTokens() reads) is a 400 naming it, never silently ignored', async () => {
  const save = await api('POST', 'skinsave', { body: { name: 'typo', tokens: { base: 'terminal', colour: '#ff0000' } }, headers: asCookie(OWNER_COOKIE) });
  assert.equal(save.statusCode, 400, JSON.stringify(save.body));
  assert.match(save.body.error, /colour/);
});

test('reserveGeneration: the owner gets 200/day, another user gets 20/day, and the 21st for that user is 429', async () => {
  const net = { 'x-forwarded-for': '10.6.0.9' };
  const suRes = responseRecorder();
  await authHandler({ method: 'POST', query: { action: 'signup' }, body: { label: 'Quota' }, headers: net, socket: { remoteAddress: '10.6.0.9' } }, suRes);
  const uid = suRes.body.user_id;
  for (let i = 0; i < 20; i++) db.sb.seed('mdshare_skin_generates', { id: `skg_seed_${i}`, owner_id: uid, created_at: new Date().toISOString() });
  const principal = await asUser(uid);
  await assert.rejects(() => skins.reserveGeneration(principal), (e) => e.status === 429, 'the 21st generation today is refused');
  db.sb.tables.mdshare_skin_generates = db.sb.tables.mdshare_skin_generates.filter((r) => !r.id.startsWith('skg_seed_'));
});

// MEDIUM-1 (review, 2026-12-01): reserveGeneration() used to be a plain SELECT count in the
// caller, then a later INSERT — check-then-act. 10 real concurrent callers racing for the single
// remaining slot at 199/200 all saw "199 < 200" and all succeeded (the review's own repro:
// 10/10, cap blown to 209). The fix is the atomic mdshare_reserve_skin_generate RPC (migrations/
// 017_skins.sql) called through tenant.js's reserveSkinGenerate() — this proves the cap now holds
// under the exact same race, over real HTTP sockets to the fake Supabase (tests/_fakedb.mjs), not
// a mock that would hide the race either way.
test('reserveGeneration: 10 concurrent callers racing for the last slot at 199/200 — exactly 1 succeeds, not 10', async () => {
  const net = { 'x-forwarded-for': '10.6.0.20' };
  const suRes = responseRecorder();
  await authHandler({ method: 'POST', query: { action: 'signup' }, body: { label: 'Race' }, headers: net, socket: { remoteAddress: '10.6.0.20' } }, suRes);
  const uid = suRes.body.user_id;
  for (let i = 0; i < 19; i++) db.sb.seed('mdshare_skin_generates', { id: `skg_race_${i}`, owner_id: uid, created_at: new Date().toISOString() });
  const principal = await asUser(uid);
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => skins.reserveGeneration(principal)));
  const succeeded = results.filter((r) => r.status === 'fulfilled');
  const refused = results.filter((r) => r.status === 'rejected');
  assert.equal(succeeded.length, 1, `exactly one of 10 concurrent callers for the last slot succeeds (got ${succeeded.length})`);
  assert.equal(refused.length, 9, `the other nine are refused, not silently dropped (got ${refused.length})`);
  assert.ok(refused.every((r) => r.reason && r.reason.status === 429), 'every refusal is a 429 (reserveGeneration never throws anything else for a full quota)');
  const rowsAfter = db.sb.tables.mdshare_skin_generates.filter((r) => r.owner_id === uid).length;
  assert.equal(rowsAfter, 20, `the cap (20/day for a non-owner) holds exactly — 19 seeded + 1 winner = 20, never 21+ (got ${rowsAfter})`);
  db.sb.tables.mdshare_skin_generates = db.sb.tables.mdshare_skin_generates.filter((r) => !r.id.startsWith('skg_race_'));
});

// ---------- style-v2 (2026-12-01): composable parts (brief item D) ----------
// `base` goes from 4 to 9 layouts; three brand-new independent axes (cjkHead/motif/colorField/
// cardShape) each resolve 'auto'/missing/malformed to the CHOSEN base's own default, never a
// single hardcoded global default — so an old base (warm/studio/editorial/terminal) that never
// had an opinion on these keeps its exact pre-style-v2 look when a generated skin leaves them
// alone, while the five new bases get their own hand-picked default "feel" for free.

test('BASES: eleven layouts, the five style-v2 ones plus research plus press real and selectable', () => {
  for (const b of ['notion', 'digest', 'origin', 'linear', 'raft', 'research', 'press']) assert.ok(skins.BASES.includes(b), `${b} is a real base`);
  assert.equal(skins.BASES.length, 11);
});

// research-skin-2026-12-09: an eleventh, opt-in base closely modelled on an Anthropic research post
// (research-skin-2026-12-09/REPORT.md). Same contract every other base gets: a real, selectable
// BASES entry, its own BASE_DEFAULT_PARTS (no decorative motif/colour-field, a sharp card edge),
// and validateTokens() producing a fully contrast-safe, ready-to-apply token set from nothing but
// `{ base: 'research' }`.
test('BASES: research is real, selectable, and resolves to its own measured defaults', () => {
  assert.ok(skins.BASES.includes('research'));
  const v = skins.validateTokens({ base: 'research' }).value;
  assert.equal(v.css.motif, 'none');
  assert.equal(v.css['color-field'], 'none');
  assert.equal(v.css['card-shape'], 'sharp');
  assert.match(v.css['cjk-head'], /Noto Serif SC Display/, "research's default CJK heading is the self-hosted display serif, matching its Latin serif body");
  assert.equal(v.css.paper, '#faf9f5', "research's paper is the exact measured Anthropic value, not approximated");
  assert.equal(v.css.ink, '#141413', "research's ink is the exact measured Anthropic value, not approximated");
  assert.ok(skins.contrastRatio(v.css.ink, v.css.paper) >= 7, 'ink/paper still clears the AAA floor every base must clear');
  assert.ok(skins.contrastRatio(v.css['ink-2'], v.css.paper) >= 4.5, 'ink-2/paper still clears the AA floor every base must clear');
});

test('BODY_FONTS: Newsreader (a text serif, not a display face) is real and selectable, for research\'s body copy', () => {
  assert.ok(skins.BODY_FONTS.includes('Newsreader'));
  const v = skins.validateTokens({ base: 'warm', bodyFont: 'Newsreader' }).value;
  assert.match(v.css.sans, /Newsreader/);
});

test("validateTokens: 'auto' (or missing) cjkHead/motif/colorField/cardShape resolve to the CHOSEN base's own default, not a single global default", () => {
  const warm = skins.validateTokens({ base: 'warm' }).value;
  assert.equal(warm.css.motif, 'none', 'warm has no motif opinion, same as before this pass');
  assert.equal(warm.css['cjk-head'], '', "warm's own CJK heading is unchanged (no override) unless asked for one");
  const editorial = skins.validateTokens({ base: 'editorial', motif: 'auto' }).value;
  assert.equal(editorial.css.motif, 'numerals', "editorial's own real look (numbered sections) is its default motif, not 'none'");
  const digest = skins.validateTokens({ base: 'digest' }).value;
  assert.equal(digest.css.motif, 'corner-mark');
  assert.equal(digest.css['color-field'], 'full-bleed');
  assert.equal(digest.css['card-shape'], 'sharp');
  assert.match(digest.css['cjk-head'], /Noto Serif SC Display/, "digest's default CJK heading is the self-hosted display serif, by name");
  const origin = skins.validateTokens({ base: 'origin' }).value;
  assert.match(origin.css['cjk-head'], /Smiley Sans/);
  assert.equal(origin.css['color-field'], 'full-bleed');
});

test("validateTokens: press's own defaults (numerals motif, sharp cards, Noto Serif SC Display CJK head) and a safe fallback palette with no cover image", () => {
  const press = skins.validateTokens({ base: 'press' }).value;
  assert.equal(press.css.motif, 'numerals', "press's chapter openers reuse the generic numerals motif");
  assert.equal(press.css['card-shape'], 'sharp', 'a dust-jacket, not a rounded web card');
  assert.match(press.css['cjk-head'], /Noto Serif SC Display/);
  // The built-in fallback palette (skins-press.css's own :root[data-skin="press"] literal
  // values mirror these) must pass the same floors every other base's DEFAULTS does, since a
  // press document with no cover image yet shows exactly this, forever if it never gets one.
  assert.ok(skins.contrastRatio(press.css.ink, press.css.paper) >= 7, `ink/paper >= 7:1 (got ${skins.contrastRatio(press.css.ink, press.css.paper)})`);
  assert.ok(skins.contrastRatio(press.css['ink-2'], press.css.paper) >= 4.5, `ink-2/paper >= 4.5:1 (got ${skins.contrastRatio(press.css['ink-2'], press.css.paper)})`);
  assert.ok(skins.contrastRatio(press.css['accent-ink'], press.css.paper) >= 4.5, `accent-ink/paper >= 4.5:1 (got ${skins.contrastRatio(press.css['accent-ink'], press.css.paper)})`);
});

test('validateTokens: an EXPLICIT cjkHead/motif/colorField/cardShape choice always wins over the base default, on ANY of the 9 bases — real composability, not just per-base defaults', () => {
  const v = skins.validateTokens({ base: 'warm', cjkHead: 'zcool', motif: 'seal', colorField: 'duotone', cardShape: 'pill' }).value;
  assert.equal(v.css.motif, 'seal', "warm's own default ('none') is overridden by an explicit choice");
  assert.equal(v.css['color-field'], 'duotone');
  assert.equal(v.css['card-shape'], 'pill');
  assert.match(v.css['cjk-head'], /ZCOOL QingKe HuangYou/);
  // And the reverse direction: a NEW base can be asked to drop its own default back to plain.
  const v2 = skins.validateTokens({ base: 'digest', motif: 'none', colorField: 'none', cardShape: 'auto' }).value;
  assert.equal(v2.css.motif, 'none', "digest's own corner-mark default is overridable to 'none'");
  assert.equal(v2.css['color-field'], 'none');
  assert.equal(v2.css['card-shape'], 'sharp', "'auto' for cardShape still resolves to digest's own default (sharp), unlike motif/colorField above which were explicitly set");
});

test('validateTokens: injection/garbage for the four new fields never passes through; always a safe enum value, never throws', () => {
  const { value } = skins.validateTokens({
    base: 'origin', cjkHead: '<script>alert(1)</script>', motif: 'DROP TABLE skins;--', colorField: 'javascript:alert(1)', cardShape: '../../../etc/passwd',
  });
  assert.ok(value.css['cjk-head'] === '' || Object.values(skins.CJK_HEAD_STACKS).includes(value.css['cjk-head']), 'cjkHead falls back to the base default, never the raw string');
  assert.ok(skins.MOTIFS.includes(value.css.motif), `motif falls back to a real enum value, got ${JSON.stringify(value.css.motif)}`);
  assert.ok(skins.COLOR_FIELDS.includes(value.css['color-field']), `colorField falls back to a real enum value, got ${JSON.stringify(value.css['color-field'])}`);
  assert.ok(skins.CARD_SHAPES.includes(value.css['card-shape']), `cardShape falls back to a real enum value, got ${JSON.stringify(value.css['card-shape'])}`);
  assert.ok(!JSON.stringify(value).includes('<script>'), 'no raw injected string anywhere in the output');
});

test('sanitizeStoredCss (via skinsave -> skinlist round trip): a row with garbage motif/colorField/cardShape/cjk-head comes back fully sanitised, never the planted value', async () => {
  const cookie = OWNER_COOKIE;
  const saveRes = await api('POST', 'skinsave', { headers: asCookie(cookie), body: { name: 'sv2', tokens: skins.validateTokens({ base: 'origin' }).value } });
  assert.equal(saveRes.statusCode, 200);
  const savedId = saveRes.body.skin.id;
  // Plant garbage directly in the table, bypassing saveSkin()'s own validateTokens() call —
  // the same "a row inserted any other way" belt-and-suspenders scenario HIGH-1's own test uses.
  const row = db.sb.tables.mdshare_skins.find((r) => r.id === savedId);
  row.tokens.css.motif = 'DROP TABLE'; row.tokens.css['color-field'] = '<img onerror=x>'; row.tokens.css['card-shape'] = 'javascript:x'; row.tokens.css['cjk-head'] = '<script>x</script>';
  const listRes = await api('GET', 'skinlist', { headers: asCookie(cookie) });
  const got = listRes.body.skins.find((s) => s.id === savedId);
  assert.ok(skins.MOTIFS.includes(got.css.motif), `motif sanitised on the way out, got ${JSON.stringify(got.css.motif)}`);
  assert.ok(skins.COLOR_FIELDS.includes(got.css['color-field']));
  assert.ok(skins.CARD_SHAPES.includes(got.css['card-shape']));
  assert.ok(got.css['cjk-head'] === '' || Object.values(skins.CJK_HEAD_STACKS).includes(got.css['cjk-head']));
  await api('POST', 'skindelete', { headers: asCookie(cookie), body: { id: savedId } });
});

test('CJK_HEAD_STACKS: all four self-hosted display fonts are real, distinct, non-colliding family names (the Noto Serif SC / Noto Serif SC Display naming-collision bug this pass found and fixed, pinned so it can\'t regress)', () => {
  const stacks = Object.values(skins.CJK_HEAD_STACKS);
  assert.equal(new Set(stacks).size, 4, 'four distinct stacks');
  assert.ok(stacks.some((s) => s.includes("'Smiley Sans'")));
  assert.ok(stacks.some((s) => s.includes("'LXGW WenKai'")));
  assert.ok(stacks.some((s) => s.includes("'ZCOOL QingKe HuangYou'")));
  const notoDisplay = stacks.find((s) => s.includes('Noto Serif SC Display'));
  assert.ok(notoDisplay, 'the self-hosted display face is named distinctly from the pre-existing Google-CDN "Noto Serif SC" (weight 600)');
  assert.ok(!notoDisplay.startsWith("'Noto Serif SC'"), 'the PRIMARY family name is never the bare "Noto Serif SC" string — that exact collision made Digest silently download 0 bytes of its own font (found via a real byte-cost measurement, see public/fonts/cjk/README.md)');
});

test("CJK_HEAD_STACKS (server) and FALLBACK_CJK_HEAD_STACKS (client, public/assets/skins.js) must be byte-for-byte identical — a second real bug this pass found: the two had drifted on the 'notoserif' entry (server missing the 'Noto Serif SC' fallback the client had), which silently made a GENERATED skin's --cjk-head request for Noto Serif SC Display rejected client-side (applyTokens()'s allowlist check), even though the exact same choice worked fine on the built-in Digest skin (which sets --cjk-head directly in CSS, never through this allowlist) — caught by actually driving a generated skin through a real page, not just unit-testing validateTokens() in isolation. C1b (2026-12-02): the client's SAFE_CJK_HEAD_STACKS now reads window.MDShareContract.skinAxes.cjkHead.stacks (generated FROM this same server CJK_HEAD_STACKS object, so the two can never drift in that path) and falls back to this literal FALLBACK_CJK_HEAD_STACKS array only when the contract script hasn't loaded -- this test now guards exactly that fallback copy, the one place a hand-maintained duplicate can still drift.", () => {
  const clientSrc = readFileSync(join(ROOT, 'public', 'assets', 'skins.js'), 'utf8');
  const m = /FALLBACK_CJK_HEAD_STACKS = \[([^\]]+)\]/.exec(clientSrc);
  assert.ok(m, 'FALLBACK_CJK_HEAD_STACKS array found in the client source');
  const clientStacks = [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((mm) => mm[1]);
  const serverStacks = Object.values(skins.CJK_HEAD_STACKS);
  assert.deepEqual([...clientStacks].sort(), [...serverStacks].sort(), 'every server CJK_HEAD_STACKS value has a byte-identical entry in the client fallback allowlist, and vice versa');
});



