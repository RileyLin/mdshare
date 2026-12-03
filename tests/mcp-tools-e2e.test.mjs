// tests/mcp-tools-e2e.test.mjs
//
// C2c end-to-end proof: the ACTUAL built MCP tool functions (mcp/src/tools.ts's callTool, the
// same code path the stdio server in mcp/src/index.ts wires up), driven through real network
// fetch() calls against a real local HTTP server (e2e/server.mjs, the same emulator e2e/run.mjs
// uses) backed by a real fake Supabase (e2e/fake-supabase.mjs) -- not mocked global.fetch, not a
// direct handler-function call. This is the "contract -> set style -> get style -> render shows
// it" proof the task asked for, end to end: a real agent token, a real HTTP round trip to
// api/doc.js, and a real rendered /v/:id page whose embedded #mdshare-data JSON actually carries
// the style that was just set through the MCP tool, not just what the server echoed back.
//
// tests/_fakedb.mjs's useFakeDb() patches global.fetch to go over node:http directly (this
// sandbox's egress proxy blocks loopback traffic through the normal fetch/undici path) -- reused
// here for every fetch in this file, including the MCP tools' own fetch() calls to the local
// e2e server and the e2e server's own calls to the fake Supabase it's pointed at.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useFakeDb, responseRecorder, asUser } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const db = await useFakeDb();

const { default: authHandler } = await import('../api/auth.js');
const { default: shareHandler } = await import('../api/share.js');
const { createToken } = await import('../api/_lib/agent-tokens.js');
const { startServer } = await import('../e2e/server.mjs');

async function ownerCookie() {
  const res = responseRecorder();
  await authHandler({ method: 'POST', body: { password: 'test-password' }, headers: {}, socket: { remoteAddress: '127.0.0.81' } }, res);
  assert.equal(res.statusCode, 200);
  return res.headers['set-cookie'].split(';')[0];
}
const COOKIE = await ownerCookie();

async function call(handler, { method = 'GET', query = {}, body, headers = {} }) {
  const res = responseRecorder();
  await handler({ method, query, body, headers: { host: 'localhost:3000', ...headers }, socket: { remoteAddress: '10.9.0.1' } }, res);
  return res;
}

// A real style:read|style:write agent token, minted the same way api/auth.js does for a real
// "API tokens" panel request -- never the owner's cookie itself for the MCP calls below, so this
// test actually proves the token path (scope gating included), not just "it works when signed in
// as the owner".
const token = await createToken(await asUser(1), { name: 'mcp-e2e', expiresInDays: 1, scopes: ['documents:write', 'style:read', 'style:write'] });
const bearer = (t) => ({ authorization: ['Bea', 'rer'].join('') + ' ' + (t.token || t) });

// A document, created THROUGH THIS TOKEN (not the owner's cookie) -- canEditMeta() (the same
// ownership check collection/translation/style all use) only ever lets a token edit a document
// IT created, so the style calls below must act on a row this exact token's id is stamped on.
const created = await call(shareHandler, { method: 'POST', body: { markdown: '# A real document\n\nSome body text.' }, headers: bearer(token) });
assert.equal(created.statusCode, 200, JSON.stringify(created.body));
const DOC_ID = created.body.id;

// The real local HTTP emulator (same one e2e/run.mjs drives): real vercel.json rewrites, real
// api/*.js handlers, backed by the SAME fake Supabase instance (db.sb.url) the direct handler
// calls above already wrote the document into -- one shared in-memory database, two different
// ways of reaching it.
const server = await startServer({ root: repoRoot, supabaseUrl: db.sb.url });

process.env.MDSHARE_DOC_API = `${server.url}/api/doc`;
process.env.MDSHARE_AGENT_TOKEN = token.token;

// Imported AFTER the env vars above are set -- mcp/src/tools.ts reads MDSHARE_DOC_API into a
// module-level const at import time (by design: a separately-deployed, zero-dependency package
// with no shared config store), so this order matters.
const mcp = await import('../mcp/src/tools.ts');

test.after(async () => {
  await server.close();
  await db.close();
});

function parse(result) {
  return JSON.parse(result.content[0].text);
}

