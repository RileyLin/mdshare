# mdshare front-end architecture: shell vs. reader

_Written 2026-12-10 for the press-shell project (`projects/mdshare/press-full-2026-12-10/`). See `docs/COORDINATION.md` for the contract this and any parallel stream (Remotion video, chart blocks) must keep._

## Why split it

Before this, "the page" was one thing: `api/_lib/ui.js` built the HTML shell (head, header, chrome) and `public/assets/render.js` filled `#content` with the Markdown-derived DOM, and a "skin" (`public/assets/skins.js` + CSS) only ever changed *tokens* on that one shell. The press-shell request is different in kind: a whole new navigation and scene (a WebGL book shelf, a sticky 3D book over a painting, shelf⇄book flight) that must host the *same* reader output, not restyle it. Bolting that onto the one shell as more conditional CSS is how the previous two press attempts (`skins-press.css`/`press.js`, CSS-only) ended up "reading as the same thing" per `ui-taste-pass`: a shell-level change needs its own layer, not more tokens.

## The two layers

```
┌─────────────────────────────────────────────────────────────────┐
│ SHELL  (per-look; "default" and "press" are the only two today) │
│  owns: page frame, navigation (shelf ⇄ doc), scene/background,  │
│        transitions, chrome (header, [ESC], dock)                 │
│  reads: the doc list (api/doc.js shelf/topics), one doc's row    │
│  never: parses Markdown, renders blocks, owns feedback state     │
└─────────────────────────────────────────────────────────────────┘
                              │ mounts into
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ READER  (unchanged: public/assets/render.js + blocks.js)         │
│  owns: Markdown → sanitized DOM, every :::directive, the         │
│        feedback UI (question cards, label toolbar, inline        │
│        answers, "send to agent" dock)                            │
│  reads: design tokens (CSS custom properties) from the active    │
│         shell/skin — never hardcodes colour/font/radius          │
└─────────────────────────────────────────────────────────────────┘
```

- **Default shell** = what exists today: `api/_lib/ui.js`'s `head()`/`header()` + `mdshare.css`. Untouched by this project.
- **Press shell** = new, additive files only (`public/assets/press-shell/shell.js` + `scene.mjs` + `paintings/`, `public/assets/skins-press-shell.css`, `shellBootFn`/`docShellHint` in `api/_lib/ui.js`, `docCoverInfo` in `api/_lib/topics.js`). It does not change how `render.js` or `blocks.js` render (the one touch: `render.js`'s `FRONT_KEYS` accepts the shell's own `shell:`/`cover:`/`backdrop:` keys so a document that sets them keeps a valid frontmatter block); it redefines the token values they already read (`--ink`, `--paper`, `--accent`, font tokens, `--ease`, `--dur-ui`, `--dur-reveal` — see `api/_lib/contract.js`) and supplies its own page frame around the same `#content` mount point the reader always fills.
- A block or future directive (`:::chart`, `:::video`) never knows which shell is active. It reads tokens; the shell sets them. This is what "the other agent's future blocks inherit the look automatically" means concretely.

## The interface between shell and reader

Small and one-directional where possible:

