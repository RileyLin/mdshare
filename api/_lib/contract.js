// api/_lib/contract.js — the customization contract ("规则清单"), the one source three readers
// use (contract/PLAN.md §1): server validation (this module, direct import), our own one-sentence
// generator (C3, direct import), the MCP server (C2c, over HTTP via api/doc.js's `contract`
// action), and the browser (C1b's generated+committed public/assets/contract.generated.js). This
// step (C1a) ships only the file itself — nothing live calls it yet.
//
// It does not redeclare the skin-level axes api/_lib/skins.js already owns and validates; it
// imports them. The one thing with no canonical home before this file existed is the layer-2
// component variant axes (titleVariant/summaryVariant today; P2 adds calloutVariant/tableVariant/
// tocVariant here, same shape) — until C1b, the only other reader of these values is
// public/assets/render.js's FRONT_KEYS regexes, which this module's own test proves stay in sync
// with (tests/contract.test.mjs's render.js drift-guard case).
import {
  BASES, BACKDROPS, HEAD_FONTS, BODY_FONTS, CJK_HEAD_FONTS, MOTIFS, COLOR_FIELDS, CARD_SHAPES,
  FONT_STACKS, CJK_HEAD_STACKS,
} from './skins.js';

// Bump by hand whenever an axis or its values change — the one thing a caller (MCP, a future
// mdshare-for-other-users deployment) can check without diffing JSON (contract/PLAN.md §1.4).
export const CONTRACT_VERSION = '2026-12-02.1';

// One line per built-in base — the same wording skins.js's SYSTEM_PROMPT hand-writes today.
// `selfCheckContract()` below fails if a BASES id here is ever missing an entry.
export const SKIN_BASE_INFO = {
  warm: 'plain readable, when nothing bolder fits',
  studio: 'product/launch feel',
  editorial: 'magazine/print feel',
  terminal: 'code/TUI/retro-computing feel',
  notion: 'calm personal workspace feel',
  digest: 'luxurious design-magazine feel',
  origin: 'dark fintech/SaaS marketing feel',
  linear: 'precise dark developer-tool feel',
  raft: 'playful nostalgic chat feel',
};

// Skin-level axes, described from skins.js's own enums — no re-declaration of the lists
// themselves, so a future base/font/backdrop added there is automatically described here too.
// `headFont`/`bodyFont`/`cjkHead` carry a `stacks` map (name/key -> the exact CSS font-family
// stack string skins.js's FONT_STACKS/CJK_HEAD_STACKS hold) alongside their `values` list — added
// in C1b so the client's public/assets/skins.js can read its SAFE_FONT_STACKS/SAFE_CJK_HEAD_STACKS
// allow-lists (the literal stack strings a resolved custom skin's css.sans/css.serif/css['cjk-head']
// can ever equal) from this one contract instead of a second hand-maintained copy (contract/PLAN.md
// §1.3). `values` alone (just the font/cjk NAMEs) isn't enough for that allow-list — it has to be
// the stacks themselves.
export const SKIN_AXES = {
  base: { values: BASES, default: 'warm' },
  cjkHead: { values: CJK_HEAD_FONTS, default: 'auto', stacks: CJK_HEAD_STACKS },
  motif: { values: MOTIFS, default: 'auto' },
  colorField: { values: COLOR_FIELDS, default: 'auto' },
  cardShape: { values: CARD_SHAPES, default: 'auto' },
  backdrop: { values: ['none', ...BACKDROPS.filter((b) => b !== 'none')], default: 'none' },
  headFont: { values: HEAD_FONTS, default: 'Fraunces', stacks: FONT_STACKS },
  bodyFont: { values: BODY_FONTS, default: 'DM Sans', stacks: FONT_STACKS },
};

// Layer-2 component variants — the single source FRONT_KEYS (render.js), the `style` action
// (C2a), save/apply over MCP (C2c) and C3's generator all read. C1a scope is exactly the two
// axes P1 shipped; adding a P2 axis is "add one entry here (+ its CSS)", nowhere else. Values
// MUST match public/assets/render.js's FRONT_KEYS regexes exactly — tests/contract.test.mjs has
// a drift-guard case that fails this test suite if they ever disagree (C1b makes render.js read
// this object directly, closing the gap for good).
export const VARIANT_AXES = {
  titleVariant: {
    values: ['auto', 'plain', 'cover', 'boot'],
    default: 'auto',
    whenToUse: {
      auto: 'keep whatever the active skin already does for the title block',
      plain: "a calm, unadorned H1 — dense/technical docs that shouldn't look like a magazine",
      cover: 'magazine kicker + big headline + meta row — a report or announcement, cover-page feel',
      boot: "a terminal-style '# ' prefixed heading — code/CLI/retro-computing docs",
    },
  },
  summaryVariant: {
    values: ['auto', 'box', 'chips', 'quote'],
    default: 'auto',
    whenToUse: {
      auto: "keep the active skin's own default TL;DR treatment",
      box: 'a bordered card — the safe default for a short paragraph summary',
      chips: 'a row of pills — the summary is naturally 2-5 short items/numbers',
      quote: 'an unboxed pull-quote — one punchy one-liner, magazine-style',
    },
  },
  // P2 adds calloutVariant / tableVariant / tocVariant here, same shape.
};

