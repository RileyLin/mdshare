// api/_lib/skins.js — Restyle's one-sentence custom skins (migration 017). The only module that
// reads or writes mdshare_skins / mdshare_skin_generates (invariant "skins-single-writer"): every
// call below goes through tenant.js's scoped helpers (selectOwned/deleteOwned/reserveSkinSave), never
// a PostgREST URL of its own, so the existing "tenant-scoped" invariant already stops a second
// writer from appearing anywhere else in api/**.
//
// "Never trust model output" (SPEC B): validateTokens() is the one function that turns an
// untrusted JSON object — the model's response, or a client's skin-save body — into the token set
// the server will ever hand back to a browser. generateSkin() always pipes the model's raw JSON
// through it before returning; saveSkin() always re-validates the tokens it's given, even when
// they look like they came from a prior generate() response, because a skin-save call is reachable
// on its own (invariant "skins-validator-only").
import { randomBytes } from 'crypto';
import { selectOwned, deleteOwned, uidOf, reserveSkinGenerate, reserveSkinSave, SITE_OWNER_UID, Refused } from './tenant.js';

const nanoid = (size) => randomBytes(size).toString('base64url').slice(0, size);

// ---------- Fixed enums / stacks (reused verbatim from skins.css so a custom skin's fonts are
// pixel-identical to the same family used by the built-ins — no new font file, no new network). ----
// style-v2 (2026-12-01): five new reference-inspired layouts (notion/digest/origin/linear/raft —
// public/assets/skins2.css), on top of the original four. `base` is already decoupled from the
// palette (the direction doc's finding #4: "the generated skin can only pick 1 of 4 layouts" —
// this widens that one axis to 9, see CJK_HEAD_FONTS/MOTIFS/COLOR_FIELDS/CARD_SHAPES below for the
// three brand-new independent axes).
// 'research' (research-skin-2026-12-09): an eleventh base, a close copy of an Anthropic research
// post (measured live via Playwright getComputedStyle — see projects/mdshare/research-skin-
// 2026-12-09/measurements/*.json) — Inter headings + Newsreader serif body, a left contents rail
// styled like Anthropic's own section nav, and a Published/Team/Category metadata table right
// under the title. Opt-in only (frontmatter `skin: research`, the Aa panel, Restyle's generator);
// ships alongside the unchanged default/warm look (research-skin-2026-12-09/PLAN.md).
// 'press' (press-2026-12-09): another eleventh-base sibling, Stripe Press (press.stripe.com)
// inspired -- a book-jacket feel (full-bleed per-doc cover, big serif chapter openers,
// near-chromeless reading). Opt-in only: it is NOT the `warm`/auto default and this file's own
// DEFAULTS/BASE_DEFAULT_PARTS below give it a safe, standalone, contrast-checked look with no
// cover image present -- see public/assets/skins-press.css (visual rules) and
// public/assets/press.js (the per-document cover + colour-from-cover-art derivation), both new,
// standalone files so this pass never touches public/assets/wow.css or any other skin's own CSS.
export const BASES = ['warm', 'studio', 'editorial', 'terminal', 'notion', 'digest', 'origin', 'linear', 'raft', 'research', 'press'];
export const BACKDROPS = ['none', 'glow', 'sunset', 'grid', 'paper-grain', 'scanlines'];
export const FONT_STACKS = {
  Inter: "'Inter', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
  'DM Sans': "'DM Sans', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
  Fraunces: "'Fraunces', 'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', Georgia, serif",
  'Instrument Serif': "'Instrument Serif', 'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', Georgia, serif",
  'JetBrains Mono': "'JetBrains Mono', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', ui-monospace, monospace",
  // Taste follow-ups (2026-12-01): a geometric-tech display, a neutral Swiss/poster grotesk and a
  // second (typewriter-voiced) mono — self-hosted the same way as the five above, OFL, Latin +
  // Latin-Ext only (public/fonts/README.md). Kept in lockstep with public/assets/skins.js's
  // SAFE_FONT_STACKS and api/_lib/ui.js's PREFS_BOOT — a change here without those just means a
  // custom skin's font is quietly ignored on the client, never a broken page.
  'Space Grotesk': "'Space Grotesk', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
  Archivo: "'Archivo', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
  'Space Mono': "'Space Mono', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', ui-monospace, monospace",
  // research-skin-2026-12-09: a text serif (NOT a display face like Fraunces/Instrument Serif)
  // — the measured match for Anthropic's own body-copy serif ("anthropicSerif" in their
  // computed styles). Already self-hosted (public/fonts/newsreader-latin*.woff2, SIL OFL,
  // public/fonts/README.md) and already loaded site-wide via wow.css's @font-face — no new
  // font bytes ship for this skin.
  Newsreader: "'Newsreader', 'Noto Serif SC Display', 'Noto Serif SC', 'Songti SC', Georgia, serif",
};
export const HEAD_FONTS = ['Inter', 'Fraunces', 'JetBrains Mono', 'DM Sans', 'Instrument Serif', 'Space Grotesk', 'Archivo', 'Space Mono'];
export const BODY_FONTS = ['Inter', 'DM Sans', 'Fraunces', 'JetBrains Mono', 'Space Grotesk', 'Archivo', 'Space Mono', 'Newsreader'];
const DEFAULT_HEAD = 'Fraunces';
const DEFAULT_BODY = 'DM Sans';