1. **Mount point.** The reader always owns one container (`#content` inside `.prose`). The shell decides what's around it (sticky 3D book + painting vs. nothing) and never reaches inside it.
2. **Tokens.** The shell sets CSS custom properties on `<html>`/`<body>` before the reader paints (same mechanism skins already use: `api/_lib/contract.js` → `contract.generated.js` on the client). No shell-specific class name ever appears inside reader/block code.
3. **Doc list → cover data.** The shell's shelf scene needs `{id, title, lang, created_at, topicSlug, topicLabel, coverMediaId?, wordCount}` per doc — exactly the shape `public/assets/shelf.js`'s existing `coverHtml()` already consumes (it already builds a deterministic typographic cover: `hash(topicSlug||id) % 6` → a tone, title as the dominant type). The press shell's WebGL book re-renders *the same deterministic data* onto a canvas texture instead of a DOM card, so a document's cover identity (tone, title, topic) is identical in both shells — satisfying "every doc gets a book automatically" for free, with no new image-generation call.
4. **Flag.** `window.MDS_SHELL` (`'default' | 'press'`), resolved once, early, by an inline `<head>` boot (`shellBootFn` in `api/_lib/ui.js`, emitted by `ui.js` `head({shell})` only on the doc and shelf pages, before first paint) from, in priority order: a document's own `shell:` frontmatter (doc page only) → `?shell=` query param (and persists it) → `localStorage.mds_shell` → default. The shelf/library pages have no frontmatter, so they use query/localStorage/default only. Setting the attribute (`<html data-shell="press">`) early avoids a flash of the wrong shell; the press CSS is linked on those two pages (cheap, no image/JS payload) and keyed off `[data-shell=press]`, so there is no FOUC and no second page load. `shell.js` itself is injected by a two-line inline loader only when the attribute is set, so the default shell downloads none of the press JS.
5. **Heavy assets load only when the shell is actually press AND WebGL is available AND motion is not reduced.** `press-shell/scene.mjs` is a dynamic `import()` gated on that check; it imports a vendored, tree-shaken three.js (`public/vendor/three-press-0.169.0.min.js`, 121 KB gzip). Default shell pays nothing.
6. **Fallback chain** (cheapest first): reduced motion → press tokens/typography but no canvas (flat jacket, same as the existing CSS-only press skin). No WebGL → same flat fallback. Both are the *existing* non-canvas DOM (shelf.js's typographic cover, or the book-page's flat `.press-jacket`), so "NoWebGL fallback with flat covers" costs nothing new to build — it's "don't mount the canvas."

## How blocks/media plug in (unchanged, restated for this doc)

Per `docs/COORDINATION.md` §1–6: agents still only write Markdown; new visual directives are new entries in `render.js`'s `DIRECTIVES` + `blocks.js`'s custom-element registry; they read tokens, respect the `motion` axis, embed media through the media API, and must degrade for local export. The press shell does not add a second parser — it is purely a frame around the one directive engine's output.

## Default = press (2026-12-10, Riley approved)

- Resolution (api/_lib/ui.js `shellBootFn`): the document's own hint (`shell: press|classic`; any `skin:`, frontmatter or stored, means classic so a styled document keeps its look) > `?shell=press|classic` (persisted; `default` is an alias of classic) > `localStorage.mds_shell` (the reader's Aa → Style choice) > the site default `DEFAULT_SHELL` = `press` (`MDSHARE_DEFAULT_SHELL=classic` reverts server-rendered pages without a code change).
- Every page now carries the boot: doc/shelf build the frame; every other page is role `page` (press tokens + chrome only). The static `public/*.html` pages carry a copy of the boot (tests/press-default.test.mjs keeps it identical), except `/enter` (it may read nothing but its fragment).
- e2e: `withContext` starts each context with the saved choice = classic so the classic suites keep testing classic; `pressDefault: true` gives a first-time visitor (e2e/press-default.mjs).
- Local export (`npx mdshare render`) stays classic.

## The flag, concretely (P1, historical)

- `?shell=press` on `/`, `/topic/:slug`, or `/v/:id` → sets `<html data-shell="press">`, writes `localStorage.mds_shell='press'`, strips the query param from the URL (`history.replaceState`) so sharing a plain link doesn't force the shell on a visitor.
- `?shell=default` clears the stored preference (escape hatch).
- A **shared-link visitor** (anon, no `localStorage`) only ever gets the press shell if the *link itself* carries `?shell=press` or the document's frontmatter sets `shell: press` — their own future visits aren't opted in, because there's no owner-only persistence check for them.
- Production default is unchanged until Riley approves promoting it (`NORTH-STAR.md`/`DECISIONS.md`): no code path makes `press` the default without that approval; this doc's flag design is what makes that safe to ship opt-in behind CI's normal green-merges-automatically rule.

## Migration plan (after Riley approves making it the default)

