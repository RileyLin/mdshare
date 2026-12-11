// tests/motion-island.test.mjs: the built player bundle (public/vendor/motion-island-*.js) is the one the sources
// produce, stays inside its size budget, and is requested by nothing except the lazy loader in blocks.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const { sourceHash } = await import('../motion-island/hash.mjs');
const manifest = JSON.parse(readFileSync(join(ROOT, 'public/vendor/motion-island.manifest.json'), 'utf8'));
const bundle = readFileSync(join(ROOT, 'public/vendor', manifest.file));

test('the committed bundle was built from the current sources (cd motion-island && npm run build)', () => {
  assert.equal(manifest.sourceSha256, sourceHash(), 'mcp/video/src or motion-island/src changed but public/vendor/motion-island-*.js was not rebuilt');
  assert.equal(manifest.bytes, bundle.length);
  assert.equal(manifest.gzipBytes, gzipSync(bundle).length);
});

test('size budget: <= 700 KB raw and <= 230 KB gzip (it is loaded only on pages with :::motion)', () => {
  assert.ok(bundle.length <= 700 * 1024, `${bundle.length} bytes raw`);
  assert.ok(gzipSync(bundle).length <= 230 * 1024, `${gzipSync(bundle).length} bytes gzip`);
});

test('the bundle is an IIFE that sets window.MDShareMotionIsland, contains the Player, and is safe to inline in a <script>', () => {
  const text = bundle.toString('utf8');
  assert.match(text, /MDShareMotionIsland/);
  assert.match(text, /acknowledgeRemotionLicense/);
  assert.ok(!/<\/script/i.test(text), 'inlining into the offline export must not close the script tag');
  assert.ok(!/\bimport\s*\(\s*["']https?:/.test(text), 'no remote code loading');
});

test('lazy: the island is referenced by blocks.js only, and only inside loadMotionIsland() called from hydrate()', () => {
  const blocks = readFileSync(join(ROOT, 'public/assets/blocks.js'), 'utf8');
  assert.equal((blocks.match(/loadMotionIsland\(/g) || []).length, 2, 'one definition + one call (in hydrate)');
  assert.match(blocks, /hydrate\(\) \{[\s\S]{0,400}loadMotionIsland\(\)/);
  for (const dir of ['public/assets', 'api/_lib']) {
    for (const f of readdirSync(join(ROOT, dir), { recursive: true })) {
      if (!/\.(m?js|html)$/.test(f) || f === 'blocks.js') continue;
      assert.ok(!/motion-island/.test(readFileSync(join(ROOT, dir, f), 'utf8')), `${dir}/${f} must not mention the island (a page-wide loader would put the Player on every page)`);
    }
  }
});
