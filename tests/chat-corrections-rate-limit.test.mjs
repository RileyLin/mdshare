// tests/chat-corrections-rate-limit.test.mjs — 30/hour per credential for POST
// ?action=correction (api/doc.js's correctionsLimiter). Own file so this flood doesn't share a
// budget with any other test's own correction POSTs within the same module-scope limiter state
// (the same reason tests/feedback-rate-limit.test.mjs is its own file).
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, asUser } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const db = await useFakeDb();
test.after(() => db.close());

const { default: docHandler } = await import('../api/doc.js');
const { CORRECTIONS_RATE_LIMIT } = await import('../api/doc.js');
const { createToken } = await import('../api/_lib/agent-tokens.js');

let ip = 0;
const nextIp = () => `10.7.0.${(++ip % 250) + 1}`;
async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: nextIp() } }, res);
  return res;
}
const doc = (q, o) => call(docHandler, { ...o, query: q });
const bearer = (t) => ({ authorization: 'Bearer ' + t.token });

test('CORRECTIONS_RATE_LIMIT is 30 (per the task brief: "30 per hour per token")', () => {
  assert.equal(CORRECTIONS_RATE_LIMIT, 30);
});

test('POST ?action=correction is rate-limited per token: the 31st call in an hour gets 429 with Retry-After, instead of writing all of them', async () => {
  const me = await asUser(1);
  const t = await createToken(me, { name: 'flood-token', expiresInDays: 1, scopes: ['corrections:write'] });
  let ok = 0;
  let refused = 0;
  let sawRetryAfter = false;
  for (let i = 0; i < CORRECTIONS_RATE_LIMIT + 10; i++) {
    const r = await doc({ action: 'correction' }, { method: 'POST', body: { label: 'example', note: `n${i}`, agent_session: `s${i}` }, headers: bearer(t) });
    if (r.statusCode === 200) ok++;
    else if (r.statusCode === 429) {
      refused++;
      if (r.headers['retry-after']) sawRetryAfter = true;
      assert.match(r.body.error, /chat corrections/);
      assert.ok(Number.isFinite(r.body.retry_after) && r.body.retry_after > 0);
    } else {
      assert.fail(`unexpected status ${r.statusCode}: ${JSON.stringify(r.body)}`);
    }
  }
  assert.equal(ok, CORRECTIONS_RATE_LIMIT, `exactly ${CORRECTIONS_RATE_LIMIT} should succeed`);
  assert.equal(refused, 10, 'the rest must be refused, not silently written');
  assert.ok(sawRetryAfter, 'a 429 must carry Retry-After');
});

test('a DIFFERENT token gets its own fresh budget (the limit is per-credential, not global)', async () => {
  const me = await asUser(1);
  const t2 = await createToken(me, { name: 'flood-token-2', expiresInDays: 1, scopes: ['corrections:write'] });
  const r = await doc({ action: 'correction' }, { method: 'POST', body: { label: 'example', note: 'n', agent_session: 'sX' }, headers: bearer(t2) });
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
});

// Mutation proof: the limiter call is load-bearing, not dead code. Temporarily stub
// writeRateLimited's effect by hammering with an absurd count and confirming SOME refusal
// exists above is already the real proof the check fires; here we additionally confirm removing
// it would be caught by re-deriving the same assertion against a patched module in a temp copy.
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('mutation proof: removing the correction action\'s writeRateLimited() call makes the 429 test above fail (i.e. the check is load-bearing)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-corrections-rl-'));
  try {
    // Only api/ (+ its two test-harness dependencies) is needed: this app has zero npm runtime
    // dependencies (package.json has no "dependencies" field; every api/_lib import is either
    // relative or a Node builtin), so there is no node_modules to symlink or copy.
    cpSync(join(root, 'api'), join(dir, 'api'), { recursive: true });
    cpSync(join(root, 'tests', '_fakedb.mjs'), join(dir, 'tests', '_fakedb.mjs'));
    cpSync(join(root, 'e2e', 'fake-supabase.mjs'), join(dir, 'e2e', 'fake-supabase.mjs'));
    cpSync(join(root, 'package.json'), join(dir, 'package.json'));
    const file = join(dir, 'api', 'doc.js');
    const src = readFileSync(file, 'utf8');
    const needle = "      const limited = writeRateLimited(correctionsLimiter, req, res, agentAuth, me) || ownerRateLimited(correctionsOwnerLimiter, res, me);\n      if (limited) return limited;\n      const v = validateCorrection(body);";
    assert.ok(src.includes(needle), 'the correction action\'s rate-limit call has moved -- update this test to match the real source');
    writeFileSync(file, src.replace(needle, '      const v = validateCorrection(body);'));
    const { useFakeDb: mutUseFakeDb, responseRecorder: mutResponseRecorder, asUser: mutAsUser } = await import(`${pathToFileURL(join(dir, 'tests', '_fakedb.mjs')).href}?t=${Date.now()}`);
    const mutDb = await mutUseFakeDb();
    try {
      const { default: mutatedHandler } = await import(`${pathToFileURL(file).href}?t=${Date.now()}`);
      const { createToken: ct } = await import(`${pathToFileURL(join(dir, 'api', '_lib', 'agent-tokens.js')).href}?t=${Date.now()}`);
      const mutCall = async (o) => {
        const res = mutResponseRecorder();
        await mutatedHandler({ method: o.method, query: o.query, body: o.body, headers: { host: 'localhost:3000', ...o.headers }, socket: { remoteAddress: nextIp() } }, res);
        return res;
      };
      const mutDoc = (q, o) => mutCall({ ...o, query: q });
      const me = await mutAsUser(1);
      const t = await ct(me, { name: 'mutant-flood-token', expiresInDays: 1, scopes: ['corrections:write'] });
      let ok = 0;
      for (let i = 0; i < CORRECTIONS_RATE_LIMIT + 10; i++) {
        const r = await mutDoc({ action: 'correction' }, { method: 'POST', body: { label: 'example', note: `n${i}`, agent_session: `m${i}` }, headers: bearer(t) });
        if (r.statusCode === 200) ok++;
      }
      assert.equal(ok, CORRECTIONS_RATE_LIMIT + 10, 'with the rate-limit call removed, every call succeeds -- proving the real check (which refuses 10 of them) is load-bearing');
    } finally {
      await mutDb.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
