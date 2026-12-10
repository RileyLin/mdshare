// tests/press.test.mjs — the "press" skin's own pure colour math (public/assets/press.js),
// loaded in a `vm` context the same way tests/skins-client-contract.test.mjs already loads
// public/assets/skins.js — press.js is browser-only (document/window at call time) but its
// colour-derivation functions take plain numbers/strings and need no DOM at all, so this proves
// the actual contrast math works without needing a real canvas/image anywhere (the DOM-dependent
// half — sampleAverageRgb(), reading real pixels off a real <img> — is covered by the e2e feature
// 'press-skin' instead, where a real browser and a real uploaded image exist).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(join(ROOT, 'public', 'assets', 'press.js'), 'utf8');

function loadPress() {
  const sandbox = { window: {}, document: { documentElement: { style: { setProperty() {}, removeProperty() {} } } }, addEventListener() {}, removeEventListener() {} };
  sandbox.window.document = sandbox.document;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox);
  return sandbox.window.MDSharePress;
}

test('press.js defines window.MDSharePress with the expected pure-function surface', () => {
  const P = loadPress();
  assert.equal(typeof P.sync, 'function');
  assert.equal(typeof P.teardown, 'function');
  assert.equal(typeof P.deriveFromAverage, 'function');
  assert.equal(typeof P.deriveCoverInk, 'function');
  assert.equal(typeof P.deriveCoverInkForBg, 'function');
  assert.equal(typeof P.isSafeCoverUrl, 'function');
  assert.equal(typeof P.contrastRatio, 'function');
});

