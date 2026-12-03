// Ship-safety for migration 025 (C2a H1 lesson, 2026-12-03; H1 adversarial review fix,
// 2026-12-03): this branch may merge and deploy before the migration actually runs against
// production (CLAUDE.md 10a describes "migrate first, ship second", but a green branch merges
// automatically and nothing in verify/e2e used to catch the wrong order -- see
// contract/c2a/ADVERSARIAL-REVIEW-C2A.md H1 for the exact PostgREST error shapes this reproduces,
// and memory-loop-2026-12-03/r12/ADVERSARIAL-REVIEW-R12.md H1 for why the FIRST version of this
// file was itself wrong).
//
// Runs the WHOLE feedback path against a fake Supabase that mirrors BOTH of migration 009's
// pre-025 realities, not just one of them (the H1 review's exact finding: the first version of
// this file modelled only the unknown-column half):
//   1. `unknownColumns`: migration 025's ten new columns don't exist yet (PostgREST 42703/
//      PGRST204) -- api/_lib/tenant.js's insertOwnedOptional()/selectOwnedOptional() strip them.
//   2. `checks`: migration 009's OWN `kind` CHECK (example|unclear|wrong|expand|note) is still in
//      force -- real Postgres (and now this fake, via `checks`) rejects `kind: 'label'|'verdict'|
//      'answer'` with 23514 even once the ten columns are stripped from the row. Before the H1
//      fix, that 23514 propagated straight past insertOwnedOptional() (which only ever caught
//      42703/PGRST204) to a 500 -- the review's exact finding: 12 of 15 feedback shapes 500 per
//      tap, one `server_error` event each. The fix is api/_lib/activity.js's degradeFeedbackKind()
//      (tenant.js's insertOwnedOptional() now takes a `degrade` callback): fold the label/verdict/
//      answer into `note`'s own free text under the OLD kind 'note', so the row still writes.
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
// Migration 009's real CHECK, verbatim (contract/c2a and this branch's own migrations/009_*.sql):
// exactly the five original kinds. 025 widens this to add label/verdict/answer; until it runs,
// Postgres rejects anything else, with or without the ten columns above also being unknown.
const PRE_025_KIND_CHECK = ['example', 'unclear', 'wrong', 'expand', 'note'];
const PRE_025_OPTS = { unknownColumns: { mdshare_feedback: UNKNOWN }, checks: { mdshare_feedback: { kind: PRE_025_KIND_CHECK } } };
const db = await useFakeDb(PRE_025_OPTS);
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

test('pre-migration: a plain {kind} POST (the original five, no label) still succeeds unaffected -- its kind was never outside the OLD check to begin with', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'unclear', quote: 'Hello world' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === r.body.feedback.id);
  assert.equal(stored.kind, 'unclear');
  for (const c of UNKNOWN) assert.equal(Object.prototype.hasOwnProperty.call(stored, c), false, `${c} was never sent to the un-migrated database`);
});

test('pre-migration: a quick-label POST never 500s -- it degrades to the OLD kind "note", with the label folded into note text (H1 fix)', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'some claim' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.notEqual(r.statusCode, 500);
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === r.body.feedback.id);
  // The HONEST claim, proven against a fake that enforces 009's real CHECK: `kind: 'label'`
  // itself violates it (23514), so the row is NOT stored as kind 'label' pre-025 -- it is stored
  // as the OLD kind 'note', with the label id folded into the note's own free text so the tap is
  // never silently lost.
  assert.equal(stored.kind, 'note', 'kind:"label" violates 009\'s CHECK pre-025, so it degrades to the OLD kind "note"');
  assert.equal(stored.quote, 'some claim');
  assert.ok(stored.note && stored.note.includes('ask'), `the label id is folded into note text, not dropped (got ${JSON.stringify(stored.note)})`);
  for (const c of UNKNOWN) assert.equal(Object.prototype.hasOwnProperty.call(stored, c), false, `${c} is still simply absent until 025 lands`);
});

test('pre-migration: the verdict bar POST degrades the same way -- 200, no 500, folded into a "note"-kind row', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, verdict: 'approved' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === r.body.feedback.id);
  assert.equal(stored.kind, 'note', 'kind:"verdict" also violates 009\'s CHECK pre-025');
  assert.ok(stored.note && stored.note.includes('approved'), `the verdict id is folded into note text (got ${JSON.stringify(stored.note)})`);
  assert.equal(Object.prototype.hasOwnProperty.call(stored, 'verdict'), false);
});

