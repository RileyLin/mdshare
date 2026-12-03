// tests/contract.test.mjs — api/_lib/contract.js (customization contract, C1a). Proven here:
//  - validateStyleMeta(): enum-exact titleVariant/summaryVariant values; 'auto' accepted
//    explicitly for both; an unknown axis name is dropped silently (FRONT_KEYS's existing
//    "ignore, don't 500" posture); an unknown value for a known axis is a listed 400-shaped error
//    naming the allowed values; non-enum strings, objects, arrays, very long strings and
//    prototype-named keys (__proto__, constructor) never reach the output and never touch
//    Object.prototype.
//  - selfCheckContract(): passes on the real module; proven to actually fail (not just "would
//    fail") by running it against a deliberately mutated copy of contract.js in a temp dir, once
//    per broken invariant (ship-with-checks rule 4: a check that can't fail proves nothing).
//  - drift guard vs. public/assets/render.js's FRONT_KEYS: VARIANT_AXES values and the client
//    regexes must agree exactly, so this suite goes red the moment either side drifts, before
//    C1b wires render.js to read the contract directly.
//  - buildContract()/buildStaticContract() shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync, mkdtempSync, cpSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// contract.js imports skins.js, which requires one of these two env vars to be set at import
// time (same requirement tests/skins.test.mjs already has) even though this suite never touches
// the database.
process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';

const {
  CONTRACT_VERSION, SKIN_BASE_INFO, SKIN_AXES, VARIANT_AXES, NEVER_TOUCH,
  isValidVariantValue, selfCheckContract, validateStyleMeta, buildContract, buildStaticContract,
} = await import('../api/_lib/contract.js');
const { BASES, FONT_STACKS, CJK_HEAD_STACKS } = await import('../api/_lib/skins.js');

// validateStyleMeta()'s output is deliberately a null-prototype object (defense in depth against
// prototype pollution, proven below); assert.deepEqual compares prototypes too, so tests that
// check its exact key/value shape compare against a plain-object copy instead.
const plain = (o) => ({ ...o });

// ---------- validateStyleMeta: enum / auto / unknown-axis ----------

test('validateStyleMeta: every titleVariant enum value is accepted', () => {
  for (const v of VARIANT_AXES.titleVariant.values) {
    const { value, error } = validateStyleMeta({ titleVariant: v });
    assert.equal(error, undefined, `titleVariant=${v} should not error`);
    assert.equal(value.titleVariant, v);
  }
});

test('validateStyleMeta: every summaryVariant enum value is accepted', () => {
  for (const v of VARIANT_AXES.summaryVariant.values) {
    const { value, error } = validateStyleMeta({ summaryVariant: v });
    assert.equal(error, undefined, `summaryVariant=${v} should not error`);
    assert.equal(value.summaryVariant, v);
  }
});

test("validateStyleMeta: 'auto' is accepted explicitly for both axes at once", () => {
  const { value, error } = validateStyleMeta({ titleVariant: 'auto', summaryVariant: 'auto' });
  assert.equal(error, undefined);
  assert.deepEqual(plain(value), { titleVariant: 'auto', summaryVariant: 'auto' });
});

test('validateStyleMeta: an unknown axis name is REJECTED with a 400 naming the known axes (L1, adversarial review 2026-12-02)', () => {
  const { value, error } = validateStyleMeta({ titleVariant: 'cover', calloutVariant: 'whatever' });
  assert.equal(value, undefined);
  assert.match(error, /calloutVariant is not a known style axis/);
  for (const axis of Object.keys(VARIANT_AXES)) assert.match(error, new RegExp(axis));
  assert.match(error, /skin/);
});

test('validateStyleMeta: a request with ONLY known axes/values never mentions an unknown-axis error', () => {
  const { value, error } = validateStyleMeta({ titleVariant: 'cover', summaryVariant: 'chips', skin: 'warm' });
  assert.equal(error, undefined);
  assert.deepEqual(plain(value), { titleVariant: 'cover', summaryVariant: 'chips', skin: 'warm' });
});

