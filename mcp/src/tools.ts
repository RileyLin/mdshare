// mcp/src/tools.ts — the actual tool definitions and implementations, deliberately with zero
// npm dependencies (no @modelcontextprotocol/sdk import here). Split out of index.ts
// (2026-12-01, agent-install kit) so tests/mcp-tools.test.mjs and tests/agents-page.test.mjs
// (the docs-drift guard comparing /agents.md's documented tools against the server's real tool
// list) can import TOOLS/callTool directly without mcp/'s own node_modules being installed —
// matching mcp/bin/mdshare-cli.mjs's "zero npm dependencies" convention, and keeping `npm test` at
// the repo root (CI's `npm ci` only installs the root package, not mcp/) independent of whether
// `cd mcp && npm install` has ever been run. index.ts (the actual stdio MCP server, which does
// need the sdk) is a thin wrapper around this file.
import { readFileSync } from "fs";

// Default: public hosted API. Set MDSHARE_API to use your own instance.
const MDSHARE_API = process.env.MDSHARE_API || "https://mdshare-rileylins-projects.vercel.app/api/share";
const MDSHARE_DIAGRAM_API = process.env.MDSHARE_DIAGRAM_API || "https://mdshare-rileylins-projects.vercel.app/api/diagram";
const MDSHARE_ARCHIFY_API = process.env.MDSHARE_ARCHIFY_API || "https://mdshare-rileylins-projects.vercel.app/api/archify";
const MDSHARE_PASTES_API = process.env.MDSHARE_PASTES_API || "https://mdshare-rileylins-projects.vercel.app/api/pastes";
const MDSHARE_PIN_API = process.env.MDSHARE_PIN_API || "https://mdshare-rileylins-projects.vercel.app/api/pin";
const MDSHARE_AUTH_API = process.env.MDSHARE_AUTH_API || "https://mdshare-rileylins-projects.vercel.app/api/auth";
// The reading loop (feedback/resolve/versions) all live behind one action-dispatch endpoint,
// api/doc.js. Added 2026-12-01 (agent-install kit) alongside list_feedback/resolve_feedback below.
const MDSHARE_DOC_API = process.env.MDSHARE_DOC_API || "https://mdshare-rileylins-projects.vercel.app/api/doc";

// READ_API maps a content kind to its raw-read/create endpoint.
const READ_API: Record<string, string> = { paste: MDSHARE_API, diagram: MDSHARE_DIAGRAM_API, archify: MDSHARE_ARCHIFY_API };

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

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = resolveAgentToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return headers;
}

