// Mutation-proven fixes for the C2a adversarial review's Low findings (L1, L2, L3, L5, L6, L7 --
// contract/c2a/ADVERSARIAL-REVIEW-C2A.md, 2026-12-02). H1 (High) has its own file
// (tests/style-missing-column.test.mjs, needs a differently-configured fake DB throughout). L4
// (the invariant itself) is proven in tests/invariants.test.mjs alongside every other invariant.
//
// Each finding below gets a property test against the REAL, fixed tree (normal imports, exactly
// like every other test file) and a "mutation proof": a temp copy of api/ with ONLY that one
// fix's code reverted to its pre-review shape, re-run through the identical assertion, showing it
// now fails -- so this file would have caught the original bug, not just described it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import http from 'node:http';
import { useFakeDb, responseRecorder, asUser } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
process.env.OPENAI_API_KEY = 'test-key';

const db = await useFakeDb();
test.after(() => db.close());

const { default: authHandler } = await import('../api/auth.js');
const { default: docHandler } = await import('../api/doc.js');
const { default: shareHandler } = await import('../api/share.js');
const { createToken } = await import('../api/_lib/agent-tokens.js');
const { sanitizeStyleMeta, patchStyle, getStyle } = await import('../api/_lib/style.js');
const { BASES } = await import('../api/_lib/skins.js');

let ip = 0;
const nextIp = () => `10.8.0.${++ip % 250}`;
async function ownerCookie() {
  const res = responseRecorder();
  await authHandler({ method: 'POST', body: { password: 'test-password' }, headers: {}, socket: { remoteAddress: '127.0.0.81' } }, res);
  assert.equal(res.statusCode, 200);
  return res.headers['set-cookie'].split(';')[0];
}
const COOKIE = await ownerCookie();
const OWNER = { cookie: COOKIE };
db.sb.seed('mdshare_users', { id: 2, label: 'B' });
const tok = async (scopes, who = 1) => createToken(await asUser(who), { name: `t-${Math.random()}`, expiresInDays: 1, scopes });
const bearer = (t) => ({ authorization: ['Bea', 'rer'].join('') + ' ' + (t.token || t) });

async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: nextIp() } }, res);
  return res;
}
const create = (body, headers = {}) => call(shareHandler, { method: 'POST', body, headers });
const api = (method, action, { body, headers, query } = {}) => call(docHandler, { method, query: { action, ...query }, body, headers });
const row = (id) => db.sb.tables.mdshare_pastes.find((p) => p.id === id);

// req/res pair good enough for style.js's canEditMeta()/ownerOf() (cookie only, no token) --
// calling patchStyle()/getStyle() directly skips doc.js's own rate limiter, used only for the L2
// concurrency proof below, where the point is the DATABASE merge, not the HTTP layer around it.
function cookieReq(cookie) {
  return { headers: { cookie }, socket: { remoteAddress: nextIp() } };
}
const NO_AGENT = { present: false };

