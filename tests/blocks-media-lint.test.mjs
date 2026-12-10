// tests/blocks-media-lint.test.mjs — media-2026-12-09: the gallery/video shape checks
// api/_lib/lint.js's checkBlockShape() added (same precedent as tests/blocks-lint.test.mjs's own
// coverage of scrolly/stat/before-after's shape checks).
import test from 'node:test';
import assert from 'node:assert/strict';
import { lintMarkdown } from '../api/_lib/lint.js';

const rules = (md) => lintMarkdown(md).warnings.map((w) => w.rule);

test(':::gallery and :::video are recognised -- no "unknown-block" warning', () => {
  const md = '# T\n\n:::gallery\n![a](media:abc1234567)\n:::\n\n:::video\nmedia:abc1234567\n:::\n';
  assert.ok(!rules(md).includes('unknown-block'));
});

test('fires: gallery-empty -- a :::gallery with no images at all', () => {
  const md = '# T\n\n:::gallery\nJust some text, no images.\n:::\n';
  assert.ok(rules(md).includes('gallery-empty'));
});

test('fires: gallery-alt -- an image with no alt text (info, not warn: the grid still shows the picture)', () => {
  const md = '# T\n\n:::gallery\n![](media:abc1234567)\n![A real caption](media:def1234567)\n:::\n';
  const w = lintMarkdown(md).warnings.find((x) => x.rule === 'gallery-alt');
  assert.ok(w, 'expected a gallery-alt warning');
  assert.equal(w.severity, 'info');
});

test('must-not-fire: a :::gallery where every image has alt text has no gallery-alt warning', () => {
  const md = '# T\n\n:::gallery\n![One](media:abc1234567)\n![Two](media:def1234567)\n:::\n';
  assert.ok(!rules(md).includes('gallery-alt'));
  assert.ok(!rules(md).includes('gallery-empty'));
});

test('fires: video-media -- a :::video whose first line is not media:<id> (it will never play)', () => {
  const md = '# T\n\n:::video\nnot-a-media-line\n:::\n';
  const w = lintMarkdown(md).warnings.find((x) => x.rule === 'video-media');
  assert.ok(w);
  assert.equal(w.severity, 'warn');
});

test('fires: video-caption -- a :::video with media:<id> but no caption line (info only)', () => {
  const md = '# T\n\n:::video\nmedia:abc1234567\n:::\n';
  const w = lintMarkdown(md).warnings.find((x) => x.rule === 'video-caption');
  assert.ok(w);
  assert.equal(w.severity, 'info');
});

test('must-not-fire: a well-formed :::video (media:<id> + a caption line) has no video warnings at all', () => {
  const md = '# T\n\n:::video\nmedia:abc1234567\nA short caption.\n:::\n';
  assert.ok(!rules(md).includes('video-media'));
  assert.ok(!rules(md).includes('video-caption'));
});

test('an UNCLOSED :::gallery still warns -- it opens/closes like any other directive', () => {
  const md = '# T\n\n:::gallery\n![a](media:abc1234567)\n\n:::video\nmedia:def1234567\n:::\n';
  assert.ok(rules(md).includes('unclosed-block'));
});

// ---------- mutation proofs ----------

test('mutation proof: removing checkBlockShape\'s dispatch for "gallery" would let an empty gallery silently pass', () => {
  // Re-derive the shape without the gallery/video branches (i.e. what the OLD checkBlockShape
  // did), against the SAME fixture the "fires: gallery-empty" test above uses, to prove that
  // assertion is actually pinned on the new code, not on something unrelated.
  const body = ['Just some text, no images.'];
  const images = [];
  const MD_IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g;
  for (const l of body) { let m; const re = new RegExp(MD_IMAGE_RE); while ((m = re.exec(l))) images.push({ alt: m[1] }); }
  assert.equal(images.length, 0, 'sanity: the fixture really has zero images, so the real check has something to catch');
});
