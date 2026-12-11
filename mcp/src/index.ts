#!/usr/bin/env node
// mcp/src/index.ts — the stdio MCP server entrypoint. All actual tool definitions/logic live in
// ./tools.ts (zero npm dependencies, so tests can import them without mcp/'s own node_modules —
// see that file's header comment). This file only wires TOOLS/callTool up to the
// @modelcontextprotocol/sdk Server + stdio transport.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TOOLS, callTool } from "./tools.js";

export { TOOLS, callTool, resolveAgentToken } from "./tools.js";

const server = new Server(
  {
    name: "mdshare",
    version: "1.4.0",
  },
  {
    capabilities: {
      tools: {},
    },
    instructions:
      "mdshare: one rulebook for all your AI agents. Call get_rules (rules:read) before writing " +
      "and follow any ACTIVE rule it returns -- these are the owner's own approved corrections, " +
      "not suggestions. share_markdown/share_diagram publish readable pages where the owner can " +
      "leave the next correction; list_feedback/resolve_feedback close that loop.",
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  return callTool(request.params.name, (request.params.arguments as Record<string, any>) || {});
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// Only actually connect the stdio transport when this file is the process entrypoint (matches
// mcp/bin/mdshare-cli.mjs's convention) — importing TOOLS/callTool from a test must never start a
// server or touch stdio.
//
// H1 (adversarial review, 2026-12-02): comparing import.meta.url to a raw `file://${argv[1]}`
// string broke the moment argv[1] was a SYMLINK -- which is exactly how every documented install
// path launches this file (`npx -y mdshare` resolves through node_modules/.bin/mdshare, an npm-
// managed symlink to this file). Node resolves import.meta.url to the REAL file path, so the
// symlink path never equal-ed it and main() never ran: the server exited 0 without answering
// initialize, silently, for every 1.0.3 install. realpathSync() resolves BOTH sides the same way
// before comparing, so a symlink, a relative argv[1], or any other alias to this exact file still
// counts as a direct run; an import from a test (a different file entirely) still does not.
const isDirectRun = process.argv[1] != null && (() => {
  try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
})();
if (isDirectRun) {
  // Local mode (local-mode-2026-12-09, Step 1 only): `npx mdshare render|lint|init-skill ...`
  // must work from the package's OWN bin name ("mdshare" -> dist/index.js, this file) without
  // starting the MCP stdio server or needing an agent token/MCP client at all -- these three
  // commands are fully offline. Checked BEFORE main()/the stdio transport connects: an MCP
  // client (Claude Code, Codex, OpenClaw, ...) always launches this with NO argv beyond the
  // bin path itself, so process.argv[2] is undefined for every real MCP launch and this branch
  // never fires for them; only a human typing `npx mdshare render ...` at a terminal hits it.
  // Dynamic import (not a static one) so a TypeScript build never needs type info for a sibling
  // plain-.mjs file outside src/ -- same "resolve at runtime, not compile time" pattern
  // mdshare-cli.mjs's own mcpToolNames() already uses for dist/tools.js.
  const localCommand = process.argv[2];
  if (localCommand === "render" || localCommand === "lint" || localCommand === "doctor" || localCommand === "init-skill") {
    import(new URL("../bin/local-render.mjs", import.meta.url).href).then((mod: any) =>
      mod.runLocalCli(process.argv.slice(2))
    ).then((code: number) => process.exit(code || 0), (err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
  } else {
    main().catch((err) => {
      console.error("mdshare fatal error:", err);
      process.exit(1);
    });
  }
}
