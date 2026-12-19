// P5 fix batch C (N4, N6, N5). The browser proof for N4 (the ✨ pill and the headline) is e2e/p5-fixes-c.mjs;
// these are the file-level guards: the N6 / N5 wording must stay true to what ships, and fail when it stops being true.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const PUBLISHED = '1.4.0'; // the npm release the docs describe (checked: its tarball has no generate_image)

test('N6: the docs say hosted /mcp has one more tool, generate_image, than the published npx mdshare', () => {
  const agents = read('public/agents.md');
  const section = agents.slice(agents.indexOf('The tools are the list below')).split('\n\n')[0];
  assert.match(section, /one more tool than\s+the published `npx mdshare` \(1\.4\.0\): `generate_image`/);
  assert.match(section, /19 tools over stdio, 20 hosted/);
  assert.doesNotMatch(agents, /The tools are the same as `npx mdshare`/);
  assert.doesNotMatch(agents, /Both forms are the same MCP tools/);
  assert.match(agents, /The hosted form has one more tool than the local one, `generate_image`/);
  const llms = read('public/llms.txt');
  assert.doesNotMatch(llms, /same tools as the stdio server/);
  assert.match(llms, /plus generate_image, which the published `npx mdshare` \(1\.4\.0\) does not have yet/);
  assert.match(read('mcp/README.md'), /plus `generate_image`, which the published 1\.4\.0 stdio server lacks/);
});

test('N6: the claim is bound to the release it describes; bumping mcp/package.json makes this fail so the caveat is removed', () => {
  assert.equal(JSON.parse(read('mcp/package.json')).version, PUBLISHED,
    'mcp/package.json is no longer the release the docs call "published 1.4.0": once the new release ships generate_image over stdio, delete the "one more tool" sentences in public/agents.md, public/llms.txt, mcp/README.md and this test');
});

test('N6: the tool table really has generate_image, and agents.md still documents it in the tool list', () => {
  const core = read('mcp/src/tools-core.js');
  assert.match(core, /name: "generate_image"/);
  assert.match(read('public/agents.md'), /\| `generate_image` \|/);
});

test('N5: Hermes keeps its YAML and says plainly there is no setup hermes command; the CLI really has none', () => {
  const agents = read('public/agents.md');
  const hermes = agents.slice(agents.indexOf('### Hermes Agent')).split('\n### ')[0];
  assert.match(hermes, /mcp_servers:/);
  assert.match(hermes, /command: "npx"/);
  assert.match(hermes, /There is no `setup hermes` command in `mdshare-cli` yet/);
  const m = read('mcp/bin/mdshare-cli.mjs').match(/const SETUP_AGENTS = \[([^\]]*)\]/);
  assert.ok(m, 'SETUP_AGENTS found');
  assert.doesNotMatch(m[1], /hermes/i, 'the CLI now has `setup hermes`: update the Hermes section and this test');
  assert.doesNotMatch(agents, /away from every agent here/);
});

test('N4: the pill steps aside via one class that restyle.js sets and mdshare.css hides', () => {
  const js = read('public/assets/restyle.js');
  assert.match(js, /classList\.toggle\('rs-dodge', off\)/);
  assert.match(js, /createTreeWalker\(heads\[i\], NodeFilter\.SHOW_TEXT\)/); // text boxes, not the h1's full-width box
  assert.match(js, /!pill\.matches\(':focus-visible'\)/);
  assert.match(read('public/assets/mdshare.css'), /\.restyle-pill\.rs-dodge \{[^}]*visibility: hidden; pointer-events: none; transition: none/);
});
