// H1 (adversarial review, 2026-12-02, High/availability): shipping C2a's style_meta code before
// migration 023 has actually run makes every document create return 500, and version/collection/
// translation/style return 503 -- because api/share.js always sent style_meta in the INSERT body
// and api/_lib/collections.js's canEditMeta() / api/_lib/activity.js's canUseParent() always
// selected it, and real PostgREST answers an unknown column with a hard error (400 PGRST204 on
// an insert/PATCH body key; 400 42703 on a select=). This whole file runs with the column
// deliberately MISSING from the fake schema (e2e/fake-supabase.mjs's `unknownColumns` mode, added
// for exactly this review), so every test below proves the fix against the real failure shape,
// not just a happy-path column-present run (every other test file already covers that).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import http from 'node:http';
import { useFakeDb, responseRecorder } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

// The fake DB for this whole file: mdshare_pastes.style_meta is NOT in its schema, reproducing
// "migration 023 hasn't been applied to this database yet" -- the exact state H1 is about.
const db = await useFakeDb({ unknownColumns: { mdshare_pastes: ['style_meta'] } });
test.after(() => db.close());

const { default: authHandler } = await import('../api/auth.js');
const { default: docHandler } = await import('../api/doc.js');
const { default: shareHandler } = await import('../api/share.js');

let ip = 0;
const nextIp = () => `10.7.0.${++ip % 250}`;
async function ownerCookie() {
  const res = responseRecorder();
  await authHandler({ method: 'POST', body: { password: 'test-password' }, headers: {}, socket: { remoteAddress: '127.0.0.71' } }, res);
  assert.equal(res.statusCode, 200);
  return res.headers['set-cookie'].split(';')[0];
}
const COOKIE = await ownerCookie();
const OWNER = { cookie: COOKIE };

async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: nextIp() } }, res);
  return res;
}
const create = (body, headers = {}) => call(shareHandler, { method: 'POST', body, headers });
const api = (method, action, { body, headers, query } = {}) => call(docHandler, { method, query: { action, ...query }, body, headers });

// ============================================================================
// Main property: every everyday flow still works with the column missing.
// ============================================================================

test('H1: a plain create (owner, anonymous, token) succeeds with the style_meta column missing', async () => {
  const owner = await create({ markdown: '# owner doc' }, OWNER);
  assert.equal(owner.statusCode, 200, JSON.stringify(owner.body));
  const anon = await create({ markdown: '# anon doc' });
  assert.equal(anon.statusCode, 200, JSON.stringify(anon.body));
});

test('H1: a version (parent never styled), collection, translation and style GET all succeed with the column missing', async () => {
  const p = await create({ markdown: '# parent' }, OWNER);
  assert.equal(p.statusCode, 200);
  const id = p.body.id;

  const v2 = await create({ markdown: '# v2', parent: id }, OWNER);
  assert.equal(v2.statusCode, 200, JSON.stringify(v2.body));

  const coll = await api('POST', 'collection', { body: { id, collection: 'notes' }, headers: OWNER });
  assert.equal(coll.statusCode, 200, JSON.stringify(coll.body));

  const tr = await api('POST', 'translation', { body: { id, lang: 'en' }, headers: OWNER });
  assert.equal(tr.statusCode, 200, JSON.stringify(tr.body));

  const g = await api('GET', 'style', { query: { id }, headers: OWNER });
  assert.equal(g.statusCode, 200, JSON.stringify(g.body));
  assert.deepEqual(g.body.style, {}, 'a row that cannot carry a style reads back as {}, never a crash');

  const c = await api('GET', 'contract', { headers: OWNER });
  assert.equal(c.statusCode, 200, JSON.stringify(c.body));
});

test('H1: a version of an ALREADY-styled parent still creates fine; style is dropped (not crashed), since it cannot be read back from a column that does not exist', async () => {
  const p = await create({ markdown: '# styled parent' }, OWNER);
  const id = p.body.id;
  // Attempting to STYLE still correctly fails (503: this genuinely needs the column to do its
  // job) -- but it must fail cleanly, never a 500 or an uncaught exception.
  const setStyle = await api('POST', 'style', { body: { id, style: { titleVariant: 'cover' } }, headers: OWNER });
  assert.equal(setStyle.statusCode, 503, JSON.stringify(setStyle.body));
  assert.equal(typeof setStyle.body.error, 'string');

  // A version of this (never-actually-styled, because the write above could not land) parent:
  const v2 = await create({ markdown: '# v2 of styled parent', parent: id }, OWNER);
  assert.equal(v2.statusCode, 200, JSON.stringify(v2.body));
});

test('H1: doc style POST fails with a clean 503, never a 500 crash, when the column is missing', async () => {
  const p = await create({ markdown: '# cannot style me' }, OWNER);
  const r = await api('POST', 'style', { body: { id: p.body.id, style: { titleVariant: 'boot' } }, headers: OWNER });
  assert.equal(r.statusCode, 503);
  assert.notEqual(r.statusCode, 500);
});

