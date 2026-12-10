# mdshare MCP server

The [mdshare](https://mdshare-rileylins-projects.vercel.app) agent toolkit: one rulebook for all
your AI agents. Correct an agent once (a label, a card, an ending, or just say it in chat) and
mdshare turns the correction into a rule you approve once; `get_rules` delivers it to every agent
you use from here on. The rules live on top of mdshare's reading/sharing surface: publish
Markdown as a beautifully rendered page, read back reader feedback, and restyle how a document
looks — all from an MCP client (Claude Code, Codex, Cursor, OpenClaw, ...) or the bundled
`mdshare-cli`.

## Install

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
search|read|create|publish|feedback|ack|resolve|versions|setup`. Run `npx -y -p mdshare mdshare-cli`
with no arguments for the full command list. The token is **never** a CLI argument — only
`MDSHARE_AGENT_TOKEN`, `MDSHARE_AGENT_TOKEN_FILE`, or `--token-file <path>`.

## License

MIT
