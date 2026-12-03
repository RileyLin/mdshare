// tests/mcp-base-url.test.mjs
//
// M3 (adversarial review, 2026-12-02): before this, every style tool (and three older ones --
// auth_status, search_documents, list_feedback/resolve_feedback) ignored BOTH MDSHARE_API (the
// README's own documented self-host variable) and MDSHARE_BASE_URL (the variable mdshare-cli,
// shipped in the same package, already uses), sending the bearer token straight to Riley's
// production host regardless of what a self-hoster configured. Each scenario below sets env vars
// BEFORE a fresh (cache-busted) import of mcp/src/tools.ts -- module-level consts are computed
// once at import time, so a single shared import (like tests/mcp-tools.test.mjs's top-level one)
// can't observe a later env change; a fresh import per scenario is the only way to prove it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const toolsPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'mcp', 'src', 'tools.ts');
let bust = 0;
async function freshImport() {
  bust += 1;
  return import(`${pathToFileURL(toolsPath).href}?t=${Date.now()}-${bust}`);
}

function mockFetch() {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ ok: true, url: 'u', id: 'x', skins: [], items: [] }), text: async () => '{}' };
  };
  return calls;
}

const ENV_KEYS = ['MDSHARE_API', 'MDSHARE_BASE_URL', 'MDSHARE_DOC_API', 'MDSHARE_PIN_API', 'MDSHARE_AUTH_API', 'MDSHARE_PASTES_API', 'MDSHARE_DIAGRAM_API', 'MDSHARE_ARCHIFY_API', 'MDSHARE_AGENT_TOKEN'];
function withEnv(vars, fn) {
  const saved = {};
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, vars);
  return Promise.resolve().then(fn).finally(() => {
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });
}

const CASES = [
  ['get_style_contract', {}],
  ['get_document_style', { id: 'abc' }],
  ['set_document_style', { id: 'abc', style: { titleVariant: 'cover' } }],
  ['generate_skin', { prompt: 'x' }],
  ['save_skin', { tokens: { base: 'warm' } }],
  ['list_skins', {}],
  ['auth_status', {}],
  ['search_documents', {}],
  ['list_feedback', {}],
];

test('MDSHARE_BASE_URL alone routes every style tool AND the three older ones (auth_status, search_documents, list_feedback) to the self-hosted origin', async () => {
  await withEnv({ MDSHARE_BASE_URL: 'https://my-own-mdshare.example', MDSHARE_AGENT_TOKEN: 'mds_self_hosted' }, async () => {
    const mcp = await freshImport();
    for (const [tool, args] of CASES) {
      const calls = mockFetch();
      await mcp.callTool(tool, args).catch(() => {});
      assert.equal(calls.length, 1, `${tool} should make exactly one HTTP call`);
      assert.equal(new URL(calls[0].url).host, 'my-own-mdshare.example', `${tool} must route to the self-hosted origin, got ${calls[0].url}`);
    }
  });
});

test('MDSHARE_API alone (the README\'s documented self-host variable) also routes every OTHER endpoint via its origin, not just share_markdown', async () => {
  await withEnv({ MDSHARE_API: 'https://my-own-mdshare.example/api/share', MDSHARE_AGENT_TOKEN: 'mds_self_hosted' }, async () => {
    const mcp = await freshImport();
    for (const [tool, args] of CASES) {
      const calls = mockFetch();
      await mcp.callTool(tool, args).catch(() => {});
      assert.equal(calls.length, 1, `${tool} should make exactly one HTTP call`);
      assert.equal(new URL(calls[0].url).host, 'my-own-mdshare.example', `${tool} must route to MDSHARE_API's origin, got ${calls[0].url}`);
    }
    // share_markdown itself must still use the exact MDSHARE_API value, not a re-derived path.
    const calls = mockFetch();
    await mcp.callTool('share_markdown', { markdown: '# hi' });
    assert.equal(calls[0].url, 'https://my-own-mdshare.example/api/share');
  });
});

test('a per-endpoint variable (MDSHARE_DOC_API) still works as an explicit override on top of MDSHARE_BASE_URL, not retired', async () => {
  await withEnv({ MDSHARE_BASE_URL: 'https://my-own-mdshare.example', MDSHARE_DOC_API: 'https://a-different-proxy.example/api/doc', MDSHARE_AGENT_TOKEN: 'mds_self_hosted' }, async () => {
    const mcp = await freshImport();
    const calls = mockFetch();
    await mcp.callTool('list_skins', {});
    assert.equal(new URL(calls[0].url).host, 'a-different-proxy.example', 'the explicit override must win over the derived base origin');

    const calls2 = mockFetch();
    await mcp.callTool('auth_status', {});
    assert.equal(new URL(calls2[0].url).host, 'my-own-mdshare.example', 'an UNset endpoint (auth) still falls back to the shared base origin');
  });
});

test('with neither variable set, every tool defaults to the hosted production origin (unchanged default behaviour)', async () => {
  await withEnv({ MDSHARE_AGENT_TOKEN: 'mds_default' }, async () => {
    const mcp = await freshImport();
    for (const [tool, args] of CASES) {
      const calls = mockFetch();
      await mcp.callTool(tool, args).catch(() => {});
      assert.equal(new URL(calls[0].url).host, 'mdshare-rileylins-projects.vercel.app', `${tool} default host changed unexpectedly`);
    }
  });
});