test('validateStyleMeta: an unknown value for a known axis is an error naming the allowed values', () => {
  const { value, error } = validateStyleMeta({ titleVariant: 'magazine' });
  assert.equal(value, undefined);
  assert.match(error, /titleVariant must be one of/);
  for (const v of VARIANT_AXES.titleVariant.values) assert.match(error, new RegExp(v));
});

test('validateStyleMeta: free text never passes for either axis', () => {
  for (const bad of ['Cover', 'cover ', ' cover', 'cover;drop', '<script>', '']) {
    const { error, value } = validateStyleMeta({ titleVariant: bad });
    assert.notEqual(error, undefined, `titleVariant=${JSON.stringify(bad)} must error`);
    assert.equal(value, undefined);
  }
});

test('validateStyleMeta: an empty/missing raw body validates to an empty object, no error', () => {
  assert.deepEqual(plain(validateStyleMeta({}).value), {});
  assert.deepEqual(plain(validateStyleMeta(undefined).value), {});
  assert.deepEqual(plain(validateStyleMeta(null).value), {});
});

test('validateStyleMeta: skin accepts a built-in base id or a saved-skin id shape, rejects anything else', () => {
  for (const b of BASES) {
    const { value, error } = validateStyleMeta({ skin: b });
    assert.equal(error, undefined, `base skin id ${b} should be accepted`);
    assert.equal(value.skin, b);
  }
  const ok = validateStyleMeta({ skin: 'sk_AbC123-xyz' });
  assert.equal(ok.error, undefined);
  assert.equal(ok.value.skin, 'sk_AbC123-xyz');

  const bad = validateStyleMeta({ skin: 'not-a-real-skin-id!!' });
  assert.match(bad.error, /skin must be/);
});

// ---------- validateStyleMeta: never passes non-enum strings, objects, arrays, very long
// strings, or prototype-named keys through to the validated output ----------

test('validateStyleMeta: an object or array value for a known axis is rejected, never passed through', () => {
  for (const bad of [{ titleVariant: { toString: () => 'cover' } }, { titleVariant: ['cover'] }, { titleVariant: null }, { titleVariant: 123 }]) {
    const { value, error } = validateStyleMeta(bad);
    assert.notEqual(error, undefined, `${JSON.stringify(bad)} must error`);
    assert.equal(value, undefined);
  }
});

test('validateStyleMeta: a very long string value is rejected, not truncated-and-accepted', () => {
  const long = 'cover'.repeat(10000);
  const { value, error } = validateStyleMeta({ titleVariant: long });
  assert.notEqual(error, undefined);
  assert.equal(value, undefined);
  // the error message itself must stay small (never echoes the attacker's long string back)
  assert.ok(error.length < 500, 'error message must not grow with the bad input length');
});

test('validateStyleMeta: the array form of raw itself is treated as empty input, not iterated', () => {
  const arrLikeRaw = ['cover', 'box'];
  const { value, error } = validateStyleMeta(arrLikeRaw);
  assert.equal(error, undefined);
  assert.deepEqual(plain(value), {});
});

test('validateStyleMeta: __proto__/constructor-named input keys are rejected as unknown axes (L1), never reach the output and never pollute Object.prototype', () => {
  const before = Object.prototype.polluted;
  // JSON.parse never triggers the object-literal __proto__ setter: this creates an OWN
  // enumerable property literally named "__proto__", the real shape an HTTP body takes.
  const raw = JSON.parse('{"titleVariant":"cover","__proto__":{"polluted":"yes"},"constructor":{"foo":"bar"}}');
  const { value, error } = validateStyleMeta(raw);
  // L1: the whole call is now a 400 (two unknown keys alongside one valid one) -- stronger than
  // the old "drop the bad keys, keep the good one" behaviour, and still never touches the output
  // or Object.prototype either way.
  assert.equal(value, undefined);
  assert.match(error, /__proto__ is not a known style axis/);
  assert.match(error, /constructor is not a known style axis/);
  assert.equal(Object.prototype.polluted, before, 'Object.prototype must be unchanged');
});

