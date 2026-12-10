// tests/diagram-docs-drift.test.mjs — diagram recipes (diagram-motion-2026-12-10): the four
// places that describe how a Mermaid diagram follows the reader's skin must agree: public/agents.md
// (agents), public/guide.md (humans), public/llms.txt (models) and api/_lib/contract.js
// DIAGRAM_GUIDANCE (what get_style_contract returns). Same guard as the images/blocks drift tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
const { DIAGRAM_GUIDANCE, DIAGRAM_RECIPES } = await import('../api/_lib/contract.js');
const ROOT = new URL('..', import.meta.url).pathname;
const docs = {
  'agents.md': readFileSync(join(ROOT, 'public', 'agents.md'), 'utf8'),
  'guide.md': readFileSync(join(ROOT, 'public', 'guide.md'), 'utf8'),
  'llms.txt': readFileSync(join(ROOT, 'public', 'llms.txt'), 'utf8'),
};

for (const [name, text] of Object.entries(docs)) {
  test(`${name} documents that a diagram follows the reader's skin and the default is unchanged`, () => {
    assert.match(text, /(follow|takes?) (the |their )?(reader's |look of the )?skin/i);
    assert.match(text, /default look is unchanged|never put colours, fonts or/i);
  });
  test(`${name} documents the \`%% look:\` hint with its three values and says unknown values are ignored`, () => {
    assert.match(text, /%% look: hand/);
    assert.match(text, /classic/);
    assert.match(text, /neo/);
    assert.match(text, /unknown value is ignored|unknown values are ignored/i);
  });
  test(`${name} documents \`%% flow: on\` and the motion rules (calm | lively | off, reduced motion)`, () => {
    assert.match(text, /%% flow: on/);
    assert.match(text, /reduced.motion/i);
    assert.match(text, /hover or tap/i);
  });
  test(`${name} tells authors never to hard-code colours, fonts or init themes in a diagram`, () => {
    assert.match(text, /%%\{init\}%%/);
  });
}

test('agents.md names diagramGuidance and diagramRecipes on the get_style_contract row', () => {
  assert.match(docs['agents.md'], /get_style_contract[\s\S]{0,900}diagramGuidance[\s\S]{0,40}diagramRecipes/);
});
test('llms.txt names diagramGuidance and diagramRecipes', () => {
  assert.match(docs['llms.txt'], /diagramGuidance[\s\S]{0,20}diagramRecipes/);
});
test('DIAGRAM_GUIDANCE (get_style_contract) carries the same hints, motion rule and warning as the docs', () => {
  assert.match(DIAGRAM_GUIDANCE.hints.look, /%% look: hand/);
  assert.match(DIAGRAM_GUIDANCE.hints.look, /classic/);
  assert.match(DIAGRAM_GUIDANCE.hints.look, /neo/);
  assert.match(DIAGRAM_GUIDANCE.hints.flow, /%% flow: on/);
  assert.match(DIAGRAM_GUIDANCE.motion, /calm \| lively \| off/);
  assert.match(DIAGRAM_GUIDANCE.motion, /prefers-reduced-motion/);
  assert.match(DIAGRAM_GUIDANCE.neverWrite, /%%\{init\}%%/);
  assert.match(DIAGRAM_GUIDANCE.summary, /Under the default look nothing changes/);
  assert.ok(DIAGRAM_RECIPES.press && DIAGRAM_RECIPES.research && DIAGRAM_RECIPES.terminal);
});
