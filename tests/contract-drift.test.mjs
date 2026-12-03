// tests/contract-drift.test.mjs — Adversarial review L5 (2026-12-02): the client's FALLBACK_*
// literal arrays (public/assets/skins.js) and api/_lib/ui.js's PREFS_BOOT inline boot-script
// lists are hand-maintained copies of api/_lib/contract.js's SKIN_AXES, kept in sync only by
// code-comment discipline ("Kept in lockstep with...") with no check behind it. Before this file,
// only one of the five client FALLBACK_* lists (FALLBACK_CJK_HEAD_STACKS, tests/skins.test.mjs)
// had a drift guard at all; the other four, and every one of ui.js's six PREFS_BOOT lists, could
// silently diverge from the contract (proven in the adversarial review: adding 'stars' to
// MOTIFS in skins.js leaves the fallback with no 'stars', and `npm run verify` stays green).
//
// ui.js's PREFS_BOOT runs from an inline <script> in <head>, BEFORE contract.generated.js's
// <script> tag loads later in the page (first-paint preference restore must not wait on any
// asset) — so unlike public/assets/skins.js, it structurally CANNOT read window.MDShareContract
// at the time it runs, and importing contract.js/skins.js directly into ui.js (a module loaded by
// api/_lib/collection-page.js, api/_lib/classic.js, api/_lib/access.js too) would require every
// one of THEIR callers to also carry contract.js's MDSHARE_HMAC_SECRET/SUPABASE_SERVICE_KEY
// import-time requirement — a much bigger blast radius than the drift this file closes with a
// test instead (contract/ADVERSARIAL-REVIEW-C1.md's L5 explicitly offers "add a unit test" as the
// alternative to "import it structurally").
//
// Note: ui.js's PREFS_BOOT lists deliberately OMIT the 'auto'/'none'/'rounded' sentinel values
// (setting an attribute to the base layout's own default is a no-op, so the boot script never
// needs to write it) — the same omission public/assets/skins.js's SAFE_* lists make via
// contractSkinValues()'s `.filter(v => v !== 'auto')`, except ui.js additionally skips the
// "visually inert" default value per axis (none/rounded) that the OTHER four don't bother
// filtering (harmless: the attribute-setting code checks `!== 'none'`/`!== 'rounded'` again
// anyway). The helper below normalises both filters so "the same set, modulo known sentinels" is
// exactly what's being proven, not an accidental byte-level coincidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, cpSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';

const { SKIN_AXES } = await import('../api/_lib/contract.js');
const { BASES, FONT_STACKS, CJK_HEAD_STACKS } = await import('../api/_lib/skins.js');

const clientSkinsSrc = readFileSync(join(ROOT, 'public', 'assets', 'skins.js'), 'utf8');
const uiSrc = readFileSync(join(ROOT, 'api', '_lib', 'ui.js'), 'utf8');