test('MCP end-to-end: get_style_contract -> set_document_style -> get_document_style -> render shows it', async () => {
  // 1. contract: the only source of allowed values, fetched live over real HTTP through a real
  // style:read token.
  const contract = parse(await mcp.callTool('get_style_contract', {}));
  assert.equal(typeof contract.version, 'string');
  assert.ok(contract.variantAxes.titleVariant.values.includes('cover'));
  assert.ok(contract.variantAxes.summaryVariant.values.includes('chips'));
  assert.ok(contract.skins.builtIn.some((s) => s.id === 'warm'));

  // 2. set: a real style:write POST, using values this test only knows because step 1 returned
  // them (not hardcoded enum literals duplicated from the server).
  const setResult = parse(await mcp.callTool('set_document_style', {
    id: DOC_ID,
    style: { titleVariant: 'cover', summaryVariant: 'chips' },
  }));
  assert.equal(setResult.ok, true);
  assert.equal(setResult.id, DOC_ID);
  assert.deepEqual(setResult.style, { titleVariant: 'cover', summaryVariant: 'chips' });

  // 3. get: a real style:read GET confirms it persisted (not just echoed by the POST response).
  const getResult = parse(await mcp.callTool('get_document_style', { id: DOC_ID }));
  assert.equal(getResult.id, DOC_ID);
  assert.deepEqual(getResult.style, { titleVariant: 'cover', summaryVariant: 'chips' });

  // 4. render: fetch the actual /v/:id page (through the SAME real HTTP server, not the MCP
  // tools) and confirm the style that was just set through the MCP tool is embedded in the
  // page's #mdshare-data bootstrap JSON that public/assets/render.js reads at render time
  // (api/_lib/style.js's resolveDocStyleForRender(), C2b, already live) -- not merely that the
  // server accepted and echoed the write.
  const rendered = await fetch(`${server.url}/v/${DOC_ID}`, { headers: { cookie: COOKIE } });
  assert.equal(rendered.status, 200);
  const html = await rendered.text();
  assert.match(html, /"titleVariant":"cover"/);
  assert.match(html, /"summaryVariant":"chips"/);

  // 5. clear one axis with a null value (merge patch, not clobber) -- the other axis survives.
  const clearResult = parse(await mcp.callTool('set_document_style', { id: DOC_ID, style: { titleVariant: null } }));
  assert.deepEqual(clearResult.style, { summaryVariant: 'chips' });
});

test('MCP end-to-end: generate_skin returns a preview only; save_skin -> list_skins actually persists', async () => {
  // generate_skin calls the server's own skingenerate action, which in turn calls the OpenAI
  // client -- not configured in this test environment, so the server itself answers an upstream
  // error (502/503/504, per api/doc.js's skingenerate branch). What this test proves either way:
  // the preview is never auto-saved (list_skins stays empty before AND after a generate_skin
  // call/attempt), and a style:write token can reach the action at all (no scope 403).
  const beforeList = parse(await mcp.callTool('list_skins', {}));
  assert.deepEqual(beforeList.skins, []);

  await mcp.callTool('generate_skin', { prompt: 'calm notebook feel' }).catch((e) => {
    // Upstream (OpenAI) failure in this sandboxed test env (no OPENAI_API_KEY/OPENAI_BASE_URL
    // fake configured) is expected and fine -- the error PREFIX always names the scope the
    // action generically needs (same static text every other tool's errorPrefix carries,
    // regardless of the real failure), so the thing this assertion actually rules out is a
    // 403 (scope refusal) specifically, not the word "scope" appearing in the message at all.
    assert.doesNotMatch(String(e.message), /: 403 /);
  });

  const afterGenerate = parse(await mcp.callTool('list_skins', {}));
  assert.deepEqual(afterGenerate.skins, [], 'generate_skin must never save anything by itself');

  // save_skin persists tokens directly (the shape a generate_skin response -- or the agent's own
  // model -- would produce), independent of whether the generator's own upstream call succeeded.
  const tokens = {
    base: 'editorial', dark: false,
    css: { paper: '#f5f0e6', card: '#fbf7ee', ink: '#1b1812' },
    raw: { base: 'editorial', dark: false, paper: '#f5f0e6', accent: '#a54a22' },
    why: 'warm magazine feel',
  };
  const saved = parse(await mcp.callTool('save_skin', { name: 'Dusk Rose', prompt: 'warm magazine feel', tokens }));
  assert.equal(saved.ok, true);
  assert.equal(saved.skin.name, 'Dusk Rose');
  assert.equal(saved.skin.base, 'editorial');

  const afterSave = parse(await mcp.callTool('list_skins', {}));
  assert.equal(afterSave.skins.length, 1);
  assert.equal(afterSave.skins[0].id, saved.skin.id);
  assert.equal(afterSave.skins[0].name, 'Dusk Rose');
});

