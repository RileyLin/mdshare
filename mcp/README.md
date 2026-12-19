# mdshare MCP server

The [mdshare](https://mdshare-rileylins-projects.vercel.app) agent toolkit: one rulebook for all
your AI agents. Correct an agent once (a label, a card, an ending, or just say it in chat) and
mdshare turns the correction into a rule you approve once; `get_rules` delivers it to every agent
you use from here on. The rules live on top of mdshare's reading/sharing surface: publish
Markdown as a beautifully rendered page, read back reader feedback, and restyle how a document
looks — all from an MCP client (Claude Code, Codex, Cursor, OpenClaw, ...) or the bundled
`mdshare-cli`.

## Hosted assistants (nothing to install)

Grok Bot, Meta Muse, Claude.ai and ChatGPT cannot run `npx`. They connect to the same tools (plus `generate_image`, which the published 1.4.0 stdio server lacks until the next release) through
mdshare's remote MCP server: add a custom connector and paste
`https://mdshare-rileylins-projects.vercel.app/mcp` (OAuth sign-in, or an
`Authorization: Bearer <your-token>` header). This package and that endpoint share one tool table.

## Local export (offline, no account, no token)

`mdshare render` turns one Markdown file into one self-contained HTML file that looks exactly
like the hosted reading page and works with the network fully off -- no sign-up, no token, no
server at all. It embeds the SAME renderer/skins/blocks client code the hosted page serves (built
from this monorepo's own source at publish time, never a fork), so blocks, skins, dark mode,
reduced motion and the opening animation all still work.

```bash
npx mdshare render report.md                      # -> report.html, one file, open it anywhere
npx mdshare render report.md -o out.html --skin studio --motion calm
npx mdshare lint report.md                         # the same checks a hosted publish receipt shows
npx mdshare doctor report.md                       # lint + which block fits where prose carries a decision/sequence/numbers
npx mdshare init-skill                              # writes generic writing/formatting conventions
                                                     # into .claude/skills/mdshare-writing/SKILL.md
                                                     # (not a personal rulebook) so your own agent
                                                     # can polish Markdown before rendering it
```

What it does, automatically:
- **Local images/video are inlined** as `data:` URIs (so one `.html` file is the whole document);
  above ~20MB of local media it warns and suggests `--no-inline-media`, which copies the files
  beside the output instead of inlining them.
- **CJK uses the reader's own system fonts** -- no multi-megabyte Chinese webfont is ever
  bundled. Self-hosted **Latin** fonts (Studio/Editorial/etc. skins) are inlined only when the
  individual file is under about 60KB; a larger one is dropped so that font name falls through to
  a plain system serif/sans/mono instead -- either way, zero network requests.
- **Mermaid is included only if the document actually uses a ```mermaid block**; `highlight.js`
  only if it has a code fence. A plain text document therefore ships without either.
- **Server-only features are hidden, not broken**: no sharing panel, no feedback dock, no inline
  AI "explain this", no owner account UI. `:::question`/`:::question-multi`/`:::question-text`
  cards render read-only (exactly like a public reader sees them on the hosted page) with one
  added "copy my answers" button -- tap a choice, then copy a short text block to paste back to
  your own agent.
- **A typical text document is well under a megabyte**; one with several self-hosted skin fonts,
  a mermaid diagram, or embedded video runs larger -- `mdshare render` prints an exact size
  breakdown (css/js/media/markdown) every time, never a guess.

Verified with Playwright (zero `page.on('request')` events beyond the file's own load, zero
console/page errors, at 390px and 1280px, light/dark/reduced-motion) -- see this monorepo's
`e2e/local-export-check.mjs`.

## Install (the MCP server + token-based tools)

```bash
claude mcp add mdshare --env MDSHARE_AGENT_TOKEN=<your-token> -- npx -y mdshare
```

Or add it to your client's own MCP config (Codex `~/.codex/config.toml`, Cursor
`.cursor/mcp.json`, ...):

```json
{
  "mcpServers": {
    "mdshare": {
      "command": "npx",
      "args": ["-y", "mdshare"],
      "env": { "MDSHARE_AGENT_TOKEN": "<your-token>" }
    }
  }
}
```

`npx -y -p mdshare mdshare-cli setup <claude-code|codex|cursor|openclaw|curl>` prints the exact
snippet for your client. Never put the token in the config file you commit — use your client's
own secret-reference mechanism, or an environment variable set outside version control.

## Getting a token

Open **Settings → API tokens** on your mdshare instance and create one, or mint it from a
terminal:

```bash
npx -y -p mdshare mdshare-cli login --name "my-agent" --scopes documents:read,documents:write,activity:read,activity:write,style:read,style:write
```

Pick only the scopes your agent actually needs — none are implied by any other:

| Scope | Lets the token... |
|---|---|
| `documents:read` | read and search the whole library, not just what it created |
| `documents:write` | publish new documents |
| `documents:publish` | toggle public/private on documents it created |
| `documents:publish:any` | toggle public/private on **any** document (broader; opt in deliberately) |
| `activity:read` | read receipts and reader feedback |
| `activity:write` | mark feedback resolved |
| `style:read` | read the customization contract, a document's style, and the account's saved skins |
| `style:write` | change a document's style, generate/save a skin — **and delete any of the account's saved skins**, not just ones this token made |
| `rules:read` | read the owner's active, synced writing/communication rules |
| `rules:propose` | trigger a rule proposal from existing feedback — create-only, never activates/retires a rule |
| `corrections:write` | record a correction said in chat (not on a page) — create-only, counts toward a rule proposal alongside page feedback |
| `cards:write` | update ONE inline answer card's answer, but only while the owner has an open "让 Kit 核实" request on that exact card |

A token with nothing checked still creates (always private) and can read back only its own rows.
Full details: `https://<your-instance>/agents` and `https://<your-instance>/llms.txt`.

## Self-hosting

Set `MDSHARE_BASE_URL` to your own instance's origin (no path) and every tool — not just
publishing — points there:

```json
{ "env": { "MDSHARE_BASE_URL": "https://your-instance.vercel.app", "MDSHARE_AGENT_TOKEN": "<your-token>" } }
```

Per-endpoint variables (`MDSHARE_DOC_API`, `MDSHARE_DIAGRAM_API`, `MDSHARE_ARCHIFY_API`,
`MDSHARE_PASTES_API`, `MDSHARE_PIN_API`, `MDSHARE_AUTH_API`, `MDSHARE_API`) still work as explicit
overrides for a single endpoint, if you need one pointed somewhere different.

## The MCP tools

This list is generated from the server's own tool definitions (`src/tools.ts`) — a test in the
main mdshare repo fails the build if this table and the server's real tool list ever disagree.

| Tool | Does |
|---|---|
| `share_markdown` | publish Markdown → URL (`markdown`, optionally `ttl`, `keep`, `parent`, `origin`, `ask`) |
| `share_diagram` | publish a standalone SVG as a page |
| `upload_media` | upload a small image (base64, <=5MB: png/jpeg/webp/gif) for `![](media:<id>)`, `:::gallery` or `:::video`; bigger files and video go through the CLI's `upload` instead (`documents:write`) |
| `generate_image` | the SERVER draws one illustration from a scene description and stores it as your media; returns the `![alt](media:<id>)` to paste. Nothing to install, no image-model account (`prompt`, optional `style` ink/oil/paper, `aspect` 16:9/1:1/4:3/3:4/9:16, `alt`, `doc_id`); 50 free images per month per account, identical requests cached and free (`documents:write`). `mdshare-cli image "<scene>"` is the CLI form |
| `auth_status` | what this token is and which scopes it holds |
| `search_documents` | search/list the library (`documents:read`) |
| `read_document` | read a document's raw content back by id + kind |
| `publish_document` | flip a document public/private (`documents:publish`, own rows only) |
| `list_feedback` | the reader's paragraph feedback, open by default (`activity:read`) |
| `resolve_feedback` | mark feedback resolved/dismissed, optionally linking the revision and an inline `reply` (`activity:write`) |
| `ack_feedback` | mark a submitted item picked up, before the fix is published -- the owner's open page shows it live (`activity:write`) |
| `update_inline_card` | update an inline answer card after the owner asked Kit to verify it -- stamps source: agent, keeps the previous answer as undo (`cards:write`; refused unless there is an open "让 Kit 核实" request for that exact card) |
| `get_style_contract` | the customization contract: built-in skins, this account's saved skins, every variant axis + allowed values (`style:read`) |
| `get_document_style` | a document's current style metadata (`style:read`) |
| `set_document_style` | merge-patch a document's style metadata, no new version, `null` clears an axis (`style:write`) |
| `generate_skin` | preview colour/font tokens from a one-sentence description — not saved (`style:write`) |
| `save_skin` | save a custom skin (yours, or a kept `generate_skin` result) (`style:write`) |
| `list_skins` | list this account's saved skins, in full (`style:read`) |
| `get_rules` | the owner's active, approved writing/communication rules (`rules:read`) |
| `record_correction` | record a correction said in CHAT (not on a page) about how you wrote or behaved — counts toward a rule proposal alongside page feedback (`corrections:write`) |

Every tool that can fail with a 403 is refused with the exact missing scope named in the error;
any other failure (400/401/404/429) says so plainly instead.

## mdshare-cli

A dependency-free CLI covering the same ground without an MCP client: `mdshare-cli login|status|
search|read|create|publish|feedback|ack|resolve|versions|setup|render|lint|doctor|init-skill`. Run
`npx -y -p mdshare mdshare-cli` with no arguments for the full command list. The token is
**never** a CLI argument — only `MDSHARE_AGENT_TOKEN`, `MDSHARE_AGENT_TOKEN_FILE`, or
`--token-file <path>`. `render`/`lint`/`doctor`/`init-skill` (see "Local export" above) need none of that
— they never touch the network at all.

### Pictures and short videos for a doc

- `mdshare-cli video <flow|compare|timeline|architecture|metaphor> (--data spec.json | --from diagram.mmd) [--doc ID]`
  renders a 10-30 s, 720p explainer clip on your machine with [Remotion](https://remotion.dev), uploads it
  and prints a ready `:::video` block. Colours and fonts come from the doc's look. Run
  `mdshare-cli video --setup` once (it installs Remotion into its own folder, not into this package);
  `mdshare-cli video --help` lists each template's data. Use it only for change over time or a flow,
  at most 1-2 per doc. Remotion's own licence applies to you: free for individuals and companies of up
  to 3 people, paid above that (see remotion.dev/license).
- `mdshare-cli image "<scene>" [--style ink|oil|paper] [--aspect 16:9] [--doc ID]` asks the mdshare **server** to
  draw one illustration (the same action as the `generate_image` tool) and prints the `![alt](media:ID)` to paste.
  Nothing to install and no AWS needed; it uses the agent token the other commands use. 50 free images per
  month per account, identical requests are cached and free; `image --status` shows your quota. The old local
  route (`image "<scene>" --local-bedrock`, an EC2 machine whose IAM role may call `bedrock:InvokeModel`) is
  an optional advanced path. Write any real text on the page, not inside the picture.

## License

MIT
