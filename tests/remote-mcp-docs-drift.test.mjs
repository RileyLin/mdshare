// Remote MCP docs (2026-12-10): the "Connect from Grok Bot / Muse / Claude.ai / ChatGPT" section must be in
// the four places people and models read (agents.md = the Connect page, guide.md, llms.txt, mcp/README.md),
// with the exact URL the server actually answers on, and must not promise UI steps nobody can see.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const URL_PASTED = 'https://mdshare-rileylins-projects.vercel.app/mcp';
const HEADING = 'Connect from Grok Bot / Muse / Claude.ai / ChatGPT';

test('the pasted URL is exactly what vercel.json routes to the MCP endpoint', () => {
  const v = JSON.parse(read('vercel.json'));
  const path = new URL(URL_PASTED).pathname;
  assert.deepEqual(v.rewrites.find((r) => r.source === path), { source: path, destination: '/api/auth?mcp=1' });
  const { SITE_ORIGIN } = { SITE_ORIGIN: 'https://mdshare-rileylins-projects.vercel.app' };
  assert.equal(new URL(URL_PASTED).origin, SITE_ORIGIN);
});

for (const [file, mustMention] of [
  ['public/agents.md', ['custom connector', 'paste', 'Authorization: Bearer', 'Settings → API tokens', 'Grok Bot', 'Muse', 'Claude.ai', 'ChatGPT']],
  ['public/guide.md', ['custom connector', 'paste', 'Authorization: Bearer', 'Settings → API tokens', 'Grok Bot', 'Muse', 'Claude.ai', 'ChatGPT']],
  ['public/llms.txt', ['custom connector', 'OAuth', 'Authorization: Bearer', '/.well-known/oauth-protected-resource', 'Grok Bot', 'Muse', 'Claude.ai', 'ChatGPT']],
]) {
  test(`${file} has the "${HEADING}" section with the exact URL`, () => {
    const t = read(file);
    assert.ok(t.includes(`## ${HEADING}`), `${file} needs a "## ${HEADING}" heading`);
    const section = t.slice(t.indexOf(`## ${HEADING}`)).split(/\n## /)[0];
    assert.ok(section.includes(URL_PASTED), `${file}: the section must contain ${URL_PASTED}`);
    for (const word of mustMention) assert.ok(section.includes(word), `${file}: the section should mention "${word}"`);
    assert.doesNotMatch(section, /mds_[A-Za-z0-9_-]{20,}/, 'no real token in docs');
    assert.doesNotMatch(section, /click the (settings|gear|plus|\+)|toggle|developer mode/i, 'do not invent UI steps for products we cannot see; say "add a custom connector, paste this URL"');
  });
}

test('mcp/README.md and the Connect page description mention the hosted route', () => {
  assert.ok(read('mcp/README.md').includes(URL_PASTED));
  assert.match(read('public/agents.html'), /Grok Bot, Muse, Claude\.ai or ChatGPT/);
});

test('the docs promise only what the server does: stateless, 3 MB upload cap, bearer or OAuth', async () => {
  const t = read('public/agents.md');
  const section = t.slice(t.indexOf(`## ${HEADING}`)).split(/\n## /)[0];
  assert.match(section, /3 MB/);
  const src = read('api/_lib/mcp-remote.js');
  assert.match(src, /MAX_UPLOAD_BYTES = 3 \* 1024 \* 1024/);
  assert.match(section, /2024-11-05 through 2026-07-28/);
  assert.match(src, /LEGACY_VERSIONS = \['2024-11-05'/);
  assert.match(src, /MODERN_VERSIONS = \['2026-07-28'\]/);
});
