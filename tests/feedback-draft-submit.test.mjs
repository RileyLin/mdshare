// Draft/submit flow (R3 "corrections become rules", 2026-12-03). Riley's real feedback after
// answering 14 question cards one by one: "我没有 submit button … 怎么感觉没有 plannotator 酷" (no
// submit button; feels less cool than Plannotator). This file proves the server half of the fix:
//  - `draft: true` is opt-in only -- a caller that never sends it keeps today's exact behavior
//    (status 'open' immediately); the interactive page UI always sends it.
//  - a draft is invisible to any non-cookie caller (an agent token), with or without an explicit
//    `status=draft` -- "agents only ever see submitted feedback."
//  - POST {submit:true, doc} flips every draft of THIS owner's, for THIS doc, to 'open' in one
//    request -- never another document's drafts, never another owner's.
//  - delete/edit only ever touch a still-draft row.
//  - the pre-026 fallback: a draft write still 200s and saves straight to 'open' against a
//    strict fake Supabase that enforces the OLD status CHECK (open|resolved|dismissed) -- proven
//    with a mutation that the fallback is load-bearing.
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

const db = await useFakeDb();
test.after(() => db.close());

const { default: docHandler } = await import('../api/doc.js');
const { createToken } = await import('../api/_lib/agent-tokens.js');
const { signUserSession } = await import('../api/_lib/session.js');

let ip = 0;
const nextIp = () => `10.2.0.${++ip}`;
async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: nextIp() } }, res);
  return res;
}
const doc = (q, o) => call(docHandler, { ...o, query: q });
const bearer = (t) => ({ authorization: 'Bearer ' + t });
async function seedPaste(extra = {}) {
  const id = `p${Math.random().toString(36).slice(2, 11)}`;
  db.sb.seed('mdshare_pastes', { id, content: `# Doc ${id}\n\nHello world.`, title: `Doc ${id}`, expires_at: '2999-01-01T00:00:00Z', ...extra });
  return id;
}
const OWNER_COOKIE = `mdshare_auth=${encodeURIComponent(signUserSession(1, Math.floor(Date.now() / 1000) + 3600))}`;

test('draft:true saves status "draft"; a plain POST with no draft flag still saves "open" (zero change for existing callers)', async () => {
  const id = await seedPaste();
  const r1 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'claim one', draft: true }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r1.statusCode, 200, JSON.stringify(r1.body));
  assert.equal(r1.body.feedback.status, 'draft');
  const r2 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'claim two' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r2.statusCode, 200, JSON.stringify(r2.body));
  assert.equal(r2.body.feedback.status, 'open', 'no draft flag at all -- unchanged, immediate open');
});

test('a draft answer (:::question) is also draft until submit, and a non-draft legacy kind is unaffected', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'q1', answer: { choice: 'A' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.feedback.status, 'draft');
  const rv = await doc({ action: 'feedback' }, { method: 'POST', body: { id, verdict: 'approved', draft: true }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(rv.statusCode, 200);
  assert.equal(rv.body.feedback.status, 'draft');
});

test('GET for the owner (cookie) sees drafts by default; an agent token (activity:read) never sees them, even asking for status=draft explicitly', async () => {
  const id = await seedPaste();
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'x', draft: true }, headers: { cookie: OWNER_COOKIE } });
  const owner = await doc({ action: 'feedback', id }, { headers: { cookie: OWNER_COOKIE } });
  assert.equal(owner.body.items.length, 1, 'the owner sees their own draft');

  const me = await asUser(1);
  const tok = (await createToken(me, { name: 'r3-draft', expiresInDays: 1, scopes: ['activity:read'] })).token;
  const asAgentDefault = await doc({ action: 'feedback', id }, { headers: bearer(tok) });
  assert.equal(asAgentDefault.statusCode, 200);
  assert.equal(asAgentDefault.body.items.length, 0, 'an agent token never sees a draft, even with no status filter at all');

  const asAgentDraft = await doc({ action: 'feedback', id, status: 'draft' }, { headers: bearer(tok) });
  assert.equal(asAgentDraft.statusCode, 403, 'an agent token cannot even ask for status=draft');
});

