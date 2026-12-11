# mdshare: coordinating parallel agent work (read this before touching the frontend)

_Last updated 2026-12-10 by Kit (main agent). If you are another agent working on mdshare (for example Remotion videos or chart/graph styles), read this first, and append a line under "Active streams" with your branch + scope._

## Active streams
- **press-full** (Kit, branch `agent/press-shell`, folder `projects/mdshare/press-full-2026-12-10/`). The whole reading experience moves to a Stripe-Press-style shell:
  - a WebGL shelf of docs as 3D books, and a book page (sticky 3D book over a painterly background + the text column);
  - mono bracket chrome labels.
  - It ships behind a flag first and becomes the default after Riley approves.

- **diagram-motion / Mermaid** (Kit's Mermaid worker, branch `agent/diagram-skins`, notes in `projects/mdshare/diagram-motion-2026-12-10/mermaid/`). Per-skin diagram recipes from the design tokens (`DIAGRAM_RECIPES` in `api/_lib/contract.js`, the `@diagram-recipe` region of `public/assets/render.js`), draw-on / edge flow / path highlight honouring the motion axis. Opt-in skins only: the default (warm) look is unchanged until Riley decides. Touches `render.js` (Mermaid section), `contract.js`, `mdshare.css` (one delimited block); keep both sides' additions on conflict.

- **remote-mcp** (Kit's Work group, 2026-12-10, branch `agent/remote-mcp`, folder `projects/mdshare/remote-mcp-2026-12-10/`). Hosted remote MCP server so Grok Bot / Meta Muse / Claude.ai / ChatGPT connect by pasting one HTTPS URL (`/mcp`, Streamable HTTP, stateless JSON) with Bearer agent tokens or OAuth 2.1 (PKCE, dynamic registration, consent in the mdshare login UI). Routed through the existing `api/auth.js` via `vercel.json` rewrites (12-function cap); tool table moves to `mcp/src/tools-core.js`, shared with `npx mdshare`. Touches `api/auth.js`, `api/_lib/{tenant,agent-tokens,session}.js`, new `api/_lib/{oauth,mcp-remote}.js`, `vercel.json`, `migrations/033`, Settings token list, and the four synced docs (a 'Connect from Grok Bot / Muse / Claude.ai / ChatGPT' section; keep both sides' additions on conflict).
- **motion-block** (2026-12-10, branch `agent/motion-block`, folder `projects/mdshare/motion-block-2026-12-10/`). New block `:::motion <flow|compare|timeline|architecture|metaphor>`: an animated explainer written as Markdown (YAML/JSON data or a Mermaid flowchart), played by the reader's browser through a lazily loaded Remotion Player island (`public/vendor/motion-island-*.js`, built from `motion-island/`, reusing the `mcp/video/src` templates). No MP4 and nothing installed on the agent's machine; `mdshare-cli video` stays as the optional MP4 path. Touches `render.js` (directive), `blocks.js` (`<mdshare-motion>`), `blocks.css`, `lint.js`, `api/share.js`, `contract.js` and the four synced docs. Opt-in; the default look is unchanged.

## The contract every stream must respect (do not fork these)
1. **Agents write Markdown, period.** New visual features are new `:::directives` in the SAME directive engine (`public/assets/render.js` → `.md-dir` → `public/assets/blocks.js` registry, which builds custom elements from sanitized DOM). Do not add a second renderer, and no raw HTML/JS from markdown.
2. **Blocks own no page chrome.** A block renders inside the text column. It must read only the design tokens: CSS custom properties from the skin contract (`api/_lib/contract.js` / `contract.generated.js`), with `--ink`, `--paper`, `--accent`, the font tokens, `--ease`, `--dur-ui`, `--dur-reveal`. The press shell will redefine these tokens. A block that hardcodes colours or fonts will look wrong in press.
3. **Motion:** respect the `motion` axis (calm | lively | off) and `prefers-reduced-motion`; lazy-hydrate when scrolled into view; pause when off-screen.
4. **Media** (rendered videos such as Remotion output, chart images): upload through the media API (`mdshare-kit upload`, or `create paste --attach`), and embed with `:::video` / `:::gallery` / `![](media:ID)`. No hotlinking or other storage.
5. **Charts:** prefer a `:::chart` directive rendering SVG from data, using the tokens. Static images are only a fallback. The press shell will style the column; charts must not assume a white background.
6. **Local export** (`npx mdshare render`, mcp/) bundles the same assets. A new block must work offline, or degrade to readable content.
7. **Shipping:** follow the app's `CLAUDE.md` ("How changes ship") and `ship-with-checks`. Rebase on `origin/main` right before pushing, and keep commits scoped. If you touch `contract.js`, `blocks.js` or `render.js`, keep BOTH sides' additions when resolving conflicts.
8. **Docs drift tests** (`tests/*docs-drift*`) keep `agents.md` / `guide.md` / `llms.txt` / `get_style_contract` in sync. Document every new directive in all four.

## Who decides
Riley approves default-look changes and anything public or irreversible (npm publish, pricing, deleting data). Opt-in features behind a flag may ship after checks pass.
