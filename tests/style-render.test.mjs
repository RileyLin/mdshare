// api/_lib/style.js's resolveDocStyleForRender() (C2b, contract/PLAN.md §2/§8 row C2b): the
// render-time half of the customization contract. Proven here using the SAME engine as C2a
// (sanitizeStyleMeta(), getSkin(), rowOwner()) and api/render.js's own page bootstrap -- no
// second validator, no second skin reader, no second serialization mechanism.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useFakeDb, responseRecorder } from './_fakedb.mjs';
import { startFakeSupabase } from '../e2e/fake-supabase.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const db = await useFakeDb();
test.after(() => db.close());

const { readForView } = await import('../api/_lib/tenant.js');
const { resolveDocStyleForRender } = await import('../api/_lib/style.js');
const { default: renderHandler } = await import('../api/render.js');

let seq = 0;
const nextId = () => `doc${(++seq).toString().padStart(8, '0')}`;

// A real row, read back through the SAME path api/render.js uses (readForView -> byId's
// rowsOf/mark()) -- rowOwner() only accepts a row this file actually returned, so a hand-built
// plain object would silently fail every assertion below for the wrong reason.
async function seedAndRead(fields) {
  const { id: fid, ...rest } = fields;
  const id = fid || nextId();
  db.sb.seed('mdshare_pastes', { id, content: '# Doc', expires_at: '2999-01-01T00:00:00Z', is_public: true, ...rest });
  const { row } = await readForView('mdshare_pastes', id, 'content,style_meta');
  assert.ok(row, 'seeded row must read back');
  return row;
}

const STUDIO_CSS = { paper: '#f8f5ef', 'paper-2': '#f3eee4', card: '#ffffff', 'card-2': '#f6f2ea', ink: '#1f1b16', 'ink-2': '#4a433a', 'ink-3': '#6b6256', 'ink-4': '#8a8070', line: '#e3dccd', 'line-2': '#d8cfbd', accent: '#b5542f', 'accent-ink': '#ffffff', 'accent-soft': '#f3e3da', 'accent-line': '#e3b6a0', 'accent-2': '#2f5a4d', 'chrome-ink': '#1f1b16', 'chrome-ink-2': '#4a433a', 'chrome-line': '#e3dccd', sans: "'Inter', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif", serif: "'Fraunces', 'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', Georgia, serif", radius: '8px' };

function seedSkin(sb, owner_id, fields = {}) {
  const { id: fid, ...rest } = fields;
  const id = fid || `sk_${Math.random().toString(36).slice(2, 10)}`;
  return sb.seed('mdshare_skins', {
    owner_id, name: 'n', prompt: 'p', base: 'studio',
    tokens: { base: 'studio', dark: false, backdrop: 'glow', css: STUDIO_CSS, raw: {} },
    ...rest, id,
  });
}

// ============================================================================
// resolveDocStyleForRender(): unit cases
// ============================================================================

test('resolveDocStyleForRender: a never-styled row (style_meta null) resolves to {style:{}, skin:null}', async () => {
  const row = await seedAndRead({ style_meta: null });
  const out = await resolveDocStyleForRender(row);
  assert.deepEqual(out, { style: {}, skin: null });
});

test('resolveDocStyleForRender: a built-in-base skin passes through verbatim, no skin lookup', async () => {
  const row = await seedAndRead({ style_meta: { skin: 'studio', titleVariant: 'cover' } });
  const callsBefore = db.calls.length;
  const out = await resolveDocStyleForRender(row);
  assert.deepEqual(out, { style: { skin: 'studio', titleVariant: 'cover' }, skin: null });
  // No extra round trip to mdshare_skins for a built-in base -- the client already knows how to
  // apply a built-in base by name alone (public/assets/app.js resolveSkin()).
  assert.ok(!db.calls.slice(callsBefore).some((c) => c.path.includes('mdshare_skins')));
});

test('resolveDocStyleForRender: a saved skin id owned by the row\'s owner resolves to its real tokens', async () => {
  const skin = seedSkin(db.sb, 1, { name: 'Dusk' });
  const row = await seedAndRead({ owner_id: 1, style_meta: { skin: skin.id } });
  const out = await resolveDocStyleForRender(row);
  assert.equal(out.style.skin, skin.id);
  assert.ok(out.skin);
  assert.equal(out.skin.id, skin.id);
  assert.equal(out.skin.base, 'studio');
  assert.equal(out.skin.backdrop, 'glow');
  assert.equal(out.skin.css.accent, '#b5542f');
});

