// IP requirement (press-default 2026-12-10, Riley): the press look is our own. No third-party
// publisher's book titles or brand may ship in anything the app serves or bundles: public/
// (except vendored libraries), the server (api/) and the local-export bundle (mcp/dist).
// The rendered-DOM half of this check lives in e2e/press-shell.mjs (THIRD_PARTY below is shared).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { THIRD_PARTY, scanText } from '../e2e/third-party-titles.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIR = /(^|\/)(node_modules|vendor|\.git)(\/|$)/;
const TEXT = /\.(js|mjs|cjs|css|html|md|txt|json|svg|xml|webmanifest)$/i;

// mcp/dist is generated and gitignored, and other test files (cli-local-render, choose-guide) rebuild
// it in parallel processes (build-local-assets.mjs deletes and rewrites it). A fresh CI checkout
// therefore has no mcp/dist, or has it half-written, depending on scheduling. Missing or vanishing
// generated files are not a violation; the files it is copied from are scanned directly below.
const GENERATED = /^mcp\/dist(\/|$)/;
function walk(dir, out = []) {
  let names;
  try { names = readdirSync(dir); } catch (e) { if (e.code === 'ENOENT' && GENERATED.test(dir.slice(ROOT.length + 1))) return out; throw e; }
  for (const name of names) {
    const p = join(dir, name), rel = p.slice(ROOT.length + 1);
    if (SKIP_DIR.test(rel)) continue;
    let st;
    try { st = statSync(p); } catch (e) { if (e.code === 'ENOENT' && GENERATED.test(rel)) continue; throw e; }
    if (st.isDirectory()) walk(p, out);
    else if (TEXT.test(name) && !/vendor-/.test(name)) out.push(rel);
  }
  return out;
}

test('scanText finds every listed title and brand, case- and spacing-insensitively (the check can fail)', () => {
  for (const t of THIRD_PARTY) assert.ok(scanText(`x ${t.toUpperCase().replace(/ /g, '  ')} y`).length > 0, t);
  assert.deepEqual(scanText('Stripe the payments company; a press skin; The Machine'), []);
});

test('no third-party press titles or brand in public/, api/ or mcp/dist (served + bundled files)', () => {
  const hits = [];
  // mcp/bin, mcp/src and mcp/scripts are the committed inputs of the bundle; mcp/dist is scanned when it exists.
  for (const dir of ['public', 'api', 'mcp/bin', 'mcp/src', 'mcp/scripts', 'mcp/dist']) {
    for (const rel of walk(join(ROOT, dir))) {
      let text;
      try { text = readFileSync(join(ROOT, rel), 'utf8'); } catch (e) { if (e.code === 'ENOENT' && GENERATED.test(rel)) continue; throw e; }
      const found = scanText(text);
      if (found.length) hits.push(`${rel}: ${found.join(', ')}`);
    }
  }
  assert.deepEqual(hits, [], 'remove these (IP requirement: the press look is our own; never name or copy another publisher\'s titles)');
});
