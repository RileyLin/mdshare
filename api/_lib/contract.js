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
  // research-skin-2026-12-09: opt-in, closely modelled on an Anthropic research post -- see
  // skins.js's own BASES comment and projects/mdshare/research-skin-2026-12-09/REPORT.md.
  research: 'a calm, quiet research-paper/essay feel -- serif body, a left contents rail, a small Published/Team/Category metadata table, almost no colour',
  press: 'literary book-jacket feel: a full-bleed cover per document, big serif chapter openers, near-chromeless reading',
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
  // Blocks P1 (2026-12-08, projects/mdshare/blocks-2026-12-08): the showcase blocks'
  // (:::scrolly/:::stat/:::before-after) choreography level. A document sets it in frontmatter
  // (`motion: calm`) or an agent sets it per-document over set_document_style, exactly like
  // titleVariant/summaryVariant above -- VARIANT_AXES is the one list both read from. The
  // reader's own Aa-panel "Motion style" choice (app.js PREFS.motionLevel) overrides this per
  // device; the existing on/off Motion switch and prefers-reduced-motion both still always win
  // (public/assets/app.js resolveMotionLevel()). `off` here matches the reader's switch being
  // off, not a 4th separate state.
  motion: {
    values: ['calm', 'lively', 'off'],
    default: 'lively',
    whenToUse: {
      calm: 'a simple fade/count, no sticky-pin travel or staggered entrance on scrolly/stat/before-after — dense technical docs, or an accessibility-conscious audience',
      lively: 'the full choreography on scrolly/stat/before-after — the default for most docs',
      off: 'no entrance motion or count-up at all on these blocks (same as the reader turning Motion off)',
    },
  },
  // P2 adds calloutVariant / tableVariant / tocVariant here, same shape.
};