// ---------- style-v2 (2026-12-01): three new composable axes (brief item D) — each independent of
// `base` (layout), independent of the palette, and independent of each other. 'auto' means "use
// whatever the chosen base layout already defaults to" (BASE_DEFAULT_PARTS below), so an older
// base (warm/studio/editorial/terminal) that never had a motif/colour-field/card-shape opinion
// keeps behaving exactly as it did before this pass when a generated skin doesn't ask for one.
export const CJK_HEAD_FONTS = ['auto', 'none', 'smiley', 'wenkai', 'notoserif', 'zcool'];
// Self-hosted display stacks (public/fonts/cjk/**, public/assets/cjk-fonts.css) — kept in lockstep
// with public/assets/skins.js's SAFE_CJK_HEAD_STACKS and api/_lib/ui.js's PREFS_BOOT, same
// drift-is-safe precedent as FONT_STACKS above (a stack missing from one place just means that
// custom skin's CJK heading quietly falls back to the base layout's own default, never a broken
// page).
export const CJK_HEAD_STACKS = {
  smiley: "'Smiley Sans', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', system-ui, sans-serif",
  wenkai: "'LXGW WenKai', 'Noto Serif SC', 'Songti SC', Georgia, serif",
  notoserif: "'Noto Serif SC Display', 'Noto Serif SC', 'Songti SC', Georgia, serif",
  zcool: "'ZCOOL QingKe HuangYou', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', system-ui, sans-serif",
};
export const MOTIFS = ['auto', 'none', 'numerals', 'prompt', 'seal', 'rule-marks', 'corner-mark', 'bubble'];
export const COLOR_FIELDS = ['auto', 'none', 'full-bleed', 'band', 'duotone'];
export const CARD_SHAPES = ['auto', 'rounded', 'sharp', 'pill', 'bracket'];
// Every base's own built-in default for the three axes above, so 'auto' resolves to something
// concrete and the five new skins look exactly like their own hand-authored CSS (skins2.css) when
// a generated skin just picks `base: 'origin'` and leaves the rest alone. The original four keep
// 'none'/'rounded' (unchanged visuals) for every axis they never had an opinion on before.
export const BASE_DEFAULT_PARTS = {
  warm: { cjkHead: 'none', motif: 'none', colorField: 'none', cardShape: 'rounded' },
  studio: { cjkHead: 'none', motif: 'none', colorField: 'none', cardShape: 'rounded' },
  editorial: { cjkHead: 'none', motif: 'numerals', colorField: 'none', cardShape: 'rounded' },
  terminal: { cjkHead: 'none', motif: 'prompt', colorField: 'none', cardShape: 'sharp' },
  notion: { cjkHead: 'wenkai', motif: 'none', colorField: 'band', cardShape: 'rounded' },
  digest: { cjkHead: 'notoserif', motif: 'corner-mark', colorField: 'full-bleed', cardShape: 'sharp' },
  origin: { cjkHead: 'smiley', motif: 'rule-marks', colorField: 'full-bleed', cardShape: 'rounded' },
  linear: { cjkHead: 'smiley', motif: 'rule-marks', colorField: 'full-bleed', cardShape: 'rounded' },
  raft: { cjkHead: 'zcool', motif: 'bubble', colorField: 'none', cardShape: 'rounded' },
  // research-skin-2026-12-09: no decorative motif/colour-field/card motif at all — the measured
  // Anthropic reference has no gradient, no full-bleed colour band and no card shadows; its
  // only signature device is the left contents rail (built from the existing `.toc`, not a new
  // motif) and the hairline rule under the metadata table.
  research: { cjkHead: 'notoserif', motif: 'none', colorField: 'none', cardShape: 'sharp' },
  // press: numerals for the chapter-opener big numeral (editorial's own generic motif, reused
  // verbatim -- no new motif primitive needed), Noto Serif SC Display (the self-hosted CJK face
  // closest to the measured Cardinal Fruit/Ivar Headline pairing, press-2026-12-09/research/
  // measurements.md §1), sharp corners (a dust-jacket, not a rounded web card).
  press: { cjkHead: 'notoserif', motif: 'numerals', colorField: 'none', cardShape: 'sharp' },
};

// Strips control characters and angle brackets (plain text only; this is never rendered as HTML,
// but the client applies it via textContent-equivalent paths, and a stray `<`/`>` has no reason
// to be in a skin name or one-line "why") without an eslint-flagged literal control-char regex.
const clampStr = (v, n) => Array.from(String(v ?? '')).filter((ch) => { const c = ch.codePointAt(0); return c >= 0x20 && ch !== '<' && ch !== '>'; }).join('').trim().slice(0, n);
const clampInt = (v, lo, hi, dflt) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; };

