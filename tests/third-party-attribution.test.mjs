// L6 (adversarial review fix, 2026-12-03): pins the three licence/attribution gaps the review
// found, so they can't silently regress.
//  1. The upstream path for the touch-placement fork was mangled (a literal U+2026 ellipsis) in
//     public/assets/loop.js's header AND twice in docs/third-party/plannotator.md -- the real
//     file is packages/ui/components/AnnotationToolbar.tsx.
//  2. packages/core/ and packages/ui/ (the two packages every Plannotator fork in this repo
//     actually copies from) each ship their OWN Apache-2.0-only LICENSE -- docs/third-party/
//     plannotator.md must carry that text, not just the repo root's MIT text.
//  3. e2e/fixtures/question-cards.md's verbatim worked-example block had no header and was not
//     listed in the third-party index.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const loopJs = readFileSync(new URL('../public/assets/loop.js', import.meta.url), 'utf8');
const doc = readFileSync(new URL('../docs/third-party/plannotator.md', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('../e2e/fixtures/question-cards.md', import.meta.url), 'utf8');
const MANGLED = /packag.{1,4}lbar\.tsx/;
const REAL_PATH = 'packages/ui/components/AnnotationToolbar.tsx';

test('L6: the upstream touch-placement path is never mangled, in loop.js\'s header or the third-party doc', () => {
  assert.doesNotMatch(loopJs, MANGLED, 'public/assets/loop.js header still has the mangled path');
  assert.doesNotMatch(doc, MANGLED, 'docs/third-party/plannotator.md still has the mangled path');
  assert.ok(loopJs.includes(REAL_PATH), 'loop.js should name the real upstream path');
  assert.ok(doc.includes(REAL_PATH), 'the third-party doc should name the real upstream path');
});

test('L6: packages/core and packages/ui being Apache-2.0-only is documented, with the Apache-2.0 text reproduced', () => {
  assert.match(doc, /Apache.{0,20}2\.0.{0,40}only/is, 'should state packages/core and packages/ui are Apache-2.0-only in their own files');
  assert.ok(doc.includes('packages/core/LICENSE') || doc.includes('packages/core/`'), 'should name the package-level LICENSE files, not just the root');
  assert.match(doc, /Apache License\s*\n\s*Version 2\.0/, 'the full Apache-2.0 license text should be reproduced');
  assert.match(doc, /TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/);
});

test('L6: the e2e fixture\'s verbatim example is credited and listed in the third-party index', () => {
  assert.match(fixture, /Plannotator/i, 'e2e/fixtures/question-cards.md should credit Plannotator at the top');
  assert.match(fixture, /05d1429/, 'should name the exact upstream commit');
  assert.ok(doc.includes('question-cards.md'), 'docs/third-party/plannotator.md should list the fixture');
});
