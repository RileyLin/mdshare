Self-hosted, unmodified webfonts for `skins.css` (same-origin, same pattern as `public/vendor/`).
Latin + Latin Extended subsets only — CJK text always falls back to the reader's system fonts
('PingFang SC' / 'Noto Sans SC' / 'Songti SC' / 'Noto Serif SC' etc., already in `mdshare.css`), so
no multi-megabyte CJK webfont ships to anyone.

- `inter-latin.woff2`, `inter-latin-ext.woff2` — Google Fonts `Inter` (variable, weights 400-700
  in one file per subset), SIL Open Font License 1.1. Used by the **studio** skin.
- `newsreader-latin.woff2`, `newsreader-latin-ext.woff2` — Google Fonts `Newsreader` (variable,
  weights 200-800 in one file per subset, upright only — no italic shipped, to keep the payload
  small), SIL Open Font License 1.1, downloaded 2026-12-08 (wOF2 magic bytes verified). Used by
  the **wow restyle preview** (`public/assets/wow.css`, `agent/wow-restyle`, NOT merged/shipped
  as of this commit) as the default/warm skin's display serif (`--serif`/`--head`) — Riley's
  "a serif display for headings" rule (`projects/mdshare/wow2-2026-12-08/wow2.zh.md`).
- `fraunces-latin.woff2`, `fraunces-latin-ext.woff2` (upright) and `fraunces-italic-latin.woff2`,
  `fraunces-italic-latin-ext.woff2` (italic, used for the pull-quote treatment) — Google Fonts
  `Fraunces` (variable: weight + optical size axes in one file per subset/style), SIL Open Font
  License 1.1. Used by the **editorial** skin.
- `jbmono-latin.woff2`, `jbmono-latin-ext.woff2` — Google Fonts `JetBrains Mono` (variable,
  weights 100-800 in one file per subset), SIL Open Font License 1.1. Used by the **terminal**
  skin (v1) for every text role (`--sans`/`--serif`/`--head`/`--mono` all point at it) — CJK runs
  fall back to the system sans automatically because this font's charset has no CJK glyphs at all,
  no `:lang()` override needed.
- `spacegrotesk-latin.woff2`, `spacegrotesk-latin-ext.woff2` — Google Fonts `Space Grotesk`
  (variable, weights 300-700 in one file per subset), SIL Open Font License 1.1
  (github.com/floriankarsten/space-grotesk, verified against google/fonts' own `ofl/spacegrotesk`
  licence file on 2026-12-01). A geometric-tech display distinct from DM Sans/Inter, for
  startup/cyberpunk/tech vibes.
- `archivo-latin.woff2`, `archivo-latin-ext.woff2` — Google Fonts `Archivo` (variable, weights
  100-900 in one file per subset), SIL Open Font License 1.1 (github.com/Omnibus-Type/Archivo,
  verified against google/fonts' own `ofl/archivo` licence file on 2026-12-01). A neutral grotesk
  for Swiss/poster/brutalist moods.
- `spacemono-latin.woff2`, `spacemono-latin-ext.woff2` (regular) and `spacemono-bold-latin.woff2`,
  `spacemono-bold-latin-ext.woff2` (bold) — Google Fonts `Space Mono` (static weights only, no
  variable axis in Google's catalog), SIL Open Font License 1.1
  (github.com/googlefonts/spacemono, verified against google/fonts' own `ofl/spacemono` licence
  file on 2026-12-01). A second, typewriter-voiced mono for retro/NASA-manual/zine moods, distinct
  from JetBrains Mono's modern-coder look.

The last three families (added 2026-12-01, taste follow-ups) are used **only** by Restyle's
one-sentence custom skin generator (`api/_lib/skins.js` HEAD_FONTS/BODY_FONTS) — no built-in skin
(warm/studio/editorial/terminal) references them; a generated skin's own `--sans`/`--serif` tokens
are the only way they ever reach a page.

All seven font families are downloaded as-is from `fonts.gstatic.com` (the same files Google Fonts
serves), only re-hosted here so the page doesn't depend on a third-party request and the CSP can
stay `font-src 'self'` for them. No glyphs, hinting or metadata were modified.

Press shell (`public/assets/skins-press-shell.css`, press-full-2026-12-10), Latin subset only,
Google Fonts' own `latin` unicode-range slice, downloaded 2026-12-10 (wOF2 magic verified):
- `instrumentserif-italic-latin.woff2` (15 KB) — `Instrument Serif` italic 400, SIL OFL 1.1. The
  shell's display face (titles, the marquee), standing in for licensed display faces such as Cardinal
  Fruit until Riley decides on buying fonts.
- `plexmono-400-latin.woff2`, `plexmono-500-latin.woff2` (10 KB each) — `IBM Plex Mono`, SIL OFL
  1.1. The shell's bracket labels (`[ESC] TO SHELF`), standing in for Suisse Mono.
Headings reuse `newsreader-*` above, body reuses `inter-*`, CJK titles reuse
`cjk/noto-serif-sc/` (unicode-range slices, so only the glyphs a page uses download).