1. Flip the *default* resolution in `shell-flag.js` from `'default'` to `'press'` (one line) behind an env/flag the team can instantly revert (`PRESS_SHELL_DEFAULT`), not a mass rewrite.
2. Delete the old shelf/book DOM-only rendering paths only once the press shell has shipped to 100% for at least one full release cycle with no `prod-alert` and `e2e/release-check.mjs` covers it — until then both paths stay (press shell *wraps*, it doesn't replace, the reader).
3. Retire `skins-press.css`/`press.js` (the CSS-only per-doc "press skin") in favour of the shell's own tokens, once no saved document still has `skin: press` in frontmatter (`check-invariants` can grep for remaining references before deletion).

## Server-side illustrations (2026-12-11, server-image)

Not part of the shell/reader split, recorded here because it is one more thing the reader renders: a generated image is an ordinary `![alt](media:ID)` the reader already knows. An agent never holds an image-model credential: `generate_image` (MCP) / `mdshare-cli image` / `POST /api/image` send a scene, `api/_lib/image-gen.js` calls Monid (gpt-image-2 low, fallback Qwen-Image 3.0) and stores the PNG through `api/_lib/media.js` `storeGeneratedImage()`, owned by the caller. A persisted job (`mdshare_image_jobs`, migration 034) is the quota ledger, the cache and the cost record, so a slow provider is a poll, not a dropped request. Routing stays inside the 12-function cap: `/api/image[/:id]` rewrite to `api/share.js?resource=image`.

## Spend ledger (launch P4, 2026-12-11)

Every paid provider call is reserved in `api/_lib/spend.js` before it is sent (`openaiRequest()` is the only function that names OpenAI; invariant `paid-calls-through-ledger`). One SQL function, `mdshare_reserve_spend` (migration 035), under one global advisory lock: a per-user daily count per feature (`FEATURES`; override `MDSHARE_SPEND_USER_CAP_<FEATURE>`), one global daily budget (`MDSHARE_DAILY_SPEND_CAP_USD`, default 5, UTC day) and the ledger of estimated cost (request bytes and list prices, rounded up). User #1 is never refused but is counted. At the budget every paid feature is a 429 for everyone else until 00:00 UTC; the first trip of a day writes one `spend_cap_reached` event and one private Inbox document (reserved origin `agent:spend:system`). The owner reads today's spend at `GET /api/doc?action=stats` (`spend`). A new paid provider adds a `FEATURES` entry and calls `reserveSpend(me, feature, estimateMicro)` before its first request.

## Our own press skin + the list view (press-own, 2026-12-11)

- **Skin, not bones.** The shell's structure is unchanged (3D books, shelf, painting behind, serif titles, mono labels). What makes it ours is only tokens and assets: the backdrops are Chinese/Japanese open-access paintings (`public/assets/press-shell/paintings/`, one `PAINTINGS` manifest in `shell.js`, credits in `CREDITS.md`, licence per row checked by `tests/press-shell.test.mjs`); the paper is warm (`--ps-base`), the one accent is terracotta (`--accent`, same family as the ink illustrations); labels are `¶ Recent`-style margin notes (the pilcrow is CSS `::before` on `.ps-label`, text stays clean). A new label or button must use `.ps-label` / the existing button rules, not brackets or ALL CAPS (a unit test fails on both).
- **List view.** `shell.js` `buildList()`: the shelf's other face over the same `action=shelf&covers=1` data, `action=topics` and `action=search` (same endpoints and filters as the classic shelf; no new sorts). `<html data-ps-view="shelf|list">` shows one face; the 3D stage is built lazily the first time the shelf is shown. The choice persists in `localStorage.mds_shelf_view` and `/shelf?view=list`; switching keeps the reader's place (the focused book <-> the current row). `/shelf?shell=default` is still the classic page.
- **The oils stay as an option (Riley, 2026-12-11).** Two painting sets live in `shell.js`: `INK` (default, 10 Chinese/Japanese works) and `OIL` (the earlier 20 Art Institute of Chicago oils). The reader's choice is `localStorage.mds_ps_set` (`'oil'` or `'ink'`), set by the existing Aa → Style picker (entry **Press · oils** next to **Press**, `public/assets/app.js` `STYLE_CHOICES`); the inline `pressShell` loader in `api/_lib/ui.js` turns it into `<html data-ps-set="oil">` before `shell.js` runs, and `skins-press-shell.css` has one alternative token block for it (the earlier grey-blue paper + navy accent). `backdrop: <slug>` frontmatter works for a slug of either set. Nothing else in the shell reads the set; the labels (`¶ Recent`) and the list view are the same in both.
