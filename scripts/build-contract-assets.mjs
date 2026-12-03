#!/usr/bin/env node
// scripts/build-contract-assets.mjs — regenerates the committed public/assets/contract.generated.js
// from api/_lib/contract.js's buildStaticContract() output (contract/PLAN.md §1.3). A generated-
// and-committed asset, not a runtime build step: scripts/check-invariants.mjs's
// contract-generated-in-sync check re-runs this same generation (by spawning this script with
// --stdout) and diffs it against the committed file, failing the build with "run
// `node scripts/build-contract-assets.mjs` and commit the result" the moment they drift.
//
// Usage:
//   node scripts/build-contract-assets.mjs            # writes public/assets/contract.generated.js
//   node scripts/build-contract-assets.mjs --stdout     # prints the same content, writes nothing
//
// contract.js imports skins.js, which (through tenant.js -> session.js) throws at import time
// unless MDSHARE_HMAC_SECRET or SUPABASE_SERVICE_KEY is set — same requirement
// tests/contract.test.mjs already has even though nothing here ever touches a database. A human
// or CI running this bare still works: set a harmless fallback before the import if neither is
// already set (this script never reads or writes anything DB-shaped).
import { writeFileSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const OUTPUT_PATH = join(ROOT, 'public', 'assets', 'contract.generated.js');

// ES module imports are hoisted ahead of any other top-level statement, so setting the env var
// fallback BEFORE a static `import './contract.js'` line would not actually run first — a
// dynamic import() is the one way to guarantee the env var lands before contract.js (-> skins.js
// -> tenant.js -> session.js, which throws at import time without one) is ever evaluated.
async function loadContract() {
  process.env.MDSHARE_HMAC_SECRET ||= process.env.SUPABASE_SERVICE_KEY || 'build-contract-assets-dummy-secret';
  return import('../api/_lib/contract.js');
}

// Exported so scripts/check-invariants.mjs's test (tests/invariants.test.mjs) and any other
// caller can import the exact rendering logic instead of re-deriving it (the one source this
// generated file itself is checked against).
export async function renderAsset() {
  const { buildStaticContract, CONTRACT_VERSION } = await loadContract();
  const data = buildStaticContract();
  return `// GENERATED FILE — do not hand-edit.
// Run \`node scripts/build-contract-assets.mjs\` and commit the result whenever
// api/_lib/contract.js's VARIANT_AXES/SKIN_AXES/SKIN_BASE_INFO/NEVER_TOUCH change.
// scripts/check-invariants.mjs's contract-generated-in-sync check fails the build if this file
// ever drifts from buildStaticContract()'s current output (contract/PLAN.md \u00a71.3).
// Source: api/_lib/contract.js, CONTRACT_VERSION ${CONTRACT_VERSION}.
//
// Read by public/assets/render.js (FRONT_KEYS.titleVariant/summaryVariant) and
// public/assets/skins.js (SAFE_MOTIFS/SAFE_COLOR_FIELDS/SAFE_CARD_SHAPES/SAFE_FONT_STACKS/
// SAFE_CJK_HEAD_STACKS) instead of each keeping its own literal copy of these lists. Both files
// fall back to their own literal copy if this script failed to load for any reason — the
// renderer must never break on a missing/stale asset.
window.MDShareContract = ${JSON.stringify(data, null, 2)};
`;
}

// Adversarial review L3 (2026-12-02): the original check compared import.meta.url (always a
// percent-encoded file: URL, e.g. a space becomes %20) against a RAW `process.argv[1]` path
// string via naive template-literal concatenation -- so a tree checked out under a path
// containing a space (or opened through a symlink, where argv[1] is the symlink path but
// import.meta.url resolves to the REAL path once Node follows it) never matched, isMain stayed
// false, and the script exited 0 having silently done nothing: no write, no --stdout output, no
// error. `pathToFileURL` builds the same kind of URL import.meta.url already is (handles the
// percent-encoding itself), and `realpathSync` resolves argv[1] through any symlink first, so the
// two sides are finally the same kind of thing. See contract/adversarial-c1-tools's space-path
// and symlink repro.
const isMain = (() => {
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
})();

if (isMain) {
  const asset = await renderAsset();
  // Belt-and-suspenders against ANY other silent-no-op path (not just the one above): a script
  // that reaches this point but produced empty output is a bug, never a legitimate state (the
  // generated asset is never empty), so it must fail loudly instead of exiting 0 with nothing
  // written/printed.
  if (!asset) { console.error('build-contract-assets.mjs: renderAsset() produced no output; refusing to write/print an empty asset.'); process.exit(1); }
  if (process.argv.includes('--stdout')) {
    process.stdout.write(asset);
  } else {
    writeFileSync(OUTPUT_PATH, asset);
    console.log(`wrote ${OUTPUT_PATH}`);
  }
}
