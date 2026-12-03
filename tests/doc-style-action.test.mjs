// Per-document style metadata (migration 023, api/_lib/style.js; contract/PLAN.md §2/§4, C2a).
// Proven here, using the SAME engine as the Aa/Restyle panel at every step (no second generator,
// no second validator, no second save path, no second list of allowed values):
//  - the style action's scope matrix: anonymous 401, owner cookie GET+POST, style:read token
//    reads only, style:write token writes only, a documents:*/activity:* token is refused with
//    the needed scope named, a legacy (scopes: null) token gets nothing;
//  - cross-tenant isolation: another user's token on this document is the same 404 as a missing
//    id, for a private AND a public document alike (style is never gated by is_public);
//  - merge-not-clobber: a partial POST leaves untouched keys alone; a `null` value clears an axis;
//  - validateStyleMeta()'s enum rejection surfaces through the action with the allowed values in
//    the message (contract.js is the only place that list is declared);
//  - version inheritance: a new version created with `parent` inherits the parent's style_meta
//    unconditionally, the exact instant it is created;
//  - contract's saved-skins leak guard: empty, never an error, for a caller that cannot read them;
//  - the 4 widened skin actions (skingenerate/skinlist/skinsave/skindelete): a style:write/
//    style:read token gets byte-identical results to the owner's own cookie session, and
//    skinsave's new per-credential rate limit actually fires for a token.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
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
const { validateStyleMeta, VARIANT_AXES } = await import('../api/_lib/contract.js');

let ip = 0;
const nextIp = () => `10.6.0.${++ip % 250}`;
async function ownerCookie() {
  const res = responseRecorder();
  await authHandler({ method: 'POST', body: { password: 'test-password' }, headers: {}, socket: { remoteAddress: '127.0.0.61' } }, res);
  assert.equal(res.statusCode, 200);
  return res.headers['set-cookie'].split(';')[0];
}
const COOKIE = await ownerCookie();
const OWNER = { cookie: COOKIE };
// A second user (B), seeded once, module-level — tests below use asUser(2)/createToken() to act
// for B without ever signing in as B; userActive()/accountRow() need a real mdshare_users row to
// resolve a token's owner as "active" rather than "disabled" (tenant.js), so this is required,
// not decorative. Seeded once (not per test) because this file never calls db.sb.reset() — a
// second seed() would duplicate the row and break the "exactly one row" assumption accountRow()
// makes.
db.sb.seed('mdshare_users', { id: 2, label: 'B' });
const tok = async (scopes, who = 1) => createToken(await asUser(who), { name: `t-${Math.random()}`, expiresInDays: 1, scopes });
// Same split-string convention tests/collections.test.mjs and tests/scopes.test.mjs already use,
// so a credential-shaped literal never sits whole in this file's source.
const bearer = (t) => ({ authorization: ['Bea', 'rer'].join('') + ' ' + (t.token || t) });

async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: nextIp() } }, res);
  return res;
}
const create = (body, headers = {}) => call(shareHandler, { method: 'POST', body, headers });
const styleGet = (id, headers = {}) => call(docHandler, { query: { action: 'style', id }, headers });
const stylePost = (body, headers = {}) => call(docHandler, { method: 'POST', query: { action: 'style' }, body, headers });
const contractGet = (headers = {}) => call(docHandler, { query: { action: 'contract' }, headers });
const api = (method, action, { body, headers } = {}) => call(docHandler, { method, query: { action }, body, headers });
const row = (id) => db.sb.tables.mdshare_pastes.find((p) => p.id === id);

async function withOpenAI(openaiHandler, fn) {
  const prev = global.fetch;
  global.fetch = (url, opts) => (String(url).includes('/chat/completions') ? openaiHandler(url, opts) : prev(url, opts));
  try { return await fn(); } finally { global.fetch = prev; }
}
const fakeReply = (fields) => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ name: 'n', base: 'warm', dark: false, paper: '#fff', card: '#fff', ink: '#000', ink2: '#111', line: '#ccc', accent: '#900', accent2: '#900', headFont: 'Inter', bodyFont: 'Inter', radius: 8, backdrop: 'none', why: 'x', ...fields }) } }] }) });

