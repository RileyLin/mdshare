// tests/render-merge-style.test.mjs — public/assets/render.js's mergeStyleMeta() (L5, adversarial
// review C2b, 2026-12-02): style_meta over frontmatter, FRONT_KEYS allow-list defence in depth.
// mergeStyleMeta() is pure (no DOM touches), so it loads cleanly in a plain `vm` context given
// tiny no-op window/document stubs, the exact same technique tests/variants.test.mjs already uses
// for render.js's splitFrontmatter()/frontKeyRegex(). Exposed on window.MDShareRender specifically
// so this file can call it directly, the same way the review asked for ("a small vm unit test of
// mergeStyleMeta(), the C1 vmfm.cjs pattern").
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(join(ROOT, 'public', 'assets', 'render.js'), 'utf8');

function loadRenderFromSrc(src) {
  const sandbox = { window: { addEventListener() {} }, document: { addEventListener() {} } };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.window.MDShareRender;
}
const R = loadRenderFromSrc(SRC);

// ============================================================================
// L5 / M1 (the mutant named "M1-merge-skips-skin" in the review's own mutants.py): a built-in-base
// style_meta.skin must beat frontmatter's skin, the same as every other FRONT_KEYS axis already
// does -- `skin` is not special-cased out of the merge.
// ============================================================================

test('mergeStyleMeta: a built-in-base style_meta.skin (e.g. terminal) beats frontmatter\u2019s skin (e.g. editorial) -- skin is not special-cased out of the merge', () => {
  const out = R.mergeStyleMeta({ skin: 'editorial' }, { skin: 'terminal' });
  assert.equal(out.skin, 'terminal');
});

test('mergeStyleMeta: a SAVED skin id (sk_...) in style_meta also passes through the merge the same way (the client applies it by id via docStyleSkin, not by regex match)', () => {
  const out = R.mergeStyleMeta({ skin: 'editorial' }, { skin: 'sk_abc123' });
  assert.equal(out.skin, 'sk_abc123');
});

test('mergeStyleMeta: style_meta.skin absent leaves frontmatter\u2019s own skin untouched', () => {
  const out = R.mergeStyleMeta({ skin: 'editorial', titleVariant: 'plain' }, { titleVariant: 'cover' });
  assert.equal(out.skin, 'editorial');
  assert.equal(out.titleVariant, 'cover');
});

test('mergeStyleMeta mutation proof (M1-merge-skips-skin): special-casing "skin" out of the merge silently breaks every built-in-skin style_meta', () => {
  const OLD = "if (has.call(styleMeta, sk) && has.call(FRONT_KEYS, sk) && typeof styleMeta[sk] === 'string') out[sk] = styleMeta[sk];";
  const NEW = "if (sk !== 'skin' && has.call(styleMeta, sk) && has.call(FRONT_KEYS, sk) && typeof styleMeta[sk] === 'string') out[sk] = styleMeta[sk];";
  assert.equal(SRC.split(OLD).length - 1, 1, 'the exact merge line must exist exactly once in the current source for this mutation to target it');
  const mutated = SRC.replace(OLD, NEW);
  assert.notEqual(mutated, SRC);
  const Rm = loadRenderFromSrc(mutated);
  const out = Rm.mergeStyleMeta({ skin: 'editorial' }, { skin: 'terminal' });
  assert.equal(out.skin, 'editorial', 'without skin in the merge, frontmatter\u2019s skin silently survives instead of being overridden by style_meta');
});

// ============================================================================
// L5 / M8 (the mutant named "M8-merge-any-key"): the FRONT_KEYS allow-list is the defence-in-depth
// guard against a style_meta key outside the set the server itself could ever have validated --
// removing it must not let an arbitrary key (or an Object.prototype member) merge in.
// ============================================================================

test('mergeStyleMeta: a key outside the FRONT_KEYS allow-list is ignored, never merged in from style_meta', () => {
  const out = R.mergeStyleMeta({}, { titleVariant: 'cover', notARealAxis: 'y' });
  assert.equal(out.titleVariant, 'cover');
  assert.equal('notARealAxis' in out, false);
});

test('mergeStyleMeta: an Object.prototype-named key in style_meta (constructor/toString/hasOwnProperty) never leaks through via an inherited-property lookup', () => {
  const out = R.mergeStyleMeta({}, { constructor: 'x', toString: 'y', hasOwnProperty: 'z', titleVariant: 'boot' });
  assert.equal(out.titleVariant, 'boot');
  for (const k of ['constructor', 'toString', 'hasOwnProperty']) {
    assert.equal(Object.prototype.hasOwnProperty.call(out, k), false, `"${k}" must not be an own key of the merged result`);
  }
});

test('mergeStyleMeta mutation proof (M8-merge-any-key): removing the FRONT_KEYS allow-list guard lets ANY key merge in from style_meta', () => {
  const OLD = "if (has.call(styleMeta, sk) && has.call(FRONT_KEYS, sk) && typeof styleMeta[sk] === 'string') out[sk] = styleMeta[sk];";
  const NEW = "if (has.call(styleMeta, sk) && typeof styleMeta[sk] === 'string') out[sk] = styleMeta[sk];";
  assert.equal(SRC.split(OLD).length - 1, 1, 'the exact merge line must exist exactly once in the current source for this mutation to target it');
  const mutated = SRC.replace(OLD, NEW);
  assert.notEqual(mutated, SRC);
  const Rm = loadRenderFromSrc(mutated);
  const out = Rm.mergeStyleMeta({}, { notARealAxis: 'y' });
  assert.equal(out.notARealAxis, 'y', 'without the allow-list guard, a key outside FRONT_KEYS leaks straight through');
});

// ============================================================================
// Sanity: mergeStyleMeta() tolerates the shapes render()'s own caller (app.js) can hand it --
// never throws on a missing/odd styleMeta, and never mutates the `meta` object it was given.
// ============================================================================

test('mergeStyleMeta: a missing/non-object styleMeta is a no-op, returning `meta` unchanged in VALUE (never throws)', () => {
  for (const bad of [undefined, null, 'x', 42, []]) {
    const meta = { titleVariant: 'plain' };
    const out = R.mergeStyleMeta(meta, bad);
    // `out` crosses from the vm realm, which carries THAT realm's own Object.prototype --
    // assert.deepEqual (strict) treats that as a mismatch even with identical own keys/values
    // (the same reason tests/skins-client-contract.test.mjs spreads arrays before comparing).
    // Spreading into a literal here rebuilds the object using THIS file's own realm.
    assert.deepEqual({ ...out }, { titleVariant: 'plain' });
  }
});

test('mergeStyleMeta: never mutates the `meta` object it was given (render() reuses `out.meta` from toHtml() elsewhere)', () => {
  const meta = Object.freeze({ titleVariant: 'plain' });
  assert.doesNotThrow(() => R.mergeStyleMeta(meta, { titleVariant: 'cover' }));
});
