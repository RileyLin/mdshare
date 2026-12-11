// tests/cli-image.test.mjs: `mdshare-cli image` is now a thin client of the server action (server-image-2026-12-11).
// The CLI runs against the REAL handlers (api/share.js ?resource=image) through the in-process fetch the hosted MCP
// uses, with the fake Supabase and a fake Monid; no network, no real spend, no AWS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, asUser } from './_fakedb.mjs';
import { startFakeMonid, FAKE_MONID_KEY } from '../e2e/fake-monid.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
delete process.env.OPENAI_API_KEY;
delete process.env.MDSHARE_IMAGE_MONTHLY_LIMIT;

const db = await useFakeDb();
const monid = await startFakeMonid();
process.env.MONID_API_KEY = FAKE_MONID_KEY;
process.env.MDSHARE_MONID_BASE = monid.url;
process.env.MDSHARE_IMAGE_POLL_MS = '20';
const { createToken } = await import('../api/_lib/agent-tokens.js');
const { inProcessFetch } = await import('../api/_lib/mcp-remote.js');
const { runImageCli } = await import('../mcp/bin/mdshare-image.mjs');
test.after(async () => { await monid.close(); await db.close(); });

const ORIGIN = 'http://127.0.0.1:3000';
let ipSeq = 0;
async function setup(uid = 2) {
  if (uid > 1 && !db.sb.tables.mdshare_users.some((u) => u.id === uid)) db.sb.tables.mdshare_users.push({ id: uid, created_at: new Date().toISOString(), label: `u${uid}`, entry_hash: null, disabled: false, quota_docs_per_day: 200, quota_bytes: 524288, sessions_valid_after: null });
  const { token } = await createToken(await asUser(uid), { name: 'cli', scopes: ['documents:write'], expiresInDays: 3 });
  const seen = [];
  const bridge = inProcessFetch({ headers: { host: '127.0.0.1:3000' }, socket: { remoteAddress: `10.88.0.${++ipSeq}` } }, token, ORIGIN);
  const fetchFn = (url, init) => { seen.push({ url: String(url), method: (init && init.method) || 'GET', body: init && init.body ? JSON.parse(init.body) : null }); return bridge(url, init); };
  const deps = { baseUrl: ORIGIN, authHeaders: () => ({ 'Content-Type': 'application/json' }), fetch: fetchFn, pollMs: 10, uploadMediaFile: async () => { throw new Error('the server path never uploads from the CLI'); } };
  return { deps, seen };
}
async function run(argv, deps) {
  const out = []; const err = [];
  const w1 = process.stdout.write.bind(process.stdout), w2 = process.stderr.write.bind(process.stderr);
  process.stdout.write = (s) => { out.push(String(s)); return true; };
  process.stderr.write = (s) => { err.push(String(s)); return true; };
  const prevCode = process.exitCode;
  process.exitCode = undefined;
  try { await runImageCli(['image', ...argv], deps); } finally { process.stdout.write = w1; process.stderr.write = w2; }
  const code = process.exitCode || 0;
  process.exitCode = prevCode;
  return { out: out.join(''), err: err.join(''), code };
}
test.beforeEach(() => { db.sb.reset(); monid.reset(); });

const SCENE = 'A single book on a wooden shelf wearing tiny round reading glasses, a lightbulb glowing above it.';

test('default: POST /api/image, prints the Markdown to paste, touches no AWS/IMDS, uploads nothing itself', async () => {
  const { deps, seen } = await setup();
  const real = global.fetch;
  const hosts = [];
  global.fetch = (u, o) => { hosts.push(new URL(String(u)).host); return real(u, o); };
  try {
    const r = await run([SCENE, '--alt', 'a book with glasses'], deps);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^!\[a book with glasses\]\(media:[A-Za-z0-9_-]{10}\)\n$/);
    assert.match(r.err, /generated in [\d.]+s, model gpt-image-2-low, \$0\.00405 \(1 of 50 used this month\)/);
    assert.equal(seen[0].url, `${ORIGIN}/api/image`);
    assert.equal(seen[0].body.style, 'ink');
    assert.equal(seen[0].body.aspect, '16:9');
    assert.ok(!hosts.some((h) => h.startsWith('169.254')), 'no IMDS call');
  } finally { global.fetch = real; }
  assert.equal(db.sb.tables.mdshare_media.length, 1);
});