// getStyle()/patchStyle() return validateStyleMeta()'s own output verbatim, which is deliberately
// a null-prototype object (contract.js, defense in depth) -- this in-memory test harness stores a
// handler's res.json(value) call by REFERENCE (responseRecorder, no real HTTP round trip), so that
// null prototype survives into the assertion below, where assert.deepEqual (strict) checks
// prototypes too. A real HTTP response normalizes this away (JSON.stringify/parse always produces
// plain objects); tests/contract.test.mjs's own `plain()` helper exists for the exact same reason.
const plain = (o) => ({ ...o });

// ============================================================================
// Scope matrix
// ============================================================================

test('style action: anonymous is 401 on GET and POST, with the needed scope named in WWW-Authenticate', async () => {
  const pub = await create({ markdown: '# doc' }, OWNER);
  const id = pub.body.id;
  const g = await styleGet(id);
  assert.equal(g.statusCode, 401);
  assert.match(g.headers['www-authenticate'] || '', /scope="style:read"/);
  const p = await stylePost({ id, style: { titleVariant: 'cover' } });
  assert.equal(p.statusCode, 401);
  assert.match(p.headers['www-authenticate'] || '', /scope="style:write"/);
});

test('style action: the owner\'s cookie can GET and POST its own document', async () => {
  const pub = await create({ markdown: '# doc' }, OWNER);
  const id = pub.body.id;
  const g0 = await styleGet(id, OWNER);
  assert.equal(g0.statusCode, 200);
  assert.deepEqual(plain(g0.body.style), {}, 'nothing set yet reads back as {}, never null');
  assert.equal(g0.body.id, id);
  const p = await stylePost({ id, style: { titleVariant: 'cover' } }, OWNER);
  assert.equal(p.statusCode, 200);
  assert.equal(p.body.ok, true);
  assert.equal(p.body.id, id);
  assert.deepEqual(plain(p.body.style), { titleVariant: 'cover' });
  const g1 = await styleGet(id, OWNER);
  assert.deepEqual(plain(g1.body.style), { titleVariant: 'cover' });
});

test('style action: a style:read token can GET but gets 403 (naming style:write) on POST', async () => {
  const pub = await create({ markdown: '# doc' }, OWNER);
  const id = pub.body.id;
  const t = await tok(['style:read']);
  const g = await styleGet(id, bearer(t));
  assert.equal(g.statusCode, 404, 'the style:read scope check passes, but ownership (canEditMeta) does not -- this token did not create this row, same 404 as collection/translation');
  // Create a document AS a style:read token so it owns one, then prove style:read reads but
  // cannot write.
  const readTok = await tok(['documents:write', 'style:read']);
  const mine = await create({ markdown: '# mine' }, bearer(readTok));
  const g2 = await styleGet(mine.body.id, bearer(readTok));
  assert.equal(g2.statusCode, 200, 'style:read reads a document this exact token created');
  const p2 = await stylePost({ id: mine.body.id, style: { titleVariant: 'cover' } }, bearer(readTok));
  assert.equal(p2.statusCode, 403);
  assert.match(p2.body.error, /style:write scope/);
});

test('style action: a style:write token can write a document it created, but GET on the same token is 403 (naming style:read)', async () => {
  const writeTok = await tok(['documents:write', 'style:write']);
  const mine = await create({ markdown: '# agent doc' }, bearer(writeTok));
  const id = mine.body.id;
  const p = await stylePost({ id, style: { summaryVariant: 'chips' } }, bearer(writeTok));
  assert.equal(p.statusCode, 200);
  assert.deepEqual(p.body.style, { summaryVariant: 'chips' });
  const g = await styleGet(id, bearer(writeTok));
  assert.equal(g.statusCode, 403, 'style:write alone does not grant style:read');
  assert.match(g.body.error, /style:read scope/);
});

