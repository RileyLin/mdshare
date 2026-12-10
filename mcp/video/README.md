# mdshare-video — Remotion templates for `mdshare-cli video`

Not an app, not a dependency of mdshare-cli. These are the five explainer-video templates
(`flow`, `compare`, `timeline`, `architecture`, `metaphor`) that `mdshare-cli video` renders locally.

- `src/lib/` pure ESM, no React: Mermaid-flowchart parser, layered layout, **spec → scene builders**
  (positions, step order, frame timings, wrapped captions). Unit-tested in `tests/video-scene.test.mjs`.
- `src/templates/*.jsx` draw a finished scene; they contain no layout or content decisions.
- `src/skin.jsx` loads the site's own stylesheets, sets `data-skin`/`data-theme` and reads the
  resulting custom properties, so colours and fonts always come from the skin tokens.
- `render.mjs` runs inside the installed runtime: bundle (cached by source hash) → H.264 MP4 + JPEG poster.

Install once with `mdshare-cli video --setup` (copies this folder to `~/.mdshare/video-runtime` or
`$MDSHARE_VIDEO_DIR`, runs `npm install`, downloads Remotion's own headless Chrome). Licence: Remotion is
free for individuals, non-profits and companies up to 3 people; larger companies need a Remotion
company licence (https://www.remotion.dev/license). The runtime is installed on the user's own machine
under their own licence status; mdshare does not redistribute Remotion.
