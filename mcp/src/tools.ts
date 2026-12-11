// mcp/src/tools.ts — the stdio server's view of the tools. The tool table and every implementation
// live in ./tools-core.js (one definition shared with the hosted remote MCP endpoint, api/_lib/
// mcp-remote.js); this file only turns THIS process's environment into the context the core needs
// (base origin, per-endpoint overrides, the agent token from MDSHARE_AGENT_TOKEN[_FILE]) and
// re-exports the same names it always exported, so `npx mdshare` and every test that imports this
// file behave exactly as before. Zero npm dependencies (no @modelcontextprotocol/sdk import here),
// so tests/mcp-tools.test.mjs and tests/agents-page.test.mjs can import it without mcp/'s own
// node_modules; index.ts (the actual stdio MCP server, which does need the sdk) wraps this file.
import { readFileSync } from "fs";
import { TOOLS, callTool as callToolCore, applyAskFrontmatter } from "./tools-core.js";

export { TOOLS, applyAskFrontmatter };

// Default: public hosted API. Set MDSHARE_BASE_URL (the same variable mdshare-cli already
// uses) to self-host every tool at once, or MDSHARE_API (the README's Self-Host section) if you
// only have that -- its origin is reused for every OTHER endpoint below too.
//
// M3 (adversarial review, 2026-12-02): before this, only share_markdown/share_diagram honoured
// MDSHARE_API/MDSHARE_DIAGRAM_API/MDSHARE_ARCHIFY_API, each with its own independent hardcoded
// production default -- auth_status, search_documents, publish_document, list_feedback,
// resolve_feedback and all six C2c style tools ignored every one of those variables and sent
// their bearer token straight to Riley's production host regardless, even for a self-hoster who
// followed the README exactly. Every endpoint below now derives its DEFAULT from ONE resolved
// origin (resolveBaseOrigin()); each per-endpoint variable (MDSHARE_DOC_API, MDSHARE_DIAGRAM_API,
// ...) still works exactly as before as an explicit override for a caller who genuinely wants one
// endpoint pointed somewhere different (e.g. a reverse proxy in front of a single route) --
// "keep MDSHARE_DOC_API as an alias", not retire it.
const PRODUCTION_ORIGIN = "https://mdshare-rileylins-projects.vercel.app";
function resolveBaseOrigin(): string {
  if (process.env.MDSHARE_BASE_URL) return process.env.MDSHARE_BASE_URL.replace(/\/+$/, "");
  if (process.env.MDSHARE_API) {
    try { return new URL(process.env.MDSHARE_API).origin; } catch { /* fall through to the hosted default below */ }
  }
  return PRODUCTION_ORIGIN;
}
const BASE_ORIGIN = resolveBaseOrigin();

const MDSHARE_API = process.env.MDSHARE_API || `${BASE_ORIGIN}/api/share`;
const MDSHARE_DIAGRAM_API = process.env.MDSHARE_DIAGRAM_API || `${BASE_ORIGIN}/api/diagram`;
const MDSHARE_ARCHIFY_API = process.env.MDSHARE_ARCHIFY_API || `${BASE_ORIGIN}/api/archify`;
const MDSHARE_PASTES_API = process.env.MDSHARE_PASTES_API || `${BASE_ORIGIN}/api/pastes`;
const MDSHARE_PIN_API = process.env.MDSHARE_PIN_API || `${BASE_ORIGIN}/api/pin`;
const MDSHARE_AUTH_API = process.env.MDSHARE_AUTH_API || `${BASE_ORIGIN}/api/auth`;
// The reading loop (feedback/resolve/versions) all live behind one action-dispatch endpoint,
// api/doc.js. Added 2026-12-01 (agent-install kit) alongside list_feedback/resolve_feedback below.
// Also the base for the six C2c style tools (get_style_contract etc.) -- no new env var for them,
// same convention list_feedback/resolve_feedback already used.
const MDSHARE_DOC_API = process.env.MDSHARE_DOC_API || `${BASE_ORIGIN}/api/doc`;
const MDSHARE_MEDIA_API = process.env.MDSHARE_MEDIA_API || `${BASE_ORIGIN}/api/media`;
const MDSHARE_IMAGE_API = process.env.MDSHARE_IMAGE_API || `${BASE_ORIGIN}/api/image`;


// Optional per-agent bearer token (owner-issued from the mdshare dashboard's "API Tokens"
// panel). Never hardcode a token here — set MDSHARE_AGENT_TOKEN in the MCP client's env config
// (e.g. via a protected secrets store reference), one distinct token per agent/deployment so
// usage and revocation stay attributable per agent. Unset -> identical unauthenticated behavior
// as before (anonymous, always-private creation, no read-back capability).
//
// MDSHARE_AGENT_TOKEN_FILE (added 2026-10-08, AGENT-SEARCH-PLAN.md) is an alternative for
// machine setups that keep the token in a file with restrictive permissions instead of directly
// in the process environment (e.g. a secrets-mount path). Read once, trimmed, cached in memory
// for the life of the process — never logged, never echoed back in any tool response or error.
// Neither this file's tools nor the portable CLI (mcp/bin/mdshare-cli.mjs) ever accept a token as
// a tool argument/CLI flag: a secret must come only from the environment or a file path, never
// from text a model/user could cause to appear in a visible tool call or shell history.
let cachedTokenFromFile: string | null = null;
export function resolveAgentToken(): string {
  if (process.env.MDSHARE_AGENT_TOKEN) return process.env.MDSHARE_AGENT_TOKEN;
  if (cachedTokenFromFile !== null) return cachedTokenFromFile;
  const filePath = process.env.MDSHARE_AGENT_TOKEN_FILE;
  if (filePath) {
    try {
      cachedTokenFromFile = readFileSync(filePath, "utf8").trim();
      return cachedTokenFromFile;
    } catch {
      cachedTokenFromFile = "";
      return "";
    }
  }
  cachedTokenFromFile = "";
  return "";
}

const ENDPOINTS = {
  share: MDSHARE_API,
  diagram: MDSHARE_DIAGRAM_API,
  archify: MDSHARE_ARCHIFY_API,
  pastes: MDSHARE_PASTES_API,
  pin: MDSHARE_PIN_API,
  auth: MDSHARE_AUTH_API,
  doc: MDSHARE_DOC_API,
  media: MDSHARE_MEDIA_API,
  image: MDSHARE_IMAGE_API,
};

// The tool implementations, with this process's environment as the context. The token is read per
// call (as before) and `fetch` is looked up per call, so tests may stub global.fetch after import.
export async function callTool(toolName: string, args: Record<string, any>) {
  return callToolCore(toolName, args, { endpoints: ENDPOINTS, token: resolveAgentToken() });
}