test('style action: a style:read+style:write token on a document it created can both read and write', async () => {
  const full = await tok(['documents:write', 'style:read', 'style:write']);
  const mine = await create({ markdown: '# full doc' }, bearer(full));
  const id = mine.body.id;
  assert.equal((await styleGet(id, bearer(full))).statusCode, 200);
  const p = await stylePost({ id, style: { titleVariant: 'boot' } }, bearer(full));
  assert.equal(p.statusCode, 200);
  const g = await styleGet(id, bearer(full));
  assert.deepEqual(plain(g.body.style), { titleVariant: 'boot' });
});

test('style action: a documents:read+documents:write token (no style scope) is refused on both, with the needed scope named', async () => {
  const docTok = await tok(['documents:read', 'documents:write', 'documents:publish']);
  const mine = await create({ markdown: '# doc tok owns' }, bearer(docTok));
  const id = mine.body.id;
  const g = await styleGet(id, bearer(docTok));
  assert.equal(g.statusCode, 403);
  assert.match(g.body.error, /style:read scope/);
  const p = await stylePost({ id, style: { titleVariant: 'cover' } }, bearer(docTok));
  assert.equal(p.statusCode, 403);
  assert.match(p.body.error, /style:write scope/);
  assert.equal(row(id).style_meta ?? null, null, 'nothing was written');
});

test('style action: a legacy (scopes: null) token gets nothing, same as a brand-new scopeless one', async () => {
  const legacy = await tok(undefined);
  const mine = await create({ markdown: '# legacy owns' }, bearer(legacy));
  const id = mine.body.id;
  assert.equal((await styleGet(id, bearer(legacy))).statusCode, 403);
  assert.equal((await stylePost({ id, style: { titleVariant: 'cover' } }, bearer(legacy))).statusCode, 403);
  const empty = await tok([]);
  assert.equal((await styleGet(id, bearer(empty))).statusCode, 403);
});

// ============================================================================
// Cross-tenant isolation (focused; the exhaustive sweep lives in cross-user.test.mjs's matrix,
// which now carries 2 more routes for this action across every caller x every target)
// ============================================================================

test('style action: a full-scope token belonging to a DIFFERENT user is the same 404 as a missing id, for a private AND a public document', async () => {
  const aFull = await tok(['documents:write', 'style:read', 'style:write'], 1);
  const aPriv = await create({ markdown: '# a private' }, bearer(aFull));
  const aPub = await create({ markdown: '# a public' }, bearer(aFull));
  await stylePost({ id: aPub.body.id, style: { titleVariant: 'cover' } }, bearer(aFull));
  // Make it actually public via the pin path is out of scope here; is_public never gates style
  // anyway (canEditMeta ignores it) -- the point is B's token must get the exact same 404
  // regardless of is_public, proven directly on the row below.
  db.sb.tables.mdshare_pastes.find((p) => p.id === aPub.body.id).is_public = true;

  const bFull = await createToken(await asUser(2), { name: 'b-full', expiresInDays: 1, scopes: ['documents:write', 'style:read', 'style:write'] });

  const missing = await styleGet('zzNeverMade01', bearer(bFull));
  for (const target of [aPriv.body.id, aPub.body.id]) {
    const before = row(target).style_meta ?? null;
    const g = await styleGet(target, bearer(bFull));
    assert.equal(g.statusCode, 404, `GET on ${target}`);
    assert.deepEqual(g.body, missing.body, `GET on ${target}: identical to a missing id`);
    const p = await stylePost({ id: target, style: { calloutVariantNeverExists: 'x', titleVariant: 'boot' } }, bearer(bFull));
    assert.equal(p.statusCode, 404, `POST on ${target}`);
    assert.deepEqual(row(target).style_meta ?? null, before, `${target}: B's write never landed -- the row is byte-identical to before B's attempt`);
  }
});

// ============================================================================
// Merge-not-clobber
// ============================================================================