// Blocks P1 (2026-12-08): the showcase blocks implemented so far, one entry per `:::name`
// directive, each with a short description and a copy-pasteable one-line (newlines as `\n`)
// markdown example -- what get_style_contract (api/doc.js's `contract` action) surfaces to an
// agent so it can use a block without re-deriving its syntax from llms.txt/guide.md. Kept here
// (not duplicated into render.js/lint.js) because this is the one "what can an agent use, and
// how" surface; render.js's own DIRECTIVES array (public/assets/render.js, mirrored in
// api/_lib/lint.js) is the actual parser allow-list and is checked against this list's ids by
// tests/contract.test.mjs (every BLOCKS id must be a real DIRECTIVES entry, so this can never
// name a block the renderer doesn't actually implement).
// Explanatory images (images-2026-12-09, projects/mdshare/images-2026-12-09/DECISIONS.md): the
// diagram-vs-metaphor split and per-doc-type image counts, surfaced through get_style_contract
// so an agent gets this WITHOUT re-deriving it from public/agents.md/guide.md/llms.txt each time
// (same reason BLOCKS lives here instead of only in those three files -- "what can an agent use,
// and how", one source, checked for drift against the prose docs by
// tests/images-docs-drift.test.mjs). Not an enforced server-side rule (no invariant rejects a
// document with zero images or the wrong count) -- a soft, strongly-recommended convention, same
// posture as VARIANT_AXES' whenToUse lines.
export const IMAGE_GUIDANCE = {
  everyDocNeedsAtLeastOne: true,
  countByDocType: {
    'brief/fyi': '1 cover-ish image',
    'explainer/learn': '1 cover + 1 per major concept, up to about 4 total',
    'decision memo': '1 cover + a diagram of the options being decided between',
    research: '1 cover + a diagram for each comparison/number the doc leans on',
  },
  realVsIdea: 'Decide this FIRST, before picking a tool (images-2026-12-09, Riley\u2019s decision on cards /v/yeDj9BItHu): a REAL thing (a company, a product, a page, a job post, a chart someone actually published) gets a screenshot or the company\u2019s own logo, captioned with the source URL and the capture date. An IDEA (an abstract point, a feeling, a made-up number) gets a diagram or a generated metaphor image (see diagramVsMetaphor). No stock photos.',
  noStockPhotos: 'Never use a stock photo (Unsplash, Pexels, etc.) -- a stock photo is generic and never actually about this document. Real things get a screenshot/logo; ideas get a diagram/metaphor.',
  diagramVsMetaphor: {
    diagram: 'For anything that must be ACCURATE (a process, an architecture, a number/before-after comparison): write it as an SVG (an inline ![alt](data:image/svg+xml;base64,<...>) image, or `mdshare-cli diagram file.svg` for a :::gallery slot) with real <text> elements. 100% accurate, matches the page\u2019s skin colors, effectively free.',
    metaphor: 'For a feeling/intuition about an abstract idea (what does "agent compaction" FEEL like?): call the `generate_image` tool (or `mdshare-cli image "<scene>"`): the SERVER draws it, nothing to install, 50 free per month, default style ink (oil|paper too). NEVER ask the image model to draw words/numbers into the picture -- it renders text (worst of all Chinese) as garbled nonsense. Write the explanation in the prose/alt text/caption instead; the image only needs to carry the feeling.',
  },
  noTextInGeneratedImages: 'A metaphor image must never contain letters, numbers, or any other text drawn inside it. generate_image and mdshare-cli image refuse prompts that ask for this.',
  altAndCaptionRequired: 'Every image needs real alt text (what it shows, in one phrase) and, for a metaphor image, a one-sentence caption in the prose right before or after it naming the idea it illustrates -- the image alone never carries the explanation.',
  tools: {
    cliScreenshot: 'mdshare-cli screenshot <url> [--selector CSS] [--highlight "CSS or text"] [--width 1280|390] [--full] [--doc ID] [--alt "..."] -- for a REAL page: dismisses cookie banners (best effort), highlights/crops an element, uploads, prints the snippet plus a caption line with the source URL and capture date. Refuses non-http(s) and private URLs.',
    cliLogo: 'mdshare-cli logo <domain> [--doc ID] -- fetches the company\u2019s OWN logo from its site (apple-touch-icon, icon link, og:image, header SVG), picks the largest square-ish one, uploads it. No third-party logo API.',
    cliImage: 'generate_image {prompt, style?, aspect?, alt?, doc_id?} (MCP) or mdshare-cli image "<scene>" [--style ink|oil|paper] [--aspect 16:9|1:1|4:3|3:4|9:16] [--doc ID] -- the server generates, stores it as your media and returns ![alt](media:ID); 50 free/month, identical requests cached and free, `--local-bedrock` = old local path.',
    cliDiagram: 'mdshare-cli diagram file.svg [--doc ID] -- rasterizes an SVG you wrote to PNG and uploads it, for a :::gallery slot only; prefer an inline data: URI for anywhere else.',
    cliVideo: 'mdshare-cli video <flow|compare|timeline|architecture|metaphor> (--data spec.json | --from diagram.mmd) [--doc ID] [--skin BASE] [--caption "..."] -- ONLY when you need a real MP4 to share elsewhere: renders a 10-30 s muted 720p video locally (Remotion; one-time `--setup`), uploads it, prints a `:::video autoplay poster=ID` block. For an animation inside a document use `:::motion` instead.',
  },
  // motion-block-2026-12-10 (Riley approved 19:59 PST): the DEFAULT way to animate. Data shapes, limits and
  // examples live in /motion.md (public/motion.md), not here: this contract has a hard character cap.
  motion: {
    default: 'To animate something inside a document write `:::motion <flow|compare|timeline|architecture|metaphor>` (YAML/JSON data, or a Mermaid flowchart for flow) with a caption; the READER\u2019s browser plays it, in the page\u2019s own look. No MP4, nothing to install. `mdshare-cli video` only when you need a real MP4 file elsewhere.',
    reference: '/motion.md',
  },
  // diagram-motion-2026-12-10 (Riley approved, cards on /v/3oNUK8g12q): when a VIDEO beats a picture.
  video: {
    whenToUse: 'Use a video ONLY where the point is change over time, a sequence, or something flowing: a request travelling through services, a process step by step, a number growing, events in order. Everything that is a single state (a comparison you can read at a glance, a chart, a feeling) stays an image or diagram.',
    maxPerDoc: 'At most 1-2 videos per document, usually after the paragraph that introduces the flow, never as the cover.',
    templates: {
      flow: 'a Mermaid flowchart walked node by node',
      compare: 'bars that grow with count-up numbers',
      timeline: 'events appearing along a line',
      architecture: 'request/reply packets between service boxes',
      metaphor: 'slow zoom over an uploaded image, with captions',
    },
    captionRequired: 'The video is baked and muted (a reader who switches skin does not get a re-coloured video): always pass a caption that states the point; it renders under the player.',
    limits: '10-30 s, 720p H.264, about 0.1-3 MB. Same data limits as :::motion (reference: /motion.md).',
  },
};
deepFreeze(IMAGE_GUIDANCE);


