# mdshare — agent skill (owner-connected)

This is the **drop-in skill for an agent that already has (or will have) its own mdshare
connection** — an MCP server config pointing at `mdshare`, or `MDSHARE_AGENT_TOKEN` set for
`mdshare-cli`/curl. It teaches the agent the publish → feedback → revise loop. See `/agents` on
the mdshare site for how to get that connection in the first place (one command per coding agent:
Claude Code, Codex CLI, Cursor, OpenClaw, or plain curl).

**Not the same as `skills/openclaw/mdshare/`** in this repo — that one is for the *multi-user
beta*, where a separate agent signs itself up for its own fresh mdshare account. This skill never
signs up; it uses a token the owner already issued from Settings → API tokens (or
`mdshare-cli login`).

## Install

Copy this folder into the agent's skills directory, e.g. for OpenClaw:

```bash
cp -r skills/mdshare ~/.openclaw/workspace/skills/mdshare
```

Then connect the token — see `/agents` for the exact command for your agent (MCP config, or
`export MDSHARE_AGENT_TOKEN=...` for the CLI path).

## Files

- `SKILL.md` — the instructions the agent reads.
- This `README.md` — human-facing context (not read by the agent).