test('style action: POST merges over the existing style, never clobbers it; a null value clears exactly that axis', async () => {
  const pub = await create({ markdown: '# merge doc' }, OWNER);
  const id = pub.body.id;
  await stylePost({ id, style: { titleVariant: 'cover' } }, OWNER);
  const r2 = await stylePost({ id, style: { summaryVariant: 'chips' } }, OWNER);
  assert.deepEqual(r2.body.style, { titleVariant: 'cover', summaryVariant: 'chips' }, 'the earlier key survives a later, different-key patch');
  const r3 = await stylePost({ id, style: { titleVariant: null } }, OWNER);
  assert.deepEqual(r3.body.style, { summaryVariant: 'chips' }, 'null clears exactly the named axis, leaves the other alone');
  const g = await styleGet(id, OWNER);
  assert.deepEqual(plain(g.body.style), { summaryVariant: 'chips' });
  // Clearing an axis that was never set, or an unknown key entirely, is a silent no-op (same
  // "ignore, don't 500" posture as an unknown axis name with a real value).
  const r4 = await stylePost({ id, style: { titleVariant: null, notAnAxis: null } }, OWNER);
  assert.equal(r4.statusCode, 200);
  assert.deepEqual(r4.body.style, { summaryVariant: 'chips' });
});

// ============================================================================
// Enum rejection
// ============================================================================

test('style action: an unknown value for a known axis is 400 with the allowed values named, same validateStyleMeta() the generator/MCP will share', async () => {
  const pub = await create({ markdown: '# enum doc' }, OWNER);
  const id = pub.body.id;
  const r = await stylePost({ id, style: { titleVariant: 'magazine' } }, OWNER);
  assert.equal(r.statusCode, 400);
  for (const v of VARIANT_AXES.titleVariant.values) assert.match(r.body.error, new RegExp(v));
  assert.equal(row(id).style_meta ?? null, null, 'the bad value never reached storage');
  // Directly against the shared validator too, so this test would fail if the action ever
  // stopped routing through it.
  assert.deepEqual(validateStyleMeta({ titleVariant: 'magazine' }), { error: `titleVariant must be one of ${VARIANT_AXES.titleVariant.values.join(', ')}` });
  // L1 (adversarial review, 2026-12-02): an unknown axis name entirely is now a 400 naming the
  // known axes -- matches what set_document_style's own description and llms.txt already
  // promised, and matches contract.test.mjs's own coverage of validateStyleMeta().
  const r2 = await stylePost({ id, style: { notAnAxis: 'whatever' } }, OWNER);
  assert.equal(r2.statusCode, 400);
  assert.match(r2.body.error, /notAnAxis is not a known style axis/);
  assert.equal(row(id).style_meta ?? null, null, 'the bad key never reached storage either');
});

// ============================================================================
// Version inheritance
// ============================================================================

test('a new version created with parent inherits the parent\'s style_meta unconditionally', async () => {
  const v1 = await create({ markdown: '# v1' }, OWNER);
  await stylePost({ id: v1.body.id, style: { titleVariant: 'cover', summaryVariant: 'quote' } }, OWNER);
  const v2 = await create({ markdown: '# v2', parent: v1.body.id }, OWNER);
  assert.equal(v2.statusCode, 200);
  assert.deepEqual(row(v2.body.id).style_meta, { titleVariant: 'cover', summaryVariant: 'quote' });
  const g2 = await styleGet(v2.body.id, OWNER);
  assert.deepEqual(plain(g2.body.style), { titleVariant: 'cover', summaryVariant: 'quote' }, 'readable through the same action immediately');
  // A parent with no style set at all inherits a clean {} (stored as null, never an empty object
  // clutter in every unstyled version chain).
  const u1 = await create({ markdown: '# unstyled v1' }, OWNER);
  const u2 = await create({ markdown: '# unstyled v2', parent: u1.body.id }, OWNER);
  assert.equal(row(u2.body.id).style_meta ?? null, null);
  // Changing v2's OWN style afterward never reaches back onto v1 (per-row, not cascaded).
  await stylePost({ id: v2.body.id, style: { titleVariant: 'boot' } }, OWNER);
  assert.deepEqual(row(v1.body.id).style_meta, { titleVariant: 'cover', summaryVariant: 'quote' }, 'v1 is unaffected by a later edit to v2');
});

