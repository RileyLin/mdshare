// tests/variants.test.mjs — component variants (layer 2, 2026-12-02): titleVariant/summaryVariant
// frontmatter keys. public/assets/render.js is browser-only (window.MDShareRender), but
// splitFrontmatter() is pure string parsing with no DOM touches outside its own function body, so
// it loads cleanly in a plain `vm` context given tiny no-op window/document stubs (proven here,
// not assumed) — the DOM-dependent half (chips/quote restructuring the real .md-summary node,
// title variant CSS) is covered by e2e/run.mjs's real-Chromium features instead, same split the
// rest of this file's sibling tests (skins.test.mjs server logic vs run.mjs browser behaviour) use.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(join(ROOT, 'public', 'assets', 'render.js'), 'utf8');

function loadRender() {
  const sandbox = { window: { addEventListener() {} }, document: { addEventListener() {} } };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox);
  return sandbox.window.MDShareRender;
}
const R = loadRender();
const fm = (body) => R.splitFrontmatter(body);

// L6: loads render.js with `window.MDShareContract` pre-set by a snippet of source text run IN
// THE SAME vm REALM before render.js's own code (never an object constructed in THIS file's own
// Node realm and passed in -- a plain object literal from a different realm has a DIFFERENT
// Object.prototype identity, which would make the real production case -- same-document,
// same-realm -- untestable here). This mirrors exactly how contract.generated.js's own
// `window.MDShareContract = {...}` assignment and render.js's own `<script>` tag both execute in
// the one document realm in production.
function loadRenderWithContract(contractSetupSrc) {
  const sandbox = { window: { addEventListener() {} }, document: { addEventListener() {} } };
  vm.createContext(sandbox);
  vm.runInContext(`${contractSetupSrc}\n${SRC}`, sandbox);
  return sandbox.window.MDShareRender;
}

test('FRONT_KEYS: titleVariant accepts auto/plain/cover/boot', () => {
  for (const v of ['auto', 'plain', 'cover', 'boot']) {
    const { meta, body } = fm(`---\ntitleVariant: ${v}\n---\n# Doc\n`);
    assert.equal(meta.titleVariant, v, `titleVariant: ${v} parses`);
    assert.equal(body, '# Doc\n', 'the frontmatter block itself is stripped from the body');
  }
});

test('FRONT_KEYS: summaryVariant accepts auto/box/chips/quote', () => {
  for (const v of ['auto', 'box', 'chips', 'quote']) {
    const { meta } = fm(`---\nsummaryVariant: ${v}\n---\nbody text\n`);
    assert.equal(meta.summaryVariant, v, `summaryVariant: ${v} parses`);
  }
});

test('FRONT_KEYS: titleVariant and summaryVariant combine with each other and with existing keys in one block', () => {
  const { meta, body } = fm('---\nskin: terminal\naccent: teal\ntitleVariant: boot\nsummaryVariant: chips\n---\n# T\n');
  assert.equal(JSON.stringify(meta), JSON.stringify({ skin: 'terminal', accent: 'teal', titleVariant: 'boot', summaryVariant: 'chips' }));
  assert.equal(body, '# T\n');
});

test("FRONT_KEYS: 'auto' is accepted explicitly (not just by omission) and round-trips as the literal string, so callers can tell \"author wrote auto\" from \"author wrote nothing\" if they ever need to", () => {
  assert.equal(fm('---\ntitleVariant: auto\n---\nx').meta.titleVariant, 'auto');
  assert.equal(fm('---\nsummaryVariant: auto\n---\nx').meta.summaryVariant, 'auto');
});

test('FRONT_KEYS: an omitted titleVariant/summaryVariant key is simply absent from meta (the "no frontmatter at all" / "other keys only" case) — the auto fallback a reader without these keys depends on', () => {
  const noFm = fm('# Just a title\n\ntext');
  assert.equal(Object.keys(noFm.meta).length, 0);
  const otherKeysOnly = fm('---\nskin: warm\n---\n# T\n');
  assert.equal(otherKeysOnly.meta.titleVariant, undefined);
  assert.equal(otherKeysOnly.meta.summaryVariant, undefined);
});

test('FRONT_KEYS: an unknown titleVariant value drops the WHOLE frontmatter block (existing all-or-nothing rule, unchanged) — the block renders as plain text/hr, not a thrown error and not a partial meta', () => {
  const { meta, body } = fm('---\ntitleVariant: magazine\n---\n# T\n');
  assert.equal(Object.keys(meta).length, 0, 'no partial meta leaks through for the keys that WERE valid');
  assert.equal(body, '---\ntitleVariant: magazine\n---\n# T\n', 'the raw block, dashes included, is left as ordinary body text');
});

test('FRONT_KEYS: an unknown summaryVariant value likewise drops the whole block, even when paired with an otherwise-valid skin key', () => {
  const { meta, body } = fm('---\nskin: warm\nsummaryVariant: metrics\n---\n# T\n');
  assert.equal(Object.keys(meta).length, 0);
  assert.match(body, /^---\n/);
});