test('submit flips every draft of this doc to open, in one request, and only this doc', async () => {
  const id = await seedPaste();
  const other = await seedPaste();
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'a', draft: true }, headers: { cookie: OWNER_COOKIE } });
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'lead', quote: 'b', draft: true }, headers: { cookie: OWNER_COOKIE } });
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, verdict: 'approved-with-notes', note: 'ok but', draft: true }, headers: { cookie: OWNER_COOKIE } });
  await doc({ action: 'feedback' }, { method: 'POST', body: { id: other, label: 'ask', quote: 'z', draft: true }, headers: { cookie: OWNER_COOKIE } });

  const sub = await doc({ action: 'feedback' }, { method: 'POST', body: { submit: true, doc: id }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(sub.statusCode, 200, JSON.stringify(sub.body));
  assert.equal(sub.body.submitted, 3);

  const afterId = await doc({ action: 'feedback', id }, { headers: { cookie: OWNER_COOKIE } });
  assert.ok(afterId.body.items.every((f) => f.status === 'open'), 'every item of the submitted doc is now open');

  const afterOther = await doc({ action: 'feedback', id: other }, { headers: { cookie: OWNER_COOKIE } });
  assert.ok(afterOther.body.items.every((f) => f.status === 'draft'), 'the OTHER document\'s draft is untouched by this submit');

  const me = await asUser(1);
  const tok = (await createToken(me, { name: 'r3-submit', expiresInDays: 1, scopes: ['activity:read'] })).token;
  const asAgent = await doc({ action: 'feedback', id }, { headers: bearer(tok) });
  assert.equal(asAgent.body.items.length, 3, 'now that it is submitted, the agent token sees all 3');
});

test('submit never touches another owner\'s drafts for the SAME document id namespace (cross-tenant isolation)', async () => {
  const idA = await seedPaste();
  db.sb.seed('mdshare_users', { id: 2, label: 'bob' });
  const idB = (() => { const pid = `p${Math.random().toString(36).slice(2, 11)}`; db.sb.seed('mdshare_pastes', { id: pid, owner_id: 2, content: '# b\n\nhi', title: 'b', expires_at: '2999-01-01T00:00:00Z' }); return pid; })();
  await doc({ action: 'feedback' }, { method: 'POST', body: { id: idA, label: 'ask', quote: 'a', draft: true }, headers: { cookie: OWNER_COOKIE } });
  const bobCookie = `mdshare_auth=${encodeURIComponent(signUserSession(2, Math.floor(Date.now() / 1000) + 3600))}`;
  await doc({ action: 'feedback' }, { method: 'POST', body: { id: idB, label: 'ask', quote: 'b', draft: true }, headers: { cookie: bobCookie } });

  // Bob tries to submit using document A's id (not his document, and these are owner 1's drafts).
  const bobSubmit = await doc({ action: 'feedback' }, { method: 'POST', body: { submit: true, doc: idA }, headers: { cookie: bobCookie } });
  assert.equal(bobSubmit.statusCode, 200);
  assert.equal(bobSubmit.body.submitted, 0, 'bob has no drafts on doc A -- patchOwned scopes by owner_id, not just doc_id');

  const stillDraft = await doc({ action: 'feedback', id: idA }, { headers: { cookie: OWNER_COOKIE } });
  assert.equal(stillDraft.body.items[0].status, 'draft', 'owner 1\'s draft is untouched by owner 2\'s submit call');
  const bobsOwn = await doc({ action: 'feedback', id: idB }, { headers: { cookie: bobCookie } });
  assert.equal(bobsOwn.body.items[0].status, 'draft', 'bob\'s own draft on his own document is untouched too');
});

test('delete only ever removes a still-draft row; a submitted one refuses', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'note', note: 'to delete', draft: true }, headers: { cookie: OWNER_COOKIE } });
  const fbId = r.body.feedback.id;
  const del1 = await doc({ action: 'feedback' }, { method: 'POST', body: { deleteDraft: true, ids: [fbId] }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(del1.statusCode, 200);
  assert.deepEqual(del1.body.deleted, [fbId]);
  const after = await doc({ action: 'feedback', id }, { headers: { cookie: OWNER_COOKIE } });
  assert.equal(after.body.items.length, 0);

  const r2 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'note', note: 'sent already' }, headers: { cookie: OWNER_COOKIE } });
  const openId = r2.body.feedback.id;
  const del2 = await doc({ action: 'feedback' }, { method: 'POST', body: { deleteDraft: true, ids: [openId] }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(del2.statusCode, 200);
  assert.deepEqual(del2.body.deleted, [], 'an already-open row is never deletable this way -- the filter itself excludes it, so nothing changes');
  const stillThere = await doc({ action: 'feedback', id }, { headers: { cookie: OWNER_COOKIE } });
  assert.ok(stillThere.body.items.some((f) => f.id === openId), 'the open row is still there');
});