// ============================================================================
// contract action
// ============================================================================

test('contract action: anonymous 401, a non-style token 403, owner cookie and a style:read token both 200 with saved skins only for the real owner', async () => {
  assert.equal((await contractGet()).statusCode, 401);
  const noStyle = await tok(['documents:read']);
  assert.equal((await contractGet(bearer(noStyle))).statusCode, 403);

  await withOpenAI(() => Promise.resolve(fakeReply({ name: 'Kinfolk' })), async () => {
    const gen = await api('POST', 'skingenerate', { body: { prompt: 'calm' }, headers: OWNER });
    await api('POST', 'skinsave', { body: { name: 'Kinfolk', tokens: gen.body }, headers: OWNER });
  });

  const asOwner = await contractGet(OWNER);
  assert.equal(asOwner.statusCode, 200);
  assert.ok(asOwner.body.skins.saved.some((s) => s.name === 'Kinfolk'));
  assert.ok(asOwner.body.skins.builtIn.length > 0);
  assert.ok(Object.keys(asOwner.body.variantAxes).includes('titleVariant'));

  const readTok = await tok(['style:read']);
  const asTok = await contractGet(bearer(readTok));
  assert.equal(asTok.statusCode, 200);
  assert.ok(asTok.body.skins.saved.some((s) => s.name === 'Kinfolk'), 'a style:read token of the SAME owner sees the SAME owner\'s saved skins');
  const asTokOut = asTok.body;
  const asOwnerOut = asOwner.body;
  assert.deepEqual({ ...asTokOut, skins: undefined }, { ...asOwnerOut, skins: undefined }, 'everything but the per-owner saved list is identical');

  // A DIFFERENT owner's style:read token never sees owner #1's saved skins (own-rows-only, same
  // as listSkins() everywhere else).
  const bTok = await createToken(await asUser(2), { name: 'b-contract', expiresInDays: 1, scopes: ['style:read'] });
  const asB = await contractGet(bearer(bTok));
  assert.equal(asB.statusCode, 200);
  assert.deepEqual(asB.body.skins.saved, [], 'never an error, and never owner #1\'s skins');
});

// ============================================================================
// Widened skin actions: identical results for the owner's cookie and a style-scoped token
// ============================================================================

test('skingenerate/skinsave/skinlist/skindelete: a style:write+style:read token gets byte-identical results to the owner\'s own cookie session', async () => {
  const full = await tok(['style:read', 'style:write']);
  const fields = { name: 'Dual-path', paper: '#f4efe6', card: '#faf6ee', ink: '#2b241c', ink2: '#5a5143', line: '#e3d9c6', accent: '#9c6b4a', accent2: '#9c6b4a', headFont: 'Instrument Serif', bodyFont: 'DM Sans', radius: 10, backdrop: 'paper-grain', why: 'quiet still life' };

  const genCookie = await withOpenAI(() => Promise.resolve(fakeReply(fields)), () => api('POST', 'skingenerate', { body: { prompt: 'quiet' }, headers: OWNER }));
  const genTok = await withOpenAI(() => Promise.resolve(fakeReply(fields)), () => api('POST', 'skingenerate', { body: { prompt: 'quiet' }, headers: bearer(full) }));
  assert.equal(genCookie.statusCode, 200);
  assert.equal(genTok.statusCode, 200);
  assert.deepEqual(genCookie.body, genTok.body, 'the SAME generateSkin()/validateTokens() output, regardless of credential');

  const saveCookie = await api('POST', 'skinsave', { body: { name: 'Via cookie', tokens: genCookie.body }, headers: OWNER });
  const saveTok = await api('POST', 'skinsave', { body: { name: 'Via token', tokens: genTok.body }, headers: bearer(full) });
  assert.equal(saveCookie.statusCode, 200);
  assert.equal(saveTok.statusCode, 200);
  const { id: idC, created_at: caC, ...restC } = saveCookie.body.skin;
  const { id: idT, created_at: caT, ...restT } = saveTok.body.skin;
  void idC; void idT; void caC; void caT;
  const normalize = (skin) => ({ ...skin, name: undefined, raw: { ...skin.raw, name: undefined } });
  assert.deepEqual(normalize(restC), normalize(restT), 'same shape, same validated tokens, modulo id/created_at/name');

  const listCookie = await api('GET', 'skinlist', { headers: OWNER });
  const listTok = await api('GET', 'skinlist', { headers: bearer(full) });
  assert.deepEqual(listCookie.body, listTok.body, 'the SAME owner\'s skins either way (the token belongs to the owner in this test)');

  const delTok = await api('POST', 'skindelete', { body: { id: saveTok.body.skin.id }, headers: bearer(full) });
  assert.equal(delTok.statusCode, 200);
  const delCookie = await api('POST', 'skindelete', { body: { id: saveCookie.body.skin.id }, headers: OWNER });
  assert.equal(delCookie.statusCode, 200);
});

