// Ship-safety for migration 025 (C2a H1 lesson, 2026-12-03): this branch may merge and deploy
// before the migration actually runs against production (CLAUDE.md 10a describes "migrate
// first, ship second", but a green branch merges automatically and nothing in verify/e2e used to
// catch the wrong order -- see contract/c2a/ADVERSARIAL-REVIEW-C2A.md H1 for the exact PostgREST
// error shapes this reproduces). Runs the WHOLE feedback path against a fake Supabase that
// rejects every one of migration 025's ten new columns outright (e2e/fake-supabase.mjs's
// `unknownColumns`), and proves every ordinary call still succeeds -- it just doesn't carry the
// new columns until the migration lands. Mirrors the shape of the C2a precedent's own
// "tests/style-missing-column.test.mjs" (same idea, applied to api/_lib/tenant.js's
// selectOwnedOptional()/insertOwnedOptional() instead of byId()'s OPTIONAL_COLUMNS).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { useFakeDb, responseRecorder, asUser } from './_fakedb.mjs';
import { startFakeSupabase } from '../e2e/fake-supabase.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const UNKNOWN = ['label', 'label_tip', 'verdict', 'question_key', 'answer', 'source', 'client', 'agent_host', 'agent_session', 'task_type'];
const db = await useFakeDb({ unknownColumns: { mdshare_feedback: UNKNOWN } });
test.after(() => db.close());

const { default: docHandler } = await import('../api/doc.js');
const { createToken } = await import('../api/_lib/agent-tokens.js');

async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: `10.9.0.${Math.floor(Math.random() * 65000)}` } }, res);
  return res;
}
const doc = (q, o) => call(docHandler, { ...o, query: q });
const bearer = (t) => ({ authorization: 'Bearer ' + t });
async function seedPaste(extra = {}) {
  const id = `p${Math.random().toString(36).slice(2, 11)}`;
  db.sb.seed('mdshare_pastes', { id, content: `# Doc ${id}\n\nHello world.`, title: `Doc ${id}`, expires_at: '2999-01-01T00:00:00Z', ...extra });
  return id;
}
const { signUserSession } = await import('../api/_lib/session.js');
const OWNER_COOKIE = `mdshare_auth=${encodeURIComponent(signUserSession(1, Math.floor(Date.now() / 1000) + 3600))}`;

test('pre-migration: a plain {kind} POST (the original five, no label) still succeeds with every unknown column stripped', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'unclear', quote: 'Hello world' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === r.body.feedback.id);
  assert.equal(stored.kind, 'unclear');
  for (const c of UNKNOWN) assert.equal(Object.prototype.hasOwnProperty.call(stored, c), false, `${c} was never sent to the un-migrated database`);
});

test('pre-migration: a quick-label POST (new fields) still succeeds — it just lands without them, never a 500', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'some claim' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.notEqual(r.statusCode, 500);
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === r.body.feedback.id);
  assert.equal(stored.kind, 'label', 'a non-legacy label stores under the generic kind (unaffected by the optional-column strip)');
  assert.equal(stored.quote, 'some claim');
  assert.equal(stored.label, undefined, 'label itself is simply absent until the migration lands');
});

test('pre-migration: the verdict bar POST degrades the same way — 200, no 500, verdict absent until the migration lands', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, verdict: 'approved' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === r.body.feedback.id);
  assert.equal(stored.kind, 'verdict');
  assert.equal(stored.verdict, undefined);
});

test('pre-migration: GET ?action=feedback still 200s and returns the core fields, with the optional select= columns dropped', async () => {
  const id = await seedPaste();
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'note', note: 'old-style note' }, headers: { cookie: OWNER_COOKIE } });
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'good', quote: 'nice' }, headers: { cookie: OWNER_COOKIE } });
  const r = await doc({ action: 'feedback', id }, { headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(r.body.items.length, 2);
  assert.ok(r.body.items.some((f) => f.note === 'old-style note'));
  assert.ok(r.body.items.every((f) => f.label === undefined), 'the new columns are simply absent from every item, not a 503');
});

