#!/usr/bin/env node
// scripts/build-labels-assets.mjs — regenerates the committed public/assets/labels.generated.js
// from api/_lib/labels.js (R1 of "corrections become rules", 2026-12-03). A generated-and-
// committed asset, not a runtime build step, the exact same pattern
// scripts/build-contract-assets.mjs established for contract.generated.js:
// scripts/check-invariants.mjs's "labels-generated-in-sync" check re-runs this same generation
// (by spawning this script with --stdout) and diffs it against the committed file.
//
// Usage:
//   node scripts/build-labels-assets.mjs            # writes public/assets/labels.generated.js
//   node scripts/build-labels-assets.mjs --stdout    # prints the same content, writes nothing
import { writeFileSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const OUTPUT_PATH = join(ROOT, 'public', 'assets', 'labels.generated.js');

// Exported so scripts/check-invariants.mjs's test and any other caller can import the exact
// rendering logic instead of re-deriving it (the one source this generated file is checked
// against). api/_lib/labels.js has no database/env dependency (unlike contract.js -> skins.js),
// so unlike build-contract-assets.mjs there is no env-var fallback to arrange before the import.
export async function renderAsset() {
  const { LABELS, VERDICTS, LEGACY_LABEL_IDS } = await import('../api/_lib/labels.js');
  // The client copy carries id/emoji/zh/en/color only -- never `tip`. label_tip is "the
  // instruction the agent gets" and is filled server-side only (api/_lib/activity.js's
  // validateFeedback()); the browser has no use for it and must never be able to echo one back.
  const clientLabels = LABELS.map(({ id, emoji, zh, en, color }) => ({ id, emoji, zh, en, color }));
  return `// GENERATED FILE — do not hand-edit.
// Run \`node scripts/build-labels-assets.mjs\` and commit the result whenever
// api/_lib/labels.js's LABELS/VERDICTS/LEGACY_LABEL_IDS change.
// scripts/check-invariants.mjs's labels-generated-in-sync check fails the build if this file
// ever drifts from api/_lib/labels.js's current output.
// Source: api/_lib/labels.js.
//
// Read by public/assets/loop.js (the quick-label chip row and the verdict bar). label_tip is
// deliberately NOT included here -- it is server-filled only, never sent to or echoed by a
// client (see api/_lib/activity.js's validateFeedback()).
//
// Forked in part from Plannotator (github.com/backnotprop/plannotator, commit 05d1429,
// packages/ui/utils/quickLabels.ts), MIT License, (c) 2025 backnotprop. See
// docs/third-party/plannotator.md for the full license text and every forked piece.
window.MDShareLabels = {
  LABELS: ${JSON.stringify(clientLabels, null, 2)},
  VERDICTS: ${JSON.stringify(VERDICTS, null, 2)},
  LEGACY_LABEL_IDS: ${JSON.stringify(LEGACY_LABEL_IDS)},
};
`;
}

// Same space-path/symlink-safe isMain check as build-contract-assets.mjs (adversarial review L3,
// 2026-12-02): compares a pathToFileURL'd, realpathSync'd argv[1] against import.meta.url, so a
// checkout under a path with a space, or opened through a symlink, still runs this when invoked
// directly instead of silently doing nothing.
const isMain = (() => {
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
})();

if (isMain) {
  const asset = await renderAsset();
  if (!asset) { console.error('build-labels-assets.mjs: renderAsset() produced no output; refusing to write/print an empty asset.'); process.exit(1); }
  if (process.argv.includes('--stdout')) {
    process.stdout.write(asset);
  } else {
    writeFileSync(OUTPUT_PATH, asset);
    console.log(`wrote ${OUTPUT_PATH}`);
  }
}
