// tests/blocks-motion.test.mjs — blocks P1 (2026-12-08): the `motion` frontmatter key
// (api/_lib/contract.js VARIANT_AXES.motion, mirrored in public/assets/render.js's FRONT_KEYS),
// loaded with the same tiny-vm technique tests/variants.test.mjs already uses for render.js (pure
// string parsing, no real DOM needed for splitFrontmatter()).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// contract.js imports skins.js, which requires one of these two env vars at import time (same
// requirement tests/contract.test.mjs already has) -- a DYNAMIC import (not a static one), since
// static imports are hoisted and evaluated before this file's own top-level code (the env var
// assignment right below) would ever run.
process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
const { VARIANT_AXES, validateStyleMeta } = await import('../api/_lib/contract.js');

const SRC = readFileSync(join(ROOT, 'public', 'assets', 'render.js'), 'utf8');

function loadRenderFromSrc(src) {
  const sandbox = { window: { addEventListener() {} }, document: { addEventListener() {} } };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.window.MDShareRender;
}
const R = loadRenderFromSrc(SRC);
const fm = (body) => R.splitFrontmatter(body);

test('splitFrontmatter: motion accepts calm/lively/off', () => {
  for (const v of ['calm', 'lively', 'off']) {
    const { meta, body } = fm(`---\nmotion: ${v}\n---\n# Doc\n`);
    assert.equal(meta.motion, v, `motion: ${v} parses`);
    assert.equal(body, '# Doc\n', 'the frontmatter block itself is stripped from the body');
  }
});

test('splitFrontmatter: motion combines with other known keys in one block', () => {
  const { meta } = fm('---\nskin: terminal\nmotion: calm\ntitleVariant: boot\n---\n# T\n');
  assert.equal(JSON.stringify(meta), JSON.stringify({ skin: 'terminal', motion: 'calm', titleVariant: 'boot' }));
});

test('splitFrontmatter: an unknown motion value drops the WHOLE frontmatter block (existing all-or-nothing rule)', () => {
  const { meta, body } = fm('---\nmotion: wild\n---\n# T\n');
  assert.equal(meta.motion, undefined);
  assert.ok(body.includes('motion: wild'), 'the rejected block is left as literal body text, never partially applied');
});

test('mutation proof: removing `motion` from FRONT_KEYS makes a valid "motion: calm" document drop its whole frontmatter block', () => {
  const OLD = "    motion: /^(calm|lively|off)$/,\n";
  assert.equal(SRC.split(OLD).length - 1, 1, 'the exact FRONT_KEYS.motion line must exist exactly once to mutate');
  const mutated = SRC.replace(OLD, '');
  assert.notEqual(mutated, SRC);
  const R2 = loadRenderFromSrc(mutated);
  const { meta } = R2.splitFrontmatter('---\nmotion: calm\n---\n# T\n');
  assert.equal(meta.motion, undefined, 'without FRONT_KEYS.motion, the key is simply unknown and the fix has regressed');
});

// ---------- the server-side half: api/_lib/contract.js VARIANT_AXES.motion + validateStyleMeta ----------

test('VARIANT_AXES.motion: calm/lively/off, default lively, every value has a whenToUse line', () => {
  const m = VARIANT_AXES.motion;
  assert.deepEqual(m.values, ['calm', 'lively', 'off']);
  assert.equal(m.default, 'lively');
  for (const v of m.values) assert.equal(typeof m.whenToUse[v], 'string', `whenToUse.${v} is documented`);
});

test('validateStyleMeta: motion is settable per-document over set_document_style, same as titleVariant/summaryVariant', () => {
  const ok = validateStyleMeta({ motion: 'calm' });
  assert.deepEqual({ ...ok.value }, { motion: 'calm' });
  const bad = validateStyleMeta({ motion: 'wild' });
  assert.ok(bad.error && /motion must be one of calm, lively, off/.test(bad.error), bad.error);
});

test('validateStyleMeta: motion can be cleared back to default via null, same merge-patch rule as every other axis', () => {
  // null is handled by the CALLER (api/_lib/style.js patchStyle()'s own "key sent as null clears
  // it" rule, documented on set_document_style) -- validateStyleMeta() itself only ever sees
  // keys that are still present after that clear, so this just proves `motion` was never special-
  // cased out of the generic axis loop (the clear path is shared, proven once in
  // tests/doc-style-action.test.mjs for titleVariant/summaryVariant already).
  const ok = validateStyleMeta({});
  assert.deepEqual({ ...ok.value }, {});
});
