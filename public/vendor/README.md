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

- three-press-0.169.0.min.js — npm `three@0.169.0` (MIT, © 2010-2024 three.js authors), a
  tree-shaken ESM bundle of only the classes the press shell uses (entry:
  `export { WebGLRenderer, Scene, PerspectiveCamera, BoxGeometry, PlaneGeometry, Mesh,
  MeshStandardMaterial, MeshBasicMaterial, ShaderMaterial, CanvasTexture, Texture, Group,
  AmbientLight, DirectionalLight, SRGBColorSpace, Color, Vector2, Vector3, MathUtils, Raycaster,
  LinearFilter, LinearMipmapLinearFilter } from 'three'`), built with
  `esbuild entry.js --bundle --format=esm --minify --legal-comments=eof` (esbuild 0.24.0):
  482 KB raw / 121 KB gzip, vs 687 KB / 170 KB for the full `build/three.module.min.js`.
  Loaded ONLY by `public/assets/press-shell/scene.mjs`, itself a dynamic `import()` that runs
  only when the press shell is on, WebGL2 works and motion is allowed. The default shell never
  requests it.

- motion-island-1.js — the `:::motion` block's player: `@remotion/player@4.0.549` + `remotion@4.0.549`
  (Remotion License: free for individuals and for-profit companies up to 3 people; source-available,
  see https://www.remotion.dev/license), `react@19.2.0` + `react-dom@19.2.0` (MIT), plus the
  `mdshare-cli video` templates from `mcp/video/src`. Built by `motion-island/build.mjs` (esbuild 0.24.0,
  IIFE, minified; `motion-island.manifest.json` records the source hash and sizes). Loaded ONLY by
  `public/assets/blocks.js` (`loadMotionIsland()`), the first time a `:::motion` block nears the viewport;
  a page without the block never requests it.