test('style, aspect and doc are passed through; an identical second call says cache hit, $0', async () => {
  const { deps, seen } = await setup();
  const a = await run([SCENE, '--style', 'oil', '--aspect', '1:1', '--doc', 'Doc1234567'], deps);
  assert.equal(a.code, 0, a.err);
  assert.deepEqual([seen[0].body.style, seen[0].body.aspect, seen[0].body.doc_id], ['oil', '1:1', 'Doc1234567']);
  const b = await run([SCENE, '--style', 'oil', '--aspect', '1:1', '--doc', 'Doc1234567'], deps);
  assert.equal(b.out, a.out);
  assert.match(b.err, /cache hit.*\$0 spent/);
  assert.equal(monid.runCalls().length, 1);
});

test('a pending job is polled to completion by the CLI', async () => {
  const slow = await startFakeMonid({ pollsToComplete: 3 });
  process.env.MDSHARE_MONID_BASE = slow.url;
  try {
    const { deps, seen } = await setup();
    const impatient = (url, init) => { if (init && init.method === 'POST') { const b = JSON.parse(init.body); b.wait = 0; init = { ...init, body: JSON.stringify(b) }; } return deps.fetch(url, init); };
    const r = await run([SCENE], { ...deps, fetch: impatient });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^!\[.*\]\(media:/);
    assert.ok(seen.some((s) => s.method === 'GET' && /\/api\/image\/[A-Za-z0-9_-]{10}$/.test(s.url)), 'it polled the job');
  } finally { process.env.MDSHARE_MONID_BASE = monid.url; await slow.close(); }
});

test('quota used up: exit 1, the server\'s message and next step are printed, nothing on stdout', async () => {
  process.env.MDSHARE_IMAGE_MONTHLY_LIMIT = '1';
  try {
    const { deps } = await setup();
    assert.equal((await run([SCENE], deps)).code, 0);
    const r = await run([`${SCENE} but different`], deps);
    assert.equal(r.code, 1);
    assert.equal(r.out, '');
    assert.match(r.err, /Monthly free image quota used up: 1 of 1/);
    assert.match(r.err, /--local-bedrock/);
    assert.match(r.err, /resets/i);
  } finally { delete process.env.MDSHARE_IMAGE_MONTHLY_LIMIT; }
});

test('the 402 operator error reaches the user as a plain sentence, exit 1', async () => {
  monid.setBehavior('gpt-image-2', 'http-402');
  const { deps } = await setup();
  const r = await run([SCENE], deps);
  assert.equal(r.code, 1);
  assert.match(r.err, /image generation failed \(503\).*operator has been alerted/s);
  assert.doesNotMatch(r.err, new RegExp(FAKE_MONID_KEY));
});

test('text-in-image prompts are refused before any request; --model/--region/--force need --local-bedrock; bad style/aspect refused', async () => {
  const { deps, seen } = await setup();
  const t = await run(['A sign that says "hello" over a quiet door in the street'], deps);
  assert.equal(t.code, 1);
  assert.match(t.err, /INSIDE the generated image/);
  for (const flag of [['--model', 'x'], ['--region', 'us-east-1'], ['--force']]) {
    const r = await run([SCENE, ...flag], deps);
    assert.equal(r.code, 1, flag.join(' '));
    assert.match(r.err, /only applies with --local-bedrock/);
  }
  assert.equal((await run([SCENE, '--style', 'neon'], deps)).code, 1);
  assert.equal((await run([SCENE, '--aspect', '21:9'], deps)).code, 1);
  assert.equal((await run([], deps)).code, 1);
  assert.equal(seen.length, 0, 'none of these reached the server');
});

test('--status prints the quota and the default model', async () => {
  const { deps } = await setup();
  await run([SCENE], deps);
  const r = await run(['--status'], deps);
  assert.equal(r.code, 0, r.err);
  const j = JSON.parse(r.out);
  assert.equal(j.quota.used, 1);
  assert.equal(j.quota.limit, 50);
  assert.equal(j.default.model, 'gpt-image-2-low');
  assert.match(r.err, /1 of 50 used this month/);
});

test('--local-bedrock keeps the old path: it goes to IMDS (and fails clearly off-AWS) and never calls the server action', async () => {
  const { deps, seen } = await setup();
  const real = global.fetch;
  const urls = [];
  global.fetch = async (u) => { urls.push(String(u)); throw new Error('no network in tests'); };
  try {
    const r = await run([SCENE, '--local-bedrock'], deps);
    assert.equal(r.code, 1);
    assert.match(r.err, /image generation failed: /);
    assert.ok(urls.some((u) => u.includes('169.254.169.254')), 'the local path asks IMDS for the instance role');
    assert.equal(seen.length, 0);
  } finally { global.fetch = real; }
});
