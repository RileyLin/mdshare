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

// ============================================================================
// M1 (adversarial review C2b, 2026-12-02): applyTokens()'s `opts.skipColors` -- a saved skin's
// colour tokens are applied only when its theme matches; otherwise the base's own fonts/radius/
// motif/colour-field/card-shape still apply, but the custom colour properties are left alone so
// mdshare.css's own [data-theme="dark"] rules can supply them instead. Needs access to the SAME
// documentElement applyTokens() mutates, so this loader returns it alongside MDShareSkins
// (loadSkins() above only returns the latter).
// ============================================================================
function loadSkinsWithDom() {
  const docEl = makeDocEl();
  const sandbox = {
    window: { addEventListener() {}, MDShareState: null },
    document: { addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, createElement: fakeEl, documentElement: docEl, title: '' },
    addEventListener() {},
    innerHeight: 800,
    scrollY: 0,
    requestAnimationFrame() {},
  };
  sandbox.window.document = sandbox.document;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox);
  return { skins: sandbox.window.MDShareSkins, docEl };
}
const TOKENS = { paper: '#fbf7f2', ink: '#1d1a17', accent: '#9c2b4e', sans: "'Inter', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif", radius: '8px', motif: 'numerals' };

test('M1: applyTokens(tokens, backdrop) with no third argument is byte-for-byte unchanged -- every colour AND every non-colour property applies (every existing caller passes no opts)', () => {
  const { skins, docEl } = loadSkinsWithDom();
  skins.applyTokens(TOKENS, 'none');
  assert.equal(docEl.style.props['--paper'], '#fbf7f2');
  assert.equal(docEl.style.props['--ink'], '#1d1a17');
  assert.equal(docEl.style.props['--accent'], '#9c2b4e');
  assert.equal(docEl.style.props['--sans'], "'Inter', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif");
  assert.equal(docEl.style.props['--radius'], '8px');
  assert.equal(docEl.getAttribute('data-motif'), 'numerals');
});

test('M1: applyTokens(tokens, backdrop, { skipColors: true }) applies fonts/radius/motif but none of the CUSTOM_COLOR_KEYS custom properties', () => {
  const { skins, docEl } = loadSkinsWithDom();
  skins.applyTokens(TOKENS, 'none', { skipColors: true });
  assert.equal(docEl.style.props['--paper'], undefined, 'no --paper custom property at all -- mdshare.css\'s own theme rule must be free to supply it');
  assert.equal(docEl.style.props['--ink'], undefined);
  assert.equal(docEl.style.props['--accent'], undefined);
  // Everything else from the SAME tokens object still applies -- a reader in the "wrong" theme
  // for this skin still gets its fonts/radius/motif, just not a colour palette that would fight
  // the theme they actually chose.
  assert.equal(docEl.style.props['--sans'], "'Inter', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif");
  assert.equal(docEl.style.props['--radius'], '8px');
  assert.equal(docEl.getAttribute('data-motif'), 'numerals');
});

test('M1: applyTokens() always clears every custom colour property FIRST, even with skipColors -- no colour from a PREVIOUS call survives into this one', () => {
  const { skins, docEl } = loadSkinsWithDom();
  skins.applyTokens(TOKENS, 'none'); // first: full colours applied
  assert.equal(docEl.style.props['--paper'], '#fbf7f2');
  skins.applyTokens(TOKENS, 'none', { skipColors: true }); // switch to the same skin, now mismatched
  assert.equal(docEl.style.props['--paper'], undefined, 'a colour set by an EARLIER call must not linger once skipColors is requested');
});

test('M1: applyTokens(null, ...) still clears every custom property regardless of skipColors (the existing "back to the active skin\'s own CSS" behaviour, unchanged)', () => {
  const { skins, docEl } = loadSkinsWithDom();
  skins.applyTokens(TOKENS, 'none');
  skins.applyTokens(null, 'none', { skipColors: true });
  assert.equal(docEl.style.props['--paper'], undefined);
  assert.equal(docEl.style.props['--sans'], undefined);
  assert.equal(docEl.getAttribute('data-motif'), null);
});

test('M1 mutation proof: removing the skipColors guard applies the colour tokens regardless of the flag', () => {
  const OLD = "if (!skipColors) CUSTOM_COLOR_KEYS.forEach(function (k) { var v = tokens[k]; if (typeof v === 'string' && SAFE_HEX.test(v)) s.setProperty('--' + k, v.toLowerCase()); });";
  const NEW = "CUSTOM_COLOR_KEYS.forEach(function (k) { var v = tokens[k]; if (typeof v === 'string' && SAFE_HEX.test(v)) s.setProperty('--' + k, v.toLowerCase()); });";
  assert.equal(SRC.split(OLD).length - 1, 1, 'the exact skipColors guard line must exist once in the current source for this mutation to target it');
  const mutated = SRC.replace(OLD, NEW);
  assert.notEqual(mutated, SRC);
  const docEl = makeDocEl();
  const sandbox = {
    window: { addEventListener() {}, MDShareState: null },
    document: { addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, createElement: fakeEl, documentElement: docEl, title: '' },
    addEventListener() {},
    innerHeight: 800,
    scrollY: 0,
    requestAnimationFrame() {},
  };
  sandbox.window.document = sandbox.document;
  vm.createContext(sandbox);
  vm.runInContext(mutated, sandbox);
  sandbox.window.MDShareSkins.applyTokens(TOKENS, 'none', { skipColors: true });
  assert.equal(docEl.style.props['--paper'], '#fbf7f2', 'without the guard, skipColors has no effect -- the exact M1 regression (a saved skin\'s colours always applied regardless of the reader\'s theme)');
});