// ---------- Colour math (sRGB relative luminance / WCAG contrast — same formula e2e/run.mjs's
// themeContrast() uses in a <canvas>; ported here with plain hex parsing, no DOM). ----------
function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex([r, g, b]) {
  const h = (v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}
function luminance(hex) {
  const f = (u) => { u /= 255; return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4; };
  const [r, g, b] = hexToRgb(hex).map(f);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastRatio(hexA, hexB) {
  const a = luminance(hexA), b = luminance(hexB);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
function mix(hexA, hexB, pctB) {
  const a = hexToRgb(hexA), b = hexToRgb(hexB);
  return rgbToHex(a.map((v, i) => v + (b[i] - v) * pctB));
}
// Pushes `hex` toward whichever of black/white actually contrasts MORE with `bg` (checked by the
// real contrast-ratio formula, not a `luminance(bg) < 0.5` cutoff -- that cutoff is wrong for any
// bg in roughly the 0.18-0.5 luminance range, because the WCAG ratio's own +0.05 offset makes the
// true white/black crossover point ~0.179, not 0.5; a medium-luminance bg there picked white when
// black was the far-better choice, found 2026-12-10 when press-2026-12-09's round 2 started
// feeding this a dynamically-derived medium-gray bg instead of only ever a fixed light/dark one),
// in small steps, until it contrasts with `bg` at least `min`:1 or reaches that extreme (which
// always passes `min`:1 up to 21:1, the theoretical max, for any bg).
function ensureContrast(hex, bg, min) {
  if (contrastRatio(hex, bg) >= min) return hex;
  const bias = contrastRatio('#ffffff', bg) >= contrastRatio('#000000', bg) ? '#ffffff' : '#000000';
  for (let step = 1; step <= 20; step++) {
    const candidate = mix(hex, bias, step / 20);
    if (contrastRatio(candidate, bg) >= min) return candidate;
  }
  return bias;
}

function safeHex(v, fallback) {
  const s = typeof v === 'string' ? v.trim() : '';
  // The model sometimes answers a colour field with a label plus the hex ("Tokyo asphalt
  // #0b0f14", confirmed in a real taste-tuning run) rather than the bare hex the schema's plain
  // `string` type doesn't actually enforce the shape of — pull the hex out of wherever it sits
  // rather than discard a perfectly good colour choice. The extracted value is still always
  // exactly `#rrggbb`, so this is strictly MORE restrictive than a raw pass-through, never less.
  const m = /#[0-9a-f]{6}/i.exec(s);
  return m ? m[0].toLowerCase() : fallback;
}

// ---------- The validator (never throws; always returns a safe, fully-derived token set) ----------
// Input shape: whatever the model (or a client) sent — see openai-schema-probe.json for the exact
// fields a well-behaved caller sends: name, base, dark, paper, card, ink, ink2, line, accent,
// accent2, headFont, bodyFont, radius, backdrop, why. Anything missing or malformed is replaced
// with a value derived from what IS present, never rejected outright (SPEC: "nudge, don't reject").
export function validateTokens(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const base = BASES.includes(r.base) ? r.base : 'warm';
  const dark = r.dark === true;
  // Defaults lean on the base skin's own light palette so an incomplete model answer still looks
  // like a coherent, on-brand page rather than mdshare.css's raw :root fallback.
  const DEFAULTS = {
    warm: { paper: '#f8f5ef', card: '#fffdf9', ink: '#1f1b16', ink2: '#4a4339', line: '#e6dfd2', accent: '#b4532a' },
    studio: { paper: '#fdfdfb', card: '#ffffff', ink: '#161615', ink2: '#3f3f3c', line: '#e9e8e3', accent: '#5b4fe6' },
    editorial: { paper: '#f5f0e6', card: '#fbf7ee', ink: '#1b1812', ink2: '#4a4336', line: '#ddd0b8', accent: '#a54a22' },
    terminal: { paper: '#0b0c0a', card: '#0f110f', ink: '#e7e2cf', ink2: '#c7c2ac', line: '#2c2e26', accent: '#e3ae55' },
    // style-v2 (2026-12-01): hand-picked, contrast-verified (contrastRatio() below, same formula)
    // defaults for the five new reference-inspired layouts — see style-v2-2026-12-01/REPORT.md
    // "Reference vs built result" for the real site each is modelled on.
    notion: { paper: '#ffffff', card: '#ffffff', ink: '#191919', ink2: '#757570', line: '#ebebea', accent: '#2383e2' },
    digest: { paper: '#f6f1e6', card: '#ffffff', ink: '#1a1a1a', ink2: '#5c564c', line: '#ddd0b4', accent: '#8a6d3b' },
    origin: { paper: '#0b1220', card: '#ffffff', ink: '#eef2f8', ink2: '#9fb0c9', line: '#1c2a44', accent: '#22d3ee' },
    linear: { paper: '#0a0a0c', card: '#15151a', ink: '#e7e7ec', ink2: '#9b9ba5', line: '#232329', accent: '#6366f1' },
    raft: { paper: '#faf6ea', card: '#ffffff', ink: '#1a1a1a', ink2: '#44423c', line: '#1a1a1a', accent: '#f4c430' },
    // research-skin-2026-12-09: measured live from anthropic.com/research/* at 1280/390px
    // (getComputedStyle, projects/mdshare/research-skin-2026-12-09/measurements/*.json) -- paper
    // rgb(250,249,245), ink rgb(20,20,19), both their exact values (not approximated); ink2 and
    // the hairline `line` are picked to clear the same ensureContrast() floors every other base
    // already passes. `accent` is Anthropic's own public clay/terracotta brand colour.
    research: { paper: '#faf9f5', card: '#faf9f5', ink: '#141413', ink2: '#5c5a53', line: '#e4e1d8', accent: '#c2694a' },
    // press (2026-12-09): the FALLBACK palette only -- used when a press document has no cover
    // image to derive from, so it must pass the same contrast floors on its own. A warm, pale
    // ivory "dust-jacket without art yet" paper, near-black ink (contrastRatio('#1f1b16',
    // '#f3efe4') = 13.9:1, well over the 7:1 floor), and the one accent book-jackets reach for
    // when there's no cover to sample -- a deep cloth-binding red. The real per-document look
    // (press.js) replaces --press-bg/--press-accent from the cover art's own colours client-side;
    // this fallback is what shows before a cover loads and what a coverless document keeps.
    press: { paper: '#f3efe4', card: '#fffdf8', ink: '#1f1b16', ink2: '#4d4537', line: '#ddd4bf', accent: '#7a2328' },  }[base];
  const paper = safeHex(r.paper, DEFAULTS.paper);
  const card = safeHex(r.card, DEFAULTS.card);
  let ink = safeHex(r.ink, DEFAULTS.ink);
  let ink2 = safeHex(r.ink2, DEFAULTS.ink2);
  const line = safeHex(r.line, DEFAULTS.line);
  const accent = safeHex(r.accent, DEFAULTS.accent);
  const accent2 = safeHex(r.accent2, accent);
  const headFont = HEAD_FONTS.includes(r.headFont) ? r.headFont : DEFAULT_HEAD;
  const bodyFont = BODY_FONTS.includes(r.bodyFont) ? r.bodyFont : DEFAULT_BODY;
  const radius = clampInt(r.radius, 0, 24, 10);
  const backdrop = BACKDROPS.includes(r.backdrop) ? r.backdrop : 'none';
  const name = clampStr(r.name, 40) || '未命名皮肤';
  const why = clampStr(r.why, 120);

  // style-v2 (2026-12-01): resolve the three new 'auto'-able axes against this base's own default
  // (BASE_DEFAULT_PARTS) — an explicit, enum-checked choice always wins; anything missing,
  // 'auto', or malformed falls back to the base's own opinion, never to a hardcoded global default.
  const defaults = BASE_DEFAULT_PARTS[base];
  const cjkHead = CJK_HEAD_FONTS.includes(r.cjkHead) && r.cjkHead !== 'auto' ? r.cjkHead : defaults.cjkHead;
  const motif = MOTIFS.includes(r.motif) && r.motif !== 'auto' ? r.motif : defaults.motif;
  const colorField = COLOR_FIELDS.includes(r.colorField) && r.colorField !== 'auto' ? r.colorField : defaults.colorField;
  const cardShape = CARD_SHAPES.includes(r.cardShape) && r.cardShape !== 'auto' ? r.cardShape : defaults.cardShape;

  // Contrast: ink/paper >= 7:1 (AAA, SPEC), ink2/paper >= 4.5:1, independently, THEN every derived
  // tone below is mixed from the already-fixed ink/ink2 so the whole ramp stays consistent.
  ink = ensureContrast(ink, paper, 7);
  ink2 = ensureContrast(ink2, paper, 4.5);
  const paper2 = mix(paper, ink, 0.04);
  const card2 = mix(card, ink, 0.035);
  const ink3 = mix(ink2, paper, 0.35);
  const ink4 = mix(ink2, paper, 0.6);
  const line2 = mix(line, ink, 0.18);
  const accentSoft = mix(accent, card, 0.88);
  const accentLine = mix(accent, card, 0.6);
  // accent itself stays decorative (dots, borders, buttons); accent-ink is the readable variant
  // used as link/text colour, derived to pass on both paper and card (SPEC: "derive accent-ink
  // that passes", rather than rejecting or flattening the author's chosen accent hue).
  let accentInk = safeHex(r.accentInk, accent);
  accentInk = ensureContrast(ensureContrast(accentInk, paper, 4.5), card, 4.5);

  // ---------- Chrome contrast (taste follow-ups, 2026-12-01) ----------
  // `ink`/`ink2` above are only guaranteed against PAPER — correct for real document text, which
  // always sits on paper. But the app's own chrome (header buttons, the Restyle pill, the Restyle
  // panel — public/assets/mdshare.css's `.btn`/`.pill`/`.restyle-pill`/`.restyle-panel`) sits on
  // CARD, a colour the model picks independently of paper. The jazz-bar case found this for real:
  // a near-black paper (#050303) with a card that wasn't an equally-dark neighbour left the
  // header's own buttons reading grey-on-near-black — ink/ink2 passed their OWN floor (vs paper)
  // while never being checked against the surface they're actually painted on inside a button.
  // `ink3`/`ink4` above have NO floor at all (plain blends toward paper), so anything reusing them
  // for chrome text is even more exposed. These three are nudged independently against CARD and
  // used ONLY by chrome CSS (never by real document text, which keeps reading ink/ink2 unchanged)
  // — "nudge the chrome-specific derived tokens", not the author's own ink/ink2 ramp.
  const chromeInk = ensureContrast(ink, card, 4.5);
  const chromeInk2 = ensureContrast(ink2, card, 4.5);
  const chromeLine = ensureContrast(line, card, 4.5);

  return {
    value: {
      base, dark, name, why,
      css: {
        paper, 'paper-2': paper2, card, 'card-2': card2,
        ink, 'ink-2': ink2, 'ink-3': ink3, 'ink-4': ink4,
        line, 'line-2': line2,
        accent, 'accent-ink': accentInk, 'accent-soft': accentSoft, 'accent-line': accentLine, 'accent-2': accent2,
        'chrome-ink': chromeInk, 'chrome-ink-2': chromeInk2, 'chrome-line': chromeLine,
        sans: FONT_STACKS[bodyFont], serif: FONT_STACKS[headFont],
        'cjk-head': cjkHead === 'none' ? '' : CJK_HEAD_STACKS[cjkHead],
        motif, 'color-field': colorField, 'card-shape': cardShape,
        radius: `${radius}px`,
      },
      backdrop,
      // The exact model-facing fields, for storage/regeneration context — distinct from `css`
      // (the fully-derived, ready-to-apply set the client actually receives).
      raw: { base, dark, paper, card, ink, ink2: ink2, line, accent, accent2, headFont, bodyFont, radius, backdrop, name, why, cjkHead, motif, colorField, cardShape },
    },
    errors: [],
  };
}

// ---------- OpenAI client (fetch-based; e2e points OPENAI_BASE_URL at e2e/fake-openai.mjs) ----------
// Review fixes (2026-12-01, LOW-1): name/why now carry their own maxLength (so the model itself is
// constrained, not just validateTokens()'s post-hoc clamp) and every callOnce() request sets
// max_completion_tokens, regardless of model — previously neither request capped the model's own
// output size, so a single call's cost was bounded only by the model's own absolute limit.
const SCHEMA = {
  type: 'json_schema',
  json_schema: {
    name: 'skin', strict: true,
    schema: {
      type: 'object', additionalProperties: false,
      required: ['name', 'base', 'dark', 'paper', 'card', 'ink', 'ink2', 'line', 'accent', 'accent2', 'headFont', 'bodyFont', 'radius', 'backdrop', 'why', 'cjkHead', 'motif', 'colorField', 'cardShape'],
      properties: {
        name: { type: 'string', maxLength: 40 }, base: { type: 'string', enum: BASES }, dark: { type: 'boolean' },
        paper: { type: 'string' }, card: { type: 'string' }, ink: { type: 'string' }, ink2: { type: 'string' }, line: { type: 'string' },
        accent: { type: 'string' }, accent2: { type: 'string' },
        headFont: { type: 'string', enum: HEAD_FONTS }, bodyFont: { type: 'string', enum: BODY_FONTS },
        radius: { type: 'integer' }, backdrop: { type: 'string', enum: BACKDROPS }, why: { type: 'string', maxLength: 120 },
        // style-v2 (2026-12-01): the generator's four new composable choices (brief item D) — each
        // a plain enum, same "nudge don't reject" validator treatment as everything else here.
        cjkHead: { type: 'string', enum: CJK_HEAD_FONTS }, motif: { type: 'string', enum: MOTIFS },
        colorField: { type: 'string', enum: COLOR_FIELDS }, cardShape: { type: 'string', enum: CARD_SHAPES },
      },
    },
  },
};
// A senior editorial/UI designer's brief: bold and specific to the vibe, never generic blue/gray,
// choose the base layout deliberately (it is not just a palette), reply in the user's language.
const SYSTEM_PROMPT = `You are a senior editorial and UI designer restyling a long-form reading app (mdshare) in one shot from a short, casual description of a vibe. The documents are often long and Chinese-heavy. Pick a "base" layout deliberately: "editorial" for a magazine/print feel, "studio" for a product/launch feel, "terminal" for a code/TUI/retro-computing feel, "notion" for a calm personal workspace feel, "digest" for a luxurious design-magazine feel, "origin" for a dark fintech/SaaS marketing feel, "linear" for a precise dark developer-tool feel, "raft" for a playful nostalgic chat feel, "research" for a calm, quiet research-paper/essay feel (serif body text, a left contents rail, almost no colour, a small Published/Team/Category metadata table), "warm" for a plain readable feel when nothing bolder fits, "press" for a literary book-jacket feel (a full-bleed cover, big serif chapter openers) when the vibe is about a book/publication/literary presentation rather than an app or a magazine. Choose real, specific, named colours — never generic blue or gray, never a default Bootstrap/Tailwind palette, never beige-and-navy unless the prompt is literally about paper. Push the palette to actually match the vibe (neon can be neon; muted can be properly muted). "dark" should usually be true when the paper colour you chose is dark. Pick headFont/bodyFont from the given enum to match the mood (a serif display font for editorial/elegant moods — Fraunces sturdier, Instrument Serif more delicate; a geometric sans for clean/modern — Inter or DM Sans by default, Space Grotesk for a more technical/startup edge, Archivo for a neutral Swiss-poster/brutalist grotesk; mono for code/terminal/retro — JetBrains Mono for a modern-coder look, Space Mono for a typewriter/vintage NASA-manual or zine feel; Newsreader, a body-text serif rather than a display face, for quiet academic/research-paper body copy, usually paired with Inter for its headings). For a document whose headings are Chinese, also pick cjkHead — "smiley" (得意黑, modern/techy/condensed), "wenkai" (霎麜文楷, calm handwritten brush script), "notoserif" (思源宋体, formal/editorial serif), "zcool" (站酷庆科黄油体, bold/playful/rounded), or "auto" to just use the base layout's own default. motif is ONE signature decorative element for the skin ("numerals" big section numbers, "prompt" a command-line prefix, "seal" an ink-stamp mark, "rule-marks" thin ruled lines, "corner-mark" a luxury corner bracket, "bubble" a chat-bubble shape, "none", or "auto"). colorField controls how much of the page is a solid colour ("full-bleed" the whole page, "band" just the title band, "duotone" two solid zones, "none", or "auto"). cardShape is the shape language for cards/callouts ("rounded", "sharp", "pill", "bracket", or "auto"). Leave cjkHead/motif/colorField/cardShape as "auto" unless the prompt gives you a real reason to override the base layout's own default — these exist so a confident, specific vibe (e.g. "like an ink-stamped scroll" -> motif: "seal") can reach past the base layout's own look, not so every generation touches all four. "why" is one short, specific sentence in the same language as the user's prompt, explaining the one or two choices that make this skin match their words — not a generic design-system blurb.`;
const MODELS = [{ model: 'gpt-5.5', reasoning_effort: 'low' }, { model: 'gpt-4o' }];
const TIMEOUT_MS = 20000;
// A generous cap for a schema this small (name/why are the only free-text fields, 40/120 chars):
// bounds a single call's dollar cost to this, regardless of what the model would otherwise try to
// emit, independent of and in addition to the schema's own maxLength and validateTokens()'s clamp.
const MAX_COMPLETION_TOKENS = 700;

class GenerateError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

async function callOnce({ prompt, base, variation }, { model, reasoning_effort }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new GenerateError('offline', 'OpenAI is not configured on this server.');
  const url = `${process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1'}/chat/completions`;
  const userMsg = `Vibe: ${prompt}` + (base ? ` (currently viewing the "${base}" layout)` : '') + (variation ? ` — give me a different take (variation ${variation}), not what you'd pick first.` : '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  timer.unref?.();
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model, ...(reasoning_effort ? { reasoning_effort } : {}),
        max_completion_tokens: MAX_COMPLETION_TOKENS,
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: userMsg }],
        response_format: SCHEMA,
      }),
      signal: controller.signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw new GenerateError('timeout', 'The design model timed out.');
    throw new GenerateError('offline', 'Could not reach the design model.');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const isModelIssue = res.status === 404 || res.status === 400 || res.status >= 500;
    throw new GenerateError(isModelIssue ? 'model' : 'offline', `Design model error (${res.status}).`);
  }
  const body = await res.json().catch(() => null);
  const content = body?.choices?.[0]?.message?.content;
  if (!content) throw new GenerateError('model', 'The design model returned nothing usable.');
  try {
    return JSON.parse(content);
  } catch {
    throw new GenerateError('model', 'The design model returned malformed JSON.');
  }
}

