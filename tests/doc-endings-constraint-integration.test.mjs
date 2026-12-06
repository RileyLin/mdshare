// tests/doc-endings-constraint-integration.test.mjs — the gap the adversarial review named
// explicitly (doc-endings-2026-12-06/ADVERSARIAL-REVIEW.md, "Mutation test" section): "no test
// runs answer writes against the 025/026/027 CHECK constraints. That gap is why F1 passed verify
// and e2e" (F1 is real, see f1-answer-500-on-prod-schema.mjs in the review's own probes). The
// fake Supabase now enforces those constraints BY DEFAULT (e2e/fake-supabase.mjs's own
// DEFAULT_CHECKS) -- this is the end-to-end integration test that specifically proves an agent
// (or the owner's own page) can answer a real `:::question` card against that constraint-
// enforcing storage and get a real 200, not a 500, covering every shape the review's own probe
// hit: no Intent: line at all, every one of the six Intent ids, a re-answer (edit), and the
// draft -> submit -> open transition.
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, asUser } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

// No explicit `checks` passed: this is the DEFAULT fake, which now models the real
// mdshare_feedback_verdict_check/_kind_check/_status_check/_card_intent_check constraints
// (migrations 025-028) out of the box -- the exact thing missing before this fix.
const db = await useFakeDb();
test.after(() => db.close());

const { default: docHandler } = await import('../api/doc.js');
const { createToken } = await import('../api/_lib/agent-tokens.js');
const { signUserSession } = await import('../api/_lib/session.js');
const { INTENT_IDS } = await import('../api/_lib/labels.js');

const OWNER_COOKIE = `mdshare_auth=${encodeURIComponent(signUserSession(1, Math.floor(Date.now() / 1000) + 3600))}`;
let ip = 0;
const nextIp = () => `10.28.0.${++ip}`;
async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: nextIp() } }, res);
  return res;
}
const doc = (q, o) => call(docHandler, { ...o, query: q });
async function seedPaste(extra = {}) {
  const id = `p${Math.random().toString(36).slice(2, 11)}`;
  db.sb.seed('mdshare_pastes', { id, content: `# Doc ${id}\n\n:::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::\n`, title: `Doc ${id}`, expires_at: '2999-01-01T00:00:00Z', ...extra });
  return id;
}

test('answering a :::question card with NO Intent: line (every existing card, every fallback ending) is a real 200 against constraint-enforcing storage, never a 500', async () => {
  const id = await seedPaste();
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'q-int01', answer: { choice: 'Yes' } }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(r.body.feedback.card_intent, 'other');
  assert.equal(r.body.feedback.verdict, null, 'verdict stays NULL -- this is the exact column production\u2019s own CHECK restricts to approved/approved-with-notes/denied');
  const stored = db.sb.tables.mdshare_feedback.find((f) => f.id === r.body.feedback.id);
  assert.equal(stored.kind, 'answer');
  assert.equal(stored.verdict, null);
  assert.equal(stored.card_intent, 'other');
});

test('every one of the six fixed Intent ids answers with a real 200 against constraint-enforcing storage', async () => {
  const id = await seedPaste();
  for (const intent of INTENT_IDS) {
    const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: `q-${intent}`, answer: { text: 'x' }, intent }, headers: { cookie: OWNER_COOKIE } });
    assert.equal(r.statusCode, 200, `intent ${intent}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.feedback.card_intent, intent);
    assert.equal(r.body.feedback.verdict, null);
  }
});

test('re-answering the SAME question (an edit) still 200s against constraint-enforcing storage, and the whole-document verdict bar is unaffected by any of this', async () => {
  const id = await seedPaste();
  const r1 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'q-edit', answer: { choice: 'Yes' }, intent: 'other', draft: true }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r1.statusCode, 200, JSON.stringify(r1.body));
  const r2 = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'q-edit', answer: { choice: 'No' }, intent: 'improve', draft: true }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(r2.statusCode, 200, JSON.stringify(r2.body));
  assert.equal(r2.body.feedback.card_intent, 'improve');

  const rv = await doc({ action: 'feedback' }, { method: 'POST', body: { id, verdict: 'approved', draft: true }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(rv.statusCode, 200, JSON.stringify(rv.body));
  assert.equal(rv.body.feedback.verdict, 'approved');
  assert.equal(rv.body.feedback.card_intent, null, 'a verdict row never carries card_intent either');

  const sub = await doc({ action: 'feedback' }, { method: 'POST', body: { submit: true, doc: id }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(sub.statusCode, 200, JSON.stringify(sub.body));
  assert.equal(sub.body.submitted, 2);
});

test('an agent token (activity:read) reads the owner\u2019s submitted answer back with card_intent -- the watcher/Kit side of the F1+F2 fix', async () => {
  const id = await seedPaste({ origin: 'agent:main:telegram:group:-1' });
  const owner = await doc({ action: 'feedback' }, { method: 'POST', body: { id, kind: 'answer', question_key: 'q-agent', answer: { choice: 'Yes' }, intent: 'decision' }, headers: { cookie: OWNER_COOKIE } });
  assert.equal(owner.statusCode, 200, JSON.stringify(owner.body));
  const me = await asUser(1);
  const tok = (await createToken(me, { name: 'constraint-integration', expiresInDays: 1, scopes: ['activity:read'] })).token;
  const bearer = { authorization: 'Bearer ' + tok };
  const list = await doc({ action: 'feedback', id }, { headers: bearer });
  assert.equal(list.statusCode, 200);
  const item = list.body.items.find((f) => f.question_key === 'q-agent');
  assert.equal(item.card_intent, 'decision');
  assert.equal(item.verdict, null);
});