test('edit only ever changes a still-draft row\'s note; a submitted one refuses', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'x', note: 'first', draft: true }, headers: { cookie: OWNER_COOKIE } });
  const fbId = r.body.feedback.id;
  const edit1 = await doc({ action: 'feedback' }, { method: 'POST', body: { editId: fbId, note: 'edited' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(edit1.statusCode, 200, JSON.stringify(edit1.body));
  assert.equal(edit1.body.feedback.note, 'edited');

  const r2 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'note', note: 'sent' }, headers: { cookie: OWNER_COOKIE } });
  const openId = r2.body.feedback.id;
  const edit2 = await doc({ action: 'feedback' }, { method: 'POST', body: { editId: openId, note: 'nope' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(edit2.statusCode, 400, 'an already-submitted row refuses an edit');
});

test('re-editing a draft answer keeps it draft; re-editing an already-submitted answer stays open', async () => {
  const id = await seedPaste();
  await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'q1', answer: { choice: 'A' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
  const r2 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'q1', answer: { choice: 'B' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r2.body.feedback.status, 'draft', 'still draft after a second edit, before any submit');

  const id2 = await seedPaste();
  await doc({ action: 'feedback' }, { method: 'POST', body: { id: id2, kind: 'answer', question_key: 'q1', answer: { choice: 'A' } }, headers: { cookie: OWNER_COOKIE } });
  const r3 = await doc({ action: 'feedback' }, { method: 'POST', body: { id: id2, kind: 'answer', question_key: 'q1', answer: { choice: 'B' }, draft: true }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r3.body.feedback.status, 'open', 'editing an already-open answer stays open, never regresses to draft');
});

// ============================================================================
// Pre-026 fallback: a strict fake Supabase that enforces the OLD status CHECK (open|resolved|
// dismissed) -- a draft write must still 200, saving straight to 'open'.
// ============================================================================

const PRE_026_OPTS = { checks: { mdshare_feedback: { status: ['open', 'resolved', 'dismissed'] } } };

test('pre-026 fallback: a draft write against the OLD status CHECK still 200s and saves straight to "open"', async () => {
  const strictDb = await useFakeDb(PRE_026_OPTS);
  try {
    const id = `p${Math.random().toString(36).slice(2, 11)}`;
    strictDb.sb.seed('mdshare_pastes', { id, content: '# x\n\nhi', title: 'x', expires_at: '2999-01-01T00:00:00Z' });
    const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: 'claim', draft: true }, headers: { cookie: OWNER_COOKIE } });
    assert.equal(r.statusCode, 200, JSON.stringify(r.body));
    assert.notEqual(r.statusCode, 500);
    const stored = strictDb.sb.tables.mdshare_feedback.find((f) => f.id === r.body.feedback.id);
    assert.equal(stored.status, 'open', '"draft" violates the OLD CHECK, so it degrades to "open" -- today\'s exact behavior');
    assert.equal(stored.label, 'ask', 'the rest of the row (label itself, already a valid column/kind here) is NOT needlessly discarded');
  } finally {
    await strictDb.close();
  }
});

test('mutation proof: without the status half of degradeFeedbackRow, the SAME draft write against the OLD status CHECK fails (never 200)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-draft-mut-'));
  cpSync(join(process.cwd(), 'api'), join(dir, 'api'), { recursive: true });
  try {
    const file = join(dir, 'api/_lib/activity.js');
    const src = readFileSync(file, 'utf8');
    const mutated = src.replace(
      "  if (out.status === 'draft') { out.status = 'open'; changed = true; }\n",
      '', // MUTATED: the status fallback never fires
    );
    assert.notEqual(mutated, src, 'the status fallback line must exist to mutate');
    writeFileSync(file, mutated);

    const sb2 = await startFakeSupabase(PRE_026_OPTS);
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
      const id = `pmut${Math.random().toString(36).slice(2, 9)}`;
      sb2.seed('mdshare_pastes', { id, content: '# x\n\nhi', title: 'x', expires_at: '2999-01-01T00:00:00Z' });
      const res = responseRecorder();
      await mutHandler({ method: 'POST', query: { action: 'feedback' }, body: { id, label: 'ask', quote: 'claim', draft: true }, headers: { host: 'localhost:3000', cookie: OWNER_COOKIE }, socket: { remoteAddress: '10.9.3.1' } }, res);
      assert.notEqual(res.statusCode, 200, 'without the status fallback, "draft" still violates the OLD CHECK and must 500, not degrade');
      assert.equal(res.statusCode, 500);
    } finally {
      global.fetch = prevFetch;
      process.env.SUPABASE_URL = prevUrl;
      await sb2.close();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
