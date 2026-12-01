// tests/cli-setup.test.mjs
//
// `mdshare-cli setup <agent>` — prints a copy-paste MCP config snippet per agent, built from the
// MCP server's real TOOLS list (mcp/dist/index.js), with no network call and never a real token.
import test from 'node:test';
import assert from 'node:assert/strict';

const cli = await import('../mcp/bin/mdshare-cli.mjs');

function capture(fn) {
  const out = []; const err = [];
  const o = process.stdout.write; const e = process.stderr.write;
  process.stdout.write = (s) => { out.push(String(s)); return true; };
  process.stderr.write = (s) => { err.push(String(s)); return true; };
  return Promise.resolve().then(fn).finally(() => { process.stdout.write = o; process.stderr.write = e; }).then(() => ({ out: out.join(''), err: err.join('') }), (x) => { x.out = out.join(''); x.err = err.join(''); throw x; });
}

test('setup requires a known agent name', async () => {
  await assert.rejects(capture(() => cli.cmdSetup([], {})), /usage: mdshare-cli setup/);
  await assert.rejects(capture(() => cli.cmdSetup(['notareal-agent'], {})), /usage: mdshare-cli setup/);
});

test('setup never prints a real token, always the placeholder', async () => {
  for (const agent of cli.SETUP_AGENTS) {
    const r = await capture(() => cli.cmdSetup([agent], {}));
    assert.match(r.out, /<your-token>/, `${agent} snippet should carry the placeholder`);
    assert.doesNotMatch(r.out, /mds_[A-Za-z0-9_-]{10,}/, `${agent} snippet must never contain a real-looking token`);
  }
});

test('setup claude-code prints the exact claude mcp add command', async () => {
  const r = await capture(() => cli.cmdSetup(['claude-code'], {}));
  assert.match(r.out, /claude mcp add mdshare --env MDSHARE_AGENT_TOKEN=<your-token> -- npx -y mdshare/);
});

test('setup codex prints a config.toml mcp_servers.mdshare block', async () => {
  const r = await capture(() => cli.cmdSetup(['codex'], {}));
  assert.match(r.out, /\[mcp_servers\.mdshare\]/);
  assert.match(r.out, /command = "npx"/);
  assert.match(r.out, /args = \["-y", "mdshare"\]/);
});

test('setup cursor prints valid JSON for .cursor/mcp.json with an mdshare entry', async () => {
  const r = await capture(() => cli.cmdSetup(['cursor'], {}));
  const jsonStart = r.out.indexOf('{');
  const jsonText = r.out.slice(jsonStart, r.out.lastIndexOf('}') + 1);
  const parsed = JSON.parse(jsonText);
  assert.equal(parsed.mcpServers.mdshare.command, 'npx');
  assert.deepEqual(parsed.mcpServers.mdshare.args, ['-y', 'mdshare']);
  assert.equal(parsed.mcpServers.mdshare.env.MDSHARE_AGENT_TOKEN, '<your-token>');
});

test('setup openclaw prints an `openclaw mcp add` command with --env', async () => {
  const r = await capture(() => cli.cmdSetup(['openclaw'], {}));
  assert.match(r.out, /openclaw mcp add mdshare --command npx --arg -y --arg mdshare --env MDSHARE_AGENT_TOKEN=<your-token>/);
});

test('setup curl prints a working curl publish + feedback example using the base url', async () => {
  const r = await capture(() => cli.cmdSetup(['curl'], { 'base-url': 'https://example.test' }));
  assert.match(r.out, /curl -sS -X POST https:\/\/example\.test\/api\/share/);
  assert.match(r.out, /Authorization: Bearer \$MDSHARE_AGENT_TOKEN/);
  assert.match(r.out, /action=feedback&status=open/);
});

test('every snippet only names tools the MCP server actually implements', async () => {
  const toolNames = await cli.mcpToolNames();
  assert.ok(toolNames.length > 0);
  for (const agent of ['claude-code', 'codex', 'cursor', 'openclaw']) {
    const r = await capture(() => cli.cmdSetup([agent], {}));
    const m = r.out.match(/Tools this gives the agent: (.+)/);
    assert.ok(m, `${agent} snippet should list the tools`);
    const listed = m[1].split(',').map((s) => s.trim());
    for (const name of listed) assert.ok(toolNames.includes(name), `${agent} lists unknown tool "${name}"`);
  }
});
