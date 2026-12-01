// tests/mcp-tools.test.mjs
//
// Unit tests for the MCP server's tool implementations (mcp/src/index.ts). Imported directly as
// TypeScript — Node 24's native type-stripping runs the erasable-syntax source without a build
// step, matching the plain-JS pattern tests/cli-loop.test.mjs already uses for
// mcp/bin/mdshare-cli.mjs (stub global.fetch, no real network; this sandbox's egress proxy blocks
// loopback traffic through fetch anyway, see tests/_fakedb.mjs). mcp/dist/ is the separately
// built artifact actually shipped in the npm package — tests/agents-page.test.mjs cross-checks
// that dist/index.js's TOOLS matches this source's TOOLS, so a forgotten `npm run build` inside
// mcp/ is caught.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.MDSHARE_AGENT_TOKEN = 'mds_test_token_value';
const mcp = await import('../mcp/src/tools.ts');

function mockFetch(reply) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    return {
      ok: reply.status < 300,
      status: reply.status,
      statusText: reply.statusText || '',
      json: async () => reply.body,
      text: async () => (typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body)),
    };
  };
  return calls;
}

test('TOOLS lists exactly the tools this server implements (no drift)', () => {
  const names = mcp.TOOLS.map((t) => t.name);
  assert.deepEqual(
    [...names].sort(),
    ['auth_status', 'list_feedback', 'publish_document', 'read_document', 'resolve_feedback', 'search_documents', 'share_diagram', 'share_markdown'].sort(),
  );
  for (const t of mcp.TOOLS) {
    assert.equal(typeof t.name, 'string');
    assert.equal(typeof t.description, 'string', `${t.name} needs a description`);
    assert.ok(t.description.length > 20, `${t.name} description is too short to be useful`);
    assert.equal(t.inputSchema.type, 'object');
  }
});

test('share_markdown forwards keep/parent/origin to POST /api/share and returns the url', async () => {
  const calls = mockFetch({ status: 200, body: { url: 'https://mdshare.example/v/abc', id: 'abc' } });
  const r = await mcp.callTool('share_markdown', { markdown: '# Hi', keep: true, parent: 'old1', origin: 'agent:main:x', ttl: 3600 });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/share$/);
  assert.equal(calls[0].opts.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { markdown: '# Hi', ttl: 3600, keep: true, parent: 'old1', origin: 'agent:main:x' });
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer mds_test_token_value');
  assert.deepEqual(r, { content: [{ type: 'text', text: 'https://mdshare.example/v/abc' }] });
});

test('share_markdown omits keep/parent/origin/ttl entirely when not given', async () => {
  const calls = mockFetch({ status: 200, body: { url: 'https://mdshare.example/v/xyz' } });
  await mcp.callTool('share_markdown', { markdown: '# Hi' });
  assert.deepEqual(JSON.parse(calls[0].opts.body), { markdown: '# Hi' });
});

test('share_markdown requires a markdown string', async () => {
  await assert.rejects(mcp.callTool('share_markdown', {}), /markdown argument is required/);
  await assert.rejects(mcp.callTool('share_markdown', { markdown: 42 }), /markdown argument is required/);
});

test('list_feedback calls GET /api/doc?action=feedback with id/status and returns JSON text', async () => {
  const calls = mockFetch({ status: 200, body: { items: [{ id: 'fb_1', doc_id: 'd1', kind: 'wrong', quote: 'x' }] } });
  const r = await mcp.callTool('list_feedback', { id: 'd1', status: 'open' });
  const u = new URL(calls[0].url);
  assert.equal(u.pathname, '/api/doc');
  assert.deepEqual([u.searchParams.get('action'), u.searchParams.get('id'), u.searchParams.get('status')], ['feedback', 'd1', 'open']);
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer mds_test_token_value');
  assert.deepEqual(JSON.parse(r.content[0].text), { items: [{ id: 'fb_1', doc_id: 'd1', kind: 'wrong', quote: 'x' }] });
});

test('list_feedback with no args still hits the feedback action with no id/status params', async () => {
  const calls = mockFetch({ status: 200, body: { items: [] } });
  await mcp.callTool('list_feedback', {});
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get('action'), 'feedback');
  assert.equal(u.searchParams.has('id'), false);
  assert.equal(u.searchParams.has('status'), false);
});

test('resolve_feedback POSTs ids/status/resolved_in to /api/doc?action=resolve', async () => {
  const calls = mockFetch({ status: 200, body: { ok: true, updated: ['fb_1', 'fb_2'] } });
  const r = await mcp.callTool('resolve_feedback', { ids: ['fb_1', 'fb_2'], resolved_in: 'new1' });
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get('action'), 'resolve');
  assert.equal(calls[0].opts.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { ids: ['fb_1', 'fb_2'], status: 'resolved', resolved_in: 'new1' });
  assert.deepEqual(JSON.parse(r.content[0].text), { ok: true, updated: ['fb_1', 'fb_2'] });
});

test('resolve_feedback defaults resolved_in to null and requires a non-empty ids array', async () => {
  const calls = mockFetch({ status: 200, body: { ok: true, updated: ['fb_3'] } });
  await mcp.callTool('resolve_feedback', { ids: ['fb_3'] });
  assert.deepEqual(JSON.parse(calls[0].opts.body), { ids: ['fb_3'], status: 'resolved', resolved_in: null });
  await assert.rejects(mcp.callTool('resolve_feedback', {}), /ids \(a non-empty array/);
  await assert.rejects(mcp.callTool('resolve_feedback', { ids: [] }), /ids \(a non-empty array/);
});

test('list_feedback / resolve_feedback surface the API error text and scope hint on failure', async () => {
  mockFetch({ status: 403, statusText: 'Forbidden', body: { error: 'This token needs the activity:read scope' } });
  await assert.rejects(mcp.callTool('list_feedback', {}), /activity:read scope/);
  mockFetch({ status: 403, statusText: 'Forbidden', body: { error: 'This token needs the activity:write scope' } });
  await assert.rejects(mcp.callTool('resolve_feedback', { ids: ['fb_1'] }), /activity:write scope/);
});

test('an unknown tool name is rejected (never silently a no-op)', async () => {
  await assert.rejects(mcp.callTool('delete_everything', {}), /Unknown tool/);
});

test('the token never appears in any thrown error message', async () => {
  mockFetch({ status: 500, statusText: 'err', body: { error: 'boom' } });
  try {
    await mcp.callTool('list_feedback', {});
    assert.fail('expected a rejection');
  } catch (e) {
    assert.doesNotMatch(String(e.message), /mds_test_token_value/);
  }
});
