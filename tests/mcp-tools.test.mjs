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
    [
      'auth_status', 'generate_skin', 'get_document_style', 'get_rules', 'get_style_contract', 'list_feedback',
      'list_skins', 'publish_document', 'read_document', 'resolve_feedback', 'save_skin',
      'search_documents', 'set_document_style', 'share_diagram', 'share_markdown', 'ack_feedback', 'record_correction',
      'update_inline_card', 'upload_media', 'generate_image',
    ].sort(),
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

// media-2026-12-09: upload_media decodes base64 itself and runs the SAME 3-step direct-to-
// storage flow mdshare-cli's uploadMediaFile() does (create -> client PUT, no Authorization
// header, since the embedded token alone authorizes it -> finalize) -- never a single big POST
// through this app's own API, so a near-5MB image never approaches Vercel's ~4.5MB body limit.
function mockUploadMediaFlow({ id = 'm0000000001', mime = 'image/png', width = 1, height = 1 } = {}) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, opts });
    if (opts.method === 'POST' && /\/api\/media$/.test(u)) {
      return { ok: true, status: 200, json: async () => ({ id, uploadUrl: 'https://fake.supabase.co/storage/v1/object/upload/sign/mdshare-media/u/x.png?token=t' }), text: async () => '' };
    }
    if (opts.method === 'PUT') {
      return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
    }
    if (opts.method === 'POST' && /\/finalize$/.test(u)) {
      return { ok: true, status: 200, json: async () => ({ id, mime, bytes: 42, width, height, duration_ms: null, markdown: `![](media:${id})` }), text: async () => '' };
    }
    throw new Error(`unexpected call ${opts.method} ${u}`);
  };
  return calls;
}
const TINY_PNG_BASE64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');

test('upload_media: decodes base64, creates, PUTs with NO Authorization header, finalizes, returns the result', async () => {
  const calls = mockUploadMediaFlow({ id: 'imgabc0001' });
  const r = await mcp.callTool('upload_media', { data: TINY_PNG_BASE64, mime: 'image/png' });
  const createCall = calls.find((c) => c.url.endsWith('/api/media'));
  assert.equal(createCall.opts.method, 'POST');
  assert.deepEqual(JSON.parse(createCall.opts.body), { mime: 'image/png', bytes: 4 });
  const expectedAuth = `Bearer ${process.env.MDSHARE_AGENT_TOKEN}`;
  assert.equal(createCall.opts.headers.Authorization, expectedAuth);
  const putCall = calls.find((c) => c.opts.method === 'PUT');
  assert.equal(putCall.opts.headers.Authorization, undefined, 'the storage PUT must carry no Authorization header');
  assert.deepEqual(new Uint8Array(putCall.opts.body), new Uint8Array(Buffer.from([0x89, 0x50, 0x4e, 0x47])));
  const finalizeCall = calls.find((c) => c.url.endsWith('/finalize'));
  assert.equal(finalizeCall.opts.method, 'POST');
  assert.equal(finalizeCall.opts.headers.Authorization, expectedAuth);
  assert.deepEqual(r, { content: [{ type: 'text', text: JSON.stringify({ id: 'imgabc0001', mime: 'image/png', bytes: 42, width: 1, height: 1, duration_ms: null, markdown: '![](media:imgabc0001)' }, null, 2) }] });
});

test('upload_media: doc_id is forwarded to the create call only when given', async () => {
  const calls = mockUploadMediaFlow();
  await mcp.callTool('upload_media', { data: TINY_PNG_BASE64, mime: 'image/png', doc_id: 'doc123' });
  const createCall = calls.find((c) => c.url.endsWith('/api/media'));
  assert.deepEqual(JSON.parse(createCall.opts.body), { mime: 'image/png', bytes: 4, doc_id: 'doc123' });
});