// Tries gpt-5.5 first; one fallback to gpt-4o only for a 'model' failure (not a timeout — the
// time budget is already spent). Returns the RAW parsed JSON — the caller must validate it.
export async function callOpenAI({ prompt, base, variation }) {
  let lastErr;
  for (let i = 0; i < MODELS.length; i++) {
    try {
      const raw = await callOnce({ prompt, base, variation }, MODELS[i]);
      return { raw, model: MODELS[i].model };
    } catch (e) {
      lastErr = e;
      if (!(e instanceof GenerateError) || e.kind !== 'model' || i === MODELS.length - 1) throw e;
      // fall through to the next model
    }
  }
  throw lastErr;
}

// ---------- Quota (cost ceiling, not a cross-user isolation boundary; made atomic in SQL by
// migrations/017_skins.sql's mdshare_reserve_skin_generate, review fixes 2026-12-01, MEDIUM-1 —
// the earlier plain SELECT-count-then-INSERT shape here let 10 concurrent callers at 199/200 all
// succeed, proven in an adversarial review; reserveSkinGenerate() does the count and the insert
// as one statement under a per-owner advisory lock, the same shape migration 016 already uses for
// the document-creation quota) ----------
const DAY_MS = 24 * 3600 * 1000;
function dailyLimit(me) {
  return uidOf(me) === SITE_OWNER_UID ? 200 : 20;
}
export async function reserveGeneration(me) {
  const max = dailyLimit(me);
  const id = `skg_${nanoid(10)}`;
  const allowed = await reserveSkinGenerate(uidOf(me), max, id);
  if (!allowed) {
    // Best-effort retry-after for the error message only (not a security boundary, so a racy read
    // here is harmless): the oldest row inside the current 24h window.
    const since = new Date(Date.now() - DAY_MS).toISOString();
    const rows = await selectOwned('mdshare_skin_generates', me, `created_at=gte.${encodeURIComponent(since)}&select=created_at&order=created_at.asc&limit=1`);
    const retryAfter = rows[0] ? Math.max(1, Math.ceil((Date.parse(rows[0].created_at) + DAY_MS - Date.now()) / 1000)) : Math.ceil(DAY_MS / 1000);
    throw new Refused(429, `Daily restyle limit reached: at most ${max} generations in 24 hours. Retry in ${Math.ceil(retryAfter / 60)} min.`, { retryAfter });
  }
  // The bookkeeping row is already inserted, atomically, by reserveSkinGenerate() above; commit()
  // is a no-op kept only so generateSkin()'s `reservation.commit()` call site needs no change.
  return { commit: () => Promise.resolve() };
}

