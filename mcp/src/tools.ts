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

// Dynamic document endings (2026-12-06): writes/merges a frontmatter `ask:` line into `markdown`
// for share_markdown's optional `ask` tool argument -- a pure convenience (an agent could always
// have hand-written the frontmatter block itself; this just saves it the trouble and the chance
// of breaking the strict "every frontmatter line is a known key: value pair or the WHOLE block is
// ignored" rule public/assets/render.js's splitFrontmatter() enforces). Same sanitizing regex as
// that file's own FRONT_KEYS.ask (letters/digits/_/- only, max 32 chars) -- exported so
// tests/mcp-tools.test.mjs can prove an injected value (quotes, markup, a newline) is refused
// rather than silently truncated into something that would still parse.
const ASK_RE = /^[\w-]{1,32}$/;
// F4 (adversarial review fix, 2026-12-06): the SAME known-key/known-value rules render.js's own
// splitFrontmatter() enforces (letters/digits/_/- values only, and ONLY these seven keys) --
// duplicated here (never imported from public/assets/render.js, a browser file this package does
// not depend on) so this helper can tell a REAL mdshare frontmatter block apart from a block that
// merely starts and ends with `---` but means something else entirely (a thematic break followed
// by more `---`-delimited prose, a generic YAML frontmatter block with keys like `title`, or
// mdshare frontmatter carrying one value this build doesn't recognise). Before this fix, the old
// helper merged into ANY `---\n...\n---` block unconditionally: `ask` silently never reached
// meta.ask (the renderer's own all-or-nothing rule drops the WHOLE block on one bad line), the
// literal text "ask: <value>" became visible as a setext heading, and the document's own first
// paragraph/rule was rewritten -- see doc-endings-2026-12-06/ADVERSARIAL-REVIEW.md F4 for the
// exact repro (a thematic-break doc, plain YAML frontmatter, and one-unknown-value mdshare
// frontmatter all corrupted the same way).
const FRONT_KEY_RE: Record<string, RegExp> = {
  accent: /^(amber|terracotta|teal|indigo)$/,
  toc: /^(true|false)$/,
  layout: /^(wide|standard)$/,
  tables: /^(auto|table|cards|compact)$/,
  skin: /^(warm|studio|editorial|terminal|notion|digest|origin|linear|raft|research)$/,
  titleVariant: /^(auto|plain|cover|boot)$/,
  summaryVariant: /^(auto|box|chips|quote)$/,
  ask: ASK_RE,
};
function isValidFrontmatterInner(inner: string): boolean {
  const lines = inner.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return false; // render.js's splitFrontmatter() treats an all-blank block as NOT frontmatter either
  return lines.every((l) => {
    const kv = /^\s*([a-zA-Z]+)\s*:\s*([\w-]+)\s*$/.exec(l);
    return !!kv && Object.prototype.hasOwnProperty.call(FRONT_KEY_RE, kv[1]) && FRONT_KEY_RE[kv[1]].test(kv[2]);
  });
}
export function applyAskFrontmatter(markdown: string, ask: string): string {
  if (typeof ask !== "string" || !ASK_RE.test(ask)) {
    throw new Error(`ask must be 1-32 letters, digits, _ or -, got ${JSON.stringify(ask)}`);
  }
  const m = /^---[ \t]*\r?\n([\s\S]{0,600}?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown);
  // F4: merge only when the leading block is ALREADY valid mdshare frontmatter by the renderer's
  // own rules -- otherwise prepend a FRESH `---\nask: X\n---\n` block and leave every byte of
  // the original markdown untouched. The renderer's own frontmatter regex is non-greedy, so it
  // matches exactly our own prepended block and stops at its closing `---`; whatever the original
  // text does with ITS OWN leading `---` (a thematic break, a YAML block, mdshare frontmatter
  // with one odd value) is then just the document's own body text, parsed exactly as it always
  // was before this call.
  if (m && isValidFrontmatterInner(m[1])) {
    const lines = m[1].split(/\r?\n/).filter((l) => l.trim() && !/^\s*ask\s*:/.test(l));
    lines.push(`ask: ${ask}`);
    return `---\n${lines.join("\n")}\n---\n${markdown.slice(m[0].length)}`;
  }
  return `---\nask: ${ask}\n---\n${markdown}`;
}

