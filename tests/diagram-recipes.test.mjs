// tests/diagram-recipes.test.mjs — diagram recipes (diagram-motion-2026-12-10): every skin base
// has a Mermaid recipe made of TOKEN NAMES and numbers (never colours or font names), hand-drawn
// is limited to ink-like skins, the `%% look:` / `%% flow:` hint parser is safe, and the generated
// client contract carries the same recipes. Each check is mutation-proven: break one thing in a
// temp copy of contract.js and confirm selfCheckContract() reports it.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync, mkdtempSync, cpSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
const { DIAGRAM_RECIPES, DIAGRAM_GUIDANCE, DIAGRAM_LOOKS, selfCheckContract, buildContract, buildStaticContract } = await import('../api/_lib/contract.js');
const { BASES } = await import('../api/_lib/skins.js');

// The ONLY bases that may draw by hand: ink-like skins. Adding a base here is a design decision
// (Riley: "hand-drawn look ONLY for ink-like skins"), so it lives in this test, not just the table.
const INK_LIKE = ['raft'];

test('every skin base has a recipe, and selfCheckContract() is clean', () => {
  for (const id of BASES) assert.ok(DIAGRAM_RECIPES[id], `DIAGRAM_RECIPES.${id} missing`);
  assert.deepEqual(Object.keys(DIAGRAM_RECIPES).sort(), [...BASES].sort());
  assert.deepEqual(selfCheckContract(), []);
});

test('recipes hold tokens and numbers, never colours or font names', () => {
  for (const [id, r] of Object.entries(DIAGRAM_RECIPES)) {
    assert.doesNotMatch(JSON.stringify(r), /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, `${id} must hold no colour literal`);
    for (const k of ['text', 'title', 'small']) assert.match(r[k], /^(sans|serif|head|mono)$/, `${id}.${k} must be a font token`);
  }
});

test('hand-drawn is used only by ink-like skins; the default base (warm) stays classic', () => {
  const hand = Object.entries(DIAGRAM_RECIPES).filter(([, r]) => r.look === 'handDrawn').map(([id]) => id).sort();
  assert.deepEqual(hand, INK_LIKE);
  assert.equal(DIAGRAM_RECIPES.warm.look, 'classic');
  for (const r of Object.values(DIAGRAM_RECIPES)) assert.ok(DIAGRAM_LOOKS.includes(r.look));
});

test('press draws on the paper with hairlines and mono bracket labels; research is near-monochrome', () => {
  const p = DIAGRAM_RECIPES.press;
  assert.equal(p.background, 'transparent');
  assert.ok(p.stroke <= 1);
  assert.equal(p.labels, 'bracket');
  assert.equal(p.small, 'mono');
  assert.equal(p.title, 'serif');
  assert.equal(DIAGRAM_RECIPES.research.palette, 'mono');
  assert.equal(DIAGRAM_RECIPES.terminal.text, 'mono');
});

test('buildContract() and the generated client asset carry the recipes and guidance', () => {
  assert.deepEqual(buildStaticContract().diagramRecipes, DIAGRAM_RECIPES);
  // get_style_contract (MCP) cuts a result at 20000 characters: the live contract names each base's recipe by its differences from the default.
  assert.deepEqual(Object.keys(buildContract().diagramRecipes), Object.keys(DIAGRAM_RECIPES));
  assert.match(buildContract().diagramRecipes.raft, /look handDrawn/);
  assert.ok(JSON.stringify(buildContract(), null, 2).length < 19000, 'the contract must stay well under the MCP 20000-character cap');
  assert.deepEqual(buildStaticContract().diagramGuidance, DIAGRAM_GUIDANCE);
  const win = {};
  vm.runInContext(readFileSync(join(ROOT, 'public', 'assets', 'contract.generated.js'), 'utf8'), vm.createContext({ window: win }));
  assert.deepEqual(JSON.parse(JSON.stringify(win.MDShareContract.diagramRecipes)), JSON.parse(JSON.stringify(DIAGRAM_RECIPES)));
});

