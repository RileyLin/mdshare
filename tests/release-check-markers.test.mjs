// tests/release-check-markers.test.mjs — every static page the production release check fetches must
// still contain the marker it looks for, so a copy change fails here instead of rolling a release
// back (2026-12-16: the new home headline dropped "One rulebook" and release dc2b1e5 was rolled back).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(ROOT, 'e2e/release-check.mjs'), 'utf8');
const list = src.slice(src.indexOf('// 2. Public pages and assets.'), src.indexOf(']) {', src.indexOf('// 2. Public pages and assets.')));
const entries = [...list.matchAll(/\[\s*'([^']+)'\s*,\s*'((?:[^'\\]|\\.)*)'\s*,\s*'([^']+)'\s*\]/g)].map((m) => ({ p: m[1], marker: m[2].replace(/\\(.)/g, '$1') }));

function staticFile(p) {
  if (p === '/') return path.join(ROOT, 'public/index.html');
  for (const f of [path.join(ROOT, 'public', p), path.join(ROOT, 'public', p + '.html')]) if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
  return null;
}

test('the release check still lists the public pages (parser sanity)', () => {
  assert.ok(entries.length >= 8, `parsed ${entries.length} page entries from e2e/release-check.mjs`);
  assert.ok(entries.some((e) => e.p === '/'), 'the home page is checked');
});

test('each static page the release check fetches contains its marker', () => {
  let checked = 0;
  for (const { p, marker } of entries) {
    const f = staticFile(p);
    if (!f) continue; // server-rendered route: covered by e2e, not a static file
    checked++;
    assert.ok(fs.readFileSync(f, 'utf8').includes(marker), `${p} (${path.relative(ROOT, f)}) no longer contains the release-check marker ${JSON.stringify(marker)}; update the marker in e2e/release-check.mjs together with the page`);
  }
  assert.ok(checked >= 5, `checked ${checked} static pages`);
});