// The tool list, exported so tests (and the agent-install docs-drift check, tests/agents-page
// .test.mjs) can read the real tool names/schemas without starting a stdio server — the only
// source of truth for "what the MCP server actually exposes" is this array, never a hand-copied
// list in a doc page.
export const TOOLS = [
  {
    name: "share_markdown",
    description:
      "Share markdown as a beautifully rendered web page. Returns a URL you can send to anyone. Use this whenever you want to share structured content (tables, code, lists, diagrams) in a readable format, or to publish a revision of something you shared before (set `parent`). Call get_rules first (rules:read) and follow any ACTIVE rule it returns before writing -- these are the owner's own approved writing/communication corrections, not suggestions. Supports Mermaid diagrams: use ```mermaid fenced code blocks for flowcharts, sequence diagrams, ER diagrams, etc. They render as interactive SVGs automatically.",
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
        ask: {
          type: "string",
          description:
            "What this document wants from the reader -- writes/merges a frontmatter `ask:` line into `markdown` for you (same effect as including it yourself). A free short label, 1-32 characters (letters/digits/_/-), e.g. 'decide' (shows the approve/approve-with-notes/deny verdict bar), 'review' (the default when omitted -- quick feedback chips + a text box), 'learn' (a quick comprehension check + a free-text question box), 'fyi' (a single one-tap acknowledgement), or any other short word of your own (shown to the reader, but falls back to the 'review' widget unless you also write your OWN `:::question` card(s) in `markdown` -- see get_rules/llms.txt's 'Document endings' section). Omit to leave any `ask:` already in `markdown` as-is.",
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
    name: "upload_media",
    description:
      "Upload a SMALL image (base64, decoded size <= 5MB) so it can be embedded inside a document with `![](media:<id>)`, or placed in a :::gallery/:::video block (get_style_contract's `blocks` field has their syntax). Returns {id, markdown} -- paste the `markdown` value directly where you want the image. For a video, or any file over 5MB, use the mdshare-kit CLI's `upload <file>` command instead (direct-to-storage, no size limit this tool has to respect). Allowed types: png, jpeg, webp, gif. Needs the documents:write scope (the same one share_markdown needs).",
    inputSchema: {
      type: "object",
      properties: {
        data: { type: "string", description: "The image bytes, base64-encoded (no data: URL prefix -- just the base64 text)." },
        mime: { type: "string", enum: ["image/png", "image/jpeg", "image/webp", "image/gif"], description: "The image's real type. Checked against the actual bytes server-side; a mismatch is refused, not silently corrected." },
        doc_id: { type: "string", description: "Optional: the document id this image belongs to, if you already know it. You can also omit this and reference the returned `markdown` in a document you create right after." },
      },
      required: ["data", "mime"],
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
      "Toggle a document's public/private visibility. Requires the documents:publish scope, and only works on a document this exact token itself created — it can never change visibility on the owner's or another token's content, even with this scope. Call get_rules (rules:read) and follow any active rule before publishing something new.",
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
      "List the reader's feedback on documents: paragraph notes (quote + note + which paragraph, kind: example | unclear | wrong | expand | note), quick labels (kind: label, with `label` id, `label_tip` -- the instruction to follow, filled server-side -- and the quoted passage), the whole-document verdict (kind: verdict, `verdict`: approved | approved-with-notes | denied, plus any note), and :::question-card answers (kind: answer, `question_key` identifying the question block, `answer`: {choice?, choices?, text?, other?, note?, skipped?}, `card_intent`: decision | improve | understanding | depth | rating | other -- the card's OWN declared Intent:, 2026-12-06's 'dynamic document endings'; `verdict` is always null on an `answer` row, it is never reused to carry this). Part of the read → publish → check feedback → revise loop: call this to see what the owner asked for (or answered) before you republish with share_markdown's `parent`. Requires the activity:read scope (or the owner session). Omit `id` to see feedback across every document; omit `status` to default to open feedback only.",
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
      "Mark one or more feedback items resolved (or dismissed) after you've published a revision that addresses them. Pass `resolved_in` with the id of the new document from share_markdown (ideally one published with `parent` set to the original) so the reader can see what changed. Pass `reply` (optional, capped text) to show a short answer inline, right under the passage, on the owner's OPEN page the moment they resolve it (\"Kit\uff1a<reply>\") -- without this the owner only sees a link to the new version. Requires the activity:write scope (or the owner session).",
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", items: { type: "string" }, description: "Feedback item ids (from list_feedback's results, each item's `id`)" },
        status: { type: "string", enum: ["resolved", "dismissed", "open"], description: "New status (default: resolved)" },
        resolved_in: { type: "string", description: "Id of the new/revised document this feedback was addressed in (optional, recommended)" },
        reply: { type: "string", description: "A short answer shown inline under the passage on the owner's page (optional, capped server-side)" },
      },
      required: ["ids"],
    },
  },
  {
    name: "ack_feedback",
    description:
      "Mark one or more already-SUBMITTED feedback items as picked up, before you've finished a revision -- the owner's OPEN page then shows a small inline \"Kit \u6b63\u5728\u6539\u2026\" chip under the highlighted passage (with your `note` if given), without a reload. Call this as soon as you start working on an item (list_feedback's results), then resolve_feedback once the fix is published -- it closes the ~minutes-long silence between submit and resolve. Only affects a submitted (not draft, not already resolved/dismissed) item. Requires the activity:write scope (or the owner session).",
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", items: { type: "string" }, description: "Feedback item ids (from list_feedback's results, each item's `id`)" },
        note: { type: "string", description: "A short note on what you're doing (optional, capped server-side, e.g. \"\u770b\u4e00\u4e0b\")" },
      },
      required: ["ids"],
    },
  },
  {
    name: "update_inline_card",
    description:
      "Update an inline answer card (migration 030, 2026-12-07) after the owner tapped \"\u8ba9 Kit \u6838\u5b9e\" on it -- that action creates a feedback row with context.card_id set AND a note starting '[\u8ba9 Kit \u6838\u5b9e\u8fc7\u8fd9\u5f20\u5f53\u573a\u5361\u7247]' (list_feedback now surfaces card_id directly on the item too -- F4 fix, 2026-12-07). Replaces the card's `answer` and always stamps `source: \"agent\"` (the card then shows \"Kit \u6838\u5b9e\u8fc7\" instead of \"\u5f53\u573a\u751f\u6210\") -- the previous answer/source/model are kept server-side as one level of undo. Requires the cards:write scope (or the owner session) -- NEVER activity:write (F3 fix, 2026-12-07: that bookkeeping scope used to be able to rewrite ANY card, including public ones, with no binding to a real request). cards:write alone is still not enough: refused (403) unless there is an OPEN \"\u8ba9 Kit \u6838\u5b9e\" request for this EXACT card id (resolved in the same call), and refused (404) if the card's whole document family has expired or been deleted. Never changes is_public, the anchor, or root_id.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "The inline card id -- from list_feedback's own card_id field on the \"\u8ba9 Kit \u6838\u5b9e\" row (or its context.card_id); never invent one" },
        answer: { type: "string", description: "The verified/updated answer, plain Markdown (length-capped server-side)" },
        model: { type: "string", description: "Optional: the name of whatever you used to verify this (free text, e.g. \"claude-opus\")" },
      },
      required: ["id", "answer"],
    },
  },
  // Style (contract/PLAN.md §5, C2c, 2026-12-02): thin wrappers over the existing
  // GET/POST /api/doc?action=contract|style|skingenerate|skinsave|skinlist HTTP actions (C2a,
  // already live). Deliberately hold NO local copy of allowed axis/value lists -- that would be
  // exactly the drift this whole contract exists to prevent (mcp/ is a separately-deployed,
  // zero-dependency package with no shared filesystem with the API). The server is the only
  // place an unknown value is ever rejected, with the allowed values named in the error message
  // -- fetchJson() below forwards that message verbatim, so a 403 already names the scope the
  // token needs without this file hardcoding it anywhere but the description string.
  {
    name: "get_style_contract",
    description:
      "Read mdshare's customization contract: every built-in skin, THIS ACCOUNT's saved skins " +
      "(every skin saved by any token or the owner's own browser -- requires the style:read " +
      "scope, or this call itself is refused with a 403), every variant axis (title/summary " +
      "block style, motion level, etc.) with " +
      "its allowed values and a one-line 'when to use', the content blocks you can use in a " +
      "document's markdown (:::scrolly/:::stat/:::before-after today, each with a copy-pasteable " +
      "one-line example -- 'blocks') and the rules that never change (no raw " +
      "CSS/JS from a prompt ever reaches the page, no external URLs, contrast is enforced not " +
      "advisory). ALWAYS call this BEFORE get_document_style / set_document_style / " +
      "generate_skin / save_skin -- it is the only source of truth for which values are " +
      "currently allowed; a later mdshare release can add axes/values without this tool's shape " +
      "changing, so don't guess a value from memory. Also returns 'imageGuidance': every " +
      "document should carry at least one image (how many depends on doc type -- brief/fyi vs " +
      "explainer/learn vs decision memo vs research each have their own count), the split " +
      "between an accurate SVG diagram (real text, for anything that must be correct) and a " +
      "metaphor illustration (mdshare-kit's `image` CLI command, NEVER with words/numbers drawn " +
      "inside it -- that command refuses prompts asking for that), and that every image needs " +
      "real alt text plus a one-sentence caption naming the idea it illustrates.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_document_style",
    description:
      "Read a document's current style metadata: which variant/skin overrides are set on it " +
      "right now, on top of its own frontmatter and the base skin's defaults. Call " +
      "get_style_contract first so the keys/values in the result mean something to you. " +
      "Requires the style:read scope, and only works on a document this exact token itself " +
      "created (or the owner's own session) -- otherwise a 404, the same as a missing id.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Document id" } },
      required: ["id"],
    },
  },
  {
    name: "set_document_style",
    description:
      "Set this document's style metadata -- e.g. {titleVariant: cover, summaryVariant: chips} " +
      "-- WITHOUT creating a new version or touching its stored Markdown: same id, same links, " +
      "takes effect on next load. This is a MERGE patch: only the keys you send change, every " +
      "key already set is left exactly as it was; send a key as the JSON value null to clear " +
      "just that one axis back to its default. Call get_style_contract FIRST for the current " +
      "allowed keys/values -- an unknown axis or an unknown value for a known axis is rejected " +
      "with the exact allowed list named in the error, which is returned to you verbatim so " +
      "you can self-correct. Requires the style:write scope, and only works on a document this " +
      "exact token itself created.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Document id" },
        style: {
          type: "object",
          description:
            "axis: value pairs, e.g. {titleVariant: cover, skin: null}. See get_style_contract " +
            "for the current keys and their allowed values; a value of null clears that one " +
            "axis rather than setting it.",
        },
      },
      required: ["id", "style"],
    },
  },
  {
    name: "generate_skin",
    description:
      "Ask mdshare's own one-sentence skin generator for a PREVIEW of colour/font tokens from a " +
      "short description (e.g. 'warm editorial magazine feel'). This does NOT save or apply " +
      "anything to any document -- it only returns the generated tokens so you (or the human) " +
      "can look at them and decide; pass the ones you want to keep to save_skin to actually " +
      "store them. Each call -- success OR failure -- spends ONE of this account's daily " +
      "generations (20/day normally, more for the site owner), a cap SHARED with the human's " +
      "own Restyle button in the browser: don't call this in a loop (for example cycling " +
      "`variation` hoping for a better result), because that can exhaust the human's own quota " +
      "for the day. A 429 names the real limit and when it resets. Requires the style:write " +
      "scope. Call get_style_contract first if you want to " +
      "steer \`base\` toward a real built-in skin id instead of leaving it to the generator.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Short description of the look you want" },
        base: { type: "string", description: "Optional built-in base id to start from -- see get_style_contract's skins.builtIn for valid ids" },
        variation: { type: "number", description: "1-20, optional: ask for a different variation on a repeated call with the same prompt" },
      },
      required: ["prompt"],
    },
  },
  {
    name: "save_skin",
    description:
      "Save a custom skin -- the exact object a prior generate_skin call returned (it nests the " +
      "model-facing fields under its own .raw key; this tool reads that), or a flat object of " +
      "those same fields (base, paper, ink, accent, ... -- call get_style_contract for the " +
      "current field/value shape) -- as one of this account's reusable named skins. mdshare's " +
      "server validates and derives the rest (contrast is enforced, not optional, so a chosen " +
      "colour may be nudged to stay readable); nothing you send is trusted as-is, and a tokens " +
      "object with no recognizable fields is rejected with a 400 rather than silently saving a " +
      "default look. Requires the style:write scope. Capped at 50 saved skins per account.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Short name for this skin" },
        prompt: { type: "string", description: "The vibe/description this skin was designed for (stored for your own reference)" },
        tokens: {
          type: "object",
          description:
            "Typically the exact object generate_skin just returned, unmodified. See " +
            "get_style_contract for the current allowed values per field.",
        },
      },
      required: ["tokens"],
    },
  },
  {
    name: "list_skins",
    description: "List this account's saved custom skins, each with its full resolved details (not a summary) -- id, created_at, name, prompt, base, dark, backdrop, css (the complete ready-to-apply token set), and raw (the original model-facing fields). Requires the style:read scope.",
    inputSchema: { type: "object", properties: {} },
  },
  // Rules ("corrections become rules" step 5, 2026-12-04): a thin wrapper over
  // GET /api/doc?action=rules (C2a/C2c style: no local copy of the allowed category/scope/status
  // enums -- api/_lib/rules.js is the only place that validates them). Returns ONLY `status:
  // active` AND `sync_to_agents: true` rules -- the owner's own approved writing/communication
  // corrections (process/work rules, and anything still awaiting the owner's own answer, never
  // leave the server for a token, whatever scope it holds). Requires the rules:read scope.
  {
    name: "get_rules",
    description:
      "Read the owner's approved writing/communication rules -- repeated corrections the owner has turned into standing instructions (mdshare's 'corrections become rules' loop). Each rule has `text` (what to do), `category` (writing | communication; process/work rules never leave the server), `scope` (global, or scoped to one `doc_type`/`project`), and `source: \"owner-approved\"` -- nothing here is unreviewed model or feedback text; every rule only ever became active through the owner's own tap on its question card. CALL THIS BEFORE share_markdown / publish_document, every time, the same way you'd call get_style_contract before restyling -- rules can change at any time as the owner approves new ones. Pass `doc_type` and/or `project` to also get rules scoped to that document, in addition to global ones. Requires the rules:read scope.",
    inputSchema: {
      type: "object",
      properties: {
        doc_type: { type: "string", description: "Restrict to rules scoped to this doc_type, plus every global rule (optional)" },
        project: { type: "string", description: "Restrict to rules scoped to this project slug, plus every global rule (optional)" },
      },
    },
  },
  // Chat corrections ("capture chat corrections", 2026-12-07, NORTH-STAR.md): a thin wrapper
  // over POST /api/doc?action=correction (api/_lib/activity.js validateCorrection/
  // createCorrection). Deliberately a SEPARATE scope from rules:read/rules:propose -- this tool
  // can only ever CREATE an ordinary feedback row (the same shape a page quick-label already
  // produces); it has no way to read feedback/rules back or trigger/approve a proposal.
  {
    name: "record_correction",
    description:
      "Record a correction the user just gave you IN CHAT about how you wrote or behaved -- not an ordinary task instruction. Use this when they explicitly correct your writing, behaviour or quality (e.g. 'too abstract, give an example', 'don't conclude -- ask them first', 'that's too long'), never for a plain request to do something. Counts toward mdshare's rulebook alongside page feedback: after 3+ similar corrections (across >=2 distinct docs or chat sessions) the owner gets a proposal card to turn it into a standing rule they can approve -- this tool can never approve one itself. Call get_rules first and skip recording if an ACTIVE rule already covers this correction. Requires the corrections:write scope.",
    inputSchema: {
      type: "object",
      properties: {
        label: {
          type: "string",
          description:
            "The closest matching id from mdshare's quick-label catalog (ask, lead, source, example, verify, unclear, wrong, expand, long, offtopic, tradeoff, good) -- validated server-side against the real catalog, never a free-text category.",
        },
        note: {
          type: "string",
          description: "The correction, in the owner's own words (required, capped server-side to 1000 characters).",
        },
        agent_session: {
          type: "string",
          description:
            "Your current chat/session id (the same convention as share_markdown's `origin`). Required: repeated corrections from the SAME conversation must not each count as a separate 'session' toward the proposal threshold.",
        },
        quote: {
          type: "string",
          description: "What you (the agent) had actually said or done that they corrected, if you can quote it (optional, capped server-side to 600 characters).",
        },
        task_type: {
          type: "string",
          description: "The kind of task this came up in (e.g. brief, meeting-prep, research) -- optional; groups this correction with others of the same kind for the proposal.",
        },
        doc_id: {
          type: "string",
          description: "An mdshare document id this correction is about, if any -- must be a document you created or the owner's own. Omit for a correction with no specific document (most chat corrections); it is then filed under the owner's own private 'Chat corrections' record.",
        },
      },
      required: ["label", "note", "agent_session"],
    },
  },
];