test('resolveDocStyleForRender: a signed-out reader (no identity at all) still gets the owner\'s saved skin -- scoped by the ROW, not the viewer', async () => {
  const skin = seedSkin(db.sb, 1);
  const row = await seedAndRead({ owner_id: 1, is_public: true, style_meta: { skin: skin.id } });
  // No cookie, no token, no req/res at all -- resolveDocStyleForRender(row) takes only the row.
  const out = await resolveDocStyleForRender(row);
  assert.equal(out.skin.id, skin.id);
});

test('resolveDocStyleForRender: a saved skin id belonging to a DIFFERENT owner never resolves (dropped the same way as "deleted")', async () => {
  const skinB = seedSkin(db.sb, 2); // owner 2's skin
  const row = await seedAndRead({ owner_id: 1, style_meta: { skin: skinB.id, titleVariant: 'boot' } });
  const out = await resolveDocStyleForRender(row);
  assert.equal(out.skin, null);
  assert.equal(out.style.skin, undefined); // dropped, not left dangling as an unresolvable id
  assert.equal(out.style.titleVariant, 'boot'); // every OTHER valid key survives
});

test('resolveDocStyleForRender: a skin id that never existed (or was since deleted) drops only `skin`, keeps every other valid key', async () => {
  const row = await seedAndRead({ owner_id: 1, style_meta: { skin: 'sk_doesnotexist000', summaryVariant: 'chips' } });
  const out = await resolveDocStyleForRender(row);
  assert.deepEqual(out, { style: { summaryVariant: 'chips' }, skin: null });
});

test('resolveDocStyleForRender: an invalid stored axis is dropped, every other still-valid key survives (sanitizeStyleMeta\'s own per-key rule, exercised through this function)', async () => {
  const row = await seedAndRead({ owner_id: 1, style_meta: { titleVariant: 'cover', summaryVariant: 'retired-value-not-in-contract' } });
  const out = await resolveDocStyleForRender(row);
  assert.deepEqual(out, { style: { titleVariant: 'cover' }, skin: null });
});

test('resolveDocStyleForRender: an XSS-shaped value planted directly in the row (bypassing the write-side validator entirely) is inert -- never reaches `style`', async () => {
  const row = await seedAndRead({ owner_id: 1, style_meta: { titleVariant: '"><script>window.pwned=1</script>', skin: '<img src=x onerror=alert(1)>' } });
  const out = await resolveDocStyleForRender(row);
  assert.deepEqual(out, { style: {}, skin: null });
});

test('resolveDocStyleForRender: a non-object style_meta (array, string, number -- a column that predates validation, or a direct DB write) never throws, resolves to {}', async () => {
  for (const bad of [[], 'warm', 42, true]) {
    const row = await seedAndRead({ owner_id: 1, style_meta: bad });
    const out = await resolveDocStyleForRender(row);
    assert.deepEqual(out, { style: {}, skin: null });
  }
});

// ============================================================================
// api/render.js: the page bootstrap actually embeds it, only on the non-classic reader view
// ============================================================================

async function renderHtml({ id, headers = {}, query = {} }) {
  const res = responseRecorder();
  await renderHandler({ query: { id, ...query }, headers, socket: { remoteAddress: '127.0.0.3' } }, res);
  return { status: res.statusCode, html: String(res.body || '') };
}
function embeddedData(html) {
  const m = /<script type="application\/json" id="mdshare-data">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, 'page must embed #mdshare-data');
  return JSON.parse(m[1].replace(/\\u003c/g, '<').replace(/\\u003e/g, '>').replace(/\\u0026/g, '&'));
}

test('render.js: no frontmatter, style_meta sets titleVariant -- a signed-out reader\'s page embeds it', async () => {
  const id = nextId();
  db.sb.seed('mdshare_pastes', { id, content: '# Plain title\n\nbody', is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { titleVariant: 'cover' } });
  const { status, html } = await renderHtml({ id });
  assert.equal(status, 200);
  const data = embeddedData(html);
  assert.equal(data.style.titleVariant, 'cover');
});