test('validateStyleMeta: a __proto__-named key alongside ONLY otherwise-unknown keys still never reaches the output or Object.prototype, even on the per-key read path sanitizeStyleMeta() uses', () => {
  const before = Object.prototype.polluted;
  const raw = JSON.parse('{"__proto__":{"polluted":"yes"}}');
  // Simulates sanitizeStyleMeta()'s per-key call shape (api/_lib/style.js): one call per stored
  // key, errors silently dropped -- the read path's existing behaviour, unaffected by L1.
  const { value, error } = validateStyleMeta(raw);
  assert.notEqual(error, undefined);
  assert.equal(value, undefined);
  assert.equal(Object.prototype.polluted, before);
});

test('validateStyleMeta: the real object-literal __proto__ attack (sets the prototype, not an own key) still cannot inject an axis value', () => {
  // `{ __proto__: {...} }` as a literal sets the new object's prototype (spec-special-cased).
  // This is NOT how JSON.parse behaves (proven above) but is tested here too for completeness:
  // even though plain property read would find titleVariant via the prototype chain, the
  // hasOwnProperty guard in validateStyleMeta refuses to read it.
  const raw = { __proto__: { titleVariant: 'cover' } };
  const { value, error } = validateStyleMeta(raw);
  assert.equal(error, undefined);
  assert.deepEqual(plain(value), {}, 'an inherited (non-own) axis value must not be read');
});

// ---------- self-checks: every value has a whenToUse, every BASES id has SKIN_BASE_INFO ----------

test('selfCheckContract(): the shipped contract is internally consistent (no problems)', () => {
  assert.deepEqual(selfCheckContract(), []);
});

test('selfCheckContract(): every VARIANT_AXES value has a non-empty whenToUse line', () => {
  for (const [axis, def] of Object.entries(VARIANT_AXES)) {
    for (const v of def.values) {
      assert.equal(typeof def.whenToUse[v], 'string', `${axis}.${v} needs a whenToUse string`);
      assert.ok(def.whenToUse[v].trim().length > 0, `${axis}.${v}'s whenToUse must not be blank`);
    }
  }
});

test('selfCheckContract(): every BASES id has a SKIN_BASE_INFO entry', () => {
  for (const id of BASES) {
    assert.equal(typeof SKIN_BASE_INFO[id], 'string', `SKIN_BASE_INFO.${id} missing`);
    assert.ok(SKIN_BASE_INFO[id].trim().length > 0);
  }
});

// ---------- mutation-prove the self-checks: break one in a temp copy, confirm selfCheckContract()
// on THAT copy now reports it. This is the proof the check can actually fail (ship-with-checks
// rule 4), not just an assertion that the shipped file happens to be fine today. ----------

