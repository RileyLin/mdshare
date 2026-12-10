// tests/video-docs-drift.test.mjs — `mdshare-cli video` + the `:::video poster=` option
// (diagram-motion-2026-12-10) must be described the same way in all four places COORDINATION.md
// names: public/agents.md, public/guide.md, public/llms.txt and get_style_contract (contract.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
const { IMAGE_GUIDANCE, BLOCKS } = await import('../api/_lib/contract.js');
const ROOT = new URL('..', import.meta.url).pathname;
const docs = { 'agents.md': readFileSync(join(ROOT, 'public', 'agents.md'), 'utf8'), 'guide.md': readFileSync(join(ROOT, 'public', 'guide.md'), 'utf8'), 'llms.txt': readFileSync(join(ROOT, 'public', 'llms.txt'), 'utf8') };
const cli = readFileSync(join(ROOT, 'mcp', 'bin', 'mdshare-cli.mjs'), 'utf8');
const videoCli = readFileSync(join(ROOT, 'mcp', 'bin', 'mdshare-video.mjs'), 'utf8');

for (const [name, text] of Object.entries(docs)) {
  test(`${name} documents mdshare-cli video: when to use it (change over time), the 1-2 per doc cap, and the templates`, () => {
    assert.match(text, /mdshare-cli video/);
    assert.match(text, /change over time/i);
    assert.match(text, /(at most|max)\s+(1-2|one or two)|one or two/i);
    for (const t of ['flow', 'compare', 'timeline', 'architecture', 'metaphor']) assert.match(text, new RegExp(t));
    assert.match(text, /caption/i);
  });
  test(`${name} documents the :::video poster=<media id> option`, () => {
    assert.match(text, /poster=/);
  });
}

test('agents.md mentions the video guidance on the get_style_contract tool row', () => {
  assert.match(docs['agents.md'], /get_style_contract[\s\S]{0,420}mdshare-cli video/);
});

test('get_style_contract (IMAGE_GUIDANCE + BLOCKS) carries the same video facts the docs do', () => {
  assert.match(IMAGE_GUIDANCE.video.whenToUse, /change over time/);
  assert.match(IMAGE_GUIDANCE.video.maxPerDoc, /1-2/);
  assert.deepEqual(Object.keys(IMAGE_GUIDANCE.video.templates).sort(), ['architecture', 'compare', 'flow', 'metaphor', 'timeline']);
  assert.match(IMAGE_GUIDANCE.video.captionRequired, /caption/i);
  assert.match(IMAGE_GUIDANCE.tools.cliVideo, /mdshare-cli video/);
  assert.match(BLOCKS.video.summary, /poster=/);
  assert.throws(() => { IMAGE_GUIDANCE.video.maxPerDoc = 'x'; }, TypeError, 'guidance is deep-frozen like the rest of IMAGE_GUIDANCE');
});

test('every template the CLI accepts is documented in get_style_contract, and the CLI help/usage names them too', () => {
  for (const t of Object.keys(IMAGE_GUIDANCE.video.templates)) {
    assert.match(videoCli, new RegExp(`\\b${t}\\b`));
    assert.match(cli, /video <flow\|compare\|timeline\|architecture\|metaphor>/);
  }
});