test('pre-migration: an agent token (activity:read/activity:write) still lists and resolves feedback normally', async () => {
  const id = await seedPaste({ origin: 'agent:main:telegram:group:-1' });
  const me = await asUser(1);
  const tok = (await createToken(me, { name: 'ship-safety', expiresInDays: 1, scopes: ['activity:read', 'activity:write'] })).token;
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'wrong', quote: 'x' }, headers: { cookie: OWNER_COOKIE } });
  const list = await doc({ action: 'feedback', status: 'open', id }, { headers: bearer(tok) });
  assert.equal(list.statusCode, 200);
  assert.equal(list.body.items.length, 1);
  const resolve = await doc({ action: 'resolve' }, { method: 'POST', body: { ids: [list.body.items[0].id], status: 'resolved' }, headers: bearer(tok) });
  assert.equal(resolve.statusCode, 200);
});

test('once the migration lands (a fresh, non-strict fake DB nested inside this one), every new field round-trips normally', async () => {
  // useFakeDb() nests cleanly: it captures whatever global.fetch/SUPABASE_URL is current (here,
  // this file's own strict `db`) as the value to restore on close(), so docHandler (already
  // imported once, read dynamically at call time by tenant.js's request()) simply follows
  // whichever fake is currently active -- no re-import needed.
  const fresh = await useFakeDb();
  try {
    const id2 = `p${Math.random().toString(36).slice(2, 11)}`;
    fresh.sb.seed('mdshare_pastes', { id: id2, content: '# x\n\nhi', title: 'x', expires_at: '2999-01-01T00:00:00Z' });
    const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id: id2, label: 'lead', quote: 'claim' }, headers: { cookie: OWNER_COOKIE } });
    assert.equal(r.statusCode, 200, JSON.stringify(r.body));
    const stored = fresh.sb.tables.mdshare_feedback.find((f) => f.id === r.body.feedback.id);
    assert.equal(stored.label, 'lead');
    assert.ok(stored.label_tip && stored.label_tip.length > 10);
    assert.equal(stored.client, 'mdshare');
  } finally {
    await fresh.close();
  }
});

// ============================================================================
// MUTATION PROOF: without the insertOwnedOptional() fallback, the exact same request 500s
// against the exact same pre-migration database -- so the fix above is load-bearing, not
// incidental. Same temp-copy-of-api/-plus-a-fresh-fake-Supabase shape as
// tests/style-render.test.mjs's own mutation proofs (runMutant()).
// ============================================================================

async function runMutant(mutate, run) {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-labels-mut-'));
  cpSync(join(process.cwd(), 'api'), join(dir, 'api'), { recursive: true });
  try {
    mutate(dir);
    const sb2 = await startFakeSupabase({ unknownColumns: { mdshare_feedback: UNKNOWN } });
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
      const { default: mutHandler } = await import(`${join(dir, 'api/doc.js')}?c=${Date.now()}-${Math.random()}`);
      await run({ sb: sb2, handler: mutHandler });
    } finally {
      global.fetch = prevFetch;
      process.env.SUPABASE_URL = prevUrl;
      await sb2.close();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('mutation proof: without insertOwnedOptional(), a quick-label POST against the un-migrated database fails (never 200) instead of degrading gracefully', async () => {
  await runMutant(
    (dir) => {
      const file = join(dir, 'api/_lib/activity.js');
      const src = readFileSync(file, 'utf8');
      const mutated = src.replace(
        "if (method === 'POST' && optionalCols?.length && !Array.isArray(body)) return insertOwnedOptional(table, me, body, optionalCols, { returning: true });\n  ",
        '',
      );
      assert.notEqual(mutated, src, 'the fallback branch must exist to mutate');
      writeFileSync(file, mutated);
    },
    async ({ sb, handler }) => {
      const id = `pmut${Math.random().toString(36).slice(2, 9)}`;
      sb.seed('mdshare_pastes', { id, content: '# x\n\nhi', title: 'x', expires_at: '2999-01-01T00:00:00Z' });
      const res = responseRecorder();
      await handler({ method: 'POST', query: { action: 'feedback' }, body: { id, label: 'ask', quote: 'claim' }, headers: { host: 'localhost:3000', cookie: OWNER_COOKIE }, socket: { remoteAddress: '10.9.2.1' } }, res);
      assert.notEqual(res.statusCode, 200, 'without the fallback, the plain insertOwned() call 500s on PostgREST\'s PGRST204 instead of degrading');
      assert.equal(res.statusCode, 500);
    },
  );
});

