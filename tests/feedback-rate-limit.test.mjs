// M3 (adversarial review fix, 2026-12-03): the feedback POST (quick labels, the verdict bar,
// question-card answers) had no rate limit at all -- proven for real: 300 label POSTs from one
// cookie + one IP in 141ms, 0 refused (memory-loop-2026-12-03/r12/adversarial-tools/answers.mjs/
// semantics.mjs). Own file (not tests/labels.test.mjs) so its flood doesn't share a budget with
// any other test's own feedback POSTs within the same 60s window -- api/doc.js's feedbackLimiter
// is module-scope state, shared by every test in one process/file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const db = await useFakeDb();
test.after(() => db.close());

const { default: docHandler } = await import('../api/doc.js');
const { FEEDBACK_WRITE_RATE_LIMIT } = await import('../api/doc.js');
const { signUserSession } = await import('../api/_lib/session.js');

let ip = 0;
const nextIp = () => `10.3.0.${++ip}`;
async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: nextIp() } }, res);
  return res;
}
const doc = (q, o) => call(docHandler, { ...o, query: q });
const OWNER_COOKIE = `mdshare_auth=${encodeURIComponent(signUserSession(1, Math.floor(Date.now() / 1000) + 3600))}`;

async function seedPaste(extra = {}) {
  const id = `p${Math.random().toString(36).slice(2, 11)}`;
  db.sb.seed('mdshare_pastes', { id, content: `# Doc ${id}\n\nHello world.`, title: `Doc ${id}`, expires_at: '2999-01-01T00:00:00Z', ...extra });
  return id;
}

test('feedback POST is rate-limited per owner: a flood of 300 label POSTs gets 429s after the limit, instead of writing all 300', async () => {
  const id = await seedPaste();
  let okCount = 0, refused = 0, sawRetryAfter = false;
  for (let i = 0; i < 300; i++) {
    const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id, label: 'ask', quote: `claim ${i}` }, headers: { cookie: OWNER_COOKIE } });
    if (r.statusCode === 200) okCount++;
    else { refused++; if (r.statusCode === 429 && r.headers['retry-after']) sawRetryAfter = true; }
  }
  assert.equal(okCount, FEEDBACK_WRITE_RATE_LIMIT, `exactly the first ${FEEDBACK_WRITE_RATE_LIMIT} POSTs succeed (got ${okCount})`);
  assert.equal(refused, 300 - FEEDBACK_WRITE_RATE_LIMIT, `the rest are refused, not silently written (got ${refused} refused)`);
  assert.ok(sawRetryAfter, 'a 429 carries Retry-After, the same shape every other write limiter in this file uses');
  const stored = db.sb.tables.mdshare_feedback.filter((f) => f.doc_id === id);
  assert.equal(stored.length, FEEDBACK_WRITE_RATE_LIMIT, 'the database only ever received the allowed count, never all 300 (the actual flood, not just the HTTP answer)');
});

test('the feedback rate limit is per-owner (user:<uid>), not global: a different signed-in owner has their own budget', async () => {
  db.sb.seed('mdshare_users', { id: 42, label: 'other', entry_hash: null, disabled: false, quota_docs_per_day: null, quota_bytes: null, sessions_valid_after: null });
  const otherId = await seedPaste({ owner_id: 42 });
  const OTHER_COOKIE = `mdshare_auth=${encodeURIComponent(signUserSession(42, Math.floor(Date.now() / 1000) + 3600))}`;
  // User #1's budget is already exhausted by the previous test (same process, same module-scope
  // limiter) -- a brand-new owner must still get through.
  const r = await doc({ action: 'feedback' }, { method: 'POST', body: { id: otherId, label: 'ask', quote: 'fresh owner' }, headers: { cookie: OTHER_COOKIE } });
  assert.equal(r.statusCode, 200, 'a different owner is not punished by user #1\'s own flood');
});
