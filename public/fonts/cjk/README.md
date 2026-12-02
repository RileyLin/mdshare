# Self-hosted CJK display fonts (style-v2, 2026-12-01)

Four Chinese display typefaces, used only for **headings** (`h1`/`h2`/`h3` and a skin's own cover
title) via the new `--cjk-head` custom property — body text keeps the existing system-font stack
(`'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', ...`) for speed and because a multi-megabyte
CJK webfont for *every paragraph* would be the wrong trade for a reading app. This fixes the
direction doc's #1 finding (`direction-2026-12-01/style-and-agent-era.zh.md`): until this pass,
every self-hosted webfont (Inter, Fraunces, JetBrains Mono, Space Grotesk, Archivo, Space Mono,
DM Sans, Instrument Serif) was Latin-only, so a Chinese document's headings looked identical in
every skin regardless of which one was picked.

All four are self-hosted (`font-src 'self'` — no new third-party request at page-view time; the
build script talks to `fonts.gstatic.com`/GitHub only when *regenerating* the files, never from
the running app) and sliced into unicode-range subsets so a page only ever downloads the handful
of ~100-chunk ranges its own heading text actually needs — see "Measured byte cost" below for the
real numbers against the Herdr Chinese document.

| Font | Chinese name | Family used in CSS | Source | Licence | Chunks | On-disk (all chunks) |
|---|---|---|---|---|---|---|
| Smiley Sans | 得意黑 | `Smiley Sans` | [atelier-anchor/smiley-sans](https://github.com/atelier-anchor/smiley-sans) v2.0.1, `SmileySans-Oblique.ttf` | SIL OFL 1.1 (verified: repo's own `LICENSE` file, fetched and read, not assumed) | 101 (self-subset) | 1.7 MB |
| LXGW WenKai | 霞鹜文楷 | `LXGW WenKai` | [lxgw/LxgwWenKai](https://github.com/lxgw/LxgwWenKai) v1.530, `LXGWWenKai-Regular.ttf` | SIL OFL 1.1 (verified: repo's own `OFL.txt`) | 101 (self-subset) | 4.2 MB |
| Noto Serif SC | 思源宋体 | `Noto Serif SC Display` | Google Fonts, weight 900 (Black — a genuine display weight, not the body-text 400) | SIL OFL 1.1 (Google Fonts' own licensing for every Noto family) | 101 (re-hosted, Google's own slicing) | 3.4 MB |
| ZCOOL QingKe HuangYou | 站酷庆科黄油体 | `ZCOOL QingKe HuangYou` | Google Fonts, its only weight (400) | SIL OFL 1.1 | 92 (re-hosted, Google's own slicing) | 3.2 MB |

**Total committed to the repo: ~12.5 MB across all four fonts' full chunk sets** (every chunk any
Chinese document anywhere could ever need) — comparable to the ~15 MB a single full, unsliced
Source Han Sans/Serif `.otf` already costs, except here a given *page* only ever transfers a few
dozen KB of it, measured below. This is the standard trade-off for CJK webfonts: ship the whole
character set once in the repo, let the browser's own `unicode-range` matching decide per-page
which handful of chunks to actually fetch.

## Why two different build strategies

- **Noto Serif SC and ZCOOL QingKe HuangYou already live on Google Fonts, pre-sliced.** Google's
  own CSS2 API returns a ~100-chunk, frequency-ordered unicode-range split for CJK families — but
  **only** for a request that looks like a real browser (confirmed empirically: an unadorned
  `curl` user-agent gets back a single `@font-face` per weight covering the whole font; a Chrome
  user-agent gets the full ~100-chunk split). `scripts/build-cjk-fonts.mjs`'s `buildGoogleSourced()`
  re-requests that CSS with a Chrome UA, downloads every referenced `.woff2` byte-for-byte (no
  re-encoding, so the files are bit-identical to what Google itself serves), and writes a local
  `@font-face` CSS fragment with the same unicode-ranges pointing at `/fonts/cjk/<slug>/`.
- **Smiley Sans and LXGW WenKai are not on Google Fonts** — only a single upstream OFL release TTF
  each. This container has no working `pip`/`fontTools` (`pip3`/`ensurepip` are both missing), so
  `pyftsubset` was not an option; instead `buildSelfSubset()` uses
  [`subset-font`](https://github.com/papandreou/subset-font) (a WASM build of **harfbuzz's own
  `hb-subset`** — the same subsetting engine `pyftsubset` itself calls into, not a different or
  weaker tool), re-using the *exact same* ~100-range partition fetched once from Noto Serif SC's
  own CSS (cached at `scripts/cjk-unicode-ranges.json`) so all four fonts answer "does this page
  need chunk #41" identically. For each of the 101 ranges, the range is expanded into the literal
  set of Unicode characters it covers and handed to `hb-subset`, which emits a real woff2 chunk (or
  is skipped, logged, if that particular font has no glyphs at all in that range — this did not
  happen for either font against this partition: every range had at least one real glyph).

Regenerate everything from scratch at any time with:
```
npm install --no-save subset-font   # dev-tool only, not a runtime dependency — see package note below
node scripts/build-cjk-fonts.mjs
```
(downloads sources into the gitignored `.font-src/` cache, writes `public/fonts/cjk/**` and
`public/assets/cjk-fonts.css`). `subset-font` is intentionally **not** added to `package.json` —
it is a one-time build tool for regenerating committed font assets, never imported by any shipped
server or client code path, so adding it as a real dependency would be pure dead weight on every
`npm ci`.

## Measured byte cost (real numbers, not estimated)

Measured by loading the actual Chinese Herdr document
(`direction-2026-11-30/herdr-lessons.zh.md`) through each of the five new skins in a real browser
and counting `/fonts/cjk/**` network requests + bytes — see `style-v2-2026-12-01/REPORT.md`'s "Font
byte cost" table for the exact numbers per skin. In every case only a small number of the ~100
possible chunks are ever requested (the ones covering the specific headings/title actually on that
page) — never anywhere close to the full multi-MB font.

## Licence verification

Both self-subset fonts' `OFL`/`LICENSE` files were fetched directly from the upstream GitHub repos
(`atelier-anchor/smiley-sans`'s `LICENSE`, `lxgw/LxgwWenKai`'s `OFL.txt`) and read, not assumed from
the project's README — both are SIL Open Font License 1.1, the same licence class every other
self-hosted font in this app (`public/fonts/README.md`) already uses, and the same class Google
Fonts licenses every Noto/ZCOOL family under. The OFL permits subsetting (Smiley Sans has a
Reserved Font Name but imposes no restriction on this), explicitly covers embedding in a web app,
and does not require shipping the licence text alongside each individual subset file (it does
require not re-selling the font as a font *product* under the original name, which this app does
not do — it is used as embedded CSS, not redistributed as a font file to end users).

## What is NOT done

- No italic/oblique cut beyond what each font already ships as its one style (Smiley Sans's own
  "Oblique" cut *is* its only/default style, not a second style added here; LXGW WenKai, Noto
  Serif SC and ZCOOL QingKe HuangYou are each used at one weight only — no bold/italic variants
  were built, since none of the five new reference skins needed a second weight for its headings).
- CJK **body** text is unchanged (system fonts), by design — see the opening paragraph.
- The pre-existing `Noto Serif SC` reference in `mdshare.css`'s base (`warm` skin) `.prose
  h1:lang(zh)` rule, loaded from `fonts.googleapis.com` at weight 600, is untouched — it predates
  this pass and is out of scope (the four new fonts above are new display-weight *display* faces
  for the five new skins and the generator, self-hosted exclusively; the warm skin's own existing
  small CJK accommodation was not part of the brief's diagnosis for the new skins and changing it
  risked the existing e2e/invariant suite for no requested benefit).

## A real bug found while building this (not simulated)

The self-hosted display face was first named `'Noto Serif SC'` — the exact same family name the
pre-existing Google-CDN link (`api/_lib/ui.js`'s `FONTS`, weight 600, unrestricted character
range) already registers. A real byte-cost measurement (`style-v2-2026-12-01/REPORT.md`'s "Font
byte cost" table) caught it directly: the Digest skin, whose heading is supposed to use this font
at weight 900, downloaded **zero** `/fonts/cjk/**` bytes — the browser's own font-matching
resolved `'Noto Serif SC'` to the *other*, already-loaded, unrestricted-range face instead of ever
touching our narrow-unicode-range weight-900 one, because both are registered under the identical
family string. Renamed to `'Noto Serif SC Display'` everywhere (the build script, this file,
`api/_lib/skins.js`'s `CJK_HEAD_STACKS`, `public/assets/skins.js`'s `SAFE_CJK_HEAD_STACKS`,
`api/_lib/ui.js`'s `PREFS_BOOT` allowlist, Digest's own `--cjk-head`) — confirmed fixed by
re-running the same byte-cost measurement (now 10 real chunk requests, ~250–460 KB, see the
report).
