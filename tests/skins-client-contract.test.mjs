// tests/skins-client-contract.test.mjs — L6 (adversarial review, 2026-12-02): DOM clobbering of
// window.MDShareContract, for public/assets/skins.js's SAFE_* allow-lists (the client-side half
// of the same fix tests/variants.test.mjs proves for render.js's frontKeyRegex()). skins.js reads
// window.MDShareContract through contractSkinValues()/contractStacks(), which are each called
// exactly once, at module top level, to compute the SAFE_* vars -- this file proves that one read
// is itself guarded (rejects a clobbering shape even though, by call-timing alone, a clobbering
// element couldn't yet exist at that exact moment) and that it happens through the same captured
// local pattern render.js uses, not a second, divergent implementation of the same idea.
//
// skins.js is browser-only (depends on `document`/`window`/`addEventListener` at its own top
// level, e.g. the terminal status-line scroll listener) -- loaded here in a `vm` context with
// minimal stubs, same technique tests/variants.test.mjs already uses for render.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(join(ROOT, 'public', 'assets', 'skins.js'), 'utf8');

function makeDocEl() {
  const attrs = {};
  return {
    style: { props: {}, setProperty(k, v) { this.props[k] = v; }, removeProperty(k) { delete this.props[k]; } },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    setAttribute(k, v) { attrs[k] = v; },
    removeAttribute(k) { delete attrs[k]; },
  };
}
function fakeEl() {
  return { style: {}, classList: { add() {}, remove() {} }, setAttribute() {}, appendChild() {}, querySelector() { return null; }, remove() {} };
}

// contractSetupSrc runs IN THE SAME vm realm, before skins.js -- never an object built in this
// test file's own Node realm and passed in, which would have a different (foreign-realm)
// Object.prototype identity and make the real same-document production case untestable (the
// exact mistake a first draft of this file made; caught by manually checking the result before
// writing the assertions).
function loadSkins(contractSetupSrc = '') {
  const sandbox = {
    window: { addEventListener() {}, MDShareState: null },
    document: { addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, createElement: fakeEl, documentElement: makeDocEl(), title: '' },
    addEventListener() {},
    innerHeight: 800,
    scrollY: 0,
    requestAnimationFrame() {},
  };
  sandbox.window.document = sandbox.document;
  vm.createContext(sandbox);
  vm.runInContext(`${contractSetupSrc}\n${SRC}`, sandbox);
  return sandbox.window.MDShareSkins;
}

const REAL_CONTRACT = {
  version: '2026-12-02.1',
  skinAxes: {
    motif: { values: ['auto', 'none', 'onlyThisMotif'] },
    headFont: { values: ['OnlyThisFont'], stacks: { OnlyThisFont: "'OnlyThisFont', sans-serif" } },
  },
};
const realSetup = `window.MDShareContract = ${JSON.stringify(REAL_CONTRACT)};`;

test('L6: a real, same-realm contract object drives SAFE_MOTIFS/SAFE_FONT_STACKS (sanity: the capture itself works)', () => {
  const S = loadSkins(realSetup);
  // Arrays crossing from the vm realm carry THAT realm's Array.prototype, which deepStrictEqual
  // (assert.deepEqual under node:assert/strict) treats as a mismatch even with identical
  // contents -- spreading into a literal here rebuilds the array using THIS file's own realm.
  assert.deepEqual([...S.SAFE_MOTIFS], ['none', 'onlyThisMotif']);
  assert.deepEqual([...S.SAFE_FONT_STACKS], ["'OnlyThisFont', sans-serif"]);
});

test('L6: a DOM-clobbering-shaped value (wrong prototype, even with a version string) at load time is rejected -- falls back to the literal FALLBACK_* lists', () => {
  const setup = `
    function FakeNode() {}
    window.MDShareContract = Object.create(FakeNode.prototype);
    window.MDShareContract.version = '2026-12-02.1';
    window.MDShareContract.skinAxes = { motif: { values: ['auto', 'stolen'] } };
  `;
  const S = loadSkins(setup);
  assert.ok(!S.SAFE_MOTIFS.includes('stolen'), 'a value only the clobbering object would have allowed must not reach SAFE_MOTIFS');
  assert.deepEqual([...S.SAFE_MOTIFS].sort(), ['bubble', 'corner-mark', 'none', 'numerals', 'prompt', 'rule-marks', 'seal'].sort(), 'falls back to the literal FALLBACK_MOTIFS exactly as if there were no contract at all');
});

test('L6: a plain object missing the version field at load time is rejected the same way', () => {
  const S = loadSkins("window.MDShareContract = { skinAxes: { motif: { values: ['auto', 'stolen'] } } };");
  assert.ok(!S.SAFE_MOTIFS.includes('stolen'));
});

test('L6: clobbering window.MDShareContract AFTER this script has already loaded has zero effect -- SAFE_* were computed once, at load time', () => {
  const sandbox = {
    window: { addEventListener() {}, MDShareState: null },
    document: { addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, createElement: fakeEl, documentElement: makeDocEl(), title: '' },
    addEventListener() {},
    innerHeight: 800,
    scrollY: 0,
    requestAnimationFrame() {},
  };
  sandbox.window.document = sandbox.document;
  vm.createContext(sandbox);
  vm.runInContext(`${realSetup}\n${SRC}`, sandbox);
  // Simulate the document's own content landing in the DOM AFTER skins.js has already computed
  // SAFE_MOTIFS -- the real sequence (this script's top-level code runs first; #content is
  // populated later by render.js) -- clobbering the global the same way a named form element would.
  vm.runInContext("window.MDShareContract = { nodeName: 'FORM', length: 0 };", sandbox);
  assert.deepEqual([...sandbox.window.MDShareSkins.SAFE_MOTIFS], ['none', 'onlyThisMotif'], 'the LATER clobbering assignment must not change SAFE_MOTIFS, which was already computed at load time');
});

// Mutation proof (ship-with-checks rule 4): the tests above only prove the CURRENT file rejects a
// clobbering shape. This reverts MDShareContractCaptured's guard to a bare, always-trusting read
// and confirms the clobbering case now DOES leak the stolen value through SAFE_MOTIFS.
test('L6 mutation proof: removing the prototype/version guard lets a clobbering-shaped object widen SAFE_MOTIFS', () => {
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
    window.MDShareContract.skinAxes = { motif: { values: ['auto', 'stolen'] } };
  `;
  const sandbox = {
    window: { addEventListener() {}, MDShareState: null },
    document: { addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, createElement: fakeEl, documentElement: makeDocEl(), title: '' },
    addEventListener() {},
    innerHeight: 800,
    scrollY: 0,
    requestAnimationFrame() {},
  };
  sandbox.window.document = sandbox.document;
  vm.createContext(sandbox);
  vm.runInContext(`${setup}\n${broken}`, sandbox);
  assert.ok(sandbox.window.MDShareSkins.SAFE_MOTIFS.includes('stolen'), 'without the guard, the clobbering-shaped object\'s value leaks through -- proving this suite would have caught the original bug');
});