test('upload_media: requires data and a known mime, rejects invalid base64, and refuses anything over 5MB before any network call', async () => {
  const calls = mockUploadMediaFlow();
  await assert.rejects(mcp.callTool('upload_media', { mime: 'image/png' }), /data \(base64\) is required/);
  await assert.rejects(mcp.callTool('upload_media', { data: TINY_PNG_BASE64, mime: 'image/svg+xml' }), /mime must be one of/);
  const bigBase64 = Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64');
  await assert.rejects(mcp.callTool('upload_media', { data: bigBase64, mime: 'image/png' }), /this tool is for small images only/);
  assert.equal(calls.length, 0, 'no network call for any of the rejected inputs');
});

test('upload_media: a storage PUT failure (e.g. an expired/invalid token) is surfaced, not swallowed', async () => {
  global.fetch = async (url, opts = {}) => {
    if (opts.method === 'POST' && /\/api\/media$/.test(String(url))) return { ok: true, status: 200, json: async () => ({ id: 'x', uploadUrl: 'https://fake.supabase.co/storage/v1/object/upload/sign/mdshare-media/u/x.png?token=t' }), text: async () => '' };
    if (opts.method === 'PUT') return { ok: false, status: 403, json: async () => ({}), text: async () => 'expired token' };
    throw new Error('unexpected call');
  };
  await assert.rejects(mcp.callTool('upload_media', { data: TINY_PNG_BASE64, mime: 'image/png' }), /storage PUT\): 403/);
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

test('resolve_feedback forwards an optional reply, omitting it entirely when not given', async () => {
  const calls = mockFetch({ status: 200, body: { ok: true, updated: ['fb_4'] } });
  await mcp.callTool('resolve_feedback', { ids: ['fb_4'], reply: '改好了，谢谢' });
  assert.deepEqual(JSON.parse(calls[0].opts.body), { ids: ['fb_4'], status: 'resolved', resolved_in: null, reply: '改好了，谢谢' });
  const calls2 = mockFetch({ status: 200, body: { ok: true, updated: ['fb_5'] } });
  await mcp.callTool('resolve_feedback', { ids: ['fb_5'] });
  assert.deepEqual(JSON.parse(calls2[0].opts.body), { ids: ['fb_5'], status: 'resolved', resolved_in: null });
  assert.equal('reply' in JSON.parse(calls2[0].opts.body), false, 'reply must be omitted, not sent as null/undefined, when the caller never passed one');
});

test('ack_feedback POSTs ids/note to /api/doc?action=ack and requires a non-empty ids array', async () => {
  const calls = mockFetch({ status: 200, body: { ok: true, acked: ['fb_1'] } });
  const r = await mcp.callTool('ack_feedback', { ids: ['fb_1'], note: '看一下' });
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get('action'), 'ack');
  assert.equal(calls[0].opts.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { ids: ['fb_1'], note: '看一下' });
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer mds_test_token_value');
  assert.deepEqual(JSON.parse(r.content[0].text), { ok: true, acked: ['fb_1'] });
  await assert.rejects(mcp.callTool('ack_feedback', {}), /ids \(a non-empty array/);
  await assert.rejects(mcp.callTool('ack_feedback', { ids: [] }), /ids \(a non-empty array/);
});
test('ack_feedback omits note entirely when not given', async () => {
  const calls = mockFetch({ status: 200, body: { ok: true, acked: ['fb_2'] } });
  await mcp.callTool('ack_feedback', { ids: ['fb_2'] });
  assert.deepEqual(JSON.parse(calls[0].opts.body), { ids: ['fb_2'] });
});

test('list_feedback / resolve_feedback / ack_feedback surface the API error text and scope hint on failure', async () => {
  mockFetch({ status: 403, statusText: 'Forbidden', body: { error: 'This token needs the activity:read scope' } });
  await assert.rejects(mcp.callTool('list_feedback', {}), /activity:read scope/);
  mockFetch({ status: 403, statusText: 'Forbidden', body: { error: 'This token needs the activity:write scope' } });
  await assert.rejects(mcp.callTool('resolve_feedback', { ids: ['fb_1'] }), /activity:write scope/);
  mockFetch({ status: 403, statusText: 'Forbidden', body: { error: 'This token needs the activity:write scope' } });
  await assert.rejects(mcp.callTool('ack_feedback', { ids: ['fb_1'] }), /activity:write scope/);
});

test('record_correction POSTs label/note/agent_session (+ optional quote/task_type/doc_id) to /api/doc?action=correction and requires label/note/agent_session', async () => {
  const calls = mockFetch({ status: 200, body: { ok: true, feedback: { id: 'fb_c1', label: 'example' } } });
  const r = await mcp.callTool('record_correction', { label: 'example', note: '太抽象了', agent_session: 'tg:123', quote: 'said this', task_type: 'brief', doc_id: 'doc_1' });
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get('action'), 'correction');
  assert.equal(calls[0].opts.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { label: 'example', note: '太抽象了', agent_session: 'tg:123', client: 'mcp', quote: 'said this', task_type: 'brief', doc_id: 'doc_1' });
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer mds_test_token_value');
  assert.deepEqual(JSON.parse(r.content[0].text), { ok: true, feedback: { id: 'fb_c1', label: 'example' } });
  await assert.rejects(mcp.callTool('record_correction', { note: 'x', agent_session: 's' }), /label is required/);
  await assert.rejects(mcp.callTool('record_correction', { label: 'example', agent_session: 's' }), /note is required/);
  await assert.rejects(mcp.callTool('record_correction', { label: 'example', note: 'x' }), /agent_session is required/);
});
test('record_correction omits quote/task_type/doc_id entirely when not given', async () => {
  const calls = mockFetch({ status: 200, body: { ok: true, feedback: { id: 'fb_c2' } } });
  await mcp.callTool('record_correction', { label: 'wrong', note: 'y', agent_session: 's1' });
  assert.deepEqual(JSON.parse(calls[0].opts.body), { label: 'wrong', note: 'y', agent_session: 's1', client: 'mcp' });
});
test('record_correction surfaces the API error text and scope hint on failure', async () => {
  mockFetch({ status: 403, statusText: 'Forbidden', body: { error: 'This token needs the corrections:write scope' } });
  await assert.rejects(mcp.callTool('record_correction', { label: 'example', note: 'x', agent_session: 's' }), /corrections:write scope/);
});

// ============================================================================
// Style tools (C2c, contract/PLAN.md §5): thin forwards to the matching
// GET/POST /api/doc?action=contract|style|skingenerate|skinsave|skinlist actions. Each gets a
// success-shape test plus a 400/401/403-forwarding test -- the tool itself must do no validation
// beyond argument shape, so the server's exact message (naming allowed values, or the missing
// scope) must come through verbatim.
// ============================================================================

test('get_style_contract calls GET /api/doc?action=contract and returns the contract JSON', async () => {
  const contractBody = { version: '2026-12-02.1', skins: { builtIn: [{ id: 'warm', info: 'plain readable' }], saved: [] }, skinAxes: {}, variantAxes: { titleVariant: { values: ['auto', 'cover'], default: 'auto' } }, neverTouch: [] };
  const calls = mockFetch({ status: 200, body: contractBody });
  const r = await mcp.callTool('get_style_contract', {});
  assert.equal(calls.length, 1);
  const u = new URL(calls[0].url);
  assert.equal(u.pathname, '/api/doc');
  assert.equal(u.searchParams.get('action'), 'contract');
  assert.equal(calls[0].opts.method, undefined); // GET (fetch default)
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer mds_test_token_value');
  assert.deepEqual(JSON.parse(r.content[0].text), contractBody);
});

test('get_style_contract forwards 401/403 verbatim', async () => {
  mockFetch({ status: 401, statusText: 'Unauthorized', body: { error: 'Invalid or expired token', hint: 'Check the token' } });
  await assert.rejects(mcp.callTool('get_style_contract', {}), /Invalid or expired token/);
  mockFetch({ status: 403, statusText: 'Forbidden', body: { error: 'This token needs the style:read scope' } });
  await assert.rejects(mcp.callTool('get_style_contract', {}), /style:read scope/);
});

test('get_document_style requires id and calls GET /api/doc?action=style&id=<id>', async () => {
  await assert.rejects(mcp.callTool('get_document_style', {}), /id is required/);
  const calls = mockFetch({ status: 200, body: { id: 'd1', style: { titleVariant: 'cover' } } });
  const r = await mcp.callTool('get_document_style', { id: 'd1' });
  const u = new URL(calls[0].url);
  assert.deepEqual([u.searchParams.get('action'), u.searchParams.get('id')], ['style', 'd1']);
  assert.deepEqual(JSON.parse(r.content[0].text), { id: 'd1', style: { titleVariant: 'cover' } });
});

test('get_document_style forwards 400/403 verbatim', async () => {
  mockFetch({ status: 400, statusText: 'Bad Request', body: { error: 'Missing or invalid id' } });
  await assert.rejects(mcp.callTool('get_document_style', { id: 'bad id' }), /Missing or invalid id/);
  mockFetch({ status: 403, statusText: 'Forbidden', body: { error: 'This token needs the style:read scope' } });
  await assert.rejects(mcp.callTool('get_document_style', { id: 'd1' }), /style:read scope/);
});

test('set_document_style requires id and an object style, and POSTs {id, style}', async () => {
  await assert.rejects(mcp.callTool('set_document_style', { style: { titleVariant: 'cover' } }), /id is required/);
  await assert.rejects(mcp.callTool('set_document_style', { id: 'd1' }), /style is required/);
  await assert.rejects(mcp.callTool('set_document_style', { id: 'd1', style: 'cover' }), /style is required/);
  await assert.rejects(mcp.callTool('set_document_style', { id: 'd1', style: ['cover'] }), /style is required/);
  const calls = mockFetch({ status: 200, body: { ok: true, id: 'd1', style: { titleVariant: 'cover' } } });
  const r = await mcp.callTool('set_document_style', { id: 'd1', style: { titleVariant: 'cover', skin: null } });
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get('action'), 'style');
  assert.equal(calls[0].opts.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { id: 'd1', style: { titleVariant: 'cover', skin: null } });
  assert.deepEqual(JSON.parse(r.content[0].text), { ok: true, id: 'd1', style: { titleVariant: 'cover' } });
});

