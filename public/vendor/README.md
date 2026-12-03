Vendored, unmodified browser builds (same-origin so pages don't depend on third-party CDNs):

- marked-12.0.2.min.js — npm `marked@12.0.2` (`marked.min.js`), MIT
- purify-3.4.18.min.js — npm `dompurify@3.4.18` (`dist/purify.min.js`), Apache-2.0 / MPL-2.0
- highlight-11.9.0.min.js — npm `@highlightjs/cdn-assets@11.9.0` (`highlight.min.js`), BSD-3-Clause

- mermaid-11.17.2.min.js — npm `mermaid@11.17.2` (`dist/mermaid.min.js`, same bytes jsDelivr serves for `mermaid@11` on 2026-11-25), MIT. Loaded only when a document contains a mermaid block.

- budoux-0.10.5/ — npm `budoux@0.10.5` (ESM `module/` build), Apache-2.0. Only the files an
  explicit `titleVariant` headline's own CJK phrase segmentation needs, unmodified: `parser.js`
  (the base `Parser` class — not the HTML-processing/web-component build, which bundles a
  `MutationObserver`-driven custom element this renderer doesn't use), `data/html_spec.js` (its
  one relative import), and `data/models/zh-hans.js` (the Simplified Chinese phrase model only —
  `index.js`'s own bundle pulls in ja/ja_word/th/zh-hant too, which this feature doesn't need).
  Loaded on demand (same lazy-script pattern as mermaid above), only when an explicit
  `titleVariant` h1 actually contains a CJK character (`public/assets/app.js`'s `wrapCjkPhrases`).