// The tool list, exported so tests (and the agent-install docs-drift check, tests/agents-page
// .test.mjs) can read the real tool names/schemas without starting a stdio server — the only
// source of truth for "what the MCP server actually exposes" is this array, never a hand-copied
// list in a doc page.
export const TOOLS = [
  {
    name: "share_markdown",
    description:
      "Share markdown as a beautifully rendered web page. Returns a URL you can send to anyone. Use this whenever you want to share structured content (tables, code, lists, diagrams) in a readable format, or to publish a revision of something you shared before (set `parent`). Supports Mermaid diagrams: use ```mermaid fenced code blocks for flowcharts, sequence diagrams, ER diagrams, etc. They render as interactive SVGs automatically.",
    inputSchema: {
      type: "object",
      properties: {
        markdown: {
          type: "string",
          description: "The markdown content to render and share. Supports full GFM (tables, code blocks, task lists) plus Mermaid diagram blocks (```mermaid).",
        },
        ttl: {
          type: "number",
          description:
            "Time-to-live in seconds (default: 86400 = 24h, max: 604800 = 7 days). Ignored when `keep` is true.",
        },
        keep: {
          type: "boolean",
          description:
            "Never expire this document (it still stays private unless published). Needs a bearer token (or the owner session); silently ignored otherwise. Use for anything the user will want later — reports, plans, long explanations.",
        },
        parent: {
          type: "string",
          description:
            "Id of an earlier document this one replaces (a revision). The old page then shows 'a newer version exists' and the new one gets a 'What changed' link. Needs a token that can read the parent (it created it, or holds documents:read); otherwise the call fails with 404 and nothing is created. Use this when revising after feedback — pass the id you are resolving feedback for.",
        },
        origin: {
          type: "string",
          description:
            "Your session or chat id (letters, digits, : . @ / # + - _, max 200 chars). Stored only for a bearer token or the owner. Reader feedback on this document can then be traced back to where it should be routed.",
        },
      },
      required: ["markdown"],
    },
  },
  {
    name: "share_diagram",
    description:
      "Share a standalone SVG diagram as a rendered page. Use this for fully custom visuals that Mermaid can't express (hand-crafted SVGs, generated charts, etc). For most diagrams, prefer share_markdown with ```mermaid blocks instead — it's simpler.",
    inputSchema: {
      type: "object",
      properties: {
        svg: {
          type: "string",
          description: "Valid SVG markup (must start with <svg or <?xml)",
        },
        title: {
          type: "string",
          description: "Diagram title (default: 'Diagram')",
        },
        markdown: {
          type: "string",
          description: "Optional markdown notes rendered below the diagram",
        },
        ttl: {
          type: "number",
          description:
            "Time-to-live in seconds (default: 86400 = 24h, max: 604800 = 7 days)",
        },
      },
      required: ["svg"],
    },
  },
  {
    name: "auth_status",
    description:
      "Check this agent's own mdshare bearer-token identity: id, name, whether it's a legacy token (create + own-row-read only) or a scoped one, and which scopes it holds (documents:read / documents:write / documents:publish). Reads the token only from MDSHARE_AGENT_TOKEN / MDSHARE_AGENT_TOKEN_FILE — never a tool argument. Fails if no token is configured or it's invalid/expired/revoked.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "search_documents",
    description:
      "Search or list (recent) the owner's mdshare document library across pastes/diagrams/archify diagrams — titles and, where available, body text — with real server-side search and bounded pagination. Requires a bearer token with the documents:read scope; omit `q` for a recent/listing view instead of a search.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Search term (optional — omit for recent/listing mode)" },
        kind: { type: "string", enum: ["paste", "diagram", "archify", "all"], description: "Restrict to one content kind, or 'all' (default)" },
        limit: { type: "number", description: "Max results per page (default 20, max 50)" },
        offset: { type: "number", description: "Pagination offset (default 0, max 5000)" },
      },
    },
  },
  {
    name: "read_document",
    description:
      "Read a document's raw content back by id and kind. Readable without any scope if this token itself created it; readable regardless of creator if this token holds the documents:read scope; public documents are always readable.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Document id, from its share URL (/v/:id, /d/:id, /a/:id)" },
        kind: { type: "string", enum: ["paste", "diagram", "archify"], description: "Content kind" },
      },
      required: ["id", "kind"],
    },
  },
  {
    name: "publish_document",
    description:
      "Toggle a document's public/private visibility. Requires the documents:publish scope, and only works on a document this exact token itself created — it can never change visibility on the owner's or another token's content, even with this scope.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Document id" },
        kind: { type: "string", enum: ["paste", "diagram", "archify"], description: "Content kind" },
        is_public: { type: "boolean", description: "true to make it publicly viewable, false to make it private again" },
      },
      required: ["id", "kind", "is_public"],
    },
  },
  {
    name: "list_feedback",
    description:
      "List the reader's paragraph feedback on documents (quote + note + which paragraph, kind: example | unclear | wrong | expand | note). Part of the read → publish → check feedback → revise loop: call this to see what the owner asked for before you republish with share_markdown's `parent`. Requires the activity:read scope (or the owner session). Omit `id` to see feedback across every document; omit `status` to default to open feedback only.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Restrict to one document's feedback (optional)" },
        status: { type: "string", enum: ["open", "resolved", "dismissed"], description: "Filter by status (default: open when `id` is also omitted; otherwise every status for that document)" },
      },
    },
  },
  {
    name: "resolve_feedback",
    description:
      "Mark one or more feedback items resolved (or dismissed) after you've published a revision that addresses them. Pass `resolved_in` with the id of the new document from share_markdown (ideally one published with `parent` set to the original) so the reader can see what changed. Requires the activity:write scope (or the owner session).",
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", items: { type: "string" }, description: "Feedback item ids (from list_feedback's results, each item's `id`)" },
        status: { type: "string", enum: ["resolved", "dismissed", "open"], description: "New status (default: resolved)" },
        resolved_in: { type: "string", description: "Id of the new/revised document this feedback was addressed in (optional, recommended)" },
      },
      required: ["ids"],
    },
  },
];

async function fetchJson(url: string, init: RequestInit, errorPrefix: string): Promise<any> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const errorText = await response.text().catch(() => "unknown error");
    throw new Error(`${errorPrefix}: ${response.status} ${response.statusText} — ${errorText}`);
  }
  return response.json();
}

