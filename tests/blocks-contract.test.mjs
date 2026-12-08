// tests/blocks-contract.test.mjs — blocks P1 (2026-12-08): the BLOCKS catalog (api/_lib/
// contract.js) get_style_contract surfaces to an agent, and that it can never drift from the
// real parser allow-list (public/assets/render.js's DIRECTIVES, mirrored in api/_lib/lint.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, cpSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// contract.js imports skins.js, which requires one of these two env vars at import time (same
// requirement tests/contract.test.mjs already has).
process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';

const { BLOCKS, buildContract, buildStaticContract, selfCheckContract } = await import('../api/_lib/contract.js');

const RENDER_SRC = readFileSync(join(ROOT, 'public', 'assets', 'render.js'), 'utf8');

function renderDirectives() {
  const m = /var DIRECTIVES = \[([^\]]*)\]/.exec(RENDER_SRC);
  assert.ok(m, 'render.js still declares DIRECTIVES');
  return m[1].match(/'[^']+'/g).map((s) => s.slice(1, -1));
}

test('every BLOCKS id is a real DIRECTIVES entry in render.js (can never advertise a block the renderer does not implement)', () => {
  const directives = renderDirectives();
  for (const id of Object.keys(BLOCKS)) assert.ok(directives.includes(id), `BLOCKS.${id} has no matching render.js DIRECTIVES entry`);
});

test('every BLOCKS entry has a non-empty summary and a copy-pasteable example that opens with ":::<id>" and closes with ":::"', () => {
  for (const [id, def] of Object.entries(BLOCKS)) {
    assert.equal(typeof def.summary, 'string'); assert.ok(def.summary.trim().length > 0, `BLOCKS.${id}.summary`);
    assert.equal(typeof def.example, 'string');
    assert.ok(def.example.startsWith(`:::${id}`), `BLOCKS.${id}.example must open with ":::${id}" (got ${JSON.stringify(def.example.slice(0, 30))})`);
    assert.ok(def.example.trim().endsWith(':::'), `BLOCKS.${id}.example must close with ":::"`);
  }
});

test('buildContract() / buildStaticContract() both include the blocks catalog, as an independent (cloned, mutation-safe) copy', () => {
  const c = buildContract({});
  assert.deepEqual(Object.keys(c.blocks).sort(), Object.keys(BLOCKS).sort());
  c.blocks.scrolly.summary = 'MUTATED';
  assert.notEqual(BLOCKS.scrolly.summary, 'MUTATED', 'buildContract() must return a clone, never the live BLOCKS object');
  const s = buildStaticContract();
  assert.deepEqual(Object.keys(s.blocks).sort(), Object.keys(BLOCKS).sort());
});

test('BLOCKS is frozen (deepFreeze), same posture as SKIN_AXES/VARIANT_AXES/NEVER_TOUCH', () => {
  assert.throws(() => { BLOCKS.scrolly.summary = 'nope'; }, /Cannot assign|read.only/i);
});

test('selfCheckContract(): the shipped contract (with motion\'s whenToUse entries) is internally consistent', () => {
  assert.deepEqual(selfCheckContract(), []);
});

// ---------- mutation proofs ----------

test('mutation proof: a BLOCKS entry naming a directive render.js does not implement would be caught by the drift check above', () => {
  // Proves the ASSERTION ITSELF (not just the fixture) can fail: a deliberately broken copy of
  // BLOCKS (one more id than DIRECTIVES really has) must fail the same check the test above
  // runs, reproducing what an unreviewed future addition would look like.
  const directives = renderDirectives();
  const broken = { ...BLOCKS, sidebar: { summary: 'not real', example: ':::sidebar\nx\n:::' } };
  assert.ok(!Object.keys(broken).every((id) => directives.includes(id)), 'a BLOCKS id with no matching DIRECTIVES entry must fail the drift check');
});

// Same cpSync-the-whole-_lib-dir + mutate-in-place technique tests/contract.test.mjs's own
// mutation proofs use (contract.js's relative import of ./skins.js, and skins.js's further
// imports, all resolve correctly this way without hand-stubbing any of them).
function mutatedContractImport(mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-blocks-contract-'));
  cpSync(join(ROOT, 'api', '_lib'), join(dir, 'api', '_lib'), { recursive: true });
  const contractPath = join(dir, 'api', '_lib', 'contract.js');
  writeFileSync(contractPath, mutate(readFileSync(contractPath, 'utf8')));
  const url = `${pathToFileURL(contractPath).href}?t=${Date.now()}-${Math.random()}`;
  return import(url).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test('mutation proof: removing motion\'s whenToUse.calm line makes selfCheckContract() report it', async () => {
  const mutated = await mutatedContractImport((src) => src.replace(
    "      calm: 'a simple fade/count, no sticky-pin travel or staggered entrance on scrolly/stat/before-after \u2014 dense technical docs, or an accessibility-conscious audience',\n",
    '',
  ));
  const problems = mutated.selfCheckContract();
  assert.ok(problems.length > 0, 'mutated contract must report at least one problem');
  assert.ok(problems.some((p) => p.includes('motion') && p.includes('calm')), `expected a problem naming motion's "calm" value, got: ${JSON.stringify(problems)}`);
});
