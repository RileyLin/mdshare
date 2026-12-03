// tests/agents-page.test.mjs
//
// Docs-drift guard (agent-install kit, 2026-12-01): every MCP tool name documented on the public
// /agents page, and in the drop-in skill, must be a tool the MCP server (mcp/src/index.ts)
// actually implements — and mcp/dist/index.js (the npm-shipped build) must match the source
// exactly, so a forgotten `npm run build` inside mcp/ can't ship stale tools. Also checks the
// /agents route itself is wired in vercel.json (the same static-markdown pattern as /guide, so no
// new api/*.js function is added).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const mcp = await import('../mcp/src/tools.ts');
const serverToolNames = new Set(mcp.TOOLS.map((t) => t.name));

function toolNamesFromMcpTable(markdown) {
  const start = markdown.indexOf('## The MCP tools');
  assert.notEqual(start, -1, 'agents.md should have a "## The MCP tools" section');
  const end = markdown.indexOf('\n## ', start + 1);
  const section = markdown.slice(start, end === -1 ? undefined : end);
  const names = [...section.matchAll(/^\|\s*`([a-z_]+)`\s*\|/gm)].map((m) => m[1]);
  assert.ok(names.length >= 5, 'expected a table of MCP tool names in that section');
  return names;
}

test('public/agents.md documents only real MCP tool names, and documents every one of them', () => {
  const page = readFileSync(join(root, 'public/agents.md'), 'utf8');
  const documented = toolNamesFromMcpTable(page);
  for (const name of documented) {
    assert.ok(serverToolNames.has(name), `/agents documents "${name}", which is not a real MCP tool (server has: ${[...serverToolNames].join(', ')})`);
  }
  for (const name of serverToolNames) {
    assert.ok(documented.includes(name), `/agents is missing the real MCP tool "${name}"`);
  }
});

// mcp/ is a separately published npm package: CI's root `npm ci` never installs mcp/node_modules
// or runs its build (there is no mcp/-aware CI job), so dist/ is only present when a human (or
// this task) has run `npm run build` inside mcp/ locally. Skip rather than fail when it's
// missing -- this check only guards against publishing a stale build when dist/ does exist.
const distPath = join(root, 'mcp/dist/index.js');
test('mcp/dist/index.js (the shipped build), when present, exposes exactly the same tool names as mcp/src/tools.ts', { skip: !existsSync(distPath) ? 'mcp/dist/ not built locally (run `npm run build` inside mcp/ to check this before publishing)' : false }, async () => {
  const dist = await import(distPath);
  const distNames = new Set(dist.TOOLS.map((t) => t.name));
  assert.deepEqual([...distNames].sort(), [...serverToolNames].sort(), 'run `npm run build` inside mcp/ — dist/ is stale');
});

test('vercel.json routes /agents to a static page, the same pattern as /guide (no new api/*.js function)', () => {
  const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
  const agents = (vercel.rewrites || []).find((r) => r.source === '/agents');
  assert.ok(agents, '/agents is not declared in vercel.json rewrites');
  assert.equal(agents.destination, '/agents.html');
  assert.doesNotMatch(agents.destination, /^\/api\//, '/agents must not point at a serverless function (12-function Hobby cap is full)');
});

test('skills/mdshare/SKILL.md has the required frontmatter and mentions the real tool names it tells the agent to call', () => {
  const skill = readFileSync(join(root, 'skills/mdshare/SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: mdshare\ndescription: /, 'SKILL.md needs name + description frontmatter');
  for (const name of ['share_markdown', 'list_feedback', 'resolve_feedback']) {
    assert.ok(skill.includes(name), `SKILL.md should mention ${name}`);
    assert.ok(serverToolNames.has(name), `sanity: ${name} must itself be a real tool`);
  }
});

// L8 (adversarial review, 2026-12-02): mcp/README.md didn't exist at all, even though
// mcp/package.json's "files" already listed it (so a clean `npm publish` would ship with a
// non-existent file named in its manifest). Same docs-drift guard as public/agents.md above, so
// the published README can't silently list a stale tool either.
test('mcp/README.md exists, documents only real MCP tool names, and documents every one of them', () => {
  const readme = readFileSync(join(root, 'mcp/README.md'), 'utf8');
  const documented = toolNamesFromMcpTable(readme);
  for (const name of documented) {
    assert.ok(serverToolNames.has(name), `mcp/README.md documents "${name}", which is not a real MCP tool`);
  }
  for (const name of serverToolNames) {
    assert.ok(documented.includes(name), `mcp/README.md is missing the real MCP tool "${name}"`);
  }
});