test('skinsave: a per-credential rate limit now applies to a token (it could not reach this action at all before C2a)', async () => {
  const t = await tok(['style:write']);
  const bodyOf = (n) => ({ name: `rl-${n}`, tokens: { raw: { base: 'warm' } } });
  let last;
  for (let i = 0; i < 21; i++) {
    last = await api('POST', 'skinsave', { body: bodyOf(i), headers: bearer(t) });
    if (last.statusCode === 429) break;
  }
  assert.equal(last.statusCode, 429, `expected a 429 within 21 calls (got ${last.statusCode})`);
  assert.match(last.headers['retry-after'] || String(last.body.retry_after), /\d/);
});

// ============================================================================
// L2 (adversarial review 2026-12-02): deleting a skin must not leave a dangling style_meta.skin
// reference that getStyle()/patchStyle() keep reporting forever, disagreeing with what a reader's
// own page already drops silently (resolveDocStyleForRender(), tests/style-render.test.mjs).
// Fixed inside api/_lib/style.js's existing getStyle()/patchStyle() (dropDeadSkinRef()) -- no new
// RPC, no new migration, no second writer.
// ============================================================================

test('L2: a deleted skin is dropped from getStyle() and from a later patchStyle() response; the other axis survives', async () => {
  const saved = await api('POST', 'skinsave', { body: { name: 'l2-skin', tokens: { raw: { base: 'warm' } } }, headers: OWNER });
  assert.equal(saved.statusCode, 200);
  const skinId = saved.body.skin.id;
  const pub = await create({ markdown: '# l2 doc' }, OWNER);
  const id = pub.body.id;
  await stylePost({ id, style: { skin: skinId, titleVariant: 'cover' } }, OWNER);
  const before = await styleGet(id, OWNER);
  assert.equal(before.body.style.skin, skinId, 'the skin id round-trips while the skin still exists');

  const del = await api('POST', 'skindelete', { body: { id: skinId }, headers: OWNER });
  assert.equal(del.statusCode, 200);

  const after = await styleGet(id, OWNER);
  assert.deepEqual(plain(after.body.style), { titleVariant: 'cover' }, 'a GET after the skin is gone drops only the dead reference');

  const patched = await stylePost({ id, style: { summaryVariant: 'chips' } }, OWNER);
  assert.deepEqual(plain(patched.body.style), { titleVariant: 'cover', summaryVariant: 'chips' }, 'a POST on a DIFFERENT axis still reports the dead skin as gone, not dangling forever');
});