// L7 (adversarial review, 2026-12-02): neither the error path nor the success path had any size
// bound, and no fetch() call anywhere in this file had a timeout -- a hung upstream never
// answered (still hadn't after 20s in the review's own probe), and a 30MB body (error OR
// success) went straight into the agent's context verbatim. MAX_RESULT_CHARS/truncate() is the
// one place every forwarded error body AND every JSON-shaped tool result passes through;
// REQUEST_TIMEOUT_MS/GENERATE_TIMEOUT_MS is the one place every fetchJson() call gets its abort
// signal from -- no branch below sets its own.
const MAX_RESULT_CHARS = 20000;
const REQUEST_TIMEOUT_MS = 15000;
// generate_skin's own server-side call can retry once against a second model inside the SAME
// 20s-per-attempt budget (api/_lib/skins.js TIMEOUT_MS, MODELS) -- give it enough client-side
// headroom for both attempts plus network latency, rather than timing out before the server's
// own failure response would have arrived.
const GENERATE_TIMEOUT_MS = 45000;

function truncate(text: string, max: number = MAX_RESULT_CHARS): string {
  return text.length > max ? `${text.slice(0, max)}…[truncated ${text.length - max} more chars]` : text;
}

async function fetchJson(url: string, init: RequestInit, errorPrefix: string, timeoutMs: number = REQUEST_TIMEOUT_MS): Promise<any> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    const errorText = await response.text().catch(() => "unknown error");
    throw new Error(`${errorPrefix}: ${response.status} ${response.statusText} — ${truncate(errorText)}`);
  }
  return response.json();
}