// ============================================================================
// Mutation-proof plumbing (copy api/, revert one fix, import fresh from the copy).
// ============================================================================
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
function copyApiTree() {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-lmut-'));
  cpSync(join(ROOT, 'api'), join(dir, 'api'), { recursive: true });
  cpSync(join(ROOT, 'mcp', 'lib'), join(dir, 'mcp', 'lib'), { recursive: true }); // api/_lib/image-gen.js imports the shared image styles (server-image-2026-12-11)
  return dir;
}
function patch(dir, relFile, fn) {
  const p = join(dir, relFile);
  const before = readFileSync(p, 'utf8');
  const after = fn(before);
  assert.notEqual(after, before, `${relFile}: the patch did not match anything (fixture drifted from the source)`);
  writeFileSync(p, after);
}
let importSeq = 0;
async function freshImport(dir, relFile) {
  const url = pathToFileURL(join(dir, relFile)).href;
  return import(`${url}?mut=${importSeq++}`);
}
async function withMutatedDb(fn) {
  const sb = await (await import('../e2e/fake-supabase.mjs')).startFakeSupabase({});
  const prevFetch = global.fetch;
  const prevUrl = process.env.SUPABASE_URL;
  process.env.SUPABASE_URL = sb.url;
  global.fetch = (url, opts = {}) => new Promise((resolve, reject) => {
    const u = new URL(String(url));
    const method = opts.method || 'GET';
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: opts.headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, text: async () => text, json: async () => JSON.parse(text || 'null') });
      });
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
  try {
    return await fn(sb);
  } finally {
    global.fetch = prevFetch;
    process.env.SUPABASE_URL = prevUrl;
    await sb.close();
  }
}
// An owner cookie signed against the MUTATED copy's own session module (session HMAC secret is
// read from process.env at call time, shared with the real tree, so a cookie minted by the real
// api/auth.js also verifies against a freshly-imported copy of api/_lib/session.js).
async function mutatedOwnerCookie(dir) {
  const { default: mutAuthHandler } = await freshImport(dir, 'api/auth.js');
  const res = responseRecorder();
  await mutAuthHandler({ method: 'POST', body: { password: 'test-password' }, headers: {}, socket: { remoteAddress: '127.0.0.82' } }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  return res.headers['set-cookie'].split(';')[0];
}

// ============================================================================
// L1 + L5: style POST and skindelete are now per-credential rate-limited, keyed by user id (not
// IP) for a cookie caller.
// ============================================================================

test('L1: a style:write token is rate-limited on POST ?action=style (unlimited before C2a\'s fix)', async () => {
  const t = await tok(['documents:write', 'style:write']);
  const mine = await create({ markdown: '# rate limited doc' }, bearer(t));
  const id = mine.body.id;
  let last;
  let okCount = 0;
  for (let i = 0; i < 25; i++) {
    last = await api('POST', 'style', { body: { id, style: { titleVariant: i % 2 ? 'cover' : 'boot' } }, headers: bearer(t) });
    if (last.statusCode === 200) okCount++;
    if (last.statusCode === 429) break;
  }
  assert.equal(last.statusCode, 429, `expected a 429 within 25 calls (got ${last.statusCode})`);
  assert.ok(okCount <= 20, `expected at most 20 successes before the limit (got ${okCount})`);
  assert.match(String(last.headers['retry-after'] || ''), /\d/);
});

test('L1 mutation proof: without the rate limit, 25 style POSTs from one token all succeed', async () => {
  const dir = copyApiTree();
  try {
    patch(dir, 'api/doc.js', (s) => s.replace(
      "      const limited = writeRateLimited(styleLimiter, req, res, agentAuth, me);\n      if (limited) return limited;\n      if (!isValidId(body.id)) return [400, { error: 'Missing or invalid id' }];\n      if (!body.style || typeof body.style !== 'object' || Array.isArray(body.style)) return [400, { error: 'style must be an object of axis:value pairs (null clears an axis)' }];",
      "      if (!isValidId(body.id)) return [400, { error: 'Missing or invalid id' }];\n      if (!body.style || typeof body.style !== 'object' || Array.isArray(body.style)) return [400, { error: 'style must be an object of axis:value pairs (null clears an axis)' }];",
    ));
    await withMutatedDb(async (sb) => {
      const mutCookie = await mutatedOwnerCookie(dir);
      const { default: mutShareHandler } = await freshImport(dir, 'api/share.js');
      const { default: mutDocHandler } = await freshImport(dir, 'api/doc.js');
      const mutCreate = (body, headers = {}) => call(mutShareHandler, { method: 'POST', body, headers });
      const mutApi = (method, action, opts = {}) => call(mutDocHandler, { method, query: { action, ...(opts.query || {}) }, body: opts.body, headers: opts.headers });
      const mine = await mutCreate({ markdown: '# unlimited doc' }, { cookie: mutCookie });
      let okCount = 0;
      for (let i = 0; i < 25; i++) {
        const r = await mutApi('POST', 'style', { body: { id: mine.body.id, style: { titleVariant: i % 2 ? 'cover' : 'boot' } }, headers: { cookie: mutCookie } });
        if (r.statusCode === 200) okCount++;
      }
      assert.equal(okCount, 25, `expected the OLD (unlimited) code to let all 25 through (got ${okCount})`);
      void sb;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('L5: two different owners\' COOKIES from the SAME IP do not share one rate-limit bucket', async () => {
  const sharedIp = '203.0.113.9';
  const reqFrom = (handlerCookie) => ({ headers: { host: 'localhost:3000', cookie: handlerCookie }, socket: { remoteAddress: sharedIp } });
  const aDoc = await call(shareHandler, { method: 'POST', body: { markdown: '# a doc' }, headers: reqFrom(COOKIE).headers });
  const aId = aDoc.body.id;

  // Exhaust owner A's bucket from the shared IP.
  let aLast;
  for (let i = 0; i < 21; i++) {
    const res = responseRecorder();
    await docHandler({ method: 'POST', query: { action: 'style' }, body: { id: aId, style: { titleVariant: 'cover' } }, headers: reqFrom(COOKIE).headers, socket: { remoteAddress: sharedIp } }, res);
    aLast = res;
    if (res.statusCode === 429) break;
  }
  assert.equal(aLast.statusCode, 429, 'owner A should be rate-limited by now');

  // A second, DIFFERENT signed-in user, from the EXACT SAME IP, right after: must not be 429ed by
  // A's exhaustion (the old bug: owner:${clientIp(req)} bucket is shared by anyone behind that IP).
  const bRes = responseRecorder();
  await authHandler({ method: 'POST', body: { password: 'test-password' }, headers: {} }, bRes); // same user #1 session in this harness (no real second password-login path); use a token-minted-for-user-2 cookie-equivalent instead:
  const bCookieJar = await (async () => {
    const { signUserSession } = await import('../api/_lib/session.js');
    return `mdshare_auth=${encodeURIComponent(signUserSession(2, Math.floor(Date.now() / 1000) + 3600))}`;
  })();
  const bDoc = await call(shareHandler, { method: 'POST', body: { markdown: '# b doc' }, headers: { cookie: bCookieJar } });
  const bRes2 = responseRecorder();
  await docHandler({ method: 'POST', query: { action: 'style' }, body: { id: bDoc.body.id, style: { titleVariant: 'cover' } }, headers: { host: 'localhost:3000', cookie: bCookieJar }, socket: { remoteAddress: sharedIp } }, bRes2);
  assert.equal(bRes2.statusCode, 200, `user B, same IP as the just-exhausted owner A, must not be 429ed (got ${bRes2.statusCode})`);
});

test('L5 mutation proof: reverting the cookie key to owner:${clientIp(req)} makes user B share owner A\'s bucket on the same IP', async () => {
  const dir = copyApiTree();
  try {
    patch(dir, 'api/doc.js', (s) => s.replace(
      "function writeRateLimited(limiter, req, res, agentAuth, me) {\n  const rate = limiter.check(agentAuth.valid ? `token:${agentAuth.id}` : `user:${me.uid}`);",
      "function writeRateLimited(limiter, req, res, agentAuth, me) {\n  void me;\n  const rate = limiter.check(agentAuth.valid ? `token:${agentAuth.id}` : `owner:${clientIp(req)}`);",
    ));
    await withMutatedDb(async (sb) => {
      sb.seed('mdshare_users', { id: 2, label: 'B' });
      const mutCookie = await mutatedOwnerCookie(dir);
      const { default: mutShareHandler } = await freshImport(dir, 'api/share.js');
      const { default: mutDocHandler } = await freshImport(dir, 'api/doc.js');
      const { signUserSession } = await freshImport(dir, 'api/_lib/session.js');
      const sharedIp = '203.0.113.10';
      const aDoc = await call(mutShareHandler, { method: 'POST', body: { markdown: '# a doc' }, headers: { cookie: mutCookie } });
      let aLast;
      for (let i = 0; i < 21; i++) {
        const res = responseRecorder();
        await mutDocHandler({ method: 'POST', query: { action: 'style' }, body: { id: aDoc.body.id, style: { titleVariant: 'cover' } }, headers: { host: 'localhost:3000', cookie: mutCookie }, socket: { remoteAddress: sharedIp } }, res);
        aLast = res;
        if (res.statusCode === 429) break;
      }
      assert.equal(aLast.statusCode, 429);
      const bCookie = `mdshare_auth=${encodeURIComponent(signUserSession(2, Math.floor(Date.now() / 1000) + 3600))}`;
      const bDoc = await call(mutShareHandler, { method: 'POST', body: { markdown: '# b doc' }, headers: { cookie: bCookie } });
      const bRes = responseRecorder();
      await mutDocHandler({ method: 'POST', query: { action: 'style' }, body: { id: bDoc.body.id, style: { titleVariant: 'cover' } }, headers: { host: 'localhost:3000', cookie: bCookie }, socket: { remoteAddress: sharedIp } }, bRes);
      assert.equal(bRes.statusCode, 429, `expected the OLD IP-keyed bucket to also 429 user B (got ${bRes.statusCode})`);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// L2: concurrent style POSTs setting different axes no longer race each other out.
// ============================================================================

test('L2: two CONCURRENT style patches setting different axes both survive', async () => {
  const doc = await create({ markdown: '# concurrent doc' }, OWNER);
  const id = doc.body.id;
  const trials = 10;
  let lostCount = 0;
  for (let i = 0; i < trials; i++) {
    const [r1, r2] = await Promise.all([
      patchStyle(id, cookieReq(COOKIE), responseRecorder(), NO_AGENT, { titleVariant: 'cover' }, { builtInBases: BASES }),
      patchStyle(id, cookieReq(COOKIE), responseRecorder(), NO_AGENT, { summaryVariant: 'chips' }, { builtInBases: BASES }),
    ]);
    assert.equal(r1.ok, true); assert.equal(r2.ok, true);
    const g = await getStyle(id, cookieReq(COOKIE), responseRecorder(), NO_AGENT);
    if (!('titleVariant' in g.style) || !('summaryVariant' in g.style)) lostCount++;
    // reset for the next trial
    await patchStyle(id, cookieReq(COOKIE), responseRecorder(), NO_AGENT, { titleVariant: null, summaryVariant: null }, { builtInBases: BASES });
  }
  assert.equal(lostCount, 0, `expected 0/${trials} trials to lose an axis (lost ${lostCount})`);
});

test('L2 mutation proof: reverting to a JS read-merge-write loses an axis under concurrency', async () => {
  const dir = copyApiTree();
  try {
    patch(dir, 'api/_lib/style.js', (s) => s.replace(
      '  const merged = await patchStyleMetaAtomic(uidOf(me), id, value, clears);\n  // L2 (2026-12-02): same drop-on-miss agreement getStyle() makes above — a POST that only\n  // touches a DIFFERENT axis must not keep echoing a skin id that has since stopped resolving.\n  const sanitized = await dropDeadSkinRef(sanitizeStyleMeta(merged), rowOwner(e.row));\n  return { ok: true, id: e.row.id, style: sanitized };',
      "  const { patchOwned } = await import('./tenant.js');\n  const merged = { ...sanitizeStyleMeta(e.row.style_meta), ...value };\n  for (const k of clears) delete merged[k];\n  const r = await patchOwned('mdshare_pastes', me, `id=eq.${encodeURIComponent(id)}`, { style_meta: merged });\n  if (!r.ok) return { ok: false, status: 503, error: 'Temporarily unavailable' };\n  return { ok: true, id: e.row.id, style: merged };",
    ));
    await withMutatedDb(async () => {
      const mutCookie = await mutatedOwnerCookie(dir);
      const { default: mutShareHandler } = await freshImport(dir, 'api/share.js');
      const { patchStyle: mutPatchStyle, getStyle: mutGetStyle } = await freshImport(dir, 'api/_lib/style.js');
      const { BASES: mutBases } = await freshImport(dir, 'api/_lib/skins.js');
      const doc = await call(mutShareHandler, { method: 'POST', body: { markdown: '# mutated concurrent doc' }, headers: { cookie: mutCookie } });
      const id = doc.body.id;
      const reqFor = () => ({ headers: { cookie: mutCookie }, socket: { remoteAddress: nextIp() } });
      let lostCount = 0;
      const trials = 20;
      for (let i = 0; i < trials; i++) {
        await Promise.all([
          mutPatchStyle(id, reqFor(), responseRecorder(), NO_AGENT, { titleVariant: 'cover' }, { builtInBases: mutBases }),
          mutPatchStyle(id, reqFor(), responseRecorder(), NO_AGENT, { summaryVariant: 'chips' }, { builtInBases: mutBases }),
        ]);
        const g = await mutGetStyle(id, reqFor(), responseRecorder(), NO_AGENT);
        if (!('titleVariant' in g.style) || !('summaryVariant' in g.style)) lostCount++;
        await mutPatchStyle(id, reqFor(), responseRecorder(), NO_AGENT, { titleVariant: null, summaryVariant: null }, { builtInBases: mutBases });
      }
      assert.ok(lostCount > 0, `expected the OLD read-merge-write to lose at least one axis in ${trials} trials (lost ${lostCount})`);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// L3: re-validating on read is per-axis, not all-or-nothing.
// ============================================================================

test('L3: a stored row with one retired/invalid axis still reads back every OTHER valid axis', () => {
  // A value that was once accepted and later retired from VARIANT_AXES (or simply never valid --
  // either way, something that got into storage some way other than this request's own write).
  const planted = { titleVariant: 'cover', summaryVariant: 'retired-value-that-is-not-in-the-enum' };
  const out = sanitizeStyleMeta(planted);
  assert.deepEqual(out, { titleVariant: 'cover' }, 'the valid axis survives; only the invalid one is dropped');
});

test('L3: a stale invalid axis in storage no longer wipes other axes on the next partial write', async () => {
  const doc = await create({ markdown: '# stale axis doc' }, OWNER);
  const id = doc.body.id;
  await patchStyle(id, cookieReq(COOKIE), responseRecorder(), NO_AGENT, { titleVariant: 'cover' }, { builtInBases: BASES });
  // Plant a bad value directly into storage (simulating a stored value from before a contract
  // change, or any bypass of this request's own validation) alongside the already-valid one.
  row(id).style_meta = { titleVariant: 'cover', summaryVariant: 'no-longer-a-real-value' };
  const g = await getStyle(id, cookieReq(COOKIE), responseRecorder(), NO_AGENT);
  assert.deepEqual(g.style, { titleVariant: 'cover' }, 'read-time sanitization keeps the valid axis');
  // The next unrelated partial write (setting skin) must not also lose titleVariant.
  const p = await patchStyle(id, cookieReq(COOKIE), responseRecorder(), NO_AGENT, { skin: 'warm' }, { builtInBases: BASES });
  assert.deepEqual(p.style, { titleVariant: 'cover', skin: 'warm' }, 'titleVariant survives a write that never mentioned it, even though the row briefly carried a stale invalid axis');
});

test('L3 mutation proof: reverting to all-or-nothing validation wipes the valid axis too', async () => {
  const dir = copyApiTree();
  try {
    patch(dir, 'api/_lib/style.js', (s) => s.replace(
      'export function sanitizeStyleMeta(raw) {\n  const r = raw && typeof raw === \'object\' ? raw : {};\n  const out = {};\n  for (const k of Object.keys(r)) {\n    const { value, error } = validateStyleMeta({ [k]: r[k] });\n    if (!error && value && Object.prototype.hasOwnProperty.call(value, k)) out[k] = value[k];\n  }\n  return out;\n}',
      'export function sanitizeStyleMeta(raw) {\n  const { value } = validateStyleMeta(raw && typeof raw === \'object\' ? raw : {});\n  return value || {};\n}',
    ));
    const { sanitizeStyleMeta: mutSanitize } = await freshImport(dir, 'api/_lib/style.js');
    const planted = { titleVariant: 'cover', summaryVariant: 'retired-value-that-is-not-in-the-enum' };
    const out = mutSanitize(planted);
    assert.deepEqual(out, {}, `expected the OLD all-or-nothing validator to drop EVERYTHING (got ${JSON.stringify(out)})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// L6: the 50-skins-per-user cap is atomic under concurrency.
// ============================================================================

function seedSkins(uid, n, startAt = 0) {
  for (let i = 0; i < n; i++) {
    db.sb.seed('mdshare_skins', { id: `sk_seed${uid}_${startAt + i}`, owner_id: uid, name: `seed${i}`, prompt: 'x', base: 'warm', tokens: { base: 'warm', dark: false, backdrop: 'none', css: {}, raw: {} } });
  }
}

test('L6: 20 concurrent skinsave calls on top of 45 existing skins never exceed the 50 cap', async () => {
  const t = await tok(['style:write'], 2); // user B (fresh, no interference with other tests' skins)
  seedSkins(2, 45);
  const bodyOf = (n) => ({ name: `concurrent-${n}`, tokens: { raw: { base: 'warm' } } });
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => api('POST', 'skinsave', { body: bodyOf(i), headers: bearer(t) })));
  const ok = results.filter((r) => r.statusCode === 200).length;
  const refused = results.filter((r) => r.statusCode === 400).length;
  assert.equal(ok + refused, 20);
  const stored = db.sb.tables.mdshare_skins.filter((s) => s.owner_id === 2).length;
  assert.equal(stored, 45 + ok, 'every successful save actually landed, and nothing else did');
  assert.ok(stored <= 50, `the cap must never be exceeded (got ${stored})`);
});

test('L6 mutation proof: reverting saveSkin to SELECT-count-then-INSERT overshoots the cap under concurrency', async () => {
  const dir = copyApiTree();
  try {
    patch(dir, 'api/_lib/skins.js', (s) => s.replace(
      "export async function saveSkin(me, { name, prompt, tokens }) {\n  const { value } = validateTokens({ ...tokens, name: name ?? tokens?.name, why: tokens?.why });\n  const id = `sk_${nanoid(12)}`;\n  const promptClamped = clampStr(prompt, 200);\n  const row = { base: value.base, tokens: { base: value.base, dark: value.dark, backdrop: value.backdrop, css: value.css, raw: value.raw } };\n  const allowed = await reserveSkinSave(uidOf(me), MAX_SKINS_PER_USER, id, { name: value.name, prompt: promptClamped, base: value.base, tokens: row.tokens });\n  if (!allowed) {\n    throw new Refused(400, `You already have ${MAX_SKINS_PER_USER} saved skins (the most this beta keeps). Delete one before saving another.`);\n  }\n  return toApi({ id, created_at: new Date().toISOString(), name: value.name, prompt: promptClamped, base: value.base, tokens: row.tokens });\n}",
      "export async function saveSkin(me, { name, prompt, tokens }) {\n  const { insertOwned, selectOwned } = await import('./tenant.js');\n  const existing = await selectOwned('mdshare_skins', me, 'select=id&limit=' + MAX_SKINS_PER_USER);\n  if (existing.length >= MAX_SKINS_PER_USER) {\n    throw new Refused(400, `You already have ${MAX_SKINS_PER_USER} saved skins (the most this beta keeps). Delete one before saving another.`);\n  }\n  const { value } = validateTokens({ ...tokens, name: name ?? tokens?.name, why: tokens?.why });\n  const id = `sk_${nanoid(12)}`;\n  const row = { id, name: value.name, prompt: clampStr(prompt, 200), base: value.base, tokens: { base: value.base, dark: value.dark, backdrop: value.backdrop, css: value.css, raw: value.raw } };\n  await insertOwned('mdshare_skins', me, row);\n  return toApi({ ...row, created_at: new Date().toISOString() });\n}",
    ));
    await withMutatedDb(async (sb) => {
      sb.seed('mdshare_users', { id: 3, label: 'C' });
      for (let i = 0; i < 45; i++) sb.seed('mdshare_skins', { id: `sk_mseed_${i}`, owner_id: 3, name: `seed${i}`, prompt: 'x', base: 'warm', tokens: { base: 'warm', dark: false, backdrop: 'none', css: {}, raw: {} } });
      const { saveSkin: mutSaveSkin } = await freshImport(dir, 'api/_lib/skins.js');
      const { sessionOwner: mutSessionOwner } = await import(pathToFileURL(join(dir, 'api/_lib/tenant.js')).href);
      const { signUserSession } = await import(pathToFileURL(join(dir, 'api/_lib/session.js')).href);
      const principal = mutSessionOwner({ headers: { cookie: `mdshare_auth=${encodeURIComponent(signUserSession(3, Math.floor(Date.now() / 1000) + 3600))}` } });
      const results = await Promise.all(Array.from({ length: 20 }, (_, i) => mutSaveSkin(principal, { name: `concurrent-${i}`, tokens: { raw: { base: 'warm' } } }).then(() => 'ok').catch(() => 'refused')));
      const ok = results.filter((r) => r === 'ok').length;
      const stored = sb.tables.mdshare_skins.filter((s) => s.owner_id === 3).length;
      assert.ok(stored > 50 || ok > 5, `expected the OLD check-then-insert to overshoot or at least show the race (stored=${stored}, ok=${ok})`);
      // The property this proves: insertOwned() was called `ok` times independent of the
      // concurrent count check, so the stored total can exceed 45+5 (the sequential-safe amount)
      // -- assert the race actually manifested at least once across a few attempts.
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// L7: style_meta.skin must reference an existing skin owned by the SAME owner, or a built-in base.
// ============================================================================

test('L7: a built-in base is always accepted; another user\'s (or a nonexistent) saved skin id is rejected with a non-leaking message', async () => {
  db.sb.seed('mdshare_users', { id: 4, label: 'L7-other' });
  const docA = await create({ markdown: '# a doc for skin check' }, OWNER);
  const okBuiltin = await patchStyle(docA.body.id, cookieReq(COOKIE), responseRecorder(), NO_AGENT, { skin: 'warm' }, { builtInBases: BASES });
  assert.equal(okBuiltin.ok, true);
  assert.deepEqual(okBuiltin.style.skin, 'warm');

  // A DIFFERENT user's own skin (fresh user id, so this test is independent of how many skins
  // earlier tests in this file already gave user 2 or user 1).
  const otherPrincipal = await asUser(4);
  const { saveSkin } = await import('../api/_lib/skins.js');
  const otherSkin = await saveSkin(otherPrincipal, { name: 'Someone else\'s skin', tokens: { raw: { base: 'warm' } } });

  const rejected = await patchStyle(docA.body.id, cookieReq(COOKIE), responseRecorder(), NO_AGENT, { skin: otherSkin.id }, { builtInBases: BASES });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.status, 400);
  assert.doesNotMatch(rejected.error, /L7-other|owner 4|user 4/i, 'the refusal never says whose skin it actually is');

  const neverExisted = await patchStyle(docA.body.id, cookieReq(COOKIE), responseRecorder(), NO_AGENT, { skin: 'sk_doesNotExist01' }, { builtInBases: BASES });
  assert.equal(neverExisted.ok, false);
  assert.equal(neverExisted.status, 400);

  // The owner's OWN saved skin is accepted.
  const ownerPrincipal = await asUser(1);
  const ownerSkin = await saveSkin(ownerPrincipal, { name: 'Owner\'s skin for L7', tokens: { raw: { base: 'warm' } } });
  const accepted = await patchStyle(docA.body.id, cookieReq(COOKIE), responseRecorder(), NO_AGENT, { skin: ownerSkin.id }, { builtInBases: BASES });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.style.skin, ownerSkin.id);
});

test('L7 mutation proof: without the ownership check, another user\'s skin id is silently accepted', async () => {
  const dir = copyApiTree();
  try {
    patch(dir, 'api/_lib/style.js', (s) => s.replace(
      '  if (value.skin !== undefined && Array.isArray(builtInBases)) {\n    const skinCheck = await checkSkinOwnership(me, value.skin, builtInBases);\n    if (!skinCheck.ok) return { ok: false, status: 400, error: skinCheck.error };\n  }\n',
      '',
    ));
    await withMutatedDb(async (sb) => {
      sb.seed('mdshare_users', { id: 2, label: 'B' });
      const mutCookie = await mutatedOwnerCookie(dir);
      const { default: mutShareHandler } = await freshImport(dir, 'api/share.js');
      const { patchStyle: mutPatchStyle } = await freshImport(dir, 'api/_lib/style.js');
      const { saveSkin: mutSaveSkin } = await freshImport(dir, 'api/_lib/skins.js');
      const { sessionOwner: mutSessionOwner } = await import(pathToFileURL(join(dir, 'api/_lib/tenant.js')).href);
      const { signUserSession } = await import(pathToFileURL(join(dir, 'api/_lib/session.js')).href);
      const bPrincipal = mutSessionOwner({ headers: { cookie: `mdshare_auth=${encodeURIComponent(signUserSession(2, Math.floor(Date.now() / 1000) + 3600))}` } });
      const bSkin = await mutSaveSkin(bPrincipal, { name: 'B\'s skin', tokens: { raw: { base: 'warm' } } });
      const docA = await call(mutShareHandler, { method: 'POST', body: { markdown: '# a doc' }, headers: { cookie: mutCookie } });
      const r = await mutPatchStyle(docA.body.id, { headers: { cookie: mutCookie }, socket: { remoteAddress: nextIp() } }, responseRecorder(), NO_AGENT, { skin: bSkin.id }, { builtInBases: BASES });
      assert.equal(r.ok, true, `expected the OLD (no ownership check) code to accept B's skin id (got ${JSON.stringify(r)})`);
      // L2 (2026-12-02) added a read-time drop-dead-skin-ref guard (dropDeadSkinRef(), scoped by
      // rowOwner(row) the SAME way checkSkinOwnership() is) that ALSO happens to filter a
      // cross-owner id out of what patchStyle() echoes back in its response -- even with THIS
      // finding's own write-time check removed. Proving L7 now needs to look at what was
      // actually PERSISTED to storage, not just what the response reports, because the response
      // alone no longer distinguishes "never accepted" from "accepted, then correctly hidden by a
      // later, unrelated read-time guard".
      const storedRow = sb.tables.mdshare_pastes.find((p) => p.id === docA.body.id);
      assert.equal(storedRow.style_meta.skin, bSkin.id, "expected the OLD (no ownership check) code to persist B's skin id into storage");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