function extractStringArray(src, name) {
  const m = new RegExp(`${name} = \\[([^\\]]*)\\]`).exec(src);
  assert.ok(m, `${name} array not found in source`);
  return [...m[1].matchAll(/(['"])((?:\\.|(?!\1).)*)\1/g)].map((mm) => mm[2]);
}
const setEq = (a, b) => assert.deepEqual([...a].sort(), [...b].sort());
const withoutSentinels = (values, ...sentinels) => values.filter((v) => !sentinels.includes(v));

// ---------- public/assets/skins.js's four previously-unguarded FALLBACK_* lists ----------

test('L5: FALLBACK_MOTIFS (client) matches contract SKIN_AXES.motif.values minus the auto sentinel', () => {
  const client = extractStringArray(clientSkinsSrc, 'FALLBACK_MOTIFS');
  setEq(client, withoutSentinels(SKIN_AXES.motif.values, 'auto'));
});

test('L5: FALLBACK_COLOR_FIELDS (client) matches contract SKIN_AXES.colorField.values minus the auto sentinel', () => {
  const client = extractStringArray(clientSkinsSrc, 'FALLBACK_COLOR_FIELDS');
  setEq(client, withoutSentinels(SKIN_AXES.colorField.values, 'auto'));
});

test('L5: FALLBACK_CARD_SHAPES (client) matches contract SKIN_AXES.cardShape.values minus the auto sentinel', () => {
  const client = extractStringArray(clientSkinsSrc, 'FALLBACK_CARD_SHAPES');
  setEq(client, withoutSentinels(SKIN_AXES.cardShape.values, 'auto'));
});

test('L5: FALLBACK_FONT_STACKS (client) matches contract SKIN_AXES.headFont.stacks (== api/_lib/skins.js FONT_STACKS) exactly', () => {
  const client = extractStringArray(clientSkinsSrc, 'FALLBACK_FONT_STACKS');
  setEq(client, Object.values(FONT_STACKS));
  setEq(client, Object.values(SKIN_AXES.headFont.stacks));
});

// ---------- api/_lib/ui.js's PREFS_BOOT inline boot-script lists (the third copy L5 names) ----------

test('L5: ui.js PREFS_BOOT\'s BASES matches api/_lib/skins.js BASES exactly', () => {
  const boot = extractStringArray(uiSrc, 'var BASES');
  setEq(boot, BASES);
});

test('L5: ui.js PREFS_BOOT\'s FONTS matches api/_lib/skins.js FONT_STACKS exactly', () => {
  const boot = extractStringArray(uiSrc, 'var FONTS');
  setEq(boot, Object.values(FONT_STACKS));
});

test('L5: ui.js PREFS_BOOT\'s CJK_FONTS matches api/_lib/skins.js CJK_HEAD_STACKS exactly', () => {
  const boot = extractStringArray(uiSrc, 'var CJK_FONTS');
  setEq(boot, Object.values(CJK_HEAD_STACKS));
});

test('L5: ui.js PREFS_BOOT\'s MOTIFS matches contract SKIN_AXES.motif.values minus auto/none (the boot script never writes the default/no-op value)', () => {
  const boot = extractStringArray(uiSrc, 'var MOTIFS');
  setEq(boot, withoutSentinels(SKIN_AXES.motif.values, 'auto', 'none'));
});

test('L5: ui.js PREFS_BOOT\'s COLOR_FIELDS matches contract SKIN_AXES.colorField.values minus auto/none', () => {
  const boot = extractStringArray(uiSrc, 'var COLOR_FIELDS');
  setEq(boot, withoutSentinels(SKIN_AXES.colorField.values, 'auto', 'none'));
});

test('L5: ui.js PREFS_BOOT\'s CARD_SHAPES matches contract SKIN_AXES.cardShape.values minus auto/rounded (rounded is the default/no-op shape)', () => {
  const boot = extractStringArray(uiSrc, 'var CARD_SHAPES');
  setEq(boot, withoutSentinels(SKIN_AXES.cardShape.values, 'auto', 'rounded'));
});

// Mutation proof (ship-with-checks rule 4): each test above only proves the CURRENT files agree.
// This proves the tests would actually catch drift — add a value to the SERVER contract ONLY
// (the scenario the adversarial review used: adding 'stars' to skins.js's MOTIFS, in a temp copy
// of api/_lib/ only, never touching either client copy), reload contract.js from that mutated
// copy, and confirm its SKIN_AXES.motif.values now disagrees with BOTH client-side extractions
// above (the real, unmutated public/assets/skins.js and api/_lib/ui.js sources this file already
// loaded) — i.e. the exact set-equality assertions the two tests above make would now fail.
test('L5 mutation proof: a server-only MOTIFS addition (no client update) makes the client-fallback and ui.js-boot sets disagree with the contract', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-l5-'));
  try {
    cpSync(join(ROOT, 'api', '_lib'), join(dir, 'api', '_lib'), { recursive: true });
    const skinsFile = join(dir, 'api', '_lib', 'skins.js');
    const src = readFileSync(skinsFile, 'utf8');
    const patched = src.replace(
      "export const MOTIFS = ['auto', 'none', 'numerals', 'prompt', 'seal', 'rule-marks', 'corner-mark', 'bubble'];",
      "export const MOTIFS = ['auto', 'none', 'numerals', 'prompt', 'seal', 'rule-marks', 'corner-mark', 'bubble', 'stars'];",
    );
    assert.notEqual(patched, src, 'the exact MOTIFS line this mutation targets must exist in the current source');
    writeFileSync(skinsFile, patched);

    const contractFile = join(dir, 'api', '_lib', 'contract.js');
    const { SKIN_AXES: mutatedSkinAxes } = await import(`${pathToFileURL(contractFile).href}?l5mutation=${Date.now()}`);

    const clientFallback = extractStringArray(clientSkinsSrc, 'FALLBACK_MOTIFS');
    const uiBoot = extractStringArray(uiSrc, 'var MOTIFS');
    const mutatedServerSet = withoutSentinels(mutatedSkinAxes.motif.values, 'auto');
    const mutatedServerSetNoNone = withoutSentinels(mutatedSkinAxes.motif.values, 'auto', 'none');

    assert.notDeepEqual([...clientFallback].sort(), [...mutatedServerSet].sort(), 'the client fallback (unchanged) must now disagree with the drifted server contract -- this is what the L5 test above would have caught');
    assert.notDeepEqual([...uiBoot].sort(), [...mutatedServerSetNoNone].sort(), 'ui.js\'s boot list (unchanged) must now disagree with the drifted server contract too');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