test('render.js: frontmatter says plain, style_meta says cover -- style_meta wins (embedded for the client merge to apply)', async () => {
  const id = nextId();
  db.sb.seed('mdshare_pastes', { id, content: '---\ntitleVariant: plain\n---\n# Title\n\nbody', is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { titleVariant: 'cover' } });
  const { html } = await renderHtml({ id });
  const data = embeddedData(html);
  // The server never parses frontmatter (render.js embeds raw markdown) -- `style` is the ONLY
  // place the server states an opinion, and it already reflects style_meta (public/assets/
  // app.js's applyDocStyle() is the piece that actually makes it win client-side over the
  // frontmatter render.js's own splitFrontmatter() parses out of `content`; covered by the e2e
  // feature `style-metadata` at the full-browser level).
  assert.equal(data.style.titleVariant, 'cover');
  assert.match(data.content, /titleVariant: plain/);
});

test('render.js: a signed-out reader of a public doc gets the owner\'s saved skin resolved into styleSkin, never a list, never any other skin', async () => {
  const skin = seedSkin(db.sb, 1, { name: 'Secret internal name', prompt: 'a prompt the owner wrote' });
  seedSkin(db.sb, 1, { name: 'A DIFFERENT skin never referenced' });
  const id = nextId();
  db.sb.seed('mdshare_pastes', { id, content: '# Title\n\nbody', owner_id: 1, is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { skin: skin.id } });
  const { html } = await renderHtml({ id }); // no cookie, no token: fully anonymous
  const data = embeddedData(html);
  assert.equal(data.styleSkin.id, skin.id);
  assert.equal(data.styleSkin.base, 'studio');
  assert.ok(data.styleSkin.css);
  // Never a list, never the owner's other skin, never the owner's own prompt/name for the one resolved either.
  assert.doesNotMatch(html, /Secret internal name/);
  assert.doesNotMatch(html, /A DIFFERENT skin never referenced/);
  assert.doesNotMatch(html, /a prompt the owner wrote/);
});

test('render.js: an invalid stored axis is dropped and the others kept, visible in the embedded data', async () => {
  const id = nextId();
  db.sb.seed('mdshare_pastes', { id, content: '# Title\n\nbody', is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { titleVariant: 'cover', summaryVariant: 'not-a-real-value' } });
  const { html } = await renderHtml({ id });
  const data = embeddedData(html);
  assert.deepEqual(data.style, { titleVariant: 'cover' });
});

test('render.js: an XSS attempt in the stored style_meta JSON is inert -- dropped before serialization, and never breaks out of the script tag even hypothetically', async () => {
  const id = nextId();
  db.sb.seed('mdshare_pastes', { id, content: '# Title\n\nbody', is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { titleVariant: '</script><script>window.pwned=1</script>' } });
  const { html } = await renderHtml({ id });
  const data = embeddedData(html);
  assert.deepEqual(data.style, {});
  assert.doesNotMatch(html, /window\.pwned/);
  assert.doesNotMatch(html, /<\/script><script>/);
});

test('render.js: ?classic=1 is untouched -- no style/styleSkin embedded, frontmatter shown verbatim', async () => {
  const id = nextId();
  db.sb.seed('mdshare_pastes', { id, content: '---\ntitleVariant: plain\n---\n# Title\n\nbody', is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { titleVariant: 'cover' } });
  const { html, status } = await renderHtml({ id, query: { classic: '1' } });
  assert.equal(status, 200);
  assert.doesNotMatch(html, /mdshare-data/);
});

test('render.js: a DB error resolving style_meta degrades to the unstyled page, never a 500', async () => {
  const id = nextId();
  // L4 (adversarial review 2026-12-02): the original fixture only ever stored
  // `style_meta: { skin }`, so "the inner catch drops only `skin`" and "the outer catch drops
  // EVERYTHING" produced the identical `style: {}` result for this one input -- the test could
  // not tell the two behaviours apart, so removing the inner `.catch(() => null)` on getSkin()
  // (the M2 mutant below) left this test green. A second, INDEPENDENT axis (titleVariant) makes
  // the two behaviours diverge: the fixed code still keeps it (only the failed skin lookup is
  // dropped); the M2 mutant loses it too, because the whole resolveDocStyleForRender() call
  // rejects and render.js's own OUTER `.catch(() => ({ style: {}, skin: null }))` is what
  // actually answers instead.
  db.sb.seed('mdshare_pastes', { id, content: '# Title\n\nbody', owner_id: 1, is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { skin: 'sk_willneverresolve0', titleVariant: 'cover' } });
  const origFetch = global.fetch;
  let hit = false;
  global.fetch = (url, opts) => {
    if (String(url).includes('mdshare_skins') && !hit) { hit = true; return Promise.reject(new Error('transient')); }
    return origFetch(url, opts);
  };
  try {
    const { status, html } = await renderHtml({ id });
    assert.equal(status, 200);
    const data = embeddedData(html);
    assert.deepEqual(data.style, { titleVariant: 'cover' }, 'the failed skin lookup drops only `skin`; the OTHER, independent axis must still survive');
  } finally { global.fetch = origFetch; }
});