// The rules every surface that touches style must never cross — the exact checklist a future
// M1 mod-sandbox invariant enforces (contract/PLAN.md §7); already backed by existing e2e/unit
// checks named here so a reader can jump straight to the proof.
export const NEVER_TOUCH = [
  'Readable text (headings, paragraphs, table cells, list items) renders byte-identical across '
    + 'every skin/variant/layout — enforced by e2e/compare-docs.mjs.',
  'No raw CSS or JS from a prompt or token ever reaches the page — every value is checked '
    + "against this contract's own enum/regex, never string-concatenated into a <style> or "
    + 'executed (skins.js validateTokens(), public/assets/skins.js applyTokens()).',
  'No external URLs — every font is one of the server-hosted FONT_STACKS/CJK_HEAD_STACKS; '
    + 'backdrops are pure CSS; nothing here ever fetches a model- or token-supplied URL.',
  'Contrast is enforced, not advisory — ink/paper >= 7:1, ink2/paper >= 4.5:1, chrome tokens '
    + '>= 4.5:1 against card (skins.js ensureContrast()).',
];

// Adversarial review L4 (2026-12-02): buildContract()/buildStaticContract() used to return the
// LIVE SKIN_AXES/VARIANT_AXES/NEVER_TOUCH objects (and SKIN_BASE_INFO through SKIN_AXES'
// closures) by reference — a caller that mutated its own copy of the response (e.g. pushing a
// value into `contract.variantAxes.titleVariant.values`) mutated the real, shared constant every
// later call to validateStyleMeta() checks against, silently widening what the server accepts.
// Only the generator calls buildContract()/buildStaticContract() today (C1a/C1b scope), but C2a/
// C2c add more callers, and a future one calling `.freeze()` on its own copy or mutating what it
// assumes is a disposable value must not be able to touch server validation.
//
// Fixed two ways:
//  1. deepFreeze() these four constants (and everything they reference, including skins.js's own
//     exported enum arrays) — proven in tests/contract.test.mjs that every mutation attempt from
//     the adversarial review's alias.mjs repro now throws (strict mode) or silently no-ops, never
//     changes the object.
//  2. buildContract()/buildStaticContract() return a structuredClone() of the whole response —
//     cloning a frozen object is still a deep, unfrozen, independent copy, so a caller gets
//     something it's free to mutate for its own purposes without ANY path back to the frozen
//     source, not just "mutating the top level does nothing" (which freezing nested objects alone
//     would not even guarantee, since `out.variantAxes = somethingElse` on an unfrozen wrapper
//     object would otherwise still "work" from the caller's point of view while leaving the real
//     constant untouched only by accident of which key was touched).
function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.getOwnPropertyNames(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}
deepFreeze(SKIN_BASE_INFO);
deepFreeze(SKIN_AXES);
deepFreeze(VARIANT_AXES);
deepFreeze(NEVER_TOUCH);

export function isValidVariantValue(axis, value) {
  return !!VARIANT_AXES[axis] && VARIANT_AXES[axis].values.includes(value);
}

// Self-check, no I/O: proves the contract is consistent with itself — every documented value has
// a "when to use" line, every built-in base has a SKIN_BASE_INFO entry. Exported (not just run at
// import time) so tests/contract.test.mjs can run it against a deliberately-broken copy of this
// module and prove the check actually fires (ship-with-checks rule 4: a check that can't fail
// proves nothing). Returns an array of problem strings; empty means OK.
export function selfCheckContract() {
  const problems = [];
  for (const [axis, def] of Object.entries(VARIANT_AXES)) {
    for (const value of def.values) {
      const line = def.whenToUse && def.whenToUse[value];
      if (typeof line !== 'string' || line.trim() === '') {
        problems.push(`VARIANT_AXES.${axis} value "${value}" has no whenToUse line`);
      }
    }
  }
  for (const id of BASES) {
    const info = SKIN_BASE_INFO[id];
    if (typeof info !== 'string' || info.trim() === '') {
      problems.push(`SKIN_BASE_INFO is missing an entry for base "${id}"`);
    }
  }
  return problems;
}