test('FRONT_KEYS: injection-shaped values for the two new keys are rejected the same way a bad accent/skin value already is (no new bypass introduced)', () => {
  for (const bad of ['PLAIN', 'plain ', 'plain; drop table', '<script>', '../../etc', '']) {
    const { meta } = fm(`---\ntitleVariant: ${bad || 'x'}\n---\n# T\n`);
    if (bad === 'plain') continue;
    assert.ok(!('titleVariant' in meta) || meta.titleVariant === 'plain', `rejected or safely parsed: ${JSON.stringify(bad)}`);
  }
});

test('camelCase key support: widening the per-line key regex from lowercase-only to a-zA-Z does not let an unknown camelCase key through FRONT_KEYS (titleVariant/summaryVariant are the only two added, not a blanket allow)', () => {
  const { meta, body } = fm('---\nsomeNewVariant: plain\n---\n# T\n');
  assert.equal(Object.keys(meta).length, 0, 'an unrecognised key (camelCase or not) still drops the whole block — FRONT_KEYS, not the key-shape regex, is the allowlist');
  assert.match(body, /^---\n/);
});

// Adversarial review L1 (2026-12-02): a frontmatter key spelled like an Object.prototype member
// (constructor/toString/hasOwnProperty/valueOf/isPrototypeOf) used to resolve `FRONT_KEYS[kv[1]]`
// to the INHERITED prototype member via bare bracket access instead of "not a key in this map",
// which is always truthy and never a RegExp, so `.test()` on it threw and blanked the whole page
// (reproduced against production ef69534 too — this is not new in C1b, see
// contract/adversarial-c1-tools/vmfm.cjs and ADVERSARIAL-REVIEW-C1.md's L1). Fixed with an
// Object.prototype.hasOwnProperty.call() guard in both splitFrontmatter's own lookup and
// frontKeyRegex's internal FRONT_KEYS/variantAxes lookups.
test('L1: a frontmatter key named after an Object.prototype member is treated as simply unknown, never thrown, and drops the whole block like any other bad key', () => {
  for (const name of ['constructor', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf']) {
    const md = `---\n${name}: x\n---\n# Doc\n\nvisible text\n`;
    let result;
    assert.doesNotThrow(() => { result = fm(md); }, `frontmatter key "${name}" must not throw`);
    assert.equal(Object.keys(result.meta).length, 0, `"${name}" is not a recognised key — no partial meta`);
    assert.equal(result.body, md, 'the whole block (and the rest of the document) is left as plain body text, same as any other unknown key — #content is never blanked');
  }
});

// Mutation proof (ship-with-checks rule 4): the test above only proves the CURRENT file is safe.
// This proves the test itself would have caught the bug — patch the live source back to the bare
// `FRONT_KEYS[kv[1]]` lookup this fix replaced, reload it in a fresh vm context, and confirm it
// throws on the exact same input the test above exercises.
test('L1 mutation proof: reverting the hasOwnProperty guard makes the "constructor" case throw again', () => {
  const broken = SRC.replace(
    "if (!kv || !Object.prototype.hasOwnProperty.call(FRONT_KEYS, kv[1]) || !frontKeyRegex(kv[1]).test(kv[2])) return { meta: {}, body: md };",
    'if (!kv || !FRONT_KEYS[kv[1]] || !frontKeyRegex(kv[1]).test(kv[2])) return { meta: {}, body: md };',
  );
  assert.notEqual(broken, SRC, 'the string this mutation targets must actually exist in the current source');
  const sandbox = { window: { addEventListener() {} }, document: { addEventListener() {} } };
  vm.createContext(sandbox);
  vm.runInContext(broken, sandbox);
  const brokenR = sandbox.window.MDShareRender;
  // The thrown error comes from a SEPARATE vm realm, so it is not `instanceof` this file's own
  // TypeError (a different constructor object with the same name) -- match by name/message
  // instead of the class identity assert.throws()'s second argument would otherwise check.
  assert.throws(
    () => brokenR.splitFrontmatter('---\nconstructor: x\n---\n# Doc\n\nvisible text\n'),
    (err) => err && err.constructor && err.constructor.name === 'TypeError',
    'reverting the hasOwnProperty guard at the splitFrontmatter call site alone reopens the bug: FRONT_KEYS.constructor is truthy (the inherited Object constructor), so the short-circuit never reaches frontKeyRegex -- which, with the OTHER half of this fix still in place, now returns null instead of the inherited member, and `.test()` on null throws just as surely as the original `.test is not a function` did',
  );
});

// ---------- L6: DOM clobbering of window.MDShareContract must never reach frontKeyRegex ----------

test('L6: a real, same-realm contract object is read correctly (sanity: the capture itself works, not just the rejection path)', () => {
  const contractJson = JSON.stringify({ version: '2026-12-02.1', variantAxes: { titleVariant: { values: ['auto', 'onlyThis'] } } });
  const Rc = loadRenderWithContract(`window.MDShareContract = ${contractJson};`);
  const { meta: acceptOnlyThis } = Rc.splitFrontmatter('---\ntitleVariant: onlyThis\n---\n# T\n');
  assert.equal(acceptOnlyThis.titleVariant, 'onlyThis', 'the captured contract\'s own value must be accepted');
  const { meta: rejectPlain } = Rc.splitFrontmatter('---\ntitleVariant: plain\n---\n# T\n');
  assert.equal(Object.keys(rejectPlain).length, 0, 'a value NOT in this contract (but in the literal fallback regex) must be rejected -- proves the contract, not the fallback, is actually driving this');
});

test('L6: a DOM-clobbering-shaped value (wrong prototype, even with a version string) at load time is rejected -- falls back to the literal regexes', () => {
  // Object.create(FakeNode.prototype) has a DIFFERENT prototype than this vm realm's own
  // Object.prototype, the same way a real HTMLFormElement/HTMLCollection does -- the exact shape
  // DOM-clobbering produces (contract/adversarial-c1-tools/clobber.mjs).
  const setup = `
    function FakeNode() {}
    window.MDShareContract = Object.create(FakeNode.prototype);
    window.MDShareContract.version = '2026-12-02.1';
    window.MDShareContract.variantAxes = { titleVariant: { values: ['auto', 'stolen'] } };
  `;
  const Rc = loadRenderWithContract(setup);
  const { meta: rejectStolen } = Rc.splitFrontmatter('---\ntitleVariant: stolen\n---\n# T\n');
  assert.equal(Object.keys(rejectStolen).length, 0, 'a value only the clobbering object would have allowed must be rejected');
  const { meta: acceptFallback } = Rc.splitFrontmatter('---\ntitleVariant: boot\n---\n# T\n');
  assert.equal(acceptFallback.titleVariant, 'boot', 'the literal FRONT_KEYS fallback must still work exactly as if there were no contract at all');
});

test('L6: a plain object missing the version field at load time is rejected the same way (not just "any plain object passes")', () => {
  const Rc = loadRenderWithContract("window.MDShareContract = { variantAxes: { titleVariant: { values: ['auto', 'stolen'] } } };");
  const { meta } = Rc.splitFrontmatter('---\ntitleVariant: stolen\n---\n# T\n');
  assert.equal(Object.keys(meta).length, 0, 'no version string means "not the real contract", regardless of prototype');
});

test('L6: clobbering window.MDShareContract AFTER this script has already loaded has zero effect -- the capture happened once, at load time', () => {
  const contractJson = JSON.stringify({ version: '2026-12-02.1', variantAxes: { titleVariant: { values: ['auto', 'onlyThis'] } } });
  const sandbox = { window: { addEventListener() {} }, document: { addEventListener() {} } };
  vm.createContext(sandbox);
  vm.runInContext(`window.MDShareContract = ${contractJson};\n${SRC}`, sandbox);
  const Rc = sandbox.window.MDShareRender;
  // Simulate the document's own content being inserted into the DOM AFTER render.js has already
  // run (the real sequence: this script's top-level code runs first; #content is populated
  // later), clobbering the global the same way a <form id="MDShareContract"> would.
  vm.runInContext("window.MDShareContract = { nodeName: 'FORM', length: 0 };", sandbox);
  const { meta } = Rc.splitFrontmatter('---\ntitleVariant: onlyThis\n---\n# T\n');
  assert.equal(meta.titleVariant, 'onlyThis', 'the LATER clobbering assignment must not un-capture what was already read at load time');
});

// Mutation proof (ship-with-checks rule 4): the tests above only prove the CURRENT file rejects a
// clobbering shape. This proves they would have caught the original bug -- revert
// MDShareContractCaptured's guard to a bare, always-trusting read and confirm the clobbering case
// now DOES leak the stolen value through.
test('L6 mutation proof: removing the prototype/version guard lets a clobbering-shaped object widen what render.js accepts', () => {
  const GUARDED = `var MDShareContractCaptured = (function () {
    var c = window.MDShareContract;
    if (!c || typeof c !== 'object' || Object.getPrototypeOf(c) !== Object.prototype) return null;
    if (typeof c.version !== 'string' || !c.version) return null;
    return c;
  }());`;
  const UNGUARDED = 'var MDShareContractCaptured = window.MDShareContract;';
  assert.ok(SRC.includes(GUARDED), 'the exact guarded capture must exist in the current source for this mutation to target it');
  const broken = SRC.replace(GUARDED, UNGUARDED);
  assert.notEqual(broken, SRC);

  const setup = `
    function FakeNode() {}
    window.MDShareContract = Object.create(FakeNode.prototype);
    window.MDShareContract.version = '2026-12-02.1';
    window.MDShareContract.variantAxes = { titleVariant: { values: ['auto', 'stolen'] } };
  `;
  const sandbox = { window: { addEventListener() {} }, document: { addEventListener() {} } };
  vm.createContext(sandbox);
  vm.runInContext(`${setup}\n${broken}`, sandbox);
  const brokenR = sandbox.window.MDShareRender;
  const { meta } = brokenR.splitFrontmatter('---\ntitleVariant: stolen\n---\n# T\n');
  assert.equal(meta.titleVariant, 'stolen', 'without the guard, the clobbering-shaped object\'s value leaks through -- proving this suite would have caught the original bug');
});