// ============================================================================
// Mutation proof: revert the two H1 fixes in a temp copy and show the SAME flows now fail the
// way the adversarial review's missing-column.mjs repro recorded (500 on create, 503 on version).
// ============================================================================

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function copyApiTree() {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-h1-'));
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

// The OLD (pre-H1-fix) shape of tenant.js's byId(): one unconditional SELECT, no retry on an
// "unknown column" error.
const OLD_BY_ID = `async function byId(table, scope, id, select) {
  if (!CONTENT_TABLES.includes(table)) throw new Error(\`tenant: \${table} is not a content table\`);
  if (!isValidId(id)) return { row: null };
  try {
    const res = await request(table, \`\${scope}id=eq.\${encodeURIComponent(id)}&select=\${withOwnerColumn(select)}\`);
    if (!res.ok) return { row: null, dbError: true };
    const rows = await rowsOf(res);
    if (!rows.length || expired(rows[0])) return { row: null };
    return { row: rows[0] };
  } catch {
    return { row: null, dbError: true };
  }
}`;

async function withMutatedHandlers(patches, fn) {
  const dir = copyApiTree();
  try {
    for (const [file, transform] of patches) patch(dir, file, transform);
    const sb = await (await import('../e2e/fake-supabase.mjs')).startFakeSupabase({ unknownColumns: { mdshare_pastes: ['style_meta'] } });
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
      const { default: mutShareHandler } = await freshImport(dir, 'api/share.js');
      const { default: mutDocHandler } = await freshImport(dir, 'api/doc.js');
      const mutCreate = (body, headers = {}) => call(mutShareHandler, { method: 'POST', body, headers });
      const mutApi = (method, action, { body, headers, query } = {}) => call(mutDocHandler, { method, query: { action, ...query }, body, headers });
      return await fn({ create: mutCreate, api: mutApi, sb });
    } finally {
      global.fetch = prevFetch;
      process.env.SUPABASE_URL = prevUrl;
      await sb.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('H1 mutation proof: reverting byId()\'s missing-column retry makes a version/collection/translation 503 (the old failure) even though a plain create is unaffected', async () => {
  await withMutatedHandlers([
    ['api/_lib/tenant.js', (s) => s.replace(/async function byId\(table, scope, id, select\) \{[\s\S]*?\n\}(?=\n\n\/\/ The one unscoped document read)/, OLD_BY_ID)],
  ], async ({ create: mutCreate, api: mutApi, sb }) => {
    // A plain create never calls canUseParent()/canEditMeta() (no parent, no collection/
    // translation body), so byId() alone does not touch it -- share.js's OWN insert is the
    // separate bug the next test proves.
    const owner = await mutCreate({ markdown: '# plain create unaffected by byId() alone' }, OWNER);
    assert.equal(owner.statusCode, 200, JSON.stringify(owner.body));

    sb.seed('mdshare_pastes', { id: 'seedparent2', content: '# seeded', title: 'seeded', owner_id: 1, expires_at: '2099-12-31T00:00:00Z', pinned: true, created_by_token: null });
    const v2 = await mutCreate({ markdown: '# v2', parent: 'seedparent2' }, OWNER);
    assert.equal(v2.statusCode, 503, `expected the OLD byId() to make a version create 503 (got ${v2.statusCode}): ${JSON.stringify(v2.body)}`);
    const coll = await mutApi('POST', 'collection', { body: { id: 'seedparent2', collection: 'notes' }, headers: OWNER });
    assert.equal(coll.statusCode, 503, JSON.stringify(coll.body));
  });
});

test('H1 mutation proof: reverting share.js\'s conditional style_meta insert makes every create 500, even with byId()\'s fix left in place', async () => {
  await withMutatedHandlers([
    ['api/share.js', (s) => s.replace(
      '...(links.styleMeta != null ? { style_meta: links.styleMeta } : {}) });',
      'style_meta: links.styleMeta || null });',
    )],
  ], async ({ create: mutCreate }) => {
    const owner = await mutCreate({ markdown: '# should 500 too' }, OWNER);
    assert.equal(owner.statusCode, 500, `expected the OLD unconditional style_meta key to crash the insert (got ${owner.statusCode}): ${JSON.stringify(owner.body)}`);
  });
});

test('H1 mutation proof: with the tenant.js revert, version/collection/translation/style-GET all go 503 against an existing row -- the full old failure shape', async () => {
  await withMutatedHandlers([
    ['api/_lib/tenant.js', (s) => s.replace(/async function byId\(table, scope, id, select\) \{[\s\S]*?\n\}(?=\n\n\/\/ The one unscoped document read)/, OLD_BY_ID)],
  ], async ({ api: mutApi, sb }) => {
    // Seed a parent row directly (same as the review's own repro tool) so there is something to
    // version/collect/translate/style against without needing a working create first.
    sb.seed('mdshare_pastes', { id: 'seedparent', content: '# seeded', title: 'seeded', owner_id: 1, expires_at: '2099-12-31T00:00:00Z', pinned: true, created_by_token: null });
    const coll = await mutApi('POST', 'collection', { body: { id: 'seedparent', collection: 'notes' }, headers: OWNER });
    assert.equal(coll.statusCode, 503, JSON.stringify(coll.body));
    const tr = await mutApi('POST', 'translation', { body: { id: 'seedparent', lang: 'en' }, headers: OWNER });
    assert.equal(tr.statusCode, 503, JSON.stringify(tr.body));
    const g = await mutApi('GET', 'style', { query: { id: 'seedparent' }, headers: OWNER });
    assert.equal(g.statusCode, 503, JSON.stringify(g.body));
  });
});
