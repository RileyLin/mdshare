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
        "raft",
        "research",
        "press"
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
        "Space Mono": "'Space Mono', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', ui-monospace, monospace",
        "Newsreader": "'Newsreader', 'Noto Serif SC Display', 'Noto Serif SC', 'Songti SC', Georgia, serif"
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
        "Space Mono",
        "Newsreader"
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
        "Space Mono": "'Space Mono', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', ui-monospace, monospace",
        "Newsreader": "'Newsreader', 'Noto Serif SC Display', 'Noto Serif SC', 'Songti SC', Georgia, serif"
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
      "summary": "A video player (controls, native poster frame, playsinline). First line is media:<ID> from the upload step; an optional second line is a caption, shown under the player. \":::video autoplay\" additionally autoplays muted+looped for a short clip, only while scrolled into view (paused offscreen) — disabled under reduced motion or the reader's Motion switch, same as every other block's choreography. Optional flag `poster=<media id>` (\":::video autoplay poster=ID\") shows a still image before play and to readers who never autoplay. `mdshare-cli video` prints this block ready to paste.",
      "example": ":::video\nmedia:abc1234567\nThe restyle, before and after.\n:::"
    }
  },
  "imageGuidance": {
    "everyDocNeedsAtLeastOne": true,
    "countByDocType": {
      "brief/fyi": "1 cover-ish image",
      "explainer/learn": "1 cover + 1 per major concept, up to about 4 total",
      "decision memo": "1 cover + a diagram of the options being decided between",
      "research": "1 cover + a diagram for each comparison/number the doc leans on"
    },
    "realVsIdea": "Decide this FIRST, before picking a tool (images-2026-12-09, Riley’s decision on cards /v/yeDj9BItHu): a REAL thing (a company, a product, a page, a job post, a chart someone actually published) gets a screenshot or the company’s own logo, captioned with the source URL and the capture date. An IDEA (an abstract point, a feeling, a made-up number) gets a diagram or a generated metaphor image (see diagramVsMetaphor). No stock photos.",
    "noStockPhotos": "Never use a stock photo (Unsplash, Pexels, etc.) -- a stock photo is generic and never actually about this document. Real things get a screenshot/logo; ideas get a diagram/metaphor.",
    "diagramVsMetaphor": {
      "diagram": "For anything that must be ACCURATE (a process, an architecture, a number/before-after comparison): write it as an SVG (an inline ![alt](data:image/svg+xml;base64,<...>) image, or `mdshare-cli diagram file.svg` for a :::gallery slot) with real <text> elements. 100% accurate, matches the page’s skin colors, effectively free.",
      "metaphor": "For a feeling/intuition about an abstract idea (what does \"agent compaction\" FEEL like?): generate an illustration with `mdshare-cli image \"<scene>\"` (defaults to --style ink; --style oil|paper also available). NEVER ask the image model to draw words/numbers into the picture -- it renders text (worst of all Chinese) as garbled nonsense. Write the explanation in the surrounding prose/alt text/caption instead; the image only needs to carry the feeling."
    },
    "noTextInGeneratedImages": "A metaphor image must never contain letters, numbers, or any other text drawn inside it. mdshare-cli image already refuses prompts that ask for this -- see its own error message for exactly which phrasings trigger the refusal.",
    "altAndCaptionRequired": "Every image needs real alt text (what it shows, in one phrase) and, for a metaphor image, a one-sentence caption in the prose right before or after it naming the idea it illustrates -- the image alone never carries the explanation.",
    "tools": {
      "cliScreenshot": "mdshare-cli screenshot <url> [--selector CSS] [--highlight \"CSS or text\"] [--width 1280|390] [--full] [--doc ID] [--alt \"...\"] -- for a REAL page: dismisses common cookie banners (best effort), can highlight/crop to an element, uploads, prints the snippet plus a caption line with the source URL and capture date. Refuses non-http(s) and private/localhost URLs.",
      "cliLogo": "mdshare-cli logo <domain> [--doc ID] -- fetches the company’s OWN logo from its site (apple-touch-icon, <link rel=\"icon\">, og:image fallback, or a header SVG logo), picks the largest square-ish one, uploads it. No third-party logo API, no signup.",
      "cliImage": "mdshare-cli image \"<scene prompt>\" [--style oil|ink|paper] [--doc ID] [--model ID] [--aspect 16:9] [--force] -- generates via Bedrock, defaults to --style ink (Riley's picked default, 2026-12-09; oil and paper stay selectable), refuses text-in-image prompts, uploads, caches by prompt hash, logs cost.",
      "cliDiagram": "mdshare-cli diagram file.svg [--doc ID] -- rasterizes an SVG you wrote to PNG and uploads it, for a :::gallery slot only; prefer an inline data: URI for anywhere else.",
      "cliVideo": "mdshare-cli video <flow|compare|timeline|architecture|metaphor> (--data spec.json | --from diagram.mmd) [--doc ID] [--skin BASE] [--theme light|dark] [--caption \"...\"] [--force] [--no-upload] -- renders a 10-30 s muted 720p explainer video locally (Remotion; one-time `mdshare-cli video --setup`), reads colours/fonts from the page's look (default: the press shell; --skin or the doc's skin: = that classic skin), uploads video + poster through the media API, caches by hash, logs to ~/.mdshare/video-log.jsonl, and prints a ready `:::video autoplay poster=ID` block. You pick a template and pass data; you never write animation code."
    },
    "video": {
      "whenToUse": "Use a video ONLY where the point is change over time, a sequence, or something flowing: a request travelling through services, a process step by step, a number growing, events in order. Everything that is a single state (a comparison you can read at a glance, a chart, a feeling) stays an image or diagram.",
      "maxPerDoc": "At most 1-2 videos per document, usually after the paragraph that introduces the flow, never as the cover.",
      "templates": {
        "flow": "a Mermaid flowchart walked node by node (same diagram you can also place statically with ```mermaid) -- use `mdshare-cli video flow --from diagram.mmd`",
        "compare": "bars that grow with count-up numbers (e.g. uncached $0.32 vs cached $0.06)",
        "timeline": "events appearing one after another along a line",
        "architecture": "request/reply packets moving between service boxes",
        "metaphor": "slow Ken Burns over an existing image (e.g. from `mdshare-cli image`) with captions"
      },
      "captionRequired": "The video is baked: a reader who switches skin does not get a re-coloured video, and the video is muted. Always pass a caption that states the point in words (it renders under the player), and keep the key fact in the surrounding prose too.",
      "limits": "10-30 s, 720p H.264, about 0.1-3 MB, muted. Flow up to 24 nodes, compare 2-6 items, timeline 2-8 events, architecture up to 12 nodes and 16 flows."
    }
  },
  "shells": {
    "default": "press",
    "choices": {
      "press": "The default: the document as a book (3D jacket over a painting, the text beside it), mono [ BRACKET ] chrome. Falls back to a flat jacket without WebGL or with reduced motion.",
      "classic": "The previous default look; every skin (skin: research, editorial ...) renders on it."
    },
    "howToChoose": "Readers: Aa menu -> Style (Press, Classic, or a skin), saved on their device. A document: frontmatter `shell: classic` (or `shell: press`); a document that sets `skin:` keeps that skin on the classic shell. A link: ?shell=classic or ?shell=press. Local export (npx mdshare render) uses classic."
  },
  "diagramGuidance": {
    "summary": "Write a normal ```mermaid block; do not style it. The diagram takes the look of the skin the reader sees: fonts, colours, line weight, corner radius, card or transparent background and drawing style all come from that skin’s design tokens, in light and dark. The classic look (base warm) is unchanged; the press shell uses the Press recipe. Motion (draw-on, highlight, %% flow: on) applies under every skin and the press shell, not under the classic look; %% look: works everywhere.",
    "hints": {
      "look": "First line of the diagram, a Mermaid comment: `%% look: hand` | `%% look: classic` | `%% look: neo`. Forces that drawing style for this one diagram (hand-drawn is already the default only for ink-like skins). Unknown values are ignored.",
      "flow": "Second hint line: `%% flow: on` puts small dots moving along the edges of a flowchart (data flow). Off by default; skipped when the reader has Motion off."
    },
    "motion": "Diagrams draw on when they scroll into view (about one second), highlight the connected path on hover or tap (flowcharts), and pause off screen. The motion axis (calm | lively | off) and prefers-reduced-motion are respected: off shows the finished diagram at once.",
    "recipes": "Per-base recipes live in this contract under diagramRecipes (look, background, stroke, radiusScale, text/title/small font tokens, labels, palette, motion). Press draws on the paper with hairlines and mono bracket labels, Research is near-monochrome Inter, Terminal is mono, Raft draws hand-drawn lines; the rest follow their own tokens.",
    "neverWrite": "Never put colours, fonts or `%%{init}%%` theme blocks in a diagram to match a skin: the skin does that, and a hard-coded colour breaks in dark mode and in other skins."
  },
  "diagramRecipes": {
    "warm": {
      "look": "classic",
      "background": "card",
      "stroke": 1,
      "radiusScale": 0.35,
      "text": "sans",
      "title": "head",
      "small": "sans",
      "labels": "plain",
      "palette": "accent",
      "motion": "draw"
    },
    "studio": {
      "look": "classic",
      "background": "card",
      "stroke": 1.25,
      "radiusScale": 0.6,
      "text": "sans",
      "title": "head",
      "small": "sans",
      "labels": "plain",
      "palette": "accent",
      "motion": "draw"
    },
    "editorial": {
      "look": "classic",
      "background": "card",
      "stroke": 1,
      "radiusScale": 1,
      "text": "serif",
      "title": "head",
      "small": "sans",
      "labels": "plain",
      "palette": "duo",
      "motion": "draw"
    },
    "terminal": {
      "look": "classic",
      "background": "card",
      "stroke": 1,
      "radiusScale": 0,
      "text": "mono",
      "title": "mono",
      "small": "mono",
      "labels": "bracket",
      "palette": "duo",
      "motion": "draw"
    },
    "notion": {
      "look": "classic",
      "background": "card",
      "stroke": 1,
      "radiusScale": 0.7,
      "text": "sans",
      "title": "head",
      "small": "sans",
      "labels": "plain",
      "palette": "accent",
      "motion": "draw"
    },
    "digest": {
      "look": "classic",
      "background": "card",
      "stroke": 0.75,
      "radiusScale": 0,
      "text": "serif",
      "title": "head",
      "small": "sans",
      "labels": "plain",
      "palette": "duo",
      "motion": "draw"
    },
    "origin": {
      "look": "neo",
      "background": "card",
      "stroke": 1.25,
      "radiusScale": 0.8,
      "text": "sans",
      "title": "head",
      "small": "sans",
      "labels": "plain",
      "palette": "accent",
      "motion": "draw"
    },
    "linear": {
      "look": "classic",
      "background": "card",
      "stroke": 1,
      "radiusScale": 0.75,
      "text": "sans",
      "title": "head",
      "small": "sans",
      "labels": "plain",
      "palette": "duo",
      "motion": "draw"
    },
    "raft": {
      "look": "handDrawn",
      "background": "card",
      "stroke": 1.75,
      "radiusScale": 0.6,
      "text": "sans",
      "title": "head",
      "small": "sans",
      "labels": "plain",
      "palette": "duo",
      "motion": "draw"
    },
    "research": {
      "look": "classic",
      "background": "card",
      "stroke": 1,
      "radiusScale": 1,
      "text": "sans",
      "title": "head",
      "small": "sans",
      "labels": "plain",
      "palette": "mono",
      "motion": "draw"
    },
    "press": {
      "look": "classic",
      "background": "transparent",
      "stroke": 0.75,
      "radiusScale": 1,
      "text": "serif",
      "title": "serif",
      "small": "mono",
      "labels": "bracket",
      "palette": "duo",
      "motion": "draw"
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
    },
    {
      "id": "research",
      "info": "a calm, quiet research-paper/essay feel -- serif body, a left contents rail, a small Published/Team/Category metadata table, almost no colour"
    },
    {
      "id": "press",
      "info": "literary book-jacket feel: a full-bleed cover per document, big serif chapter openers, near-chromeless reading"
    }
  ]
};