// Diagram recipes (diagram-motion-2026-12-10, projects/mdshare/diagram-motion-2026-12-10): how a
// ```mermaid diagram looks under each built-in base. A recipe holds NO colours and NO font names:
// `text`/`title`/`small` name a font TOKEN (sans | serif | head | mono, the CSS custom properties of
// the active skin) and the palette is derived at draw time from the skin's own colour tokens
// (--ink, --paper, --card, --accent ...; public/assets/render.js, @diagram-recipe region), so a
// Restyle-generated skin or the press shell's redefined tokens recolour diagrams for free.
//   look        classic | handDrawn | neo  (mermaid's own drawing styles; handDrawn only for ink-like bases)
//   background  card = the diagram sits on its own card (today's look) | transparent = drawn on the page
//   stroke      line weight in px for edges and node outlines
//   radiusScale fraction of the skin's --radius token used for node corners (0 = square)
//   text/title/small  font token for labels / chart titles / axis + edge labels
//   labels      plain | bracket (edge labels set as mono `[ label ]`)
//   palette     accent = accent-led colourful series | duo = ink + accent only | mono = near-monochrome
//   motion      draw = draw-on + hover highlight (+ edge flow when asked) | none
// `warm` (the classic look) is not applied unless a custom skin or an author hint asks for it
// (render.js keeps the legacy config byte-for-byte). The press SHELL (html[data-shell=press]) sets
// its own tokens on warm and gets the `press` recipe below; render.js DG_PRESS_SHELL switches that off.
export const DIAGRAM_LOOKS = ['classic', 'handDrawn', 'neo'];
export const DIAGRAM_FONT_TOKENS = ['sans', 'serif', 'head', 'mono'];
export const DIAGRAM_RECIPES = {
  warm: { look: 'classic', background: 'card', stroke: 1, radiusScale: 0.35, text: 'sans', title: 'head', small: 'sans', labels: 'plain', palette: 'accent', motion: 'draw' },
  studio: { look: 'classic', background: 'card', stroke: 1.25, radiusScale: 0.6, text: 'sans', title: 'head', small: 'sans', labels: 'plain', palette: 'accent', motion: 'draw' },
  editorial: { look: 'classic', background: 'card', stroke: 1, radiusScale: 1, text: 'serif', title: 'head', small: 'sans', labels: 'plain', palette: 'duo', motion: 'draw' },
  terminal: { look: 'classic', background: 'card', stroke: 1, radiusScale: 0, text: 'mono', title: 'mono', small: 'mono', labels: 'bracket', palette: 'duo', motion: 'draw' },
  notion: { look: 'classic', background: 'card', stroke: 1, radiusScale: 0.7, text: 'sans', title: 'head', small: 'sans', labels: 'plain', palette: 'accent', motion: 'draw' },
  digest: { look: 'classic', background: 'card', stroke: 0.75, radiusScale: 0, text: 'serif', title: 'head', small: 'sans', labels: 'plain', palette: 'duo', motion: 'draw' },
  origin: { look: 'neo', background: 'card', stroke: 1.25, radiusScale: 0.8, text: 'sans', title: 'head', small: 'sans', labels: 'plain', palette: 'accent', motion: 'draw' },
  linear: { look: 'classic', background: 'card', stroke: 1, radiusScale: 0.75, text: 'sans', title: 'head', small: 'sans', labels: 'plain', palette: 'duo', motion: 'draw' },
  raft: { look: 'handDrawn', background: 'card', stroke: 1.75, radiusScale: 0.6, text: 'sans', title: 'head', small: 'sans', labels: 'plain', palette: 'duo', motion: 'draw' },
  research: { look: 'classic', background: 'card', stroke: 1, radiusScale: 1, text: 'sans', title: 'head', small: 'sans', labels: 'plain', palette: 'mono', motion: 'draw' },
  press: { look: 'classic', background: 'transparent', stroke: 0.75, radiusScale: 1, text: 'serif', title: 'serif', small: 'mono', labels: 'bracket', palette: 'duo', motion: 'draw' },
};
// What get_style_contract returns for diagrams: the authoring hints and what each reader sees.
export const DIAGRAM_GUIDANCE = {
  summary: 'Write a normal ```mermaid block; do not style it. It takes the look of the reader\u2019s skin (fonts, colours, weight, corners, card or transparent, drawing style), light and dark. The classic look (base warm) is unchanged; the press shell uses the Press recipe. Motion (draw-on, highlight, %% flow: on) applies under every skin and the press shell, not under the classic look; %% look: works everywhere.',
  hints: {
    look: 'First line, a Mermaid comment: `%% look: hand` | `%% look: classic` | `%% look: neo`: that drawing style for this one diagram. Unknown values are ignored.',
    flow: '`%% flow: on`: dots travel along a flowchart\u2019s edges (data flow). Off by default.',
  },
  motion: 'Draws on when scrolled into view (about a second), lights the connected path on hover or tap, pauses off screen. The motion axis (calm | lively | off) and prefers-reduced-motion are respected.',
  neverWrite: 'Never put colours, fonts or `%%{init}%%` themes in a diagram: the skin does that, and they break in dark mode and other skins.',
};