test('set_document_style forwards 400/403 verbatim (unknown axis names the allowed values)', async () => {
  mockFetch({ status: 400, statusText: 'Bad Request', body: { error: 'titleVariant must be one of auto, plain, cover, boot' } });
  await assert.rejects(mcp.callTool('set_document_style', { id: 'd1', style: { titleVariant: 'bogus' } }), /must be one of auto, plain, cover, boot/);
  mockFetch({ status: 403, statusText: 'Forbidden', body: { error: 'This token needs the style:write scope' } });
  await assert.rejects(mcp.callTool('set_document_style', { id: 'd1', style: { titleVariant: 'cover' } }), /style:write scope/);
});

test('generate_skin requires prompt and POSTs {prompt, base?, variation?} to skingenerate', async () => {
  await assert.rejects(mcp.callTool('generate_skin', {}), /prompt is required/);
  const calls = mockFetch({ status: 200, body: { base: 'editorial', dark: false, css: {}, raw: {}, model: 'test-model' } });
  await mcp.callTool('generate_skin', { prompt: 'warm editorial magazine feel', base: 'editorial', variation: 3 });
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get('action'), 'skingenerate');
  assert.equal(calls[0].opts.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { prompt: 'warm editorial magazine feel', base: 'editorial', variation: 3 });
});