// ---------- The one entry point that produces tokens a browser will ever receive from a model.
// Always returns { name, why, base, dark, backdrop, css, raw, model } or throws GenerateError/Refused.
// Fallback-quota decision (review fixes 2026-12-01, LOW-1, documented per the review's own "either
// fix" allowance): reserveGeneration() above is called ONCE per generateSkin() call and counts as
// ONE quota attempt, even when callOpenAI() internally falls back from gpt-5.5 to gpt-4o. This is
// deliberate, not an oversight: the fallback only fires for a 'model'-kind failure (callOnce()'s
// GenerateError('model', ...) — a 400/404/5xx HTTP response), and OpenAI's Chat Completions API
// does not bill for a non-2xx response (no completion tokens were ever generated to pay for). A
// user who can reliably provoke a gpt-5.5-only refusal therefore costs this app one counted
// attempt and one real (free) OpenAI error response, then one real, billed gpt-4o call — the same
// total bill as if gpt-4o had been called directly. If OpenAI's billing for a given error class
// ever changes, the fix is to move the reservation inside callOpenAI()'s per-model loop instead.
export async function generateSkin(me, { prompt, base, variation }) {
  const reservation = await reserveGeneration(me);
  let result;
  try {
    result = await callOpenAI({ prompt, base, variation });
  } finally {
    // The attempt (success or failure) is what costs money/time; count it either way.
    await reservation.commit().catch(() => {});
  }
  const { value } = validateTokens(result.raw);
  return { ...value, model: result.model };
}

