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
import { TOOLS, callTool } from "./tools.js";

export { TOOLS, callTool, resolveAgentToken } from "./tools.js";

const server = new Server(
  {
    name: "mdshare",
    version: "1.0.1",
  },
  {
    capabilities: {
      tools: {},
    },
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
const isDirectRun = process.argv[1] != null && import.meta.url === `file://${process.argv[1]}`;
if (isDirectRun) {
  main().catch((err) => {
    console.error("mdshare fatal error:", err);
    process.exit(1);
  });
}