test('L2: a skin id belonging to a DIFFERENT owner is dropped from getStyle() the same way a deleted one is (defence in depth against a planted/bypassed reference)', async () => {
  const bFull = await createToken(await asUser(2), { name: 'b-l2', expiresInDays: 1, scopes: ['style:write'] });
  const bSkin = await api('POST', 'skinsave', { body: { name: 'b-skin', tokens: { raw: { base: 'warm' } } }, headers: bearer(bFull) });
  assert.equal(bSkin.statusCode, 200);
  const pub = await create({ markdown: '# l2 cross-owner doc' }, OWNER);
  const id = pub.body.id;
  // Planted directly, bypassing the write-time ownership check (checkSkinOwnership) the same way
  // a future bug or a direct DB write could -- never reachable through the style action itself.
  row(id).style_meta = { skin: bSkin.body.skin.id, titleVariant: 'boot' };
  const g = await styleGet(id, OWNER);
  assert.deepEqual(plain(g.body.style), { titleVariant: 'boot' }, 'a skin id that never belonged to this row\'s owner is dropped, same as a deleted one');
});

test('L2 mutation proof: removing dropDeadSkinRef() from getStyle()/patchStyle() leaves a deleted skin dangling forever', async () => {
  const STYLE_JS_URL = new URL('../api/_lib/style.js', import.meta.url);
  const styleSrc = readFileSync(STYLE_JS_URL, 'utf8');
  const OLD_GET = "export async function getStyle(id, req, res, agentAuth) {\n  const e = await canEditMeta(id, req, res, agentAuth);\n  if (!e.ok) return { ok: false, status: e.status, error: e.error };\n  const style = await dropDeadSkinRef(sanitizeStyleMeta(e.row.style_meta), rowOwner(e.row));\n  return { ok: true, id: e.row.id, style };\n}";
  const NEW_GET = "export async function getStyle(id, req, res, agentAuth) {\n  const e = await canEditMeta(id, req, res, agentAuth);\n  if (!e.ok) return { ok: false, status: e.status, error: e.error };\n  return { ok: true, id: e.row.id, style: sanitizeStyleMeta(e.row.style_meta) };\n}";
  assert.equal(styleSrc.split(OLD_GET).length - 1, 1, 'the exact getStyle() body must exist once in the current source for this mutation to target it');
  const mutated = styleSrc.replace(OLD_GET, NEW_GET);
  assert.notEqual(mutated, styleSrc);

  // Written as a SIBLING file in the SAME directory as the real style.js (never committed, removed
  // in `finally`): its relative imports ('./contract.js', './collections.js', './skins.js',
  // './tenant.js') resolve to the EXACT SAME already-loaded module instances this test file
  // itself uses, so rowOwner()/FROM_DB (tenant.js) line up correctly -- the same reason
  // tests/style-render.test.mjs's mutation proofs copy the whole api/ tree when they need a
  // FRESH tenant.js, and the same reason this one does NOT need to: only getStyle() changes here.
  const tmpPath = new URL(`./.l2-mutant-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`, STYLE_JS_URL);
  writeFileSync(tmpPath, mutated);
  let mutGetStyle;
  try {
    ({ getStyle: mutGetStyle } = await import(`${tmpPath.href}?t=${Date.now()}`));
  } finally {
    rmSync(tmpPath, { force: true });
  }

  const saved = await api('POST', 'skinsave', { body: { name: 'l2-mut-skin', tokens: { raw: { base: 'warm' } } }, headers: OWNER });
  const skinId = saved.body.skin.id;
  const pub = await create({ markdown: '# l2 mutant doc' }, OWNER);
  const id = pub.body.id;
  await stylePost({ id, style: { skin: skinId, titleVariant: 'cover' } }, OWNER);
  await api('POST', 'skindelete', { body: { id: skinId }, headers: OWNER });

  const mutResult = await mutGetStyle(id, { headers: OWNER, socket: { remoteAddress: nextIp() } }, responseRecorder(), { present: false });
  assert.equal(mutResult.style.skin, skinId, 'without dropDeadSkinRef(), the deleted skin id is reported forever -- proving this test would have caught the original bug');
});