test('generate_skin omits base/variation when not given, and forwards 403', async () => {
  const calls = mockFetch({ status: 200, body: { base: 'warm', dark: false, css: {}, raw: {}, model: 'test-model' } });
  await mcp.callTool('generate_skin', { prompt: 'calm notebook feel' });
  assert.deepEqual(JSON.parse(calls[0].opts.body), { prompt: 'calm notebook feel' });
  mockFetch({ status: 403, statusText: 'Forbidden', body: { error: 'This token needs the style:write scope' } });
  await assert.rejects(mcp.callTool('generate_skin', { prompt: 'x' }), /style:write scope/);
});

test('save_skin requires a tokens object and POSTs {name?, prompt?, tokens} to skinsave', async () => {
  await assert.rejects(mcp.callTool('save_skin', {}), /tokens is required/);
  await assert.rejects(mcp.callTool('save_skin', { tokens: 'nope' }), /tokens is required/);
  const tokens = { base: 'editorial', dark: false, css: { paper: '#f5f0e6' }, raw: { base: 'editorial' }, why: 'warm magazine' };
  const calls = mockFetch({ status: 200, body: { ok: true, skin: { id: 'sk_abc123', name: 'Dusk', base: 'editorial' } } });
  const r = await mcp.callTool('save_skin', { name: 'Dusk', prompt: 'warm magazine', tokens });
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get('action'), 'skinsave');
  assert.equal(calls[0].opts.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { tokens, name: 'Dusk', prompt: 'warm magazine' });
  assert.deepEqual(JSON.parse(r.content[0].text), { ok: true, skin: { id: 'sk_abc123', name: 'Dusk', base: 'editorial' } });
});

