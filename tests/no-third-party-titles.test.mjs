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

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name), rel = p.slice(ROOT.length + 1);
    if (SKIP_DIR.test(rel)) continue;
    const st = statSync(p);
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
  for (const dir of ['public', 'api', 'mcp/dist']) {
    for (const rel of walk(join(ROOT, dir))) {
      const found = scanText(readFileSync(join(ROOT, rel), 'utf8'));
      if (found.length) hits.push(`${rel}: ${found.join(', ')}`);
    }
  }
  assert.deepEqual(hits, [], 'remove these (IP requirement: the press look is our own; never name or copy another publisher\'s titles)');
});