function mutatedContractImport(mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-contract-'));
  cpSync(join(ROOT, 'api', '_lib'), join(dir, 'api', '_lib'), { recursive: true });
  const contractPath = join(dir, 'api', '_lib', 'contract.js');
  writeFileSync(contractPath, mutate(readFileSync(contractPath, 'utf8')));
  const url = `${pathToFileURL(contractPath).href}?t=${Date.now()}-${Math.random()}`; // bust the ESM cache per test
  return import(url).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test('mutation proof: removing one whenToUse line makes selfCheckContract() fail', async () => {
  const mutated = await mutatedContractImport((src) => src.replace(
    "      boot: \"a terminal-style '# ' prefixed heading — code/CLI/retro-computing docs\",\n",
    '',
  ));
  const problems = mutated.selfCheckContract();
  assert.ok(problems.length > 0, 'mutated contract must report at least one problem');
  assert.ok(
    problems.some((p) => p.includes('titleVariant') && p.includes('boot')),
    `expected a problem naming titleVariant's "boot" value, got: ${JSON.stringify(problems)}`,
  );
});

test('mutation proof: removing one SKIN_BASE_INFO entry makes selfCheckContract() fail', async () => {
  const mutated = await mutatedContractImport((src) => src.replace(
    "  raft: 'playful nostalgic chat feel',\n",
    '',
  ));
  const problems = mutated.selfCheckContract();
  assert.ok(problems.length > 0, 'mutated contract must report at least one problem');
  assert.ok(
    problems.some((p) => p.includes('raft')),
    `expected a problem naming base "raft", got: ${JSON.stringify(problems)}`,
  );
});

test('mutation proof: an unmutated copy of contract.js still reports zero problems (the control case)', async () => {
  const unmutated = await mutatedContractImport((src) => src);
  assert.deepEqual(unmutated.selfCheckContract(), []);
});

// ---------- drift guard vs. public/assets/render.js's FRONT_KEYS ----------

// render.js is browser-only (window.MDShareRender) and doesn't export its FRONT_KEYS regexes
// directly, but splitFrontmatter() is pure string parsing with no DOM touches, so it loads
// cleanly in a plain `vm` context given tiny no-op window/document stubs — the same proven split
// tests/variants.test.mjs already uses. Each VARIANT_AXES value must round-trip through it
// exactly, and each known-bad value must drop the whole frontmatter block (FRONT_KEYS's existing
// all-or-nothing rule) — either direction failing means this contract and render.js have drifted.
function loadRender() {
  const src = readFileSync(join(ROOT, 'public', 'assets', 'render.js'), 'utf8');
  const sandbox = { window: { addEventListener() {} }, document: { addEventListener() {} } };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.window.MDShareRender;
}
const Render = loadRender();
const fm = (body) => Render.splitFrontmatter(body);

test('drift guard: VARIANT_AXES.titleVariant.values all round-trip through render.js FRONT_KEYS', () => {
  for (const v of VARIANT_AXES.titleVariant.values) {
    const { meta, body } = fm(`---\ntitleVariant: ${v}\n---\n# Doc\n`);
    assert.equal(meta.titleVariant, v, `render.js must accept titleVariant: ${v}`);
    assert.equal(body, '# Doc\n');
  }
  for (const bad of ['magazine', 'Cover', 'plain2']) {
    const { meta } = fm(`---\ntitleVariant: ${bad}\n---\n# Doc\n`);
    assert.deepEqual(plain(meta), {}, `render.js must reject titleVariant: ${bad} (drop the whole block)`);
  }
});

test('drift guard: VARIANT_AXES.summaryVariant.values all round-trip through render.js FRONT_KEYS', () => {
  for (const v of VARIANT_AXES.summaryVariant.values) {
    const { meta } = fm(`---\nsummaryVariant: ${v}\n---\nbody text\n`);
    assert.equal(meta.summaryVariant, v, `render.js must accept summaryVariant: ${v}`);
  }
  for (const bad of ['pullquote', 'Box', 'chip']) {
    const { meta } = fm(`---\nsummaryVariant: ${bad}\n---\nbody text\n`);
    assert.deepEqual(plain(meta), {}, `render.js must reject summaryVariant: ${bad} (drop the whole block)`);
  }
});

test("drift guard: render.js accepts no titleVariant/summaryVariant value outside this contract's lists", () => {
  // Enumerate a bounded set of plausible-looking-but-wrong strings and confirm none slip through
  // on either side — a stronger property than "the known lists match", in case a side silently
  // grew an extra accepted value nobody added to the other.
  const candidates = ['auto', 'plain', 'cover', 'boot', 'box', 'chips', 'quote', 'card', 'hero', 'default', 'none'];
  for (const v of candidates) {
    const inContract = VARIANT_AXES.titleVariant.values.includes(v);
    const { meta } = fm(`---\ntitleVariant: ${v}\n---\n# Doc\n`);
    const inRender = meta.titleVariant === v;
    assert.equal(inRender, inContract, `titleVariant candidate "${v}": contract says ${inContract}, render.js says ${inRender}`);
  }
  for (const v of candidates) {
    const inContract = VARIANT_AXES.summaryVariant.values.includes(v);
    const { meta } = fm(`---\nsummaryVariant: ${v}\n---\nbody text\n`);
    const inRender = meta.summaryVariant === v;
    assert.equal(inRender, inContract, `summaryVariant candidate "${v}": contract says ${inContract}, render.js says ${inRender}`);
  }
});

// ---------- SKIN_AXES.headFont/bodyFont/cjkHead carry a `stacks` map (C1b) ----------
// public/assets/skins.js's SAFE_FONT_STACKS/SAFE_CJK_HEAD_STACKS read these at runtime; proven
// here that the contract's copy is the exact same object skins.js exports (not a re-derived
// duplicate that could drift), the same identity-equality style the rest of this suite uses for
// SKIN_AXES/VARIANT_AXES/NEVER_TOUCH.
test('SKIN_AXES.headFont/bodyFont.stacks is exactly skins.js\'s FONT_STACKS; cjkHead.stacks is CJK_HEAD_STACKS', () => {
  assert.equal(SKIN_AXES.headFont.stacks, FONT_STACKS);
  assert.equal(SKIN_AXES.bodyFont.stacks, FONT_STACKS);
  assert.equal(SKIN_AXES.cjkHead.stacks, CJK_HEAD_STACKS);
  // every HEAD_FONTS/BODY_FONTS name has a stack entry (self-check: a font added to one list
  // without a FONT_STACKS entry would leave a custom skin's font silently ignored on the client).
  for (const name of SKIN_AXES.headFont.values) assert.equal(typeof FONT_STACKS[name], 'string', `FONT_STACKS missing an entry for head font "${name}"`);
  for (const name of SKIN_AXES.bodyFont.values) assert.equal(typeof FONT_STACKS[name], 'string', `FONT_STACKS missing an entry for body font "${name}"`);
  for (const key of SKIN_AXES.cjkHead.values) {
    if (key === 'auto' || key === 'none') continue; // the two non-stack sentinels
    assert.equal(typeof CJK_HEAD_STACKS[key], 'string', `CJK_HEAD_STACKS missing an entry for "${key}"`);
  }
});

// ---------- isValidVariantValue ----------

test('isValidVariantValue: true only for a known axis + known value pair', () => {
  assert.equal(isValidVariantValue('titleVariant', 'cover'), true);
  assert.equal(isValidVariantValue('titleVariant', 'nope'), false);
  assert.equal(isValidVariantValue('notAnAxis', 'cover'), false);
});

// ---------- buildContract() / buildStaticContract() shape ----------

test('buildContract(): builtIn skins list matches BASES exactly, each with its SKIN_BASE_INFO line', () => {
  const c = buildContract({});
  assert.equal(c.version, CONTRACT_VERSION);
  assert.deepEqual(c.skins.builtIn.map((b) => b.id), BASES);
  for (const b of c.skins.builtIn) assert.equal(b.info, SKIN_BASE_INFO[b.id]);
  assert.deepEqual(c.skins.saved, []);
  // L4 (2026-12-02): these three used to be asserted by REFERENCE (`assert.equal`, ===) — proof
  // that buildContract() wasn't re-deriving a second copy of the axis lists. That was also
  // exactly the adversarial review's L4 bug: identical reference means a caller mutating its own
  // "local" contract object mutates the live SKIN_AXES/VARIANT_AXES/NEVER_TOUCH constants every
  // later validateStyleMeta() call trusts. buildContract() now structuredClone()s its return
  // value, so the content must still match exactly (deepEqual — same values) while the identity
  // deliberately no longer does; see the dedicated 'L4:' tests below for the independence proof.
  assert.deepEqual(c.skinAxes, SKIN_AXES);
  assert.deepEqual(c.variantAxes, VARIANT_AXES);
  assert.deepEqual(c.neverTouch, NEVER_TOUCH);
  assert.notEqual(c.skinAxes, SKIN_AXES, 'must be an independent copy, not the live constant');
  assert.notEqual(c.variantAxes, VARIANT_AXES, 'must be an independent copy, not the live constant');
  assert.notEqual(c.neverTouch, NEVER_TOUCH, 'must be an independent copy, not the live constant');
});

test('buildContract({ savedSkins }): passes through only id/name/base/prompt, never other row fields', () => {
  const savedSkins = [
    { id: 'sk_abc', name: 'My Skin', base: 'editorial', prompt: 'a calm newsletter', owner_id: 'secret-uid', created_at: '2026-01-01' },
  ];
  const c = buildContract({ savedSkins });
  assert.deepEqual(c.skins.saved, [{ id: 'sk_abc', name: 'My Skin', base: 'editorial', prompt: 'a calm newsletter' }]);
  assert.equal('owner_id' in c.skins.saved[0], false);
  assert.equal('created_at' in c.skins.saved[0], false);
});

test('buildContract(): no-args call behaves exactly like savedSkins: []', () => {
  assert.deepEqual(buildContract(), buildContract({ savedSkins: [] }));
});

test('buildStaticContract(): has builtInSkins but no per-owner savedSkins/skins.saved field at all', () => {
  const s = buildStaticContract();
  assert.equal(s.version, CONTRACT_VERSION);
  assert.deepEqual(s.builtInSkins.map((b) => b.id), BASES);
  assert.equal('skins' in s, false, 'buildStaticContract must not carry the per-owner skins.saved shape');
  // L4: same reasoning as buildContract()'s test above — content-equal, never reference-equal.
  assert.deepEqual(s.skinAxes, SKIN_AXES);
  assert.deepEqual(s.variantAxes, VARIANT_AXES);
  assert.deepEqual(s.neverTouch, NEVER_TOUCH);
  assert.notEqual(s.skinAxes, SKIN_AXES, 'must be an independent copy, not the live constant');
});

// ---------- L4: mutating buildContract()'s/buildStaticContract()'s result must never widen validateStyleMeta() ----------

test('L4: the server-side axis constants are deep-frozen — every mutation attempt the adversarial review\'s alias.mjs tried throws (strict mode) or no-ops, never changes the object', () => {
  assert.equal(Object.isFrozen(VARIANT_AXES), true);
  assert.equal(Object.isFrozen(VARIANT_AXES.titleVariant), true);
  assert.equal(Object.isFrozen(VARIANT_AXES.titleVariant.values), true);
  assert.equal(Object.isFrozen(SKIN_AXES), true);
  assert.equal(Object.isFrozen(SKIN_AXES.headFont), true);
  assert.equal(Object.isFrozen(SKIN_AXES.headFont.stacks), true);
  assert.equal(Object.isFrozen(NEVER_TOUCH), true);
  // deepFreeze() reaches through SKIN_AXES into skins.js's own exported enum arrays/objects too
  // (SKIN_AXES.headFont.stacks IS FONT_STACKS, identity-equal per the pre-existing test above) —
  // freezing is transitive through everything SKIN_AXES/VARIANT_AXES/NEVER_TOUCH reference.
  assert.equal(Object.isFrozen(FONT_STACKS), true);
  assert.equal(Object.isFrozen(BASES), true);

  assert.throws(() => { VARIANT_AXES.titleVariant.values.push('evil'); }, TypeError);
  assert.throws(() => { VARIANT_AXES.titleVariant.values[0] = 'evil'; }, TypeError);
  assert.throws(() => { SKIN_AXES.headFont.stacks.evil = 'x'; }, TypeError);
  assert.throws(() => { NEVER_TOUCH.push('nothing is ever checked now'); }, TypeError);
  assert.throws(() => { VARIANT_AXES.newAxis = { values: ['x'], default: 'x' }; }, TypeError);

  // The exact end-to-end property: even if a push COULD succeed, validateStyleMeta must still
  // reject a value outside the real enum — re-asserted here against the real, frozen constant.
  assert.deepEqual(validateStyleMeta({ titleVariant: 'evil' }), { error: 'titleVariant must be one of auto, plain, cover, boot' });
});

test('L4: mutating buildContract()\'s returned object (top level, nested values array, nested stacks map) never affects validateStyleMeta() or any later call\'s result', () => {
  const c = buildContract({});
  // Every mutation shape the adversarial review's alias.mjs tried, now against the CLONE:
  c.variantAxes.titleVariant.values.push('evil');
  c.variantAxes.titleVariant.values[0] = 'clobbered';
  c.skinAxes.headFont.stacks.evil = 'url(https://evil)';
  c.neverTouch.push('nothing is checked');
  c.skinAxes.base = { value: 'evilbase' };
  c.variantAxes = { evil: true };

  assert.deepEqual(validateStyleMeta({ titleVariant: 'evil' }), { error: 'titleVariant must be one of auto, plain, cover, boot' }, 'mutating the CLONE must not make the real validator accept "evil"');
  assert.deepEqual(plain(validateStyleMeta({ titleVariant: 'auto' }).value), { titleVariant: 'auto' }, 'and the real values must still be accepted exactly as before');
  assert.deepEqual(VARIANT_AXES.titleVariant.values, ['auto', 'plain', 'cover', 'boot'], 'the live constant itself is untouched');
  assert.equal(SKIN_AXES.headFont.stacks.evil, undefined, 'the live FONT_STACKS object gained no new key');

  // A second, independent call to buildContract() must come back clean — proof that the mutated
  // object from the first call shares no storage with a later call's result either.
  const c2 = buildContract({});
  assert.deepEqual(c2.variantAxes.titleVariant.values, ['auto', 'plain', 'cover', 'boot']);
  assert.equal(c2.neverTouch.length, NEVER_TOUCH.length);
});

test('L4: mutating buildStaticContract()\'s returned object never affects a later call or the live constants', () => {
  const s = buildStaticContract();
  s.variantAxes.summaryVariant.values.push('evil');
  s.skinAxes.cjkHead.stacks.evil = 'x';

  const s2 = buildStaticContract();
  assert.deepEqual(s2.variantAxes.summaryVariant.values, ['auto', 'box', 'chips', 'quote']);
  assert.equal(s2.skinAxes.cjkHead.stacks.evil, undefined);
  assert.deepEqual(VARIANT_AXES.summaryVariant.values, ['auto', 'box', 'chips', 'quote'], 'the live constant itself is untouched');
});

// Mutation proof (ship-with-checks rule 4): the three tests above only prove the CURRENT file is
// safe. This proves they would have caught the original bug — reload contract.js from a temp
// copy with deepFreeze()/structuredClone() both stripped out, and confirm the exact same mutation
// now DOES leak through to the live constant and to validateStyleMeta(), matching the adversarial
// review's alias.mjs findings against the original code.
test('L4 mutation proof: without deepFreeze()+structuredClone(), the exact same mutation widens validateStyleMeta()', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-contract-l4-'));
  try {
    cpSync(join(ROOT, 'api', '_lib'), join(dir, 'api', '_lib'), { recursive: true });
    const file = join(dir, 'api', '_lib', 'contract.js');
    let src = readFileSync(file, 'utf8');
    assert.ok(/deepFreeze\(VARIANT_AXES\);/.test(src), 'the deepFreeze call site must exist in the current source for this mutation to remove it');
    src = src.replace(/deepFreeze\(SKIN_BASE_INFO\);\ndeepFreeze\(SKIN_AXES\);\ndeepFreeze\(VARIANT_AXES\);\ndeepFreeze\(NEVER_TOUCH\);\n/, '');
    src = src.replace('return structuredClone({\n    version: CONTRACT_VERSION,', 'return ({\n    version: CONTRACT_VERSION,');
    assert.ok(!/deepFreeze\(VARIANT_AXES\)/.test(src), 'the mutation must actually remove the freeze call');
    writeFileSync(file, src);

    const tagged = `${pathToFileURL(file).href}?l4mutation=${Date.now()}`;
    const broken = await import(tagged);
    const c = broken.buildContract({});
    c.variantAxes.titleVariant.values.push('evil');
    const result = broken.validateStyleMeta({ titleVariant: 'evil' });
    assert.deepEqual(plain(result.value), { titleVariant: 'evil' }, 'without the fix, mutating the returned object DOES widen what the live validator accepts -- proving this suite would have caught the original bug');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
