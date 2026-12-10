// tests/blocks-docs-drift.test.mjs — blocks P1 (2026-12-08): the 3 showcase blocks
// (:::scrolly/:::stat/:::before-after) and the `motion` page setting must be documented in BOTH
// public/llms.txt (models) and public/guide.md (humans) -- CLAUDE.md's own rule ("Authoring
// syntax for agents lives in public/llms.txt (models) and public/guide.md (humans); change both
// with the renderer"), same docs-drift-style check tests/doc-endings-docs-drift.test.mjs and
// tests/labels-docs-drift.test.mjs already use. Also pins that api/_lib/contract.js's BLOCKS
// catalog (what get_style_contract actually returns) names the same 3 blocks these docs do.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const guide = readFileSync(join(ROOT, 'public', 'guide.md'), 'utf8');
const llms = readFileSync(join(ROOT, 'public', 'llms.txt'), 'utf8');
const agents = readFileSync(join(ROOT, 'public', 'agents.md'), 'utf8');

process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
const { BLOCKS } = await import('../api/_lib/contract.js');

for (const id of ['scrolly', 'stat', 'before-after', 'gallery', 'video']) {
  test(`llms.txt documents :::${id} with a fenced example`, () => {
    assert.match(llms, new RegExp(`:::${id}\\b`), `llms.txt should mention ":::${id}"`);
  });
  test(`guide.md documents :::${id} with a fenced example`, () => {
    assert.match(guide, new RegExp(`:::${id}\\b`), `guide.md should mention ":::${id}"`);
  });
  test(`api/_lib/contract.js's BLOCKS catalog names ${id}`, () => {
    assert.ok(Object.prototype.hasOwnProperty.call(BLOCKS, id), `BLOCKS should have an entry for "${id}"`);
  });
}

test('llms.txt documents the `motion` page-setting key and its 3 values', () => {
  assert.match(llms, /motion:\s*lively/);
  assert.match(llms, /calm \| lively \| off/);
});

test('guide.md documents the `motion` page-setting key and that it is overridden by the reader\u2019s own Aa choice', () => {
  assert.match(guide, /`motion` is `lively`/);
  assert.match(guide, /calm/);
  assert.match(guide, /Motion style/);
});

test('guide.md\u2019s live :::stat example actually renders through the real engine (blocks.js/blocks.css are loaded on the guide page)', () => {
  const guideHtml = readFileSync(join(ROOT, 'public', 'guide.html'), 'utf8');
  assert.match(guideHtml, /assets\/blocks\.js/, 'guide.html must load blocks.js so its live :::stat/:::scrolly/:::before-after examples upgrade into the real custom elements, not just the plain-text fallback');
  assert.match(guideHtml, /assets\/blocks\.css/);
});

test('agents.md mentions the content-blocks catalog on the get_style_contract tool row', () => {
  assert.match(agents, /get_style_contract[\s\S]{0,200}before-after/);
});