test('save_skin forwards 400/403 verbatim', async () => {
  mockFetch({ status: 400, statusText: 'Bad Request', body: { error: 'At most 50 skins per account' } });
  await assert.rejects(mcp.callTool('save_skin', { tokens: { base: 'warm' } }), /At most 50 skins/);
  mockFetch({ status: 403, statusText: 'Forbidden', body: { error: 'This token needs the style:write scope' } });
  await assert.rejects(mcp.callTool('save_skin', { tokens: { base: 'warm' } }), /style:write scope/);
});

test('list_skins calls GET /api/doc?action=skinlist and returns the list', async () => {
  const calls = mockFetch({ status: 200, body: { skins: [{ id: 'sk_1', name: 'Dusk', base: 'editorial' }] } });
  const r = await mcp.callTool('list_skins', {});
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get('action'), 'skinlist');
  assert.equal(calls[0].opts.method, undefined);
  assert.deepEqual(JSON.parse(r.content[0].text), { skins: [{ id: 'sk_1', name: 'Dusk', base: 'editorial' }] });
});

test('list_skins forwards 403 verbatim', async () => {
  mockFetch({ status: 403, statusText: 'Forbidden', body: { error: 'This token needs the style:read scope' } });
  await assert.rejects(mcp.callTool('list_skins', {}), /style:read scope/);
});

