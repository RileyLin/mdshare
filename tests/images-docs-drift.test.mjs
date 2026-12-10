// tests/images-docs-drift.test.mjs — explanatory images (images-2026-12-09): the same guard
// blocks-docs-drift.test.mjs already uses for :::scrolly/:::stat/:::before-after/:::gallery/
// :::video, applied to the image-generation guidance. public/agents.md (agents), public/guide.md
// (humans) and public/llms.txt (models) all describe the SAME diagram-vs-metaphor split and the
// same "never draw text inside a generated image" rule by hand (CLAUDE.md's own rule: "change
// both with the renderer" -- here, change all three together); api/_lib/contract.js's
// IMAGE_GUIDANCE is the one live source get_style_contract actually returns, so it is checked
// for the same core facts. This does not re-derive correctness, only catches one of these going
// stale while the others move on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lintMarkdown } from '../api/_lib/lint.js';

// contract.js imports skins.js, which requires one of these two env vars at import time (same
// requirement tests/blocks-contract.test.mjs and tests/contract.test.mjs already have).
process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
const { IMAGE_GUIDANCE } = await import('../api/_lib/contract.js');

const ROOT = new URL('..', import.meta.url).pathname;
const agents = readFileSync(join(ROOT, 'public', 'agents.md'), 'utf8');
const guide = readFileSync(join(ROOT, 'public', 'guide.md'), 'utf8');
const llms = readFileSync(join(ROOT, 'public', 'llms.txt'), 'utf8');

for (const [name, text] of [['agents.md', agents], ['guide.md', guide], ['llms.txt', llms]]) {
  test(`${name} documents the diagram-vs-metaphor split`, () => {
    assert.match(text, /diagram/i);
    assert.match(text, /metaphor/i);
  });
  test(`${name} says a generated image must never contain text/words`, () => {
    assert.match(text, /(garbled|never|refus)/i);
  });
  test(`${name} mentions the image generation command`, () => {
    assert.match(text, /mdshare-cli image|`image`/);
  });
  test(`${name} documents the real-vs-idea split and the screenshot/logo commands, and says no stock photos`, () => {
    assert.match(text, /screenshot/i);
    assert.match(text, /logo/i);
    assert.match(text, /stock/i);
  });
}

test('agents.md mentions imageGuidance on the get_style_contract tool row', () => {
  assert.match(agents, /get_style_contract[\s\S]{0,260}imageGuidance/);
});

test('api/_lib/contract.js IMAGE_GUIDANCE has the same core facts the docs describe', () => {
  assert.equal(IMAGE_GUIDANCE.everyDocNeedsAtLeastOne, true);
  assert.ok(IMAGE_GUIDANCE.diagramVsMetaphor.diagram);
  assert.ok(IMAGE_GUIDANCE.diagramVsMetaphor.metaphor);
  assert.match(IMAGE_GUIDANCE.noTextInGeneratedImages, /text/i);
  assert.match(IMAGE_GUIDANCE.tools.cliImage, /mdshare-cli image/);
  assert.match(IMAGE_GUIDANCE.tools.cliDiagram, /mdshare-cli diagram/);
  assert.match(IMAGE_GUIDANCE.realVsIdea, /real/i);
  assert.match(IMAGE_GUIDANCE.realVsIdea, /idea/i);
  assert.match(IMAGE_GUIDANCE.noStockPhotos, /stock/i);
  assert.match(IMAGE_GUIDANCE.tools.cliScreenshot, /mdshare-cli screenshot/);
  assert.match(IMAGE_GUIDANCE.tools.cliLogo, /mdshare-cli logo/);
});

test('lint.js warns (info, non-blocking) when a document has zero images, and stays quiet with one', () => {
  const none = lintMarkdown('# T\n\nSome text with no image anywhere.\n');
  const noImage = none.warnings.find((w) => w.rule === 'no-image');
  assert.ok(noImage, 'expected a no-image warning');
  assert.equal(noImage.severity, 'info', 'no-image must never block publishing (warn would still not block per lint.js\'s own contract, but info matches this rule\'s soft-nudge intent)');

  const withImage = lintMarkdown('# T\n\n![a cat](media:abc1234567)\n\nSome text.\n');
  assert.ok(!withImage.warnings.some((w) => w.rule === 'no-image'));

  const withDiagram = lintMarkdown('# T\n\n![a bar chart](data:image/svg+xml;base64,AAAA)\n\nSome text.\n');
  assert.ok(!withDiagram.warnings.some((w) => w.rule === 'no-image'), 'an inline data: URI diagram counts as an image too');
});
