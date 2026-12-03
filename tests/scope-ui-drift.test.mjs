// tests/scope-ui-drift.test.mjs
//
// M2 (adversarial review, 2026-12-02): no documented way existed to issue a token the six new
// style tools would accept -- the Settings -> API tokens panel had no style:read/style:write
// checkbox, and its client-side createToken() held its OWN hard-coded copy of the scope list
// (missing both). Fixed by generating the panel (api/dashboard.js) from ALLOWED_SCOPES/SCOPE_UI
// (api/_lib/agent-tokens.js) and having the client (public/assets/library.js) read the SAME list
// back from an embedded JSON catalog, instead of keeping its own copy -- so the two can't drift.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

process.env.MDSHARE_PASSWORD ||= 'test-password';
process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';

const { ALLOWED_SCOPES, SCOPE_UI, scopeUiDrift } = await import('../api/_lib/agent-tokens.js');
const { useFakeDb, responseRecorder } = await import('../tests/_fakedb.mjs');
const db = await useFakeDb();
const { default: authHandler } = await import('../api/auth.js');
const { default: dashboardHandler } = await import('../api/dashboard.js');

test.after(async () => { await db.close(); });

async function settingsHtml() {
  const r0 = responseRecorder();
  await authHandler({ method: 'POST', body: { password: 'test-password' }, headers: {}, socket: { remoteAddress: '127.0.0.81' } }, r0);
  const cookie = r0.headers['set-cookie'].split(';')[0];
  const r = responseRecorder();
  await dashboardHandler({ method: 'GET', query: { view: 'settings' }, headers: { cookie }, socket: { remoteAddress: '127.0.0.1' } }, r);
  assert.equal(r.statusCode, 200);
  return r.body;
}

test('scopeUiDrift(): every ALLOWED_SCOPES entry has a SCOPE_UI entry, no drift', () => {
  assert.deepEqual(scopeUiDrift(), []);
  assert.equal(ALLOWED_SCOPES.includes('style:read'), true);
  assert.equal(ALLOWED_SCOPES.includes('style:write'), true);
  assert.ok(SCOPE_UI['style:read'] && SCOPE_UI['style:write'], 'style scopes must have UI metadata');
});

test('scopeUiDrift() mutation proof: removing one SCOPE_UI entry (style:write) is caught', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-scope-ui-'));
  try {
    cpSync(join(root, 'api', '_lib'), join(dir, 'api', '_lib'), { recursive: true });
    const file = join(dir, 'api', '_lib', 'agent-tokens.js');
    const src = readFileSync(file, 'utf8');
    const needle = "  'style:write': { id: 'scope-style-write', label: 'restyle a document, generate/save/delete a skin', hint: 'Includes deleting ANY of this account\\u2019s saved skins, not just ones this token made -- that can un-skin a document that referenced it.' },\n";
    assert.ok(src.includes(needle), 'the style:write SCOPE_UI line has moved -- update this test to match the real source');
    const mutated = src.replace(needle, '');
    writeFileSync(file, mutated);
    const mod = await import(`${pathToFileURL(file).href}?t=${Date.now()}`);
    assert.deepEqual(mod.scopeUiDrift(), ['style:write'], 'the mutant must surface the missing scope, proving the check can fail');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('/settings renders a checkbox for every ALLOWED_SCOPES entry, with the real scope string visible', async () => {
  const html = await settingsHtml();
  for (const scope of ALLOWED_SCOPES) {
    const id = SCOPE_UI[scope].id;
    assert.match(html, new RegExp(`id="${id}"`), `/settings is missing a checkbox for ${scope} (id=${id})`);
  }
  assert.match(html, /style:read/);
  assert.match(html, /style:write/);
});

test('/settings embeds a #scope-catalog JSON block the client reads instead of keeping its own copy, listing exactly ALLOWED_SCOPES', async () => {
  const html = await settingsHtml();
  const m = html.match(/<script type="application\/json" id="scope-catalog">([^<]*)<\/script>/);
  assert.ok(m, '/settings must embed a #scope-catalog script block');
  const catalog = JSON.parse(m[1]);
  assert.deepEqual(catalog.map((x) => x.scope), ALLOWED_SCOPES);
  for (const entry of catalog) assert.equal(entry.id, SCOPE_UI[entry.scope].id);
});

test("public/assets/library.js holds no hard-coded scope list of its own anymore (the exact M2 bug: a second, driftable copy)", () => {
  const lib = readFileSync(join(root, 'public', 'assets', 'library.js'), 'utf8');
  assert.doesNotMatch(lib, /\[\['documents:read', 'scope-read'\]/, 'library.js still has its own hard-coded scope/id pairs -- should read #scope-catalog instead');
  assert.match(lib, /scope-catalog/);
});

test('public/agents.md documents style:read and style:write in its token-scopes section (not just the MCP tools table)', () => {
  const agents = readFileSync(join(root, 'public', 'agents.md'), 'utf8');
  const section1 = agents.split(/\n## 2\./)[0];
  assert.match(section1, /style:read/, 'agents.md section 1 (how to get a token) must name style:read');
  assert.match(section1, /style:write/, 'agents.md section 1 (how to get a token) must name style:write');
});

test('public/llms.txt documents both style scopes', () => {
  const llms = readFileSync(join(root, 'public', 'llms.txt'), 'utf8');
  assert.match(llms, /style:read/);
  assert.match(llms, /style:write/);
});
