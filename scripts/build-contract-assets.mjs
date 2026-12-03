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
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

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

const isMain = (() => {
  try { return import.meta.url === `file://${process.argv[1]}`; } catch { return false; }
})();

if (isMain) {
  const asset = await renderAsset();
  if (process.argv.includes('--stdout')) {
    process.stdout.write(asset);
  } else {
    writeFileSync(OUTPUT_PATH, asset);
    console.log(`wrote ${OUTPUT_PATH}`);
  }
}
