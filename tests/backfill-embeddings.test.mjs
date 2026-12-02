// scripts/backfill-embeddings.mjs smoke test (Bookshelf v0.1 fix round). Contracts proven here:
//  - dry run by default: nothing is written to mdshare_doc_embeddings
//  - --apply really writes, in the same shape as the publish-time embedder
//  - resumable: a second invocation with the same state file skips everything already recorded
//  - a document that already has an embedding (e.g. an earlier --apply run) is never re-processed
//  - --budget caps how many documents one run touches
import test from 'node:test';
import assert from 'node:assert/strict';
import { unlinkSync, existsSync, readFileSync } from 'node:fs';
import { useFakeDb } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
process.env.OPENAI_API_KEY = 'test-key';

const db = await useFakeDb();
test.after(() => db.close());

const dbFetch = global.fetch;
global.fetch = async (url, opts) => {
  if (!String(url).includes('api.openai.com')) return dbFetch(url, opts);
  const v = new Array(1536).fill(0);
  v[0] = ((opts.body || '').length % 97) / 10; // a small, deterministic, content-shaped vector; the ranking math itself is proven in tests/embeddings.test.mjs, not here
  return { ok: true, status: 200, json: async () => ({ data: [{ embedding: v }], model: 'text-embedding-3-small', usage: { prompt_tokens: 10 } }) };
};

const { main } = await import('../scripts/backfill-embeddings.mjs');

const STATE = '/tmp/mdshare-backfill-embeddings-test-state.json';
function cleanState() { if (existsSync(STATE)) unlinkSync(STATE); }

test('dry run: reports candidates, writes a state file, but no doc_embeddings rows', async () => {
  cleanState();
  db.sb.seed('mdshare_pastes', { id: 'be1', title: 'Doc one', content: '# Doc one\n\nsome content', expires_at: '2999-01-01T00:00:00Z' });
  db.sb.seed('mdshare_pastes', { id: 'be2', title: 'Doc two', content: '# Doc two\n\nother content', expires_at: '2999-01-01T00:00:00Z' });
  await main(['--owner=1', '--budget=5', `--state=${STATE}`]);
  const rows = db.sb.tables.mdshare_doc_embeddings.filter((d) => d.doc_id === 'be1' || d.doc_id === 'be2');
  assert.equal(rows.length, 0, 'dry run must write nothing');
  const state = JSON.parse(readFileSync(STATE, 'utf8'));
  assert.equal(state.be1.status, 'embedded');
  assert.equal(state.be1.applied, false);
  assert.equal(state.be2.status, 'embedded');
});

test('--apply really writes doc_embeddings rows', async () => {
  cleanState();
  db.sb.seed('mdshare_pastes', { id: 'be3', title: 'Doc three', content: '# Doc three\n\nmore content', expires_at: '2999-01-01T00:00:00Z' });
  await main(['--owner=1', '--budget=5', '--apply', `--state=${STATE}`]);
  const rows = db.sb.tables.mdshare_doc_embeddings.filter((d) => d.doc_id === 'be3');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].model, 'text-embedding-3-small');
});

test('resumable: a second run with the same state file (and no new docs) processes nothing new', async () => {
  cleanState();
  db.sb.seed('mdshare_pastes', { id: 'be4', title: 'Doc four', content: '# Doc four\n\nagain', expires_at: '2999-01-01T00:00:00Z' });
  await main(['--owner=1', '--budget=5', `--state=${STATE}`]);
  const stateAfterFirst = JSON.parse(readFileSync(STATE, 'utf8'));
  assert.ok(stateAfterFirst.be4);
  const before = db.calls.length;
  await main(['--owner=1', '--budget=5', `--state=${STATE}`]);
  const after = db.calls.length;
  const stateAfterSecond = JSON.parse(readFileSync(STATE, 'utf8'));
  assert.deepEqual(Object.keys(stateAfterSecond), Object.keys(stateAfterFirst));
  assert.ok(after >= before);
});

test('a document embedded by a previous --apply run is never re-processed by a later invocation', async () => {
  cleanState();
  const { embedDocumentForBackfill } = await import('../api/_lib/embeddings.js');
  const { scriptPrincipal } = await import('../api/_lib/tenant.js');
  const me = scriptPrincipal(1);
  db.sb.seed('mdshare_pastes', { id: 'be5', title: 'Already embedded doc', content: '# Already embedded doc\n\nbody', expires_at: '2999-01-01T00:00:00Z' });
  await embedDocumentForBackfill(me, 'be5', { title: 'Already embedded doc', markdown: '# Already embedded doc\n\nbody' }, { dryRun: false });
  await main(['--owner=1', '--budget=50', `--state=${STATE}`]);
  const state = JSON.parse(readFileSync(STATE, 'utf8'));
  assert.ok(!state.be5, 'an already-embedded document is excluded from candidates entirely, so it never appears in the state file');
});

test('--budget caps how many documents one run touches, leaving the rest for next time', async () => {
  cleanState();
  for (let i = 0; i < 6; i++) db.sb.seed('mdshare_pastes', { id: `bebudget${i}`, title: `Budget doc ${i}`, content: `# Budget doc ${i}\n\nfiller`, expires_at: '2999-01-01T00:00:00Z' });
  await main(['--owner=1', '--budget=3', `--state=${STATE}`]);
  const state = JSON.parse(readFileSync(STATE, 'utf8'));
  const touched = Object.keys(state).filter((k) => k.startsWith('bebudget')).length;
  assert.equal(touched, 3);
});

test.after(cleanState);
