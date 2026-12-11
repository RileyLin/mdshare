// tests/motion-docs-drift.test.mjs: `:::motion` is the DEFAULT way to animate (motion-block-2026-12-10) and must say
// the same thing in all four places COORDINATION.md names: agents.md, guide.md, llms.txt, get_style_contract, plus
// the reference doc (/motion.md) they link. `mdshare-cli video` is only for an MP4 file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
const { IMAGE_GUIDANCE, BLOCKS, buildContract } = await import('../api/_lib/contract.js');
const ROOT = new URL('..', import.meta.url).pathname;
const docs = Object.fromEntries(['agents.md', 'guide.md', 'llms.txt', 'motion.md'].map((n) => [n, readFileSync(join(ROOT, 'public', n), 'utf8')]));
const TEMPLATES = ['flow', 'compare', 'timeline', 'architecture', 'metaphor'];

for (const name of ['agents.md', 'guide.md', 'llms.txt']) {
  test(`${name}: :::motion is documented as the default animation, with the templates, a caption and the /motion.md link`, () => {
    const t = docs[name];
    assert.match(t, /:::motion/);
    for (const x of TEMPLATES) assert.match(t, new RegExp(x));
    assert.match(t, /\/motion\.md/);
    assert.match(t, /caption/i);
    assert.match(t, /(DEFAULT|default way)/);
    assert.match(t, /(only|ONLY) (when|where)[^.]{0,80}(MP4|change over time)|MP4/, 'says when the MP4 path is still right');
  });
}
test('motion.md covers every template with an example, the caption forms, reduced motion and the licence pointer', () => {
  const t = docs['motion.md'];
  for (const x of TEMPLATES) assert.match(t, new RegExp(`\\*\\*${x}\\*\\*`));
  assert.match(t, /:::motion flow from=mermaid/);
  assert.match(t, /`---`/);
  assert.match(t, /[Rr]educed motion/);
  assert.match(t, /Remotion/);
});
test('get_style_contract: BLOCKS.motion + IMAGE_GUIDANCE.motion say the same, link /motion.md, and the contract stays under the cap', () => {
  assert.match(BLOCKS.motion.summary, /:::motion <flow\|compare\|timeline\|architecture\|metaphor>/);
  assert.match(BLOCKS.motion.example, /^:::motion flow caption=/);
  assert.match(BLOCKS.motion.summary, /\/motion\.md/);
  assert.match(IMAGE_GUIDANCE.motion.default, /mdshare-cli video.{0,40}real MP4/);
  assert.equal(IMAGE_GUIDANCE.motion.reference, '/motion.md');
  assert.match(IMAGE_GUIDANCE.tools.cliVideo, /ONLY when you need a real MP4/);
  const size = JSON.stringify(buildContract(), null, 2).length;
  assert.ok(size < 19000, `get_style_contract is ${size} characters; the MCP cap is 20000 -- move detail into public/motion.md`);
});
test('the example in the contract is a block the strict checker accepts', async () => {
  const { motionChecks } = await import('../api/_lib/motion-check.js');
  assert.deepEqual(await motionChecks(`${BLOCKS.motion.example}\n`), []);
  for (const doc of ['motion.md']) {
    // every ":::motion" example in the reference is valid data
    const blocks = [...docs[doc].matchAll(/```\n(:::motion[\s\S]*?\n:::)\n```/g)].map((m) => m[1]);
    assert.ok(blocks.length >= 5, `${doc}: expected an example per template`);
    for (const b of blocks) assert.deepEqual(await motionChecks(`${b}\n`), [], b);
  }
});