function textContent(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

// The actual tool implementations, factored out of the request handler so tests can call them
// directly (mocked global.fetch, no stdio transport) — the same shape the CLI's tests use for
// mcp/bin/mdshare-cli.mjs.
export async function callTool(toolName: string, args: Record<string, any>) {
  if (toolName === "share_markdown") {
    if (!args.markdown || typeof args.markdown !== "string") {
      throw new Error("markdown argument is required and must be a string");
    }

    const body: Record<string, any> = { markdown: args.markdown };
    if (args.ttl !== undefined) body.ttl = args.ttl;
    if (args.keep !== undefined) body.keep = args.keep;
    if (args.parent !== undefined) body.parent = args.parent;
    if (args.origin !== undefined) body.origin = args.origin;

    const data = await fetchJson(MDSHARE_API, { method: "POST", headers: authHeaders(), body: JSON.stringify(body) }, "mdshare API error");
    if (!data.url) throw new Error("mdshare API returned no URL");
    return textContent(data.url);
  }

  if (toolName === "share_diagram") {
    if (!args.svg || typeof args.svg !== "string") {
      throw new Error("svg argument is required and must be a string");
    }

    const body: Record<string, any> = { svg: args.svg };
    if (args.title) body.title = args.title;
    if (args.markdown) body.markdown = args.markdown;
    if (args.ttl !== undefined) body.ttl = args.ttl;

    const data = await fetchJson(MDSHARE_DIAGRAM_API, { method: "POST", headers: authHeaders(), body: JSON.stringify(body) }, "mdshare diagram API error");
    if (!data.url) throw new Error("mdshare diagram API returned no URL");
    return textContent(data.url);
  }

  if (toolName === "auth_status") {
    const token = resolveAgentToken();
    if (!token) throw new Error("No MDSHARE_AGENT_TOKEN / MDSHARE_AGENT_TOKEN_FILE configured for this agent");
    const data = await fetchJson(`${MDSHARE_AUTH_API}?action=whoami`, { headers: authHeaders() }, "mdshare auth_status error");
    return textContent(JSON.stringify(data, null, 2));
  }

  if (toolName === "search_documents") {
    const params = new URLSearchParams();
    if (args.q) params.set("q", args.q);
    if (args.kind) params.set("kind", args.kind);
    if (args.limit !== undefined) params.set("limit", String(args.limit));
    if (args.offset !== undefined) params.set("offset", String(args.offset));
    const data = await fetchJson(`${MDSHARE_PASTES_API}?${params.toString()}`, { headers: authHeaders() }, "mdshare search_documents error. Requires a bearer token with the documents:read scope");
    return textContent(JSON.stringify(data, null, 2));
  }

  if (toolName === "read_document") {
    if (!args.id || !args.kind) throw new Error("id and kind are required");
    const api = READ_API[args.kind];
    if (!api) throw new Error(`Unknown kind: ${args.kind}`);
    const response = await fetch(`${api}?id=${encodeURIComponent(args.id)}`, { headers: authHeaders() });
    if (!response.ok) {
      const errorText = await response.text().catch(() => "unknown error");
      throw new Error(`mdshare read_document error: ${response.status} — ${errorText}`);
    }
    const text = await response.text();
    return textContent(text);
  }

  if (toolName === "publish_document") {
    if (!args.id || !args.kind || typeof args.is_public !== "boolean") {
      throw new Error("id, kind, and is_public are required");
    }
    const data = await fetchJson(
      MDSHARE_PIN_API,
      { method: "PATCH", headers: authHeaders(), body: JSON.stringify({ id: args.id, kind: args.kind, is_public: args.is_public }) },
      "mdshare publish_document error. Requires documents:publish on a document this token itself created"
    );
    return textContent(JSON.stringify(data, null, 2));
  }

  if (toolName === "list_feedback") {
    const params = new URLSearchParams({ action: "feedback" });
    if (args.id) params.set("id", args.id);
    if (args.status) params.set("status", args.status);
    const data = await fetchJson(`${MDSHARE_DOC_API}?${params.toString()}`, { headers: authHeaders() }, "mdshare list_feedback error. Requires the activity:read scope");
    return textContent(JSON.stringify(data, null, 2));
  }

  if (toolName === "resolve_feedback") {
    if (!Array.isArray(args.ids) || args.ids.length === 0) throw new Error("ids (a non-empty array of feedback ids) is required");
    const body = { ids: args.ids, status: args.status || "resolved", resolved_in: args.resolved_in ?? null };
    const data = await fetchJson(
      `${MDSHARE_DOC_API}?action=resolve`,
      { method: "POST", headers: authHeaders(), body: JSON.stringify(body) },
      "mdshare resolve_feedback error. Requires the activity:write scope"
    );
    return textContent(JSON.stringify(data, null, 2));
  }

  throw new Error(`Unknown tool: ${toolName}`);
}