test('pre-migration: a :::question-card answer degrades the same way -- stored as a "note", never a 500', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'q-deadbeef', answer: { choice: 'A' } }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === r.body.feedback.id);
  assert.equal(stored.kind, 'note');
  assert.ok(stored.note && stored.note.includes('q-deadbeef') && stored.note.includes('"A"'), `the question_key and answer are folded into note text (got ${JSON.stringify(stored.note)})`);
});

test('pre-migration: GET ?action=feedback still 200s and returns the core fields, with every degraded row readable as its real (OLD) kind', async () => {
  const id = await seedPaste();
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'note', note: 'old-style note' }, headers: { cookie: OWNER_COOKIE } });
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'good', quote: 'nice' }, headers: { cookie: OWNER_COOKIE } });
  const r = await doc({ action: 'feedback', id }, { headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(r.body.items.length, 2);
  assert.ok(r.body.items.some((f) => f.note === 'old-style note'));
  assert.ok(r.body.items.every((f) => f.kind === 'note'), 'the degraded label row also reads back as kind "note", honestly reflecting what is actually stored');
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
    assert.equal(stored.kind, 'label', 'once the migration has landed, a quick label stores under its real generic kind');
    assert.equal(stored.label, 'lead');
    assert.ok(stored.label_tip && stored.label_tip.length > 10);
    assert.equal(stored.client, 'mdshare');
  } finally {
    await fresh.close();
  }
});

// ============================================================================
// MUTATION PROOFS: without EACH of the two independent fallbacks, the exact same request 500s
// against the exact same pre-025 database -- so both fixes are load-bearing, not incidental.
// Same temp-copy-of-api/-plus-a-fresh-fake-Supabase shape as tests/style-render.test.mjs's own
// mutation proofs (runMutant()).
// ============================================================================

async function runMutant(mutate, run) {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-labels-mut-'));
  cpSync(join(process.cwd(), 'api'), join(dir, 'api'), { recursive: true });
  try {
    mutate(dir);
    const sb2 = await startFakeSupabase(PRE_025_OPTS);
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

test('mutation proof: without insertOwnedOptional() (the column-strip fallback), a quick-label POST against the un-migrated database fails (never 200)', async () => {
  await runMutant(
    (dir) => {
      const file = join(dir, 'api/_lib/activity.js');
      const src = readFileSync(file, 'utf8');
      const mutated = src.replace(
        "if (method === 'POST' && optionalCols?.length && !Array.isArray(body)) return insertOwnedOptional(table, me, body, optionalCols, { returning: true }, degrade);\n  ",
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
      assert.notEqual(res.statusCode, 200, 'without the column-strip fallback, the plain insertOwned() call 500s on PostgREST\'s PGRST204 instead of degrading');
      assert.equal(res.statusCode, 500);
    },
  );
});

test('mutation proof (H1): without degradeFeedbackKind (the CHECK-violation fallback), the SAME quick-label POST still fails (never 200) even though the column-strip fallback is intact', async () => {
  await runMutant(
    (dir) => {
      const file = join(dir, 'api/_lib/activity.js');
      const src = readFileSync(file, 'utf8');
      // Disable only the SECOND fallback -- degradeFeedbackKind() -- while leaving
      // insertOwnedOptional()'s own column-strip retry untouched, to prove the CHECK-violation
      // path really is a SEPARATE, independently-necessary fix, not the same one as above.
      const mutated = src.replace(
        "function degradeFeedbackKind(row) {\n  if (!['label', 'verdict', 'answer'].includes(row.kind)) return null; // nothing this function knows how to remap",
        "function degradeFeedbackKind(row) {\n  return null; // MUTATED: the CHECK-violation fallback never fires\n  if (!['label', 'verdict', 'answer'].includes(row.kind)) return null; // nothing this function knows how to remap",
      );
      assert.notEqual(mutated, src, 'degradeFeedbackKind must exist to mutate');
      writeFileSync(file, mutated);
    },
    async ({ sb, handler }) => {
      const id = `pmut${Math.random().toString(36).slice(2, 9)}`;
      sb.seed('mdshare_pastes', { id, content: '# x\n\nhi', title: 'x', expires_at: '2999-01-01T00:00:00Z' });
      const res = responseRecorder();
      await handler({ method: 'POST', query: { action: 'feedback' }, body: { id, label: 'ask', quote: 'claim' }, headers: { host: 'localhost:3000', cookie: OWNER_COOKIE }, socket: { remoteAddress: '10.9.2.2' } }, res);
      assert.notEqual(res.statusCode, 200, 'without degradeFeedbackKind, the column-strip retry still leaves kind:"label", which 009\'s CHECK still rejects (23514) -- that must propagate, not degrade');
      assert.equal(res.statusCode, 500);
    },
  );
});