// ---------- CRUD (mdshare_skins) ----------
const MAX_SKINS_PER_USER = 50;
const SELECT = 'id,created_at,name,prompt,base,tokens';

// Belt-and-suspenders (review fixes 2026-12-01, HIGH-1): re-check a stored row's css/backdrop
// shape on the way OUT too, not just on the way in at saveSkin()/generateSkin() time. Every row in
// mdshare_skins is written exclusively through saveSkin() today, which always calls
// validateTokens() first — so this isn't reachable through the shipped save/generate path. It is
// reachable the instant any row's tokens.css contains something that isn't a bare hex/known font
// stack/radius — a future validator bug (this codebase already shipped one real one: the
// labelled-hex case above), a row inserted directly into the table, or any other bypass of
// saveSkin(). The client (public/assets/restyle.js buildSwatch(), skins.js applyTokens()) also
// re-checks independently — this is defense in depth, not a replacement for that check.
const HEX_RE = /^#[0-9a-f]{6}$/i;
const RADIUS_RE = /^(?:[0-9]|1[0-9]|2[0-4])px$/;
const CSS_HEX_KEYS = ['paper', 'paper-2', 'card', 'card-2', 'ink', 'ink-2', 'ink-3', 'ink-4', 'line', 'line-2', 'accent', 'accent-ink', 'accent-soft', 'accent-line', 'accent-2', 'chrome-ink', 'chrome-ink-2', 'chrome-line'];
const SAFE_FONT_VALUES = Object.values(FONT_STACKS);
const SAFE_CJK_HEAD_VALUES = Object.values(CJK_HEAD_STACKS);
function sanitizeStoredCss(base, css) {
  // validateTokens({ base }) with nothing else always returns a fully-derived, already-safe
  // default css set for that base — reused here as the fallback for any one field that doesn't
  // match its own shape, rather than duplicating the per-base default table.
  const fallback = validateTokens({ base }).value.css;
  const c = css && typeof css === 'object' ? css : {};
  const out = {};
  for (const k of CSS_HEX_KEYS) out[k] = (typeof c[k] === 'string' && HEX_RE.test(c[k])) ? c[k].toLowerCase() : fallback[k];
  out.sans = SAFE_FONT_VALUES.includes(c.sans) ? c.sans : fallback.sans;
  out.serif = SAFE_FONT_VALUES.includes(c.serif) ? c.serif : fallback.serif;
  // style-v2 (2026-12-01): '' (no CJK override — validateTokens' own encoding for cjkHead==='none')
  // is a valid stored value, distinct from a malformed one, which falls back like everything else.
  out['cjk-head'] = c['cjk-head'] === '' || SAFE_CJK_HEAD_VALUES.includes(c['cjk-head']) ? c['cjk-head'] : fallback['cjk-head'];
  out.motif = MOTIFS.includes(c.motif) && c.motif !== 'auto' ? c.motif : fallback.motif;
  out['color-field'] = COLOR_FIELDS.includes(c['color-field']) && c['color-field'] !== 'auto' ? c['color-field'] : fallback['color-field'];
  out['card-shape'] = CARD_SHAPES.includes(c['card-shape']) && c['card-shape'] !== 'auto' ? c['card-shape'] : fallback['card-shape'];
  out.radius = (typeof c.radius === 'string' && RADIUS_RE.test(c.radius)) ? c.radius : fallback.radius;
  return out;
}