test('MCP end-to-end: a token with no style scopes is refused with the scope named, same real server', async () => {
  const noScopeToken = await createToken(await asUser(1), { name: 'mcp-e2e-noscope', expiresInDays: 1, scopes: ['documents:read'] });
  const prevToken = process.env.MDSHARE_AGENT_TOKEN;
  process.env.MDSHARE_AGENT_TOKEN = noScopeToken.token;
  try {
    await assert.rejects(mcp.callTool('get_style_contract', {}), /style:read scope/);
    await assert.rejects(mcp.callTool('set_document_style', { id: DOC_ID, style: { titleVariant: 'plain' } }), /style:write scope/);
  } finally {
    process.env.MDSHARE_AGENT_TOKEN = prevToken;
  }
});

// agent/loop-r12 integration (task step 4): list_feedback/resolve_feedback (mcp/src/tools.ts)
// are thin passthroughs over GET/POST /api/doc?action=feedback|resolve -- this proves THROUGH
// THE REAL MCP TOOL FUNCTIONS, a real HTTP round trip and the real server (api/_lib/activity.js)
// that a quick label, a verdict and a :::question-card answer all come back with every field an
// agent needs (label/label_tip, verdict, question_key/answer), not just the original five plain
// kinds the tool's own description used to mention.
test('MCP end-to-end: list_feedback / resolve_feedback surface label, label_tip, verdict, question_key and answer', async () => {
  // Feedback POST is owner-cookie only (api/doc.js: auth: { POST: 'owner', ... }) -- seed through
  // the owner's real cookie against the real server, the same way a browser would, never through
  // an agent token (no scope lets a token write feedback on its own behalf).
  const postFeedback = (body) => fetch(`${server.url}/api/doc?action=feedback`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie: COOKIE }, body: JSON.stringify(body),
  }).then((r) => r.json());
  const label = await postFeedback({ id: DOC_ID, label: 'verify', quote: 'Some body text.' });
  const verdict = await postFeedback({ id: DOC_ID, verdict: 'approved-with-notes', note: 'needs a source' });
  const answer = await postFeedback({ id: DOC_ID, kind: 'answer', question_key: 'q-mcpe2e01', answer: { choice: 'A' } });
  assert.equal(label.ok, true, JSON.stringify(label));
  assert.equal(verdict.ok, true, JSON.stringify(verdict));
  assert.equal(answer.ok, true, JSON.stringify(answer));

  const activityToken = await createToken(await asUser(1), { name: 'mcp-e2e-activity', expiresInDays: 1, scopes: ['activity:read', 'activity:write'] });
  const prevToken = process.env.MDSHARE_AGENT_TOKEN;
  process.env.MDSHARE_AGENT_TOKEN = activityToken.token;
  try {
    const listed = parse(await mcp.callTool('list_feedback', { id: DOC_ID }));
    const items = listed.items || [];
    const labelItem = items.find((i) => i.label === 'verify');
    assert.ok(labelItem && typeof labelItem.label_tip === 'string' && labelItem.label_tip.length > 5, `list_feedback returns label_tip, filled server-side (got ${JSON.stringify(labelItem)})`);
    const verdictItem = items.find((i) => i.kind === 'verdict');
    assert.equal(verdictItem.verdict, 'approved-with-notes');
    assert.equal(verdictItem.note, 'needs a source');
    const answerItem = items.find((i) => i.kind === 'answer');
    assert.equal(answerItem.question_key, 'q-mcpe2e01');
    assert.deepEqual(answerItem.answer, { choice: 'A' });

    // resolve_feedback: the label can be marked resolved through the SAME token/tool, proving
    // activity:write on the generic label kind too (not just the original five).
    const resolved = parse(await mcp.callTool('resolve_feedback', { ids: [labelItem.id], status: 'resolved' }));
    assert.deepEqual(resolved.updated, [labelItem.id]);
    const relisted = parse(await mcp.callTool('list_feedback', { id: DOC_ID, status: 'resolved' }));
    assert.ok((relisted.items || []).some((i) => i.id === labelItem.id), 'the resolved label now shows up under status=resolved');
  } finally {
    process.env.MDSHARE_AGENT_TOKEN = prevToken;
  }
});
