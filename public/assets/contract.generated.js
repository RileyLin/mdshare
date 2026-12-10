// GENERATED FILE — do not hand-edit.
// Run `node scripts/build-contract-assets.mjs` and commit the result whenever
// api/_lib/contract.js's VARIANT_AXES/SKIN_AXES/SKIN_BASE_INFO/NEVER_TOUCH change.
// scripts/check-invariants.mjs's contract-generated-in-sync check fails the build if this file
// ever drifts from buildStaticContract()'s current output (contract/PLAN.md §1.3).
// Source: api/_lib/contract.js, CONTRACT_VERSION 2026-12-02.1.
//
// Read by public/assets/render.js (FRONT_KEYS.titleVariant/summaryVariant) and
// public/assets/skins.js (SAFE_MOTIFS/SAFE_COLOR_FIELDS/SAFE_CARD_SHAPES/SAFE_FONT_STACKS/
// SAFE_CJK_HEAD_STACKS) instead of each keeping its own literal copy of these lists. Both files
// fall back to their own literal copy if this script failed to load for any reason — the
// renderer must never break on a missing/stale asset.
window.MDShareContract = {
  "version": "2026-12-02.1",
  "skinAxes": {
    "base": {
      "values": [
        "warm",
        "studio",
        "editorial",
        "terminal",
        "notion",
        "digest",
        "origin",
        "linear",
        "raft"
      ],
      "default": "warm"
    },
    "cjkHead": {
      "values": [
        "auto",
        "none",
        "smiley",
        "wenkai",
        "notoserif",
        "zcool"
      ],
      "default": "auto",
      "stacks": {
        "smiley": "'Smiley Sans', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', system-ui, sans-serif",
        "wenkai": "'LXGW WenKai', 'Noto Serif SC', 'Songti SC', Georgia, serif",
        "notoserif": "'Noto Serif SC Display', 'Noto Serif SC', 'Songti SC', Georgia, serif",
        "zcool": "'ZCOOL QingKe HuangYou', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', system-ui, sans-serif"
      }
    },
    "motif": {
      "values": [
        "auto",
        "none",
        "numerals",
        "prompt",
        "seal",
        "rule-marks",
        "corner-mark",
        "bubble"
      ],
      "default": "auto"
    },
    "colorField": {
      "values": [
        "auto",
        "none",
        "full-bleed",
        "band",
        "duotone"
      ],
      "default": "auto"
    },
    "cardShape": {
      "values": [
        "auto",
        "rounded",
        "sharp",
        "pill",
        "bracket"
      ],
      "default": "auto"
    },
    "backdrop": {
      "values": [
        "none",
        "glow",
        "sunset",
        "grid",
        "paper-grain",
        "scanlines"
      ],
      "default": "none"
    },
    "headFont": {
      "values": [
        "Inter",
        "Fraunces",
        "JetBrains Mono",
        "DM Sans",
        "Instrument Serif",
        "Space Grotesk",
        "Archivo",
        "Space Mono"
      ],
      "default": "Fraunces",
      "stacks": {
        "Inter": "'Inter', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
        "DM Sans": "'DM Sans', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
        "Fraunces": "'Fraunces', 'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', Georgia, serif",
        "Instrument Serif": "'Instrument Serif', 'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', Georgia, serif",
        "JetBrains Mono": "'JetBrains Mono', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', ui-monospace, monospace",
        "Space Grotesk": "'Space Grotesk', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
        "Archivo": "'Archivo', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
        "Space Mono": "'Space Mono', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', ui-monospace, monospace"
      }
    },
    "bodyFont": {
      "values": [
        "Inter",
        "DM Sans",
        "Fraunces",
        "JetBrains Mono",
        "Space Grotesk",
        "Archivo",
        "Space Mono"
      ],
      "default": "DM Sans",
      "stacks": {
        "Inter": "'Inter', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
        "DM Sans": "'DM Sans', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
        "Fraunces": "'Fraunces', 'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', Georgia, serif",
        "Instrument Serif": "'Instrument Serif', 'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', Georgia, serif",
        "JetBrains Mono": "'JetBrains Mono', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', ui-monospace, monospace",
        "Space Grotesk": "'Space Grotesk', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
        "Archivo": "'Archivo', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
        "Space Mono": "'Space Mono', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', ui-monospace, monospace"
      }
    }
  },
  "variantAxes": {
    "titleVariant": {
      "values": [
        "auto",
        "plain",
        "cover",
        "boot"
      ],
      "default": "auto",
      "whenToUse": {
        "auto": "keep whatever the active skin already does for the title block",
        "plain": "a calm, unadorned H1 — dense/technical docs that shouldn't look like a magazine",
        "cover": "magazine kicker + big headline + meta row — a report or announcement, cover-page feel",
        "boot": "a terminal-style '# ' prefixed heading — code/CLI/retro-computing docs"
      }
    },
    "summaryVariant": {
      "values": [
        "auto",
        "box",
        "chips",
        "quote"
      ],
      "default": "auto",
      "whenToUse": {
        "auto": "keep the active skin's own default TL;DR treatment",
        "box": "a bordered card — the safe default for a short paragraph summary",
        "chips": "a row of pills — the summary is naturally 2-5 short items/numbers",
        "quote": "an unboxed pull-quote — one punchy one-liner, magazine-style"
      }
    },
    "motion": {
      "values": [
        "calm",
        "lively",
        "off"
      ],
      "default": "lively",
      "whenToUse": {
        "calm": "a simple fade/count, no sticky-pin travel or staggered entrance on scrolly/stat/before-after — dense technical docs, or an accessibility-conscious audience",
        "lively": "the full choreography on scrolly/stat/before-after — the default for most docs",
        "off": "no entrance motion or count-up at all on these blocks (same as the reader turning Motion off)"
      }
    }
  },
  "neverTouch": [
    "Readable text (headings, paragraphs, table cells, list items) renders byte-identical across every skin/variant/layout — enforced by e2e/compare-docs.mjs.",
    "No raw CSS or JS from a prompt or token ever reaches the page — every value is checked against this contract's own enum/regex, never string-concatenated into a <style> or executed (skins.js validateTokens(), public/assets/skins.js applyTokens()).",
    "No external URLs — every font is one of the server-hosted FONT_STACKS/CJK_HEAD_STACKS; backdrops are pure CSS; nothing here ever fetches a model- or token-supplied URL.",
    "Contrast is enforced, not advisory — ink/paper >= 7:1, ink2/paper >= 4.5:1, chrome tokens >= 4.5:1 against card (skins.js ensureContrast())."
  ],
  "blocks": {
    "scrolly": {
      "summary": "A sticky media/diagram pane with steps that scroll past; the active step highlights, and a step with its own image swaps the pinned one. Stacks (media above each step) on a phone.",
      "example": ":::scrolly\n![Overview](diagram.png)\n\n### Step one\nProse for step one.\n\n### Step two\n![Diagram for step two](diagram2.png)\nProse — this step’s own image replaces the pinned one.\n:::"
    },
    "stat": {
      "summary": "Big numbers that count up when scrolled into view, each with a label and an optional delta/source line. One line per stat: \"VALUE | LABEL\" plus optional \"| delta: TEXT\" / \"| source: TEXT\" (either order), and an optional trailing {up|down|accent} tone on the delta.",
      "example": ":::stat\n76s | end-to-end benchmark | delta: from 336s {down}\n2,400 | lines of code\n$230 | Claude API spend | source: usage dashboard\n:::"
    },
    "before-after": {
      "summary": "A draggable divider comparing two panes (text, code or images), keyboard-accessible with the arrow keys. Needs exactly two ###-level sections; their heading text becomes the pane labels.",
      "example": ":::before-after\n### Before\n```python\nfor i in range(n):\n    out[i] = a[i] + b[i]\n```\n### After\n```python\nout = a + b  # vectorized\n```\n:::"
    },
    "gallery": {
      "summary": "A responsive grid of images with a tap-to-enlarge lightbox (swipe on a phone, arrow keys + Escape on desktop). Each image is an ordinary ![caption](media:ID) line; its alt text becomes the caption.",
      "example": ":::gallery\n![Awards wall, 2024](media:abc1234567)\n![Founder photo at launch](media:def1234567)\n:::"
    },
    "video": {
      "summary": "A video player (controls, native poster frame, playsinline). First line is media:<ID> from the upload step; an optional second line is a caption, shown under the player. \":::video autoplay\" additionally autoplays muted+looped for a short clip — disabled under reduced motion or the reader's Motion switch, same as every other block's choreography.",
      "example": ":::video\nmedia:abc1234567\nThe restyle, before and after.\n:::"
    }
  },
  "builtInSkins": [
    {
      "id": "warm",
      "info": "plain readable, when nothing bolder fits"
    },
    {
      "id": "studio",
      "info": "product/launch feel"
    },
    {
      "id": "editorial",
      "info": "magazine/print feel"
    },
    {
      "id": "terminal",
      "info": "code/TUI/retro-computing feel"
    },
    {
      "id": "notion",
      "info": "calm personal workspace feel"
    },
    {
      "id": "digest",
      "info": "luxurious design-magazine feel"
    },
    {
      "id": "origin",
      "info": "dark fintech/SaaS marketing feel"
    },
    {
      "id": "linear",
      "info": "precise dark developer-tool feel"
    },
    {
      "id": "raft",
      "info": "playful nostalgic chat feel"
    }
  ]
};