function toApi(row) {
  const t = row.tokens || {};
  const base = BASES.includes(t.base) ? t.base : (BASES.includes(row.base) ? row.base : 'warm');
  return {
    id: row.id, created_at: row.created_at, name: row.name, prompt: row.prompt, base,
    dark: t.dark === true,
    backdrop: BACKDROPS.includes(t.backdrop) ? t.backdrop : 'none',
    css: sanitizeStoredCss(base, t.css),
    raw: t.raw,
  };
}

export async function listSkins(me) {
  const rows = await selectOwned('mdshare_skins', me, `select=${SELECT}&order=created_at.desc&limit=${MAX_SKINS_PER_USER}`);
  return rows.map(toApi);
}

export async function getSkin(me, id) {
  const rows = await selectOwned('mdshare_skins', me, `id=eq.${encodeURIComponent(id)}&select=${SELECT}&limit=1`);
  return rows[0] ? toApi(rows[0]) : null;
}

// `tokens` is re-validated here regardless of where it came from (SPEC: never trust it just
// because it looks like a prior generate() response — skin-save is reachable on its own).
//
// Adversarial review L6 (2026-12-02): this used to SELECT a count of the owner's rows, then, in
// the caller, INSERT the new one — the same check-then-act shape reserveGeneration() above was
// moved off of for the generation quota (review fixes 2026-12-01, MEDIUM-1). C2a lets a
// style:write TOKEN drive this at machine speed, and a review proved the race for real (45
// existing + 20 concurrent callers -> 51 rows stored, one over MAX_SKINS_PER_USER). The count and
// the insert are now one statement (migration 024's mdshare_reserve_skin_save, under a per-owner
// advisory lock, same shape as reserveSkinGenerate), so a denied attempt never inserts a row.
export async function saveSkin(me, { name, prompt, tokens }) {
  const { value } = validateTokens({ ...tokens, name: name ?? tokens?.name, why: tokens?.why });
  const id = `sk_${nanoid(12)}`;
  const promptClamped = clampStr(prompt, 200);
  const row = { base: value.base, tokens: { base: value.base, dark: value.dark, backdrop: value.backdrop, css: value.css, raw: value.raw } };
  const allowed = await reserveSkinSave(uidOf(me), MAX_SKINS_PER_USER, id, { name: value.name, prompt: promptClamped, base: value.base, tokens: row.tokens });
  if (!allowed) {
    throw new Refused(400, `You already have ${MAX_SKINS_PER_USER} saved skins (the most this beta keeps). Delete one before saving another.`);
  }
  return toApi({ id, created_at: new Date().toISOString(), name: value.name, prompt: promptClamped, base: value.base, tokens: row.tokens });
}