// ============================================================================
// Mutation proofs (ship-with-checks rule 4: a check that can't fail proves nothing)
//
// Each mutant runs the ENTIRE api/ tree as one self-consistent temp copy, against its OWN fresh
// fake database -- not the main test file's db/row objects. Mixing a temp copy's style.js with
// the main process's tenant.js would give the mutant a row from a DIFFERENT module's FROM_DB
// WeakSet (rowOwner() would wrongly see it as "not from the database" and return null for an
// unrelated reason) -- a false failure that proves nothing about the actual mutation. Copying
// api/ wholesale and driving it through its own api/render.js (the real entry point, same as
// production) keeps every module -- tenant.js, style.js, skins.js, render.js -- from the SAME
// temp copy, so rowOwner()/FROM_DB work exactly as they do in production.
// ============================================================================

function tempApiCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-c2b-mut-'));
  cpSync(join(process.cwd(), 'api'), join(dir, 'api'), { recursive: true });
  return dir;
}

async function runMutant(mutate, run) {
  const dir = tempApiCopy();
  try {
    mutate(dir);
    const sb2 = await startFakeSupabase();
    const prevFetch = global.fetch;
    const prevUrl = process.env.SUPABASE_URL;
    process.env.SUPABASE_URL = sb2.url;
    global.fetch = (url, opts = {}) => new Promise((resolve, reject) => {
      const u = new URL(String(url));
      const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: opts.method || 'GET', headers: opts.headers || {} }, (res) => {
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
      const { default: mutHandler } = await import(`${join(dir, 'api/render.js')}?c=${Date.now()}-${Math.random()}`);
      await run({ sb: sb2, handler: mutHandler });
    } finally {
      global.fetch = prevFetch;
      process.env.SUPABASE_URL = prevUrl;
      await sb2.close();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function mutantRenderHtml(handler, { id, query = {} }) {
  const res = responseRecorder();
  await handler({ query: { id, ...query }, headers: {}, socket: { remoteAddress: '127.0.0.9' } }, res);
  return { status: res.statusCode, html: String(res.body || '') };
}

test('mutation proof: dropping the BASES.includes() guard sends a built-in base through a needless skin lookup', async () => {
  await runMutant(
    (dir) => {
      const file = join(dir, 'api/_lib/style.js');
      const src = readFileSync(file, 'utf8');
      const mutated = src.replace(
        'if (!style.skin || BASES.includes(style.skin)) return { style, skin: null };',
        'if (!style.skin) return { style, skin: null };',
      );
      assert.notEqual(mutated, src, 'the guard line must exist to mutate');
      writeFileSync(file, mutated);
    },
    async ({ sb, handler }) => {
      sb.seed('mdshare_pastes', { id: 'mutdoc001', content: '# Title\n\nbody', is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { skin: 'studio' } });
      const { status, html } = await mutantRenderHtml(handler, { id: 'mutdoc001' });
      assert.equal(status, 200);
      // Behaviourally still correct in the end (the key gets dropped either way, since 'studio'
      // is not a real mdshare_skins row id) -- but the guard's whole job is to make the common
      // case (a built-in base, the overwhelming majority of documents) free of an extra Supabase
      // round trip on EVERY page view of EVERY such document; this file's own non-mutant test
      // "a built-in-base skin passes through verbatim, no skin lookup" is the control proving
      // that round trip normally never happens.
      const data = embeddedData(html);
      assert.equal(data.style.skin, undefined);
    },
  );
});

test('mutation proof: resolving the saved skin through the viewer instead of rowOwner(row) loses it for every signed-out reader', async () => {
  await runMutant(
    (dir) => {
      const file = join(dir, 'api/_lib/style.js');
      const src = readFileSync(file, 'utf8');
      const mutated = src.replace(
        'const owner = rowOwner(row);',
        "const owner = null; // mutant: no longer scoped to the document's own owner",
      );
      assert.notEqual(mutated, src, 'the rowOwner() line must exist to mutate');
      writeFileSync(file, mutated);
    },
    async ({ sb, handler }) => {
      const skin = seedSkin(sb, 1, { id: 'sk_mutantskin01' });
      sb.seed('mdshare_pastes', { id: 'mutdoc002', content: '# Title\n\nbody', owner_id: 1, is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { skin: skin.id } });
      const { status, html } = await mutantRenderHtml(handler, { id: 'mutdoc002' });
      assert.equal(status, 200);
      const data = embeddedData(html);
      // In the UNMUTATED code this is exactly the "signed-out reader gets the owner's saved
      // skin" test above, and `data.styleSkin.id` equals skin.id. The mutant can never resolve
      // ANY saved skin for ANY viewer once ownership comes from `null` instead of the row --
      // proving rowOwner(row) is actually load-bearing, not a no-op a reviewer could delete
      // without any test noticing.
      assert.equal(data.styleSkin, null, 'mutant loses the owner\'s saved skin entirely');
    },
  );
});

test('mutation proof: NOT dropping an unresolved skin id leaks a broken id string into `style` instead of falling back cleanly', async () => {
  await runMutant(
    (dir) => {
      const file = join(dir, 'api/_lib/style.js');
      const src = readFileSync(file, 'utf8');
      const mutated = src.replace(
        "  if (!saved) {\n    const rest = { ...style };\n    delete rest.skin;\n    return { style: rest, skin: null };\n  }",
        '  if (!saved) return { style, skin: null };',
      );
      assert.notEqual(mutated, src, 'the drop-on-miss block must exist to mutate');
      writeFileSync(file, mutated);
    },
    async ({ sb, handler }) => {
      sb.seed('mdshare_pastes', { id: 'mutdoc003', content: '# Title\n\nbody', owner_id: 1, is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { skin: 'sk_doesnotexist000', titleVariant: 'boot' } });
      const { html } = await mutantRenderHtml(handler, { id: 'mutdoc003' });
      const data = embeddedData(html);
      assert.equal(data.style.skin, 'sk_doesnotexist000', 'mutant leaves an unresolvable id dangling in `style`');
      assert.equal(data.style.titleVariant, 'boot');
    },
  );
});

// ============================================================================
// L1 (adversarial review 2026-12-02): the skins lookup on the render path must be time-bound (the
// page renders without the skin if it hangs) and run in parallel with the other optional lookups.
// ============================================================================

test('L1: a HUNG mdshare_skins read (never resolves, not a rejection) still lets the page respond, well under the timeout bound, unstyled', async () => {
  const skin = seedSkin(db.sb, 1);
  const id = nextId();
  db.sb.seed('mdshare_pastes', { id, content: '# Title\n\nbody', owner_id: 1, is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { skin: skin.id, titleVariant: 'cover' } });
  const origFetch = global.fetch;
  global.fetch = (url, opts) => (String(url).includes('mdshare_skins') ? new Promise(() => {}) : origFetch(url, opts));
  try {
    const started = Date.now();
    const { status, html } = await renderHtml({ id });
    const elapsed = Date.now() - started;
    assert.equal(status, 200);
    const data = embeddedData(html);
    // Unlike a REJECTED lookup (L4's test above, where getSkin()'s own inner .catch() lets
    // resolveDocStyleForRender() keep running and return `style` minus just `skin`), a genuine
    // HANG freezes that function mid-`await` -- it never returns ANYTHING, so there is no partial
    // result for withTimeout() to hand back. withTimeout()'s own hard fallback
    // (`{ style: {}, skin: null }`) is what answers instead, which is still exactly what the
    // task asked for: "the page must render without the skin if it hangs" -- a hang degrades the
    // whole optional lookup, not just the one key a clean failure degrades.
    assert.deepEqual(data.style, {}, 'a genuine hang (as opposed to a rejection) degrades the whole style lookup, not just `skin`');
    assert.equal(data.styleSkin, null);
    // The production bound is OPTIONAL_LOOKUP_TIMEOUT_MS (3000ms, api/render.js); well under
    // double that is a generous margin for a slow CI runner while still proving this did NOT
    // simply wait out some much longer, unrelated ceiling (a request timeout, a test runner
    // default, etc).
    assert.ok(elapsed < 6000, `expected the page to respond near the timeout bound, not hang indefinitely (took ${elapsed}ms)`);
  } finally { global.fetch = origFetch; }
}, { timeout: 10000 });

test('L1: structureForPage and resolveDocStyleForRender run CONCURRENTLY, not one after another -- a fixed per-lookup delay is paid once, not summed', async () => {
  const skin = seedSkin(db.sb, 1);
  const id = nextId();
  db.sb.seed('mdshare_pastes', { id, content: '# Title\n## Section\n\nbody', owner_id: 1, is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { skin: skin.id } });
  const DELAY_MS = 220;
  const origFetch = global.fetch;
  global.fetch = (url, opts) => {
    if (String(url).includes('mdshare_skins') || String(url).includes('mdshare_doc_structure')) {
      return new Promise((resolve) => { setTimeout(() => resolve(origFetch(url, opts)), DELAY_MS); });
    }
    return origFetch(url, opts);
  };
  try {
    const started = Date.now();
    const { status } = await renderHtml({ id });
    const elapsed = Date.now() - started;
    assert.equal(status, 200);
    // Run one after another, the two delayed lookups alone would cost >= 2 * DELAY_MS; run
    // concurrently (Promise.all), the total page cost is close to ONE delay, plus overhead.
    assert.ok(elapsed < DELAY_MS * 1.8, `expected concurrent lookups to cost well under 2x the per-lookup delay (took ${elapsed}ms, delay ${DELAY_MS}ms)`);
  } finally { global.fetch = origFetch; }
}, { timeout: 10000 });

test('L1 mutation proof: reverting to sequential, untimed lookups brings back an unbounded hang on the whole page', async () => {
  await runMutant(
    (dir) => {
      const file = join(dir, 'api/render.js');
      const src = readFileSync(file, 'utf8');
      const mutated = src.replace(
        "  const [version, structure, docStyle, agentLabel, cards] = await Promise.all([\n    versionInfo(id, row, { owner }),\n    withTimeout(structureForPage(row, id, { owner }).catch(() => null), OPTIONAL_LOOKUP_TIMEOUT_MS, null),\n    withTimeout(resolveDocStyleForRender(row).catch(() => ({ style: {}, skin: null })), OPTIONAL_LOOKUP_TIMEOUT_MS, { style: {}, skin: null }),\n    owner ? resolveAgentLabel(sessionOwner(req, res), row) : null,\n    withTimeout(cardsForFamily(row, rootId, { ownerView: owner }).catch(() => ({ active: [], old: [] })), OPTIONAL_LOOKUP_TIMEOUT_MS, { active: [], old: [] }),\n  ]);",
        '  const version = await versionInfo(id, row, { owner });\n  const structure = await structureForPage(row, id, { owner }).catch(() => null);\n  const docStyle = await resolveDocStyleForRender(row).catch(() => ({ style: {}, skin: null }));\n  const agentLabel = owner ? await resolveAgentLabel(sessionOwner(req, res), row) : null;\n  const cards = await cardsForFamily(row, rootId, { ownerView: owner }).catch(() => ({ active: [], old: [] }));',
      );
      assert.notEqual(mutated, src, 'the Promise.all/withTimeout block must exist to mutate');
      writeFileSync(file, mutated);
    },
    async ({ sb, handler }) => {
      const skin = seedSkin(sb, 1);
      sb.seed('mdshare_pastes', { id: 'hangdoc001', content: '# Title\n\nbody', owner_id: 1, is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { skin: skin.id } });
      const prevFetch = global.fetch; // runMutant() already points this at the mutant's own fake db
      global.fetch = (url, opts) => (String(url).includes('mdshare_skins') ? new Promise(() => {}) : prevFetch(url, opts));
      try {
        let settled = false;
        mutantRenderHtml(handler, { id: 'hangdoc001' }).then(() => { settled = true; });
        await new Promise((r) => setTimeout(r, 1000));
        assert.equal(settled, false, "without the fix, the page is STILL hanging a full second after a hung skins lookup -- proving the old, sequential/untimed code really had no bound at all (the branch's own test above resolves in well under that same second)");
      } finally { global.fetch = prevFetch; }
    },
  );
}, { timeout: 15000 });

