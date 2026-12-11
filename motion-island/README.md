# motion-island: the `:::motion` player bundle

Build-time only. Bundles the Remotion Player (`@remotion/player`) and the `mdshare-cli video` templates (`../mcp/video/src`, shared source, not copied) into **`../public/vendor/motion-island-1.js`**, an IIFE that sets `window.MDShareMotionIsland`. `public/assets/blocks.js` (`<mdshare-motion>`) loads it lazily, only on a page that contains a `:::motion` block.

```
cd motion-island
NODE_ENV=development npm ci      # remotion, @remotion/player, react, react-dom, esbuild (pinned)
npm run build                    # writes public/vendor/motion-island-1.js + motion-island.manifest.json
```

Rebuild whenever anything under `motion-island/src` or `mcp/video/src` changes: the invariant `motion-island-fresh` (and `tests/motion-island.test.mjs`) compares `sourceSha256` in `public/vendor/motion-island.manifest.json` with the hash of the sources and fails when they differ. Bump `VERSION` in `build.mjs` and `MOTION_ISLAND_SRC` in `blocks.js` together when the file name must change (it is cached by name).

Dependencies live here and nowhere else (the web app and `mdshare-cli` stay dependency-free; invariant `video-deps-isolated`).

Licence: Remotion Player falls under the Remotion licence (free for individuals and for-profit companies up to 3 people; a Company License is needed beyond that). See `projects/mdshare/motion-block-2026-12-10/REPORT.md`.
