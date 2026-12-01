Self-hosted, unmodified webfonts for `skins.css` (same-origin, same pattern as `public/vendor/`).
Latin + Latin Extended subsets only — CJK text always falls back to the reader's system fonts
('PingFang SC' / 'Noto Sans SC' / 'Songti SC' / 'Noto Serif SC' etc., already in `mdshare.css`), so
no multi-megabyte CJK webfont ships to anyone.

- `inter-latin.woff2`, `inter-latin-ext.woff2` — Google Fonts `Inter` (variable, weights 400-700
  in one file per subset), SIL Open Font License 1.1. Used by the **studio** skin.
- `fraunces-latin.woff2`, `fraunces-latin-ext.woff2` (upright) and `fraunces-italic-latin.woff2`,
  `fraunces-italic-latin-ext.woff2` (italic, used for the pull-quote treatment) — Google Fonts
  `Fraunces` (variable: weight + optical size axes in one file per subset/style), SIL Open Font
  License 1.1. Used by the **editorial** skin.

Both are downloaded as-is from `fonts.gstatic.com` (the same files Google Fonts serves), only
re-hosted here so the page doesn't depend on a third-party request and the CSP can stay
`font-src 'self'` for them. No glyphs, hinting or metadata were modified.
