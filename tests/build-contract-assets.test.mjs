// tests/build-contract-assets.test.mjs — scripts/build-contract-assets.mjs's own CLI entry point
// (the isMain check and the "did it actually write/print anything" guard), separate from
// tests/invariants.test.mjs's contract-generated-in-sync check (which calls renderAsset()'s
// output, not this file's CLI path) and tests/contract.test.mjs (which imports renderAsset()
// directly, never through a subprocess).
//
// Adversarial review L3 (2026-12-02): the ORIGINAL isMain check compared `import.meta.url`
// (always a percent-encoded file: URL) against a raw `` `file://${process.argv[1]}` `` string —
// so running the script from a path containing a space, or through a symlink (where argv[1] is
// the symlink path but import.meta.url resolves to the REAL path Node follows), made isMain false
// and the script exit 0 having silently written/printed NOTHING: no error, no output, no file.
// The invariant check then reported "stale: run `node scripts/build-contract-assets.mjs`" — the
// exact command that had just silently done nothing. Repro commands from the adversarial review:
//   cp -r api scripts "/tmp/c1fix space dir/" && cd "/tmp/c1fix space dir" \
//     && node scripts/build-contract-assets.mjs --stdout | wc -c    # was 0, now non-zero
//   ln -s <repo> /tmp/c1fix-sym && node /tmp/c1fix-sym/scripts/build-contract-assets.mjs --stdout \
//     | wc -c                                                        # was 0, now non-zero
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, cpSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT_SRC = readFileSync(join(ROOT, 'scripts', 'build-contract-assets.mjs'), 'utf8');

// A minimal tree the script actually needs: its own file plus api/_lib/ (contract.js + its
// imports). Never the real repo's node_modules/.git, so this is cheap to copy repeatedly.
function minimalTree(dir) {
  cpSync(join(ROOT, 'api'), join(dir, 'api'), { recursive: true });
  cpSync(join(ROOT, 'mcp', 'lib'), join(dir, 'mcp', 'lib'), { recursive: true }); // api/_lib/image-gen.js imports the shared image styles (server-image-2026-12-11)
  cpSync(join(ROOT, 'scripts'), join(dir, 'scripts'), { recursive: true });
}

function runStdout(scriptPath, cwd) {
  const r = spawnSync(process.execPath, [scriptPath, '--stdout'], { cwd, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('build-contract-assets.mjs --stdout produces non-empty, well-formed output from a normal path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-bca-'));
  try {
    minimalTree(dir);
    const r = runStdout(join(dir, 'scripts', 'build-contract-assets.mjs'), dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.length > 0, 'must print the generated asset, not nothing');
    assert.match(r.out, /window\.MDShareContract = /, r.err);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('L3: build-contract-assets.mjs --stdout still produces output when the tree is checked out under a path containing a space', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare bca space '));
  try {
    minimalTree(dir);
    const r = runStdout(join(dir, 'scripts', 'build-contract-assets.mjs'), dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.length > 0, 'a space in the path must not make isMain silently false — this is exactly the adversarial review\'s L3 repro');
    assert.match(r.out, /window\.MDShareContract = /, r.err);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('L3: build-contract-assets.mjs --stdout still produces output when run through a symlinked path', () => {
  const real = mkdtempSync(join(tmpdir(), 'mdshare-bca-real-'));
  const linkParent = mkdtempSync(join(tmpdir(), 'mdshare-bca-link-'));
  const link = join(linkParent, 'via-symlink');
  try {
    minimalTree(real);
    symlinkSync(real, link);
    const r = runStdout(join(link, 'scripts', 'build-contract-assets.mjs'), link);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.length > 0, 'running the script through a symlinked path (argv[1] is the symlink, import.meta.url resolves to the real path) must not make isMain silently false');
    assert.match(r.out, /window\.MDShareContract = /, r.err);
  } finally { rmSync(real, { recursive: true, force: true }); rmSync(linkParent, { recursive: true, force: true }); }
});

// Mutation proof (ship-with-checks rule 4): the three tests above only prove the CURRENT file is
// fixed. This proves they would have caught the original bug — revert isMain to the pre-fix
// string comparison in a copy of the script and confirm the space-path case goes back to
// producing NOTHING (exit 0, empty stdout), the exact silent failure the review found.
test('L3 mutation proof: reverting isMain to the old file://${argv[1]} string comparison reopens the space-path silent no-op', () => {
  const FIXED_LINE = 'try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }';
  const BROKEN_LINE = 'try { return import.meta.url === `file://${process.argv[1]}`; } catch { return false; }';
  assert.ok(SCRIPT_SRC.includes(FIXED_LINE), 'the fixed isMain line must exist in the current source for this mutation to target it');
  const broken = SCRIPT_SRC.replace(FIXED_LINE, BROKEN_LINE);
  assert.notEqual(broken, SCRIPT_SRC);

  const dir = mkdtempSync(join(tmpdir(), 'mdshare bca mutation '));
  try {
    minimalTree(dir);
    const scriptPath = join(dir, 'scripts', 'build-contract-assets.mjs');
    writeFileSync(scriptPath, broken);
    const r = runStdout(scriptPath, dir);
    assert.equal(r.code, 0, 'the old code exits 0 even though it did nothing -- that silence is exactly the bug');
    assert.equal(r.out, '', 'the old, unguarded comparison fails to match under a space-containing path, so isMain is false and nothing is printed');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
