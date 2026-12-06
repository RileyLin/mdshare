// tests/doc-endings-mcp.test.mjs — dynamic document endings (2026-12-06), item 6: the MCP
// `share_markdown` tool and the `mdshare-cli create paste --ask` flag write/merge a frontmatter
// `ask:` line for the agent, instead of requiring it to hand-write the block itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.MDSHARE_AGENT_TOKEN = 'mds_test_token_value';
const mcp = await import('../mcp/src/tools.ts');
const cli = await import('../mcp/bin/mdshare-cli.mjs');

function mockFetch(reply) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    return { ok: reply.status < 300, status: reply.status, json: async () => reply.body, text: async () => JSON.stringify(reply.body) };
  };
  return calls;
}
function capture(fn) {
  const out = []; const err = [];
  const o = process.stdout.write; const e = process.stderr.write;
  process.stdout.write = (s) => { out.push(String(s)); return true; };
  process.stderr.write = (s) => { err.push(String(s)); return true; };
  return Promise.resolve().then(fn).finally(() => { process.stdout.write = o; process.stderr.write = e; }).then(() => ({ out: out.join(''), err: err.join('') }), (x) => { x.out = out.join(''); x.err = err.join(''); throw x; });
}

// ============================================================================
// mcp/src/tools.ts: applyAskFrontmatter() (pure helper).
// ============================================================================

test('applyAskFrontmatter: no existing frontmatter -- prepends a new block', () => {
  const out = mcp.applyAskFrontmatter('# Title\n\nBody.', 'learn');
  assert.equal(out, '---\nask: learn\n---\n# Title\n\nBody.');
});

test('applyAskFrontmatter: existing frontmatter without ask -- inserts the line, keeps the rest', () => {
  const out = mcp.applyAskFrontmatter('---\nskin: editorial\n---\n# Title', 'decide');
  assert.match(out, /^---\n/);
  assert.match(out, /skin: editorial/);
  assert.match(out, /ask: decide/);
  assert.match(out, /# Title$/);
});

test('applyAskFrontmatter: existing frontmatter WITH an ask -- replaces it, does not duplicate the key', () => {
  const out = mcp.applyAskFrontmatter('---\nask: review\nskin: warm\n---\nBody', 'fyi');
  assert.equal((out.match(/^ask:/gm) || []).length, 1, `exactly one ask: line (got: ${out})`);
  assert.match(out, /ask: fyi/);
  assert.doesNotMatch(out, /ask: review/);
  assert.match(out, /skin: warm/);
});

// Security: an injected ask value is refused outright (never silently truncated/escaped into
// something that would still parse as a DIFFERENT, attacker-chosen frontmatter shape).
test('security: applyAskFrontmatter refuses an injected ask value (newline/markup/over-length) instead of writing it', () => {
  for (const bad of ['<script>x</script>', 'a\nskin: evil', 'a'.repeat(33), '']) {
    assert.throws(() => mcp.applyAskFrontmatter('# T', bad), /ask must be/, `expected a throw for ${JSON.stringify(bad)}`);
  }
});

test('applyAskFrontmatter: a value with an embedded newline cannot forge a second frontmatter key', () => {
  assert.throws(() => mcp.applyAskFrontmatter('# T', 'review\nskin: evil'), /ask must be/);
});

// ============================================================================
// share_markdown tool: the `ask` argument actually reaches the server's `markdown` field.
// ============================================================================

test('share_markdown: an `ask` argument merges a frontmatter line into markdown before POSTing', async () => {
  const calls = mockFetch({ status: 200, body: { url: 'https://mdshare.example/v/abc', id: 'abc' } });
  await mcp.callTool('share_markdown', { markdown: '# Hi\n\nBody.', ask: 'learn' });
  const body = JSON.parse(calls[0].opts.body);
  assert.match(body.markdown, /^---\nask: learn\n---\n# Hi/);
});

test('share_markdown: no `ask` argument leaves markdown completely untouched (byte for byte)', async () => {
  const calls = mockFetch({ status: 200, body: { url: 'https://mdshare.example/v/abc', id: 'abc' } });
  const md = '---\nask: decide\n---\n# Hi';
  await mcp.callTool('share_markdown', { markdown: md });
  assert.equal(JSON.parse(calls[0].opts.body).markdown, md, 'omitting ask never touches an ask the agent already wrote itself');
});

test('security: share_markdown rejects a non-string ask before ever calling fetch', async () => {
  mockFetch({ status: 200, body: { url: 'x', id: 'y' } });
  await assert.rejects(mcp.callTool('share_markdown', { markdown: '# T', ask: { evil: true } }), /ask must be a string/);
});

test('security: share_markdown rejects an injected ask value before ever calling fetch', async () => {
  const calls = mockFetch({ status: 200, body: { url: 'x', id: 'y' } });
  await assert.rejects(mcp.callTool('share_markdown', { markdown: '# T', ask: '<script>alert(1)</script>' }), /ask must be/);
  assert.equal(calls.length, 0, 'no network call happens for a refused ask value');
});

test('share_markdown tool schema documents the ask argument', () => {
  const tool = mcp.TOOLS.find((t) => t.name === 'share_markdown');
  assert.ok(tool.inputSchema.properties.ask, 'share_markdown should document an `ask` property');
  assert.equal(tool.inputSchema.properties.ask.type, 'string');
});

// ============================================================================
// mdshare-cli create paste --ask: the same merge, from the CLI.
// ============================================================================

test('cmdCreate: --ask merges a frontmatter line into the file content before POSTing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-ask-'));
  const f = join(dir, 'a.md'); writeFileSync(f, '# A\n\nBody.\n');
  const calls = mockFetch({ status: 200, body: { id: 'abc', url: 'u', checks: { ok: true, warnings: [] } } });
  await capture(() => cli.cmdCreate(['paste', f], { ask: 'fyi' }));
  const body = JSON.parse(calls[0].opts.body);
  assert.match(body.markdown, /^---\nask: fyi\n---\n# A/);
});

test('cmdCreate: no --ask leaves the file content untouched', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-ask-'));
  const f = join(dir, 'a.md'); writeFileSync(f, '# A\n\nBody.\n');
  const calls = mockFetch({ status: 200, body: { id: 'abc', url: 'u', checks: { ok: true, warnings: [] } } });
  await capture(() => cli.cmdCreate(['paste', f], {}));
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.markdown, '# A\n\nBody.\n');
});

test('security: cmdCreate --ask with an injected value fails loudly (CliError), never silently written', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-ask-'));
  const f = join(dir, 'a.md'); writeFileSync(f, '# A\n');
  mockFetch({ status: 200, body: { id: 'abc', url: 'u' } });
  await assert.rejects(capture(() => cli.cmdCreate(['paste', f], { ask: '<script>x</script>' })), /--ask must be/);
});