export const BLOCKS = {
  scrolly: {
    summary: 'A sticky media/diagram pane with steps that scroll past; the active step highlights, and a step with its own image swaps the pinned one. Stacks (media above each step) on a phone.',
    example: ':::scrolly\n![Overview](diagram.png)\n\n### Step one\nProse for step one.\n\n### Step two\n![Diagram for step two](diagram2.png)\nProse — this step\u2019s own image replaces the pinned one.\n:::',
  },
  stat: {
    summary: 'Big numbers that count up when scrolled into view, each with a label and an optional delta/source line. One line per stat: "VALUE | LABEL" plus optional "| delta: TEXT" / "| source: TEXT" (either order), and an optional trailing {up|down|accent} tone on the delta.',
    example: ':::stat\n76s | end-to-end benchmark | delta: from 336s {down}\n2,400 | lines of code\n$230 | Claude API spend | source: usage dashboard\n:::',
  },
  'before-after': {
    summary: 'A draggable divider comparing two panes (text, code or images), keyboard-accessible with the arrow keys. Needs exactly two ###-level sections; their heading text becomes the pane labels.',
    example: ':::before-after\n### Before\n```python\nfor i in range(n):\n    out[i] = a[i] + b[i]\n```\n### After\n```python\nout = a + b  # vectorized\n```\n:::',
  },
  // media-2026-12-09 (projects/mdshare/media-2026-12-09): images/video stored in a private
  // Supabase Storage bucket, referenced by the `media:<id>` scheme a POST /api/media + finalize
  // flow returns (mdshare-kit upload). `gallery`'s example deliberately uses TWO images so the
  // drift-guard's own "closes with :::" check and this feature's intended shape (a grid, not a
  // single image — a single image needs no block at all) are both visible in the one example an
  // agent copies.
  gallery: {
    summary: 'A responsive grid of images with a tap-to-enlarge lightbox (swipe on a phone, arrow keys + Escape on desktop). Each image is an ordinary ![caption](media:ID) line; its alt text becomes the caption.',
    example: ':::gallery\n![Awards wall, 2024](media:abc1234567)\n![Founder photo at launch](media:def1234567)\n:::',
  },
  motion: {
    summary: 'An animated explainer the reader\u2019s browser plays (no video file): `:::motion <flow|compare|timeline|architecture|metaphor> caption="the point"` + YAML/JSON data in the `mdshare-cli video --data` shapes (flow: a Mermaid flowchart, or `from=mermaid`). Only for change over time, 1-2 per doc. Muted, plays in view, pauses offscreen, final frame under reduced motion / Motion off, takes the page\u2019s skin. Caption = real text under it. Reference: /motion.md.',
    example: ':::motion flow caption="A cache hit skips the model call."\nflowchart LR\n  A[Request] --> B{Cache hit?}\n  B -->|yes| C[Return cached answer]\n  B -->|no| D[Call the model] --> C\n:::',
  },
  video: {
    summary: 'A video player (controls, poster frame, playsinline). First line media:<ID> from an upload, optional caption line under it. `:::video autoplay` plays muted+looped only while in view (off under reduced motion / Motion off); `poster=<media id>` adds a still. `mdshare-cli video` prints this block. To animate inside a document prefer :::motion.',
    example: ':::video\nmedia:abc1234567\nThe restyle, before and after.\n:::',
  },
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
deepFreeze(BLOCKS);
deepFreeze(DIAGRAM_RECIPES);
deepFreeze(DIAGRAM_GUIDANCE);
deepFreeze(DIAGRAM_LOOKS);
deepFreeze(DIAGRAM_FONT_TOKENS);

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
    const r = DIAGRAM_RECIPES[id];
    if (!r) { problems.push(`DIAGRAM_RECIPES is missing an entry for base "${id}"`); continue; }
    if (!DIAGRAM_LOOKS.includes(r.look)) problems.push(`DIAGRAM_RECIPES.${id}.look "${r.look}" is not one of ${DIAGRAM_LOOKS.join(', ')}`);
    if (!['card', 'transparent'].includes(r.background)) problems.push(`DIAGRAM_RECIPES.${id}.background must be card or transparent`);
    if (!['plain', 'bracket'].includes(r.labels)) problems.push(`DIAGRAM_RECIPES.${id}.labels must be plain or bracket`);
    if (!['accent', 'duo', 'mono'].includes(r.palette)) problems.push(`DIAGRAM_RECIPES.${id}.palette must be accent, duo or mono`);
    if (!['draw', 'none'].includes(r.motion)) problems.push(`DIAGRAM_RECIPES.${id}.motion must be draw or none`);
    for (const k of ['text', 'title', 'small']) if (!DIAGRAM_FONT_TOKENS.includes(r[k])) problems.push(`DIAGRAM_RECIPES.${id}.${k} must name a font token (${DIAGRAM_FONT_TOKENS.join(', ')}), never a font name`);
    if (!(r.stroke >= 0.5 && r.stroke <= 3)) problems.push(`DIAGRAM_RECIPES.${id}.stroke must be 0.5-3 px`);
    if (!(r.radiusScale >= 0 && r.radiusScale <= 1)) problems.push(`DIAGRAM_RECIPES.${id}.radiusScale must be 0-1`);
    if (JSON.stringify(r).match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)) problems.push(`DIAGRAM_RECIPES.${id} must hold no colour literals; palettes derive from skin tokens`);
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
// The two page shells (press-default 2026-12-10). `press` (the book shell: a 3D book over a
// painting beside the text, mono bracket chrome) is the default; `classic` is the previous default
// look, and every skin above renders on it. Kept equal to api/_lib/ui.js DEFAULT_SHELL by
// tests/press-default.test.mjs.
export const SHELLS = {
  default: 'press',
  choices: {
    press: 'The default: the document as a book (3D jacket over a painting, the text beside it), mono [ BRACKET ] chrome. Falls back to a flat jacket without WebGL or with reduced motion.',
    classic: 'The previous default look; every skin (skin: research, editorial ...) renders on it.',
  },
  howToChoose: 'Readers: Aa menu -> Style (Press, Classic, or a skin), saved on their device. A document: frontmatter `shell: classic` (or `shell: press`); a document that sets `skin:` keeps that skin on the classic shell. A link: ?shell=classic or ?shell=press. Local export (npx mdshare render) uses classic.',
};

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
    blocks: BLOCKS,
    // choose-guide-2026-12-11: which block for which situation lives in /choose.md (a table; this contract has a hard size cap).
    chooseBlock: 'Which block for which situation (table): /choose.md',
    imageGuidance: IMAGE_GUIDANCE,
    shells: SHELLS,
    diagramGuidance: DIAGRAM_GUIDANCE,
    // Differences from the default recipe, one line per base (get_style_contract has a size cap); the client asset below carries the full objects.
    diagramRecipes: Object.fromEntries(Object.entries(DIAGRAM_RECIPES).map(([k, r]) => [k, describeRecipe(r)])),
  });
}

// What a base's recipe changes from the default (warm) one: look, background, fonts, labels, palette.
function describeRecipe(r) {
  const base = DIAGRAM_RECIPES.warm, diff = [];
  for (const k of ['look', 'background', 'text', 'title', 'small', 'labels', 'palette']) if (r[k] !== base[k]) diff.push(`${k} ${r[k]}`);
  return diff.length ? diff.join(', ') : 'same as the default recipe';
}

// The static subset (no per-owner data) C1b bakes into public/assets/contract.generated.js.
export function buildStaticContract() {
  const { skins, ...rest } = buildContract({ savedSkins: [] });
  // buildContract() already returned a clone, so `rest` is already independent; one more clone
  // of the reshaped result costs little and keeps this function's own output independent too,
  // regardless of how buildContract()'s internals change later.
  return structuredClone({ ...rest, diagramRecipes: DIAGRAM_RECIPES, builtInSkins: skins.builtIn });
}