// ---------- mutation proofs ----------
function mutatedContractImport(mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-diagram-'));
  cpSync(join(ROOT, 'api', '_lib'), join(dir, 'api', '_lib'), { recursive: true });
  const p = join(dir, 'api', '_lib', 'contract.js');
  writeFileSync(p, mutate(readFileSync(p, 'utf8')));
  return import(`${pathToFileURL(p).href}?t=${Date.now()}-${Math.random()}`).finally(() => rmSync(dir, { recursive: true, force: true }));
}
test('mutation proof: a base without a recipe fails selfCheckContract()', async () => {
  const m = await mutatedContractImport((s) => s.replace(/\n {2}raft: \{ look: 'handDrawn'[^\n]*\n/, '\n'));
  assert.ok(m.selfCheckContract().some((p) => p.includes('raft') && /DIAGRAM_RECIPES/.test(p)), JSON.stringify(m.selfCheckContract()));
});
test('mutation proof: a colour literal or a font name in a recipe fails selfCheckContract()', async () => {
  const a = await mutatedContractImport((s) => s.replace("studio: { look: 'classic'", "studio: { accentColor: '#ff0000', look: 'classic'"));
  assert.ok(a.selfCheckContract().some((p) => /colour literal/.test(p)), JSON.stringify(a.selfCheckContract()));
  const b = await mutatedContractImport((s) => s.replace("press: { look: 'classic', background: 'transparent', stroke: 0.75, radiusScale: 1, text: 'serif'", "press: { look: 'classic', background: 'transparent', stroke: 0.75, radiusScale: 1, text: 'Fraunces'"));
  assert.ok(b.selfCheckContract().some((p) => p.includes('press') && /font token/.test(p)), JSON.stringify(b.selfCheckContract()));
});

// ---------- the `%% look:` / `%% flow:` hint parser (render.js diagramHints) ----------
function loadRender() {
  const src = readFileSync(join(ROOT, 'public', 'assets', 'render.js'), 'utf8');
  const sandbox = { window: { addEventListener() {} }, document: { addEventListener() {} } };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.window.MDShareRender;
}
const hints = (src) => JSON.parse(JSON.stringify(loadRender().diagramHints(src)));
test('diagramHints: look and flow are read from leading comment lines only', () => {
  assert.deepEqual(hints('%% look: hand\nflowchart LR\n A-->B'), { look: 'handDrawn' });
  assert.deepEqual(hints('%% look: classic\n%% flow: on\nflowchart LR'), { look: 'classic', flow: true });
  assert.deepEqual(hints('\n  %%  LOOK :  Neo \nflowchart LR'), { look: 'neo' });
  assert.deepEqual(hints('%% flow: off\nflowchart LR'), { flow: false });
  assert.deepEqual(hints('%% a plain comment\n%% look: hand-drawn\nflowchart LR'), { look: 'handDrawn' });
});
test('diagramHints: unknown values, hints after the diagram starts, init directives and injection are ignored', () => {
  assert.deepEqual(hints('%% look: sketchy\nflowchart LR'), {});
  assert.deepEqual(hints('flowchart LR\n%% look: hand\n A-->B'), {});
  assert.deepEqual(hints('%%{init: {"theme":"dark"}}%%\n%% look: hand\nflowchart LR'), {});
  assert.deepEqual(hints('%% look: hand"><img src=x onerror=alert(1)>\nflowchart LR'), {});
  assert.deepEqual(hints('%% look: constructor\nflowchart LR'), {});
  assert.deepEqual(hints('%% look: __proto__\nflowchart LR'), {});
  assert.deepEqual(hints(''), {});
  assert.deepEqual(hints(undefined), {});
});

// The press shell (html[data-shell=press]) gets the press recipe; one constant switches that off.
test('render.js gives the press shell the press recipe behind one switch (DG_PRESS_SHELL)', () => {
  const src = readFileSync(new URL('../public/assets/render.js', import.meta.url), 'utf8');
  assert.match(src, /var DG_PRESS_SHELL = true;/);
  assert.match(src, /DG_PRESS_SHELL && skin === 'warm' && !custom && d\.getAttribute\('data-shell'\) === 'press'\) skin = 'press'/);
});