test('the token never appears in any thrown error message from a style tool', async () => {
  mockFetch({ status: 500, statusText: 'err', body: { error: 'boom' } });
  try {
    await mcp.callTool('list_skins', {});
    assert.fail('expected a rejection');
  } catch (e) {
    assert.doesNotMatch(String(e.message), /mds_test_token_value/);
  }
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

// ============================================================================
// L5 (adversarial review, 2026-12-02): a style tool's error prefix used to say
// "Requires the style:.. scope" for EVERY failure, not just a 403 -- making a 400 (a bad value),
// a 401 (invalid token), a 404 (not yours) or a 429 (rate limit) all read like a scope problem.
// ============================================================================
test("L5: a style tool's error for a NON-403 failure never claims 'Requires the ... scope' when the server's own body doesn't say so", async () => {
  const cases = [
    ['get_style_contract', {}],
    ['get_document_style', { id: 'd1' }],
    ['set_document_style', { id: 'd1', style: { titleVariant: 'cover' } }],
    ['generate_skin', { prompt: 'x' }],
    ['save_skin', { tokens: { base: 'warm' } }],
    ['list_skins', {}],
  ];
  for (const status of [400, 401, 404, 429, 500]) {
    for (const [tool, args] of cases) {
      mockFetch({ status, statusText: 'x', body: { error: 'a totally unrelated failure, nothing to do with scope' } });
      try {
        await mcp.callTool(tool, args);
        assert.fail(`${tool} at ${status} should have thrown`);
      } catch (e) {
        assert.doesNotMatch(String(e.message), /[Rr]equires the .* scope/, `${tool} at ${status}: error wrongly claims a scope problem: ${e.message}`);
      }
    }
  }
});

test('L5: a real 403 still names the exact scope, because the SERVER body does -- not a static client-side claim', async () => {
  mockFetch({ status: 403, statusText: 'Forbidden', body: { error: 'This token needs the style:write scope' } });
  await assert.rejects(mcp.callTool('set_document_style', { id: 'd1', style: { titleVariant: 'cover' } }), /style:write scope/);
});

// ============================================================================
// L7 (adversarial review, 2026-12-02): bound result/error size, and attach a request timeout.
// ============================================================================

test('L7: a huge (30-char-per-"X"-times-large) error body is truncated with a note, never forwarded verbatim', async () => {
  const big = 'X'.repeat(500000);
  mockFetch({ status: 500, statusText: 'err', body: { error: big } });
  try {
    await mcp.callTool('list_skins', {});
    assert.fail('expected a rejection');
  } catch (e) {
    assert.ok(e.message.length < 100000, `error message should be capped, got ${e.message.length} chars`);
    assert.match(e.message, /truncated/);
  }
});

test('L7: a huge success body is truncated with a note in the tool result text, never forwarded verbatim', async () => {
  const big = 'X'.repeat(500000);
  mockFetch({ status: 200, body: { skins: [{ name: big }] } });
  const r = await mcp.callTool('list_skins', {});
  assert.ok(r.content[0].text.length < 100000, `result text should be capped, got ${r.content[0].text.length} chars`);
  assert.match(r.content[0].text, /truncated/);
});

test('L7: a normal-sized real contract-shaped response is NOT truncated (the cap must not break ordinary use)', async () => {
  const contractBody = { version: '2026-12-02.1', skins: { builtIn: Array.from({ length: 9 }, (_, i) => ({ id: `base${i}`, info: 'x'.repeat(60) })), saved: [] }, skinAxes: {}, variantAxes: {}, neverTouch: [] };
  mockFetch({ status: 200, body: contractBody });
  const r = await mcp.callTool('get_style_contract', {});
  assert.doesNotMatch(r.content[0].text, /truncated/);
  assert.deepEqual(JSON.parse(r.content[0].text), contractBody);
});

test('L7: every fetchJson()-backed style tool call attaches a real AbortSignal (a request timeout), not an unbounded fetch', async () => {
  const cases = [
    ['get_style_contract', {}],
    ['get_document_style', { id: 'd1' }],
    ['set_document_style', { id: 'd1', style: { titleVariant: 'cover' } }],
    ['generate_skin', { prompt: 'x' }],
    ['save_skin', { tokens: { base: 'warm' } }],
    ['list_skins', {}],
  ];
  for (const [tool, args] of cases) {
    const calls = mockFetch({ status: 200, body: { ok: true, skins: [] } });
    await mcp.callTool(tool, args).catch(() => {});
    assert.ok(calls[0].opts.signal instanceof AbortSignal, `${tool}'s fetch call has no AbortSignal (no request timeout)`);
  }
});

// ============================================================================
// L6 (adversarial review, 2026-12-02): kill the 6 mutants mutants.sh proved surviving.
// ============================================================================

test('L6/M1: generate_skin makes exactly ONE http call (to skingenerate), never also auto-saving the preview', async () => {
  const calls = mockFetch({ status: 200, body: { base: 'warm', dark: false, css: {}, raw: {}, model: 'test-model' } });
  await mcp.callTool('generate_skin', { prompt: 'calm' });
  assert.equal(calls.length, 1, 'generate_skin must make exactly one HTTP call');
  assert.equal(new URL(calls[0].url).searchParams.get('action'), 'skingenerate');
});

test('L6/M2+M3: generate_skin and list_skins forward the server body verbatim, not just a static prefix (a body-only marker proves it, independent of any "scope" wording)', async () => {
  const marker = 'UNIQUE_SERVER_BODY_MARKER_M2M3_7f3a';
  mockFetch({ status: 500, statusText: 'err', body: { error: marker } });
  await assert.rejects(mcp.callTool('generate_skin', { prompt: 'x' }), new RegExp(marker));
  mockFetch({ status: 500, statusText: 'err', body: { error: marker } });
  await assert.rejects(mcp.callTool('list_skins', {}), new RegExp(marker));
});

test('L6/M4: the token never appears in any error thrown by ANY style tool, for every status code', async () => {
  const cases = [
    ['get_style_contract', {}],
    ['get_document_style', { id: 'd1' }],
    ['set_document_style', { id: 'd1', style: { titleVariant: 'cover' } }],
    ['generate_skin', { prompt: 'x' }],
    ['save_skin', { tokens: { base: 'warm' } }],
    ['list_skins', {}],
  ];
  for (const status of [400, 401, 403, 404, 429, 500]) {
    for (const [tool, args] of cases) {
      mockFetch({ status, statusText: 'x', body: { error: 'boom' } });
      try {
        await mcp.callTool(tool, args);
        assert.fail(`${tool} at ${status} should have thrown`);
      } catch (e) {
        assert.doesNotMatch(String(e.message), /mds_test_token_value/, `${tool} at status ${status} leaked the token`);
      }
    }
  }
});

test('L6/M5: get_document_style encodes a hostile id as one query parameter value, never concatenated unencoded', async () => {
  const calls = mockFetch({ status: 200, body: { id: 'x', style: {} } });
  const hostileId = 'x&action=skinlist&foo=bar#frag';
  await mcp.callTool('get_document_style', { id: hostileId });
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get('id'), hostileId, 'the whole hostile string must survive as ONE decoded id value');
  assert.equal(u.searchParams.getAll('action').length, 1, 'an unencoded concatenation would inject a second action= pair into the query string');
  assert.equal(u.searchParams.get('action'), 'style');
});

test("L6/M9: mcp/src/tools.ts and tools-core.js never hardcode a local .includes()-style allow-list of known axis values (Riley's no-local-copy rule)", async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { join, dirname } = await import('node:path');
  // The tool implementations moved to tools-core.js (shared with the remote endpoint): scan both files.
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'mcp', 'src');
  const src = readFileSync(join(dir, 'tools.ts'), 'utf8') + '\n' + readFileSync(join(dir, 'tools-core.js'), 'utf8');
  // Known axis values from the server's own contract -- a crude but effective shape match: an
  // array literal of 2+ quoted strings immediately followed by `.includes(`, the EXACT pattern
  // the M9 mutant introduced (`["auto", "plain", "cover"].includes(...)`), as opposed to naming
  // one example value in a sentence of English prose (which this must NOT flag).
  const axisValues = ['auto', 'plain', 'cover', 'boot', 'box', 'chips', 'quote'];
  const arrayIncludesPattern = /\[\s*(?:"[^"]+"|'[^']+')(?:\s*,\s*(?:"[^"]+"|'[^']+'))*\s*\]\s*\.includes\(/g;
  let m;
  let hits = 0;
  while ((m = arrayIncludesPattern.exec(src))) {
    const literal = m[0];
    const strings = [...literal.matchAll(/["']([^"']+)["']/g)].map((x) => x[1]);
    const hit = strings.filter((s) => axisValues.includes(s));
    if (hit.length) hits += 1;
    assert.equal(hit.length, 0, `tools.ts has a local .includes() allow-list containing known axis values: ${JSON.stringify(strings)} -- no local copy allowed, let the server's 400 name the allowed values`);
  }
  assert.equal(hits, 0);
});