function textContent(text: string) {
  return { content: [{ type: "text" as const, text: truncate(text) }] };
}

// Every tool below that returns a server's JSON response as its result goes through this, so
// the same size cap applies to success bodies as to error bodies.
function jsonContent(data: any) {
  return textContent(JSON.stringify(data, null, 2));
}

// The actual tool implementations, factored out of the request handler so tests can call them
// directly (mocked global.fetch, no stdio transport) — the same shape the CLI's tests use for
// mcp/bin/mdshare-cli.mjs.
export async function callTool(toolName: string, args: Record<string, any>) {
  if (toolName === "share_markdown") {
    if (!args.markdown || typeof args.markdown !== "string") {
      throw new Error("markdown argument is required and must be a string");
    }

    let markdown = args.markdown;
    if (args.ask !== undefined) {
      if (typeof args.ask !== "string") throw new Error("ask must be a string");
      markdown = applyAskFrontmatter(markdown, args.ask);
    }
    const body: Record<string, any> = { markdown };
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

  if (toolName === "upload_media") {
    if (typeof args.data !== "string" || !args.data) throw new Error("data (base64) is required");
    if (typeof args.mime !== "string" || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(args.mime)) {
      throw new Error("mime must be one of image/png, image/jpeg, image/webp, image/gif");
    }
    let buffer: Buffer;
    try {
      buffer = Buffer.from(args.data, "base64");
    } catch {
      throw new Error("data is not valid base64");
    }
    const MAX_BASE64_IMAGE_BYTES = 5 * 1024 * 1024;
    if (buffer.length === 0) throw new Error("data decoded to zero bytes");
    if (buffer.length > MAX_BASE64_IMAGE_BYTES) {
      throw new Error(`decoded image is ${Math.ceil(buffer.length / 1024 / 1024)}MB; this tool is for small images only (<= 5MB) -- use the mdshare-kit CLI's "upload" command for anything larger, or a video`);
    }
    const createBody: Record<string, any> = { mime: args.mime, bytes: buffer.length };
    if (typeof args.doc_id === "string") createBody.doc_id = args.doc_id;
    const created = await fetchJson(
      MDSHARE_MEDIA_API,
      { method: "POST", headers: authHeaders(), body: JSON.stringify(createBody) },
      "mdshare upload_media error (create). Requires the documents:write scope"
    );
    if (!created.uploadUrl || !created.id) throw new Error("mdshare upload_media: create step returned no uploadUrl/id");
    // Straight to Supabase Storage, never through this app's own API -- no Authorization header,
    // same posture mdshare-cli's uploadMediaFile() documents: the embedded token in `uploadUrl`
    // is the only credential this request needs or sends.
    const putRes = await fetch(created.uploadUrl, { method: "PUT", headers: { "Content-Type": args.mime }, body: new Uint8Array(buffer), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!putRes.ok) throw new Error(`mdshare upload_media error (storage PUT): ${putRes.status}`);
    const finalized = await fetchJson(
      `${MDSHARE_MEDIA_API}/${encodeURIComponent(created.id)}/finalize`,
      { method: "POST", headers: authHeaders() },
      "mdshare upload_media error (finalize) -- the uploaded bytes may not actually be a valid image of the declared type"
    );
    return jsonContent(finalized);
  }

  if (toolName === "auth_status") {
    const token = resolveAgentToken();
    if (!token) throw new Error("No MDSHARE_AGENT_TOKEN / MDSHARE_AGENT_TOKEN_FILE configured for this agent");
    const data = await fetchJson(`${MDSHARE_AUTH_API}?action=whoami`, { headers: authHeaders() }, "mdshare auth_status error");
    return jsonContent(data);
  }

  if (toolName === "search_documents") {
    const params = new URLSearchParams();
    if (args.q) params.set("q", args.q);
    if (args.kind) params.set("kind", args.kind);
    if (args.limit !== undefined) params.set("limit", String(args.limit));
    if (args.offset !== undefined) params.set("offset", String(args.offset));
    const data = await fetchJson(`${MDSHARE_PASTES_API}?${params.toString()}`, { headers: authHeaders() }, "mdshare search_documents error. Requires a bearer token with the documents:read scope");
    return jsonContent(data);
  }

  if (toolName === "read_document") {
    if (!args.id || !args.kind) throw new Error("id and kind are required");
    const api = READ_API[args.kind];
    if (!api) throw new Error(`Unknown kind: ${args.kind}`);
    const response = await fetch(`${api}?id=${encodeURIComponent(args.id)}`, { headers: authHeaders(), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) {
      const errorText = await response.text().catch(() => "unknown error");
      throw new Error(`mdshare read_document error: ${response.status} — ${truncate(errorText)}`);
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
    return jsonContent(data);
  }

  if (toolName === "list_feedback") {
    const params = new URLSearchParams({ action: "feedback" });
    if (args.id) params.set("id", args.id);
    if (args.status) params.set("status", args.status);
    const data = await fetchJson(`${MDSHARE_DOC_API}?${params.toString()}`, { headers: authHeaders() }, "mdshare list_feedback error. Requires the activity:read scope");
    return jsonContent(data);
  }

  if (toolName === "resolve_feedback") {
    if (!Array.isArray(args.ids) || args.ids.length === 0) throw new Error("ids (a non-empty array of feedback ids) is required");
    const body: Record<string, unknown> = { ids: args.ids, status: args.status || "resolved", resolved_in: args.resolved_in ?? null };
    if (typeof args.reply === "string") body.reply = args.reply;
    const data = await fetchJson(
      `${MDSHARE_DOC_API}?action=resolve`,
      { method: "POST", headers: authHeaders(), body: JSON.stringify(body) },
      "mdshare resolve_feedback error. Requires the activity:write scope"
    );
    return jsonContent(data);
  }

  if (toolName === "ack_feedback") {
    if (!Array.isArray(args.ids) || args.ids.length === 0) throw new Error("ids (a non-empty array of feedback ids) is required");
    const body: Record<string, unknown> = { ids: args.ids };
    if (typeof args.note === "string") body.note = args.note;
    const data = await fetchJson(
      `${MDSHARE_DOC_API}?action=ack`,
      { method: "POST", headers: authHeaders(), body: JSON.stringify(body) },
      "mdshare ack_feedback error. Requires the activity:write scope"
    );
    return jsonContent(data);
  }

  if (toolName === "update_inline_card") {
    if (typeof args.id !== "string" || !args.id) throw new Error("id (the inline card id) is required");
    if (typeof args.answer !== "string" || !args.answer) throw new Error("answer is required");
    const body: Record<string, unknown> = { id: args.id, answer: args.answer };
    if (typeof args.model === "string") body.model = args.model;
    const data = await fetchJson(
      `${MDSHARE_DOC_API}?action=inlinecardupdate`,
      { method: "POST", headers: authHeaders(), body: JSON.stringify(body) },
      "mdshare update_inline_card error. Requires the cards:write scope"
    );
    return jsonContent(data);
  }

  // Style (C2c): each of these is a thin forward to the matching api/doc.js action -- see this
  // file's header comment for the "no local copy of allowed values, no local validation beyond
  // argument shape" rule. The server's response body (including a 400's allowed-values list or
  // a 403's scope name) is returned to the caller exactly as fetchJson() already does for every
  // other tool above.
  //
  // L5 (adversarial review, 2026-12-02): the errorPrefix for each of these six used to always
  // say "Requires the style:read/write scope", even for a 400 (a bad value), a 401 (an invalid
  // token), a 404 (not yours) or a 429 (rate limit) -- every failure read like a scope problem,
  // which nudges an agent (or the human it reports to) toward minting a broader token for an
  // error that has nothing to do with scope. The prefix below is now neutral; the server's own
  // 403 already names the exact missing scope in its body (api/doc.js's handler()), which
  // fetchJson() forwards verbatim either way.
  if (toolName === "get_style_contract") {
    const data = await fetchJson(`${MDSHARE_DOC_API}?action=contract`, { headers: authHeaders() }, "mdshare get_style_contract error");
    return jsonContent(data);
  }

  if (toolName === "get_document_style") {
    if (!args.id || typeof args.id !== "string") throw new Error("id is required and must be a string");
    const params = new URLSearchParams({ action: "style", id: args.id });
    const data = await fetchJson(`${MDSHARE_DOC_API}?${params.toString()}`, { headers: authHeaders() }, "mdshare get_document_style error");
    return jsonContent(data);
  }

  if (toolName === "set_document_style") {
    if (!args.id || typeof args.id !== "string") throw new Error("id is required and must be a string");
    if (!args.style || typeof args.style !== "object" || Array.isArray(args.style)) {
      throw new Error("style is required and must be an object of axis:value pairs (a value of null clears that axis)");
    }
    const data = await fetchJson(
      `${MDSHARE_DOC_API}?action=style`,
      { method: "POST", headers: authHeaders(), body: JSON.stringify({ id: args.id, style: args.style }) },
      "mdshare set_document_style error"
    );
    return jsonContent(data);
  }

  if (toolName === "generate_skin") {
    if (!args.prompt || typeof args.prompt !== "string") throw new Error("prompt is required and must be a string");
    const body: Record<string, any> = { prompt: args.prompt };
    if (args.base !== undefined) body.base = args.base;
    if (args.variation !== undefined) body.variation = args.variation;
    const data = await fetchJson(
      `${MDSHARE_DOC_API}?action=skingenerate`,
      { method: "POST", headers: authHeaders(), body: JSON.stringify(body) },
      "mdshare generate_skin error",
      GENERATE_TIMEOUT_MS
    );
    return jsonContent(data);
  }

  if (toolName === "save_skin") {
    if (!args.tokens || typeof args.tokens !== "object" || Array.isArray(args.tokens)) throw new Error("tokens is required and must be an object");
    const body: Record<string, any> = { tokens: args.tokens };
    if (args.name !== undefined) body.name = args.name;
    if (args.prompt !== undefined) body.prompt = args.prompt;
    const data = await fetchJson(
      `${MDSHARE_DOC_API}?action=skinsave`,
      { method: "POST", headers: authHeaders(), body: JSON.stringify(body) },
      "mdshare save_skin error"
    );
    return jsonContent(data);
  }

  if (toolName === "list_skins") {
    const data = await fetchJson(`${MDSHARE_DOC_API}?action=skinlist`, { headers: authHeaders() }, "mdshare list_skins error");
    return jsonContent(data);
  }

  if (toolName === "get_rules") {
    const params = new URLSearchParams({ action: "rules" });
    if (args.doc_type) params.set("doc_type", args.doc_type);
    if (args.project) params.set("project", args.project);
    const data = await fetchJson(`${MDSHARE_DOC_API}?${params.toString()}`, { headers: authHeaders() }, "mdshare get_rules error. Requires the rules:read scope");
    return jsonContent(data);
  }

  if (toolName === "record_correction") {
    if (!args.label || typeof args.label !== "string") throw new Error("label is required and must be a string");
    if (!args.note || typeof args.note !== "string") throw new Error("note is required and must be a string");
    if (!args.agent_session || typeof args.agent_session !== "string") throw new Error("agent_session is required and must be a string");
    const body: Record<string, any> = { label: args.label, note: args.note, agent_session: args.agent_session, client: "mcp" };
    if (typeof args.quote === "string") body.quote = args.quote;
    if (typeof args.task_type === "string") body.task_type = args.task_type;
    if (typeof args.doc_id === "string") body.doc_id = args.doc_id;
    const data = await fetchJson(
      `${MDSHARE_DOC_API}?action=correction`,
      { method: "POST", headers: authHeaders(), body: JSON.stringify(body) },
      "mdshare record_correction error. Requires the corrections:write scope"
    );
    return jsonContent(data);
  }

  throw new Error(`Unknown tool: ${toolName}`);
}