// Never trusts the caller's shape: a known axis with an unknown value is a 400 the caller sees
// (message names the allowed values so an agent can self-correct without reading this file), a
// known axis with a known value is the only thing that ever reaches `out`. `out` has no
// prototype and is built key-by-key from the fixed axis list — never `Object.assign`/spread from
// `raw` — so a payload shaped like `{"__proto__": {...}}` or `{"constructor": {...}}` can
// neither reach `out` as a key nor, because nothing here ever assigns INTO raw's prototype chain
// or spreads raw's keys, affect Object.prototype. Non-string values (objects, arrays) and
// over-length strings fail the plain `values.includes()` check the same way any other free-text
// string does.
//
// L1 (adversarial review, 2026-12-02): an UNKNOWN axis name used to be dropped silently (the
// same "ignore, don't 500" posture FRONT_KEYS has for an unrecognised frontmatter key) even
// though set_document_style's own tool description and llms.txt both promise a 400 naming the
// allowed axes for exactly this case -- an agent sending a typo'd or made-up axis got
// `ok: true` back and believed the change applied. Now a 400 names every unknown key. This is
// still the ONE validator both callers share:
//  - the write side (api/_lib/style.js patchStyle(), via splitStylePatch() + this function over
//    the WHOLE patch at once) now genuinely rejects the whole call, matching the promised 400.
//  - the read side (sanitizeStyleMeta(), one call per STORED key) already discarded any key this
//    function returned an error for, so a stale/unknown key already stored drops exactly as
//    before -- frontmatter parsing (public/assets/render.js's own FRONT_KEYS, a separate
//    client-side regex) and the render path are both unaffected, proven in
//    tests/doc-style-action.test.mjs and tests/render-merge-style.test.mjs.
export function validateStyleMeta(raw) {
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const out = Object.create(null);
  const errors = [];
  // Object.keys() on a plain parsed-JSON object only ever returns OWN enumerable keys -- a key
  // literally named "__proto__" or "constructor" (the real shape JSON.parse('{"__proto__":...}')
  // produces, proven in tests/contract.test.mjs) is just another unknown key here, reported the
  // same way, never read as a value and never able to reach `out` or Object.prototype.
  const knownKeys = [...Object.keys(VARIANT_AXES), 'skin'];
  for (const key of Object.keys(r)) {
    if (!knownKeys.includes(key)) errors.push(`${key} is not a known style axis (use one of ${knownKeys.join(', ')})`);
  }
  for (const [axis, def] of Object.entries(VARIANT_AXES)) {
    if (!Object.prototype.hasOwnProperty.call(r, axis)) continue;
    const value = r[axis];
    if (typeof value !== 'string' || !def.values.includes(value)) {
      errors.push(`${axis} must be one of ${def.values.join(', ')}`);
      continue;
    }
    out[axis] = value;
  }
  if (Object.prototype.hasOwnProperty.call(r, 'skin')) {
    const skin = r.skin;
    if (typeof skin === 'string' && (BASES.includes(skin) || /^sk_[A-Za-z0-9_-]{1,32}$/.test(skin))) {
      out.skin = skin;
    } else {
      errors.push(`skin must be a built-in base (${BASES.join(', ')}) or a saved skin id`);
    }
  }
  return errors.length ? { error: errors.join('; ') } : { value: out };
}

// The one JSON shape every surface serializes. `savedSkins` is the caller's OWN rows
// (skins.js listSkins(me)) — never baked into the static asset below, always fetched live, so an
// anonymous or non-style:read caller simply gets an empty list, never an error (no leak of
// "does this owner have saved skins").
export function buildContract({ savedSkins = [] } = {}) {
  // L4: structuredClone() so the caller always gets an independent copy, never a path back to
  // the frozen module-level constants above (or, before deepFreeze(), the live objects
  // themselves) — see the comment above deepFreeze() for the two-layer reasoning.
  return structuredClone({
    version: CONTRACT_VERSION,
    skins: {
      builtIn: BASES.map((id) => ({ id, info: SKIN_BASE_INFO[id] })),
      saved: savedSkins.map((s) => ({ id: s.id, name: s.name, base: s.base, prompt: s.prompt })),
    },
    skinAxes: SKIN_AXES,
    variantAxes: VARIANT_AXES,
    neverTouch: NEVER_TOUCH,
  });
}

// The static subset (no per-owner data) C1b bakes into public/assets/contract.generated.js.
export function buildStaticContract() {
  const { skins, ...rest } = buildContract({ savedSkins: [] });
  // buildContract() already returned a clone, so `rest` is already independent; one more clone
  // of the reshaped result costs little and keeps this function's own output independent too,
  // regardless of how buildContract()'s internals change later.
  return structuredClone({ ...rest, builtInSkins: skins.builtIn });
}