export async function deleteSkin(me, id) {
  const rows = await deleteOwned('mdshare_skins', me, id);
  return rows.length > 0;
}

// ---------- Input validation for the two client-facing request bodies ----------
const PROMPT_MAX = 200;
// `skin-generate` body: { prompt, base?, variation? }. `variation` is a small integer the client
// increments for "再来一个" so the fake/real model is nudged toward a different answer; it is never
// trusted as anything but a number 1-20.
export function validatePromptInput(body) {
  const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt) return { error: 'prompt is required' };
  if (prompt.length > PROMPT_MAX) return { error: `prompt must be at most ${PROMPT_MAX} characters` };
  const base = BASES.includes(body?.base) ? body.base : undefined;
  const variation = Number.isInteger(body?.variation) ? Math.min(20, Math.max(1, body.variation)) : undefined;
  return { value: { prompt, base, variation } };
}
// Top-level token field names validateTokens() above actually reads -- exported so a caller
// (validateSaveInput below, or a future one) can check INPUT SHAPE without a second value
// validator. Not a second list of allowed VALUES (validateTokens()'s own enums/hex checks stay
// the one place a value is judged): this is only an allow-list of FIELD NAMES, used to catch a
// save_skin call whose fields are missing/misplaced entirely (adversarial review M1, 2026-12-02).
export const TOKEN_FIELDS = ['base', 'dark', 'paper', 'card', 'ink', 'ink2', 'line', 'accent', 'accent2', 'accentInk', 'headFont', 'bodyFont', 'radius', 'backdrop', 'cjkHead', 'motif', 'colorField', 'cardShape'];
// `skin-save` body: { name?, prompt?, base?, tokens: {...} } — `tokens` is whatever a prior
// skin-generate response contained (raw + css), re-validated by saveSkin() regardless.
//
// M1 (adversarial review, 2026-12-02): this used to read ONLY `body.tokens.raw`, silently
// dropping every field when a caller sent them flat on `tokens` itself (exactly the shape
// save_skin's own tool description, and llms.txt, told an agent to send) -- validateTokens({})
// then filled in the warm default and the action still answered {ok: true}. Two fixes, same
// validator:
//  1. Accept EITHER shape: `tokens.raw` (generate_skin's full response) OR `tokens` itself (a
//     flat object of the same field names) -- whichever actually has fields on it.
//  2. Reject (400) rather than silently default when the resolved object has zero fields
//     TOKEN_FIELDS recognizes, or has a field name TOKEN_FIELDS does NOT recognize (a
//     misplaced/garbled shape, e.g. the derived `css` object where raw fields belong) --
//     validateTokens() itself still never rejects a single bad VALUE (same "nudge, don't
//     reject" spirit for anything shaped right); this only catches "nothing here looks like a
//     skin token object at all".
export function validateSaveInput(body) {
  if (!body || typeof body !== 'object' || !body.tokens || typeof body.tokens !== 'object' || Array.isArray(body.tokens)) {
    return { error: 'tokens is required (the object a skin-generate response returned, or its own .raw field)' };
  }
  const hasRaw = body.tokens.raw && typeof body.tokens.raw === 'object' && !Array.isArray(body.tokens.raw);
  const raw = hasRaw ? body.tokens.raw : body.tokens;
  const keys = Object.keys(raw).filter((k) => k !== 'name' && k !== 'why');
  const unknown = keys.filter((k) => !TOKEN_FIELDS.includes(k));
  if (unknown.length) {
    return { error: `tokens has unrecognized field(s): ${unknown.join(', ')} (expected one of ${TOKEN_FIELDS.join(', ')} -- see get_style_contract)` };
  }
  if (keys.length === 0) {
    return { error: `tokens has no recognizable fields (expected one of ${TOKEN_FIELDS.join(', ')} -- typically the object a prior generate_skin call returned, or its .raw field)` };
  }
  return { value: { name: typeof body.name === 'string' ? body.name : undefined, prompt: typeof body.prompt === 'string' ? body.prompt : '', tokens: { ...raw, name: body.name, why: body.tokens.why ?? raw.why } } };
}