test('deriveFromAverage: a vivid cover colour (Prince of Persia blue, measurements.md §4) resolves to a bg/accent pair that passes AA against BOTH the static light paper and card', () => {
  const P = loadPress();
  const t = P.deriveFromAverage({ r: 0x23, g: 0x28, b: 0xa0 }, false);
  assert.match(t.bg, /^#[0-9a-f]{6}$/);
  assert.match(t.accent, /^#[0-9a-f]{6}$/);
  assert.ok(P.contrastRatio(t.accent, '#f3efe4') >= 4.5, `accent vs static light paper >= 4.5:1 (got ${P.contrastRatio(t.accent, '#f3efe4')})`);
  assert.ok(P.contrastRatio(t.accent, '#fffdf8') >= 4.5, `accent vs static light card >= 4.5:1 (got ${P.contrastRatio(t.accent, '#fffdf8')})`);
  assert.ok(P.contrastRatio(t.accentInk, '#f3efe4') >= 6.5, `accentInk (used as text colour) is pushed even further, >= 6.5:1 (got ${P.contrastRatio(t.accentInk, '#f3efe4')})`);
});

test('deriveFromAverage: a pale, low-contrast cover (Dream Machine sky, measurements.md §4) still produces a contrast-safe accent, never a near-white-on-white failure', () => {
  const P = loadPress();
  const t = P.deriveFromAverage({ r: 0xe2, g: 0xe9, b: 0xf0 }, false);
  assert.ok(P.contrastRatio(t.accent, '#f3efe4') >= 4.5, `even a pale cover still derives a readable accent (got ${P.contrastRatio(t.accent, '#f3efe4')})`);
});

test('deriveFromAverage: dark theme gets its own static surface pair, same contrast floor', () => {
  const P = loadPress();
  const t = P.deriveFromAverage({ r: 0x8a, g: 0x6d, b: 0x3b }, true);
  assert.ok(P.contrastRatio(t.accent, '#17130f') >= 4.5, `accent vs static dark paper >= 4.5:1 (got ${P.contrastRatio(t.accent, '#17130f')})`);
  assert.ok(P.contrastRatio(t.accent, '#221b14') >= 4.5, `accent vs static dark card >= 4.5:1 (got ${P.contrastRatio(t.accent, '#221b14')})`);
});

test('deriveFromAverage: every possible 8-bit-channel average (a coarse sweep) always derives an AA-safe accent -- not just the two measured examples above', () => {
  const P = loadPress();
  let worst = Infinity;
  for (let r = 0; r <= 255; r += 17) {
    for (let g = 0; g <= 255; g += 17) {
      for (let b = 0; b <= 255; b += 51) {
        const t = P.deriveFromAverage({ r, g, b }, false);
        worst = Math.min(worst, P.contrastRatio(t.accent, '#f3efe4'), P.contrastRatio(t.accent, '#fffdf8'));
      }
    }
  }
  assert.ok(worst >= 4.5, `worst-case accent contrast across the sweep was ${worst}:1, must be >= 4.5:1`);
});

test('deriveCoverInk: picks whichever of cream/near-black ink actually contrasts better with the sampled colour, not a fixed choice', () => {
  const P = loadPress();
  const onDark = P.deriveCoverInk({ r: 10, g: 10, b: 12 });
  const onLight = P.deriveCoverInk({ r: 245, g: 242, b: 230 });
  assert.notEqual(onDark, onLight, 'a near-black cover and a near-white cover must not pick the same ink colour');
  assert.ok(P.contrastRatio(onDark, '#0a0a0c') > P.contrastRatio(onLight, '#0a0a0c'), 'the ink chosen for a dark cover must be the better-contrasting one');
});

// Round 2 (press-2026-12-09b, jacket redesign): title/meta/deck/byline now sit on the flat
// --press-bg tint, never directly on the photo -- deriveCoverInkForBg is the function that
// actually feeds skins-press.css's --press-cover-ink in that new layout.
test('deriveCoverInkForBg: the ink it returns always passes WCAG AA (>=4.5:1) against the ACTUAL --press-bg tint derived from the same photo average -- not just against the raw photo average deriveCoverInk alone checks', () => {
  const P = loadPress();
  let worst = Infinity;
  for (let r = 0; r <= 255; r += 17) {
    for (let g = 0; g <= 255; g += 17) {
      for (let b = 0; b <= 255; b += 51) {
        for (const isDark of [false, true]) {
          const ink = P.deriveCoverInkForBg({ r, g, b }, isDark);
          const bg = P.deriveFromAverage({ r, g, b }, isDark).bg;
          worst = Math.min(worst, P.contrastRatio(ink, bg));
        }
      }
    }
  }
  assert.ok(worst >= 4.5, `worst-case ink-vs-bg contrast across the sweep was ${worst}:1, must be >= 4.5:1`);
});

test('deriveCoverInkForBg: a near-black cover average (round-1 PROGRESS.md\'s own worst case, e.g. a black-ink-on-orange illustration) still passes AA against its own derived --press-bg, not just barely under it', () => {
  const P = loadPress();
  const ink = P.deriveCoverInkForBg({ r: 6, g: 4, b: 3 }, false);
  const bg = P.deriveFromAverage({ r: 6, g: 4, b: 3 }, false).bg;
  assert.ok(P.contrastRatio(ink, bg) >= 4.5, `near-black cover: ink ${ink} vs bg ${bg} = ${P.contrastRatio(ink, bg)}:1, must be >= 4.5:1`);
});

// Mutation proof: without the ensureContrast floor, deriveCoverInkForBg degrades to plain
// deriveCoverInk (checked against the photo average, not the actual --bg text sits on) and the
// sweep above must then find a failing case.
test('mutation proof: removing the ensureContrast floor in deriveCoverInkForBg lets an unsafe ink-on-bg pair through', () => {
  const GUARDED = 'return ensureContrast(ink, bg, 4.5);';
  const UNGUARDED = 'return ink;';
  assert.equal(SRC.split(GUARDED).length - 1, 1, 'the exact guarded line must exist once in the current source for this mutation to target it');
  const mutated = SRC.replace(GUARDED, UNGUARDED);
  assert.notEqual(mutated, SRC);
  const sandbox = { window: {}, document: { documentElement: { style: { setProperty() {}, removeProperty() {} } } }, addEventListener() {}, removeEventListener() {} };
  sandbox.window.document = sandbox.document;
  vm.createContext(sandbox);
  vm.runInContext(mutated, sandbox);
  const P = sandbox.window.MDSharePress;
  let worst = Infinity;
  for (let r = 0; r <= 255; r += 17) {
    for (let g = 0; g <= 255; g += 17) {
      for (let b = 0; b <= 255; b += 51) {
        const ink = P.deriveCoverInkForBg({ r, g, b }, false);
        const bg = P.deriveFromAverage({ r, g, b }, false).bg;
        worst = Math.min(worst, P.contrastRatio(ink, bg));
      }
    }
  }
  assert.ok(worst < 4.5, 'without the ensureContrast floor, some photo average in the sweep must produce an ink/bg pair under 4.5:1 -- proving the guard is load-bearing');
});

test('isSafeCoverUrl: accepts the real shapes an uploaded/sanitised <img src> can have; rejects anything that could break out of url("...")', () => {
  const P = loadPress();
  assert.ok(P.isSafeCoverUrl('/api/media/abc123'));
  assert.ok(P.isSafeCoverUrl('https://example.supabase.co/storage/v1/object/public/media/x.png'));
  assert.ok(P.isSafeCoverUrl('data:image/png;base64,AAAA'));
  assert.ok(!P.isSafeCoverUrl('javascript:alert(1)'), 'a javascript: URL must be refused');
  assert.ok(!P.isSafeCoverUrl('/x".png"); } body { background: red'), 'a quote-breaking payload must be refused');
  assert.ok(!P.isSafeCoverUrl(''));
  assert.ok(!P.isSafeCoverUrl(null));
  assert.ok(!P.isSafeCoverUrl(42));
  assert.ok(!P.isSafeCoverUrl('x'.repeat(5000)), 'a value with no safe scheme prefix is refused regardless of length');
  assert.ok(P.isSafeCoverUrl('data:image/jpeg;base64,' + 'A'.repeat(30000)), 'a realistic-sized base64 data: URI (a real ~16KB JPEG cover encodes to ~tens of thousands of characters) is NOT rejected just for being long');
  assert.ok(!P.isSafeCoverUrl('data:image/jpeg;base64,' + 'A'.repeat(9000000)), 'but a truly pathological (multi-megabyte-string) value is still refused outright');
});

// Mutation proof (ship-with-checks rule 4): prove the accent-derivation floor actually does
// something, by removing the ensureContrast calls and showing the sweep above would then fail.
test('mutation proof: removing the ensureContrast calls in deriveFromAverage lets an unsafe accent through', () => {
  const GUARDED = "var accent = ensureContrast(ensureContrast(avg, surf.paper, 4.5), surf.card, 4.5);";
  const UNGUARDED = "var accent = avg;";
  assert.equal(SRC.split(GUARDED).length - 1, 1, 'the exact guarded line must exist once in the current source for this mutation to target it');
  const mutated = SRC.replace(GUARDED, UNGUARDED);
  assert.notEqual(mutated, SRC);
  const sandbox = { window: {}, document: { documentElement: { style: { setProperty() {}, removeProperty() {} } } }, addEventListener() {}, removeEventListener() {} };
  sandbox.window.document = sandbox.document;
  vm.createContext(sandbox);
  vm.runInContext(mutated, sandbox);
  const P = sandbox.window.MDSharePress;
  // The Dream Machine pale-sky case from the real test above: without the guard, the accent is
  // the raw average colour itself, which is well under 4.5:1 against the light paper/card.
  const t = P.deriveFromAverage({ r: 0xe2, g: 0xe9, b: 0xf0 }, false);
  assert.ok(P.contrastRatio(t.accent, '#f3efe4') < 4.5, 'without ensureContrast, the pale-cover case must fail the 4.5:1 floor -- proving the guard is load-bearing');
});
