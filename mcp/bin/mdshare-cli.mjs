#!/usr/bin/env node
// mdshare-cli — portable, dependency-free CLI for the mdshare agent (bearer-token) API.
// No MCP client required: works from any machine with Node >=18 and plain `fetch`.
//
// Security (AGENT-SEARCH-PLAN.md, 2026-10-08): the bearer token is NEVER accepted as a CLI
// argument/flag — only from the MDSHARE_AGENT_TOKEN environment variable, or from a file via
// MDSHARE_AGENT_TOKEN_FILE (env) / --token-file <path> (flag). A token passed as a bare CLI
// argument would be visible in `ps`, shell history, and process-list snapshots on shared
// machines — that risk is deliberately not offered here, matching the parent instruction
// ("never expose tokens in args/stdout/logs"). The resolved token value is never printed, logged,
// or included in any error message produced by this script; upstream API error bodies are
// passed through as-is (the mdshare API itself never echoes the Authorization header back).
//
// Usage:
//   mdshare-cli status
//   mdshare-cli render <file.md> [-o out.html] [--skin NAME] [--motion calm|lively|off]
//               [--no-inline-media]   local-mode-2026-12-09: offline, zero-network, one-file
//               export of the SAME reader page the hosted product serves (bin/local-render.mjs).
//   mdshare-cli lint <file.md> [--json] [--strict]   same checks a hosted publish receipt shows.
//   mdshare-cli doctor <file.md> [--json] [--strict]   lint + "which block?" suggestions (choose-guide-2026-12-11).
//   mdshare-cli init-skill [--target claude-skill|agents-md]   writes the bundled, generic
//               mdshare writing/formatting conventions into this project.
//   mdshare-cli search "<text>" [--limit N] [--offset N] [--json]   (full text, Chinese too)
//   mdshare-cli search [--q TERM] [--kind paste|diagram|archify|all] [--limit N] [--offset N]  (catalog)
//   mdshare-cli recent [--kind K] [--limit N] [--offset N]      (alias for search with no --q)
//   mdshare-cli read <id | /v/ /raw/ /d/ /a/ link> [--kind paste|diagram|archify]
//   mdshare-cli create <kind> <file> [--ttl SECONDS] [--title TITLE]   (kind: paste|diagram|archify)
//   mdshare-cli publish <id> --kind K --public true|false
//   mdshare-cli create paste <file> --keep --parent ID --origin SESSION [--strict]
//               [--lang zh|en] [--translation-of ID] [--collection SLUG] [--ask LABEL] [--attach]
//   mdshare-cli upload <file> [--doc <id>]   (media-2026-12-09: prints {id, markdown}; direct-
//               to-storage, so a 100MB video works, not just a small screenshot)
//   mdshare-cli create paste <file> --attach   (uploads every local image/video path the
//               markdown already references and rewrites it to media:<id> before publishing)
//   mdshare-cli translate <id> --of <original id> [--lang zh|en]  |  translate <id> --unlink
//   mdshare-cli collection <id> <slug> | collection <id> --none | collections [<slug>] [--json]
//   mdshare-cli feedback [<doc id>] [--status S] | resolve <fb_id>... --in <id> | reads [ids] | versions <id>
//   mdshare-cli correction --label <id> --note <text> [--quote <text>] [--task-type <t>]
//               [--doc <id>] [--session <id>]   ("capture chat corrections", 2026-12-07)
//
// Token resolution (first match wins): MDSHARE_AGENT_TOKEN env var, then MDSHARE_AGENT_TOKEN_FILE
// env var, then --token-file <path> flag, then DEFAULT_TOKEN_FILE (~/.mdshare/token, the file
// `login` writes by default) if it exists. No match at any step -> '' (anonymous), same as
// before this default-file fallback existed. Base URL: MDSHARE_BASE_URL env var, default the
// public hosted instance (same default as mcp/src/index.ts).
import { readFileSync, writeFileSync, chmodSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE_URL = (process.env.MDSHARE_BASE_URL || 'https://mdshare-rileylins-projects.vercel.app').replace(/\/$/, '');
const DEFAULT_TOKEN_FILE = join(homedir(), '.mdshare', 'token');

const READ_WRITE_PATH = { paste: '/api/share', diagram: '/api/diagram', archify: '/api/archify' };

// F7 (adversarial review, 2026-12-07 "chat corrections"): accepts `--key=value` (split on the
// FIRST '=' only -- a value itself may contain '='), not just `--key value`. Before this, a
// value that itself started with '--' (e.g. a quoted passage beginning with a dash, or a note
// that happens to start "--") was silently read as the NEXT FLAG NAME instead of this flag's
// value, and the real value vanished with no error -- `--quote "-- foo"` dropped `-- foo`
// entirely (adversarial review p10-cli-args.sh (a)). `--key=value` sidesteps that ambiguity
// outright: everything after the first '=' is the value, however it starts. The space-separated
// form (`--key value`) is unchanged and still has the same "value can't start with --" limit --
// see cmdCorrection()'s own `--note-file`/`--quote-file` for the actually-safe way to pass free
// text that might start with a dash or contain shell metacharacters.
function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; }
      else flags[key] = true;
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function resolveToken(flags) {
  if (process.env.MDSHARE_AGENT_TOKEN) return process.env.MDSHARE_AGENT_TOKEN;
  const explicitFilePath = process.env.MDSHARE_AGENT_TOKEN_FILE || flags['token-file'];
  if (explicitFilePath && typeof explicitFilePath === 'string') {
    try { return readFileSync(explicitFilePath, 'utf8').trim(); } catch (e) {
      fail(`Could not read token file: ${explicitFilePath} (${e.code || e.message})`);
    }
  }
  // No explicit token source given (no env var, no MDSHARE_AGENT_TOKEN_FILE, no --token-file) --
  // fall back to the default file `login` writes to (DEFAULT_TOKEN_FILE, ~/.mdshare/token by
  // default). Unlike an explicit path above, a missing/unreadable default file is NOT an error:
  // it just means the owner never ran `login` (or ran it with a custom --token-file), so every
  // command keeps working exactly as before this fallback existed -- anonymous, empty token.
  try { return readFileSync(DEFAULT_TOKEN_FILE, 'utf8').trim(); } catch { return ''; }
}

function authHeaders(flags) {
  const headers = { 'Content-Type': 'application/json' };
  const token = resolveToken(flags);
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function fail(message) {
  // Throws rather than calling process.exit() directly, so every cmd* function below is a plain
  // async function that can be imported and unit-tested (mocked global.fetch, no real network—
  // this sandbox's exec egress proxy blocks even loopback traffic, so a real spawned-subprocess-
  // against-a-local-server test is not viable here; see tests/cli-login.test.mjs). Only the
  // actual CLI entrypoint (main(), guarded below) converts this into a stderr message + exit
  // code 1 — observable behavior for a real invocation is unchanged.
  throw new CliError(String(message));
}

class CliError extends Error {}

function printJson(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

// Hidden password prompt for `login`. Never a CLI argument/flag — either read from the
// MDSHARE_OWNER_PASSWORD env var (for scripted/non-interactive setup), or typed interactively
// with echo suppressed via raw-mode stdin (nothing is printed back, not even asterisks — same
// convention as a typical `sudo`-style prompt). Prompt text and the trailing newline both go to
// stderr, never stdout, so stdout stays clean for `--stdout` secret-piping mode even during
// login. If stdin isn't a TTY (piped), reads the first line verbatim — masking a pipe is
// meaningless, but this still keeps the password out of argv/ps.
function readHiddenPassword(promptText) {
  if (process.env.MDSHARE_OWNER_PASSWORD) return Promise.resolve(process.env.MDSHARE_OWNER_PASSWORD);
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stderr.write(promptText);
    if (!stdin.isTTY) {
      let data = '';
      stdin.setEncoding('utf8');
      stdin.on('data', (c) => { data += c; });
      stdin.on('end', () => resolve(data.split('\n')[0].trim()));
      return;
    }
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let input = '';
    const onData = (char) => {
      if (char === '\n' || char === '\r' || char === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stderr.write('\n');
        resolve(input);
      } else if (char === '\u0003') { // Ctrl+C
        stdin.setRawMode(false);
        process.stderr.write('\n');
        process.exit(130);
      } else if (char === '\u007f' || char === '\b') { // backspace
        input = input.slice(0, -1);
      } else {
        input += char;
      }
    };
    stdin.on('data', onData);
  });
}

// `login`: new-machine setup flow (added 2026-10-08, same-evening follow-up). Hidden password
// prompt -> POST /api/auth (owner password login) -> use the resulting session cookie to POST
// /api/auth {action:'create_token', scopes} -> write ONLY the raw token to a 0600 file (default
// ~/.mdshare/token, overridable via --token-file). The owner password is never a CLI
// argument/flag, never logged, never written anywhere; the issued token is never printed to
// stdout/stderr in the default (file) mode. `--stdout` is an explicit opt-in for piping the raw
// token straight into another program (e.g. a protected secrets-store CLI) instead of writing a
// file — in that mode ONLY the token goes to stdout (newline-terminated), every other message
// goes to stderr, so `TOKEN=$(mdshare-cli login --stdout ...)` or a direct pipe both work cleanly
// without the secret ever touching a log line.
async function cmdLogin(flags) {
  const password = await readHiddenPassword('mdshare owner password: ');
  if (!password) fail('No password provided');

  const loginRes = await fetch(`${BASE_URL}/api/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  const loginData = await loginRes.json().catch(() => ({}));
  if (!loginRes.ok) fail(`login failed (${loginRes.status}): ${loginData.error || 'wrong password?'}`);
  const setCookie = loginRes.headers.get('set-cookie');
  if (!setCookie) fail('login succeeded but no session cookie was returned');
  const cookie = setCookie.split(';')[0];

  const name = flags.name || `cli-${hostname()}`;
  const scopes = flags.scopes ? String(flags.scopes).split(',').map((s) => s.trim()).filter(Boolean) : undefined;
  const createBody = { action: 'create_token', name };
  if (scopes && scopes.length) createBody.scopes = scopes;
  if (flags['never-expires']) createBody.never_expires = true;
  else if (flags.days) createBody.expires_in_days = Number(flags.days);

  const createRes = await fetch(`${BASE_URL}/api/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(createBody),
  });
  const createData = await createRes.json().catch(() => ({}));
  if (!createRes.ok) fail(`token creation failed (${createRes.status}): ${createData.error || 'unknown error'}`);
  const token = createData.token;
  if (!token) fail('server did not return a token');

  if (flags.stdout) {
    process.stderr.write(`Issued token "${createData.name}" (id ${createData.id}, scopes: ${JSON.stringify(createData.scopes ?? [])}, expires ${createData.expires_at}). Token on stdout for piping — nowhere else.\n`);
    process.stdout.write(token + '\n');
    return;
  }

  const tokenFile = flags['token-file'] || DEFAULT_TOKEN_FILE;
  mkdirSync(dirname(tokenFile), { recursive: true, mode: 0o700 });
  writeFileSync(tokenFile, token + '\n', { mode: 0o600 });
  chmodSync(tokenFile, 0o600); // belt-and-suspenders against umask overriding the mode above
  printJson({ ok: true, id: createData.id, name: createData.name, scopes: createData.scopes ?? [], expires_at: createData.expires_at, token_file: tokenFile });
}

async function cmdStatus(flags) {
  const res = await fetch(`${BASE_URL}/api/auth?action=whoami`, { headers: authHeaders(flags) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) fail(`status failed (${res.status}): ${data.error || 'unknown error'}`);
  printJson(data);
}

// Full-text search (GET /api/doc?action=search, documents:read): `search "<text>"`. Prints one
// line per hit (id, title, link, snippet) or the raw JSON with --json. The older flag form
// (`search --q TERM --kind K`) is the catalog listing below and keeps working unchanged.
async function cmdFullTextSearch(text, flags) {
  const params = new URLSearchParams({ action: 'search', q: text });
  if (flags.limit) params.set('limit', String(flags.limit));
  if (flags.offset) params.set('offset', String(flags.offset));
  const res = await fetch(`${BASE_URL}/api/doc?${params.toString()}`, { headers: authHeaders(flags) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) fail(`search failed (${res.status}): ${data.error || 'unknown error'}${data.hint ? ` — ${data.hint}` : ''}`);
  if (flags.json) return printJson(data);
  const results = Array.isArray(data.results) ? data.results : [];
  if (!results.length) { process.stdout.write(`no documents contain "${text}"\n`); return; }
  const lines = results.map((r) => `${r.id}  ${r.title}${r.kept ? '  ⭐' : ''}${r.is_public ? '  (public)' : ''}\n    ${BASE_URL}/v/${r.id}\n    ${r.snippet || ''}`);
  process.stdout.write(`${lines.join('\n')}\n${data.total} match${data.total === 1 ? '' : 'es'}${data.next_offset != null ? ` · more: --offset ${data.next_offset}` : ''}\n`);
}

async function cmdSearch(flagsOrPositional, maybeFlags) {
  // search "<text>" -> full text; search --q/--kind (flags only) -> catalog, as before.
  if (Array.isArray(flagsOrPositional)) {
    const flags = maybeFlags || {};
    if (flagsOrPositional.length) return cmdFullTextSearch(flagsOrPositional.join(' '), flags);
    return cmdSearch(flags);
  }
  const flags = flagsOrPositional || {};
  const params = new URLSearchParams();
  if (flags.q) params.set('q', flags.q);
  if (flags.kind) params.set('kind', flags.kind);
  if (flags.limit) params.set('limit', flags.limit);
  if (flags.offset) params.set('offset', flags.offset);
  const res = await fetch(`${BASE_URL}/api/pastes?${params.toString()}`, { headers: authHeaders(flags) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) fail(`search failed (${res.status}): ${data.error || 'unknown error'} — requires a bearer token with the documents:read scope`);
  printJson(data);
}

// `read` takes an id or a full link (/v/<id>, /raw/<id>, /d/<id>, /a/<id>). A link on another host
// is refused: the token is only ever sent to MDSHARE_BASE_URL, never to a host named in an argument.
const LINK_KIND = { v: 'paste', raw: 'paste', d: 'diagram', a: 'archify' };
function parseReadTarget(arg, flags) {
  const s = String(arg || '').trim();
  if (/^https?:\/\//i.test(s)) {
    let u;
    try { u = new URL(s); } catch { fail(`not a valid link: ${s}`); }
    const base = new URL(BASE_URL);
    if (u.host !== base.host || u.protocol !== base.protocol) fail(`that link is on ${u.origin}, but this CLI talks to ${base.origin}; set MDSHARE_BASE_URL=${u.origin} to read it (the token is only sent to MDSHARE_BASE_URL)`);
    const m = u.pathname.match(/^\/(v|raw|d|a)\/([A-Za-z0-9_-]{1,64})\/?$/);
    if (!m) fail(`not a document link (expected /v/<id>, /raw/<id>, /d/<id> or /a/<id>): ${s}`);
    if (flags.kind && flags.kind !== LINK_KIND[m[1]]) fail(`--kind ${flags.kind} does not match a /${m[1]}/ link`);
    return { id: m[2], kind: LINK_KIND[m[1]] };
  }
  const m = s.match(/^\/?(v|raw|d|a)\/([A-Za-z0-9_-]{1,64})\/?$/);
  if (m) return { id: m[2], kind: flags.kind || LINK_KIND[m[1]] };
  return { id: s, kind: flags.kind || 'paste' };
}

async function cmdRead(positional, flags) {
  if (!positional[0]) fail('usage: mdshare-cli read <id or link> [--kind paste|diagram|archify]');
  const { id, kind } = parseReadTarget(positional[0], flags);
  if (!id) fail('usage: mdshare-cli read <id or link> [--kind paste|diagram|archify]');
  const path = READ_WRITE_PATH[kind];
  if (!path) fail(`unknown kind: ${kind}`);
  const res = await fetch(`${BASE_URL}${path}?id=${encodeURIComponent(id)}`, { headers: authHeaders(flags) });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    fail(`read failed (${res.status}): ${data.error || 'unknown error'}${data.hint ? ` — ${data.hint}` : ''}`);
  }
  const text = await res.text();
  process.stdout.write(text.endsWith('\n') ? text : text + '\n');
}

// Dynamic document endings (2026-12-06): writes/merges a frontmatter `ask:` line into the
// paste's own content for `--ask <label>` -- same helper shape as mcp/src/tools.ts's
// applyAskFrontmatter (duplicated, not imported: this file is deliberately zero-dependency and
// does not import from mcp/src/, matching its own "zero npm dependencies" convention stated at
// the top of mcp/src/tools.ts). tests/intent-docs-drift.test.mjs does not cover this copy (it is
// a convenience, not a validator the server also trusts), but tests/cli-loop.test.mjs exercises
// it directly.
const ASK_RE = /^[\w-]{1,32}$/;
// F4 (adversarial review fix, 2026-12-06): the same FRONT_KEY_RE/isValidFrontmatterInner guard
// as mcp/src/tools.ts's own applyAskFrontmatter() -- see that file's comment for the full why.
// Duplicated rather than imported for the same zero-dependency reason the rest of this file is.
const FRONT_KEY_RE = {
  accent: /^(amber|terracotta|teal|indigo)$/,
  toc: /^(true|false)$/,
  layout: /^(wide|standard)$/,
  tables: /^(auto|table|cards|compact)$/,
  skin: /^(warm|studio|editorial|terminal|notion|digest|origin|linear|raft|research|press)$/,
  titleVariant: /^(auto|plain|cover|boot)$/,
  summaryVariant: /^(auto|box|chips|quote)$/,
  ask: ASK_RE,
};
function isValidFrontmatterInner(inner) {
  const lines = inner.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return false;
  return lines.every((l) => {
    const kv = /^\s*([a-zA-Z]+)\s*:\s*([\w-]+)\s*$/.exec(l);
    return !!kv && Object.prototype.hasOwnProperty.call(FRONT_KEY_RE, kv[1]) && FRONT_KEY_RE[kv[1]].test(kv[2]);
  });
}
function applyAskFrontmatter(markdown, ask) {
  if (typeof ask !== 'string' || !ASK_RE.test(ask)) fail(`--ask must be 1-32 letters, digits, _ or -, got ${JSON.stringify(ask)}`);
  const m = /^---[ \t]*\r?\n([\s\S]{0,600}?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown);
  if (m && isValidFrontmatterInner(m[1])) {
    const lines = m[1].split(/\r?\n/).filter((l) => l.trim() && !/^\s*ask\s*:/.test(l));
    lines.push(`ask: ${ask}`);
    return `---\n${lines.join('\n')}\n---\n${markdown.slice(m[0].length)}`;
  }
  return `---\nask: ${ask}\n---\n${markdown}`;
}

// Media (media-2026-12-09): direct-to-storage upload, mirroring exactly what a browser page
// does (POST /api/media -> client PUT to the returned signed URL -> POST .../finalize) -- this
// CLI is the one piece that runs server-side with Node's own fetch, so it can read a video off
// disk and PUT it without ever routing the bytes through a Vercel function (the whole reason
// that flow exists: Vercel's own body limit is far smaller than the 100MB video cap). The upload
// token the server returns is the only credential checked on that PUT -- no Authorization header
// goes to Supabase, same posture as from a browser.
const MEDIA_EXT_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm' };
function mimeForFile(path) {
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase();
  return MEDIA_EXT_MIME[ext] || null;
}
async function uploadMediaFile(filePath, { docId, flags }) {
  let buf;
  try { buf = readFileSync(filePath); } catch (e) { fail(`could not read file: ${filePath} (${e.code || e.message})`); }
  const mime = mimeForFile(filePath);
  if (!mime) fail(`unrecognized file extension for ${filePath}; supported: ${Object.keys(MEDIA_EXT_MIME).join(', ')}`);
  const createRes = await fetch(`${BASE_URL}/api/media`, {
    method: 'POST', headers: authHeaders(flags),
    body: JSON.stringify({ mime, bytes: buf.length, ...(docId ? { doc_id: docId } : {}) }),
  });
  const created = await createRes.json().catch(() => ({}));
  if (!createRes.ok) fail(`upload create failed (${createRes.status}): ${created.error || 'unknown error'} — needs the owner session or an agent token with documents:write (the same scope publishing already needs)`);
  const putRes = await fetch(created.uploadUrl, { method: 'PUT', headers: { 'Content-Type': mime }, body: buf });
  if (!putRes.ok) fail(`uploading bytes to storage failed (${putRes.status})`);
  const finalizeRes = await fetch(`${BASE_URL}/api/media/${created.id}/finalize`, { method: 'POST', headers: authHeaders(flags) });
  const finalized = await finalizeRes.json().catch(() => ({}));
  if (!finalizeRes.ok) fail(`finalize failed (${finalizeRes.status}): ${finalized.error || 'unknown error'} (checked by real bytes: a renamed/mis-typed file is rejected here, not silently accepted)`);
  return { id: created.id, markdown: finalized.markdown, mime: finalized.mime, bytes: finalized.bytes, width: finalized.width ?? null, height: finalized.height ?? null, duration_ms: finalized.duration_ms ?? null };
}

async function cmdUpload(positional, flags) {
  const file = positional[0];
  if (!file) fail('usage: mdshare-cli upload <file> [--doc <id>]');
  const result = await uploadMediaFile(file, { docId: typeof flags.doc === 'string' ? flags.doc : null, flags });
  printJson(result);
}

// `create paste <file> --attach`: finds every LOCAL image/video path the markdown already
// references (`![alt](path)`, never a `media:...`/`http(s)://...` href, and only a path whose
// extension this feature actually accepts), uploads each one once, and rewrites that exact
// occurrence to `media:<id>` — so a report can be written with ordinary relative image paths
// (the normal thing an agent naturally does when it has local screenshots) and published with its
// media already attached, in one command. Resolved relative to the MARKDOWN FILE's own directory,
// not the current working directory, so this works from any cwd. A path that doesn't exist, or
// whose extension isn't one of the allowed media types, is left exactly as written (it may be a
// real external URL, or deliberately not meant to be attached) — never an error on its own.
const MD_IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
const VIDEO_OPEN_RE = /^:::video\b/;
async function attachLocalMedia(markdown, baseDir, flags) {
  const seen = new Map(); // localPath -> id (never upload the same file twice in one document)
  const uploadOnce = async (rawPath) => {
    if (/^(media:|https?:\/\/|data:)/.test(rawPath)) return null; // already attached, remote, or inline data -- leave it
    if (!mimeForFile(rawPath)) return null; // not a type this feature accepts -- leave it
    let resolved;
    try { resolved = join(baseDir, rawPath); } catch { return null; }
    if (!seen.has(resolved)) {
      let exists = true;
      try { readFileSync(resolved); } catch { exists = false; }
      if (!exists) return null; // not actually a local file on disk -- leave it as written
      const uploaded = await uploadMediaFile(resolved, { docId: null, flags });
      seen.set(resolved, uploaded.id);
      process.stderr.write('attached: ' + rawPath + ' -> media:' + uploaded.id + ' (' + uploaded.mime + ', ' + uploaded.bytes + 'B)\n');
    }
    return seen.get(resolved);
  };

  // Pass 1: ordinary markdown images (![alt](path)) anywhere in the document, including inside
  // a :::gallery block -- those are just plain images as far as this pass is concerned.
  let out = markdown;
  for (const m of [...markdown.matchAll(MD_IMAGE_RE)]) {
    const [whole, alt, rawPath] = m;
    const id = await uploadOnce(rawPath);
    if (id) out = out.replace(whole, `![${alt}](media:${id})`);
  }

  // Pass 2: a :::video block's own first content line is a bare local path (or already a
  // media:<id>, left alone) -- not `![alt](path)` syntax, so it needs its own, separate scan.
  const lines = out.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!VIDEO_OPEN_RE.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && lines[j].trim() === '') j++;
    if (j >= lines.length) continue;
    const rawPath = lines[j].trim();
    const id = await uploadOnce(rawPath);
    if (id) lines[j] = `media:${id}`;
  }
  return lines.join('\n');
}

async function cmdCreate(positional, flags) {
  const [kind, file] = positional;
  const path = READ_WRITE_PATH[kind];
  if (!path || !file) fail('usage: mdshare-cli create paste|diagram|archify <file> [--ttl SECONDS] [--title TITLE]');
  let content;
  try { content = readFileSync(file, 'utf8'); } catch (e) { fail(`could not read file: ${file} (${e.code || e.message})`); }
  if (kind === 'paste' && flags.attach) content = await attachLocalMedia(content, dirname(file), flags);

  const body = {};
  if (kind === 'paste') body.markdown = typeof flags.ask === 'string' ? applyAskFrontmatter(content, flags.ask) : content;
  if (kind === 'diagram') { body.svg = content; if (flags.title) body.title = flags.title; }
  if (kind === 'archify') fail('create for kind=archify requires html+kind+ir fields not expressible as a single file via this CLI; use the MCP tools or POST /api/archify directly');
  if (flags.ttl) body.ttl = Number(flags.ttl);
  if (flags.keep) body.keep = true;
  if (kind === 'paste' && typeof flags.parent === 'string') body.parent = flags.parent;
  if (kind === 'paste' && typeof flags.origin === 'string') body.origin = flags.origin;
  if (kind === 'paste' && typeof flags.lang === 'string') body.lang = flags.lang;
  if (kind === 'paste' && typeof flags['translation-of'] === 'string') body.translation_of = flags['translation-of'];
  if (kind === 'paste' && typeof flags.collection === 'string') body.collection = flags.collection;

  const res = await fetch(`${BASE_URL}${path}`, { method: 'POST', headers: authHeaders(flags), body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) fail(`create failed (${res.status}): ${data.error || 'unknown error'}`);
  printJson(data);
  // Publish checks (paste only): a one-line summary on stderr so a script sees problems even when
  // it only parses stdout. --strict makes a "warn" a non-zero exit (the document still exists).
  if (data.checks && Array.isArray(data.checks.warnings)) {
    const warns = data.checks.warnings.filter((w) => w.severity === 'warn');
    process.stderr.write(warns.length ? `checks: ${warns.length} problem(s): ${warns.map((w) => `line ${w.line} ${w.rule}`).join('; ')}\n` : 'checks: ok\n');
    if (warns.length && flags.strict) fail('publish checks found problems (see "checks" above); fix and create again with --parent ' + data.id);
  }
  if (data.keep_ignored) process.stderr.write(`keep: ${data.keep_ignored}\n`);
  if (data.collection_ignored) process.stderr.write(`collection: ${data.collection_ignored}\n`);
}

// Reading loop (2026-11-25): GET/POST /api/doc. Needs activity:read / activity:write /
// documents:read scopes on the token (see `login --scopes`).
async function docApi(flags, method, query, body) {
  const res = await fetch(`${BASE_URL}/api/doc?${new URLSearchParams(query).toString()}`, {
    method, headers: authHeaders(flags), ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (!res.ok) fail(`${query.action} failed (${res.status}): ${data.error || 'unknown error'}`);
  return data;
}
async function cmdFeedback(positional, flags) {
  const q = { action: 'feedback' };
  if (positional[0]) q.id = positional[0];
  if (typeof flags.status === 'string') q.status = flags.status;
  else if (!positional[0]) q.status = 'open';
  printJson(await docApi(flags, 'GET', q));
}
async function cmdResolve(positional, flags) {
  if (!positional.length) fail('usage: mdshare-cli resolve <fb_id> [<fb_id> ...] [--in <new doc id>] [--status resolved|dismissed|open] [--reply TEXT]');
  const body = { ids: positional, status: typeof flags.status === 'string' ? flags.status : 'resolved', resolved_in: typeof flags.in === 'string' ? flags.in : null };
  if (typeof flags.reply === 'string') body.reply = flags.reply;
  printJson(await docApi(flags, 'POST', { action: 'resolve' }, body));
}
// `ack` (migration 029, 2026-12-06, "live feedback loop" PRD): mark an already-submitted item
// picked up, before you have a fix -- the owner's open page shows "Kit 正在改…" within seconds,
// polling without a reload. Needs activity:write, same as resolve.
async function cmdAck(positional, flags) {
  if (!positional.length) fail('usage: mdshare-cli ack <fb_id> [<fb_id> ...] [--note TEXT]');
  const body = { ids: positional };
  if (typeof flags.note === 'string') body.note = flags.note;
  printJson(await docApi(flags, 'POST', { action: 'ack' }, body));
}
// `card-update` (F4 adversarial review fix, 2026-12-07, "inline answers"): update an inline
// answer card after the owner tapped "让 Kit 核实" on it -- requires cards:write (never
// activity:write, F3), and only while there is an OPEN "让 Kit 核实" request for this EXACT
// card (api/_lib/inline-cards.js agentUpdateCard() enforces and resolves it). `--answer-file
// <path>` reads the real answer text from a file, the same "never interpolate free text into a
// shell string" rule `correction`'s own `--note-file` follows just above -- prefer the MCP tool
// `update_inline_card` (no shell involved at all) over this CLI fallback when it's available.
async function cmdCardUpdate(positional, flags) {
  const id = positional[0];
  const answer = typeof flags.answer === 'string' ? flags.answer : (typeof flags['answer-file'] === 'string' ? readTextFlagFile(flags['answer-file']) : undefined);
  if (!id || typeof answer !== 'string' || !answer.trim()) fail('usage: mdshare-cli card-update <card_id> (--answer TEXT | --answer-file <path>) [--model NAME]');
  const body = { id, answer };
  if (typeof flags.model === 'string') body.model = flags.model;
  printJson(await docApi(flags, 'POST', { action: 'inlinecardupdate' }, body));
}
// `correction` ("capture chat corrections", 2026-12-07, NORTH-STAR.md): record a correction said
// in CHAT (not on a page) -- counts toward proposeRules() exactly like a page quick label,
// except it counts as its own "document" (its --session) for the >=2-evidence rule. Needs
// corrections:write, same auth path (authHeaders()/docApi()) every other subcommand uses -- no
// new token-reading code. `--session` defaults to a stable per-host id so a human running this
// by hand still gets session-distinctness for free; an agent should pass its own chat/session id.
// F7 (adversarial review, 2026-12-07 "chat corrections"): `--note-file <path>` / `--quote-file
// <path>` read the real text from a FILE instead of a shell argument -- the actually-safe path
// for free text that may contain backticks, `$(...)`, a leading '--', or anything else a shell
// would reinterpret. `CHAT-CORRECTIONS.md` tells Kit to prefer the MCP tool `record_correction`
// (no shell involved at all) and, for this CLI fallback, to write the note/quote to a temp file
// with a SINGLE-QUOTED heredoc delimiter (`<<'EOF'`, never `<<EOF`) so the shell never expands
// anything inside it, then pass that file's path here -- never interpolate Riley's words or
// Kit's own quoted Markdown into a double-quoted `--note "..."` shell string.
function readTextFlagFile(path) {
  try { return readFileSync(path, 'utf8'); } catch (e) { fail(`could not read ${path}: ${e.code || e.message}`); }
}
async function cmdCorrection(positional, flags) {
  const note = typeof flags.note === 'string' ? flags.note : (typeof flags['note-file'] === 'string' ? readTextFlagFile(flags['note-file']) : undefined);
  const quote = typeof flags.quote === 'string' ? flags.quote : (typeof flags['quote-file'] === 'string' ? readTextFlagFile(flags['quote-file']) : undefined);
  if (typeof flags.label !== 'string' || typeof note !== 'string') fail('usage: mdshare-cli correction --label <id> (--note <text> | --note-file <path>) [--quote <text> | --quote-file <path>] [--task-type <t>] [--doc <id>] [--session <id>]');
  const body = { label: flags.label, note, agent_session: typeof flags.session === 'string' ? flags.session : `cli:${hostname()}`, client: 'mdshare-cli' };
  if (typeof quote === 'string') body.quote = quote;
  if (typeof flags['task-type'] === 'string') body.task_type = flags['task-type'];
  if (typeof flags.doc === 'string') body.doc_id = flags.doc;
  printJson(await docApi(flags, 'POST', { action: 'correction' }, body));
}
async function cmdReads(positional, flags) {
  const q = positional.length ? { action: 'reads', ids: positional.join(',') } : { action: 'reads', unread: '1', days: String(flags.days || 7) };
  printJson(await docApi(flags, 'GET', q));
}
async function cmdVersions(positional, flags) {
  if (!positional[0]) fail('usage: mdshare-cli versions <id>');
  printJson(await docApi(flags, 'GET', { action: 'versions', id: positional[0] }));
}

// Translations + collections (migration 012): POST/GET /api/doc?action=translation|collection.
// Changing them needs documents:write or documents:publish, and a token may change only documents
// it created; listing needs documents:read.
async function cmdTranslate(positional, flags) {
  const [id] = positional;
  if (!id || (typeof flags.of !== 'string' && !flags.unlink && typeof flags.lang !== 'string')) fail('usage: mdshare-cli translate <id> --of <original id> [--lang zh|en]   |   translate <id> --unlink');
  const body = { id };
  if (typeof flags.of === 'string') body.translation_of = flags.of;
  if (flags.unlink) body.translation_of = null;
  if (typeof flags.lang === 'string') body.lang = flags.lang;
  printJson(await docApi(flags, 'POST', { action: 'translation' }, body));
}
async function cmdCollection(positional, flags) {
  const [id, slug] = positional;
  if (!id || (!slug && !flags.none)) fail('usage: mdshare-cli collection <id> <slug>   |   collection <id> --none');
  printJson(await docApi(flags, 'POST', { action: 'collection' }, { id, collection: flags.none ? null : slug }));
}
async function cmdCollections(positional, flags) {
  const data = await docApi(flags, 'GET', positional[0] ? { action: 'collection', slug: positional[0] } : { action: 'collection' });
  if (flags.json) return printJson(data);
  if (positional[0]) {
    for (const e of data.items || []) process.stdout.write(`${e.opened ? 'read  ' : 'unread'}  ${e.kept ? '⭐' : '  '} ${String(e.updated_at || '').slice(0, 10)}  ${e.title || 'Untitled'}  ${e.links.map((l) => `${l.lang || '?'}:${BASE_URL}/v/${l.id}`).join('  ')}\n`);
    if (!(data.items || []).length) process.stdout.write('(empty)\n');
    return;
  }
  for (const c of data.collections || []) process.stdout.write(`${c.slug}\t${c.count}\t${String(c.updated_at || '').slice(0, 10)}\t${BASE_URL}/c/${c.slug}\n`);
  if (!(data.collections || []).length) process.stdout.write('(no collections)\n');
}

async function cmdPublish(positional, flags) {
  const [id] = positional;
  const kind = flags.kind;
  const isPublicRaw = flags.public;
  if (!id || !kind || isPublicRaw === undefined) {
    fail('usage: mdshare-cli publish <id> --kind paste|diagram|archify --public true|false');
  }
  const is_public = String(isPublicRaw) === 'true';
  const res = await fetch(`${BASE_URL}/api/pin`, {
    method: 'PATCH',
    headers: authHeaders(flags),
    body: JSON.stringify({ id, kind, is_public }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) fail(`publish failed (${res.status}): ${data.error || 'unknown error'} — requires documents:publish on a document this token itself created`);
  printJson(data);
}

// `setup <agent>` (added 2026-12-01, agent-install kit): prints a copy-paste MCP config snippet
// for one coding agent. Never reads or prints a real token -- the snippet always uses the literal
// placeholder <your-token>, which the reader substitutes themselves after minting one (Settings ->
// API tokens, or `mdshare-cli login --scopes ...`). The tool names listed in each snippet's comment
// come from the MCP server's own TOOLS export (mcp/dist/tools.js), not a hand-copied list, so this
// command can't silently drift from what the server actually exposes; tests/agents-page.test.mjs
// enforces the same thing for the public /agents page.
const SETUP_AGENTS = ['claude-code', 'codex', 'cursor', 'openclaw', 'curl'];

async function mcpToolNames() {
  const fallback = ['share_markdown', 'share_diagram', 'auth_status', 'search_documents', 'read_document', 'publish_document', 'list_feedback', 'resolve_feedback', 'ack_feedback'];
  try {
    const mod = await import(new URL('../dist/tools.js', import.meta.url).href);
    return Array.isArray(mod.TOOLS) ? mod.TOOLS.map((t) => t.name) : fallback;
  } catch {
    return fallback; // dist/ not built yet (e.g. running straight from source) -- still useful output.
  }
}

async function cmdSetup(positional, flags) {
  const agent = positional[0];
  if (!agent || !SETUP_AGENTS.includes(agent)) {
    fail(`usage: mdshare-cli setup <${SETUP_AGENTS.join('|')}> [--base-url URL]`);
  }
  const base = flags['base-url'] || BASE_URL;
  const tools = await mcpToolNames();
  const toolsLine = `# Tools this gives the agent: ${tools.join(', ')}`;
  const lines = [
    `# mdshare setup for ${agent}`,
    `# 1. Get a token: ${base}/settings -> "API tokens" -> Create token. Pick scopes for what`,
    "#    this agent should do: documents:write to publish, documents:read + activity:read to",
    "#    read feedback back, activity:write to resolve it after a revision.",
    "#    Or from a terminal: npx -y -p mdshare mdshare-cli login --scopes documents:read,documents:write,documents:publish,activity:read,activity:write",
    "# 2. Put the token ONLY in the agent's own env/config below -- never in a chat message, a",
    "#    file you commit, or a bare CLI argument. Replace <your-token> with the real mds_... value.",
    '',
  ];
  if (agent === 'claude-code') {
    lines.push('claude mcp add mdshare --env MDSHARE_AGENT_TOKEN=<your-token> -- npx -y mdshare', '', toolsLine);
  } else if (agent === 'codex') {
    lines.push(
      '# ~/.codex/config.toml',
      '[mcp_servers.mdshare]',
      'command = "npx"',
      'args = ["-y", "mdshare"]',
      'env = { MDSHARE_AGENT_TOKEN = "<your-token>" }',
      '',
      toolsLine,
    );
  } else if (agent === 'cursor') {
    lines.push(
      '// .cursor/mcp.json',
      JSON.stringify({ mcpServers: { mdshare: { command: 'npx', args: ['-y', 'mdshare'], env: { MDSHARE_AGENT_TOKEN: '<your-token>' } } } }, null, 2),
      '',
      toolsLine,
    );
  } else if (agent === 'openclaw') {
    lines.push(
      'openclaw mcp add mdshare --command npx --arg -y --arg mdshare --env MDSHARE_AGENT_TOKEN=<your-token>',
      'openclaw mcp doctor mdshare --probe',
      '',
      toolsLine,
    );
  } else if (agent === 'curl') {
    lines.push(
      'export MDSHARE_AGENT_TOKEN=<your-token>',
      `curl -sS -X POST ${base}/api/share -H "Authorization: Bearer $MDSHARE_AGENT_TOKEN" -H "Content-Type: application/json" \\`,
      `  -d '{"markdown":"# Report\\n\\nbody", "keep": true}'`,
      '# -> {"url": ".../v/<id>", "id": "<id>", ...}  -- send the url, not the pasted text',
      `curl -sS "${base}/api/doc?action=feedback&status=open" -H "Authorization: Bearer $MDSHARE_AGENT_TOKEN"`,
    );
  }
  process.stdout.write(lines.join('\n') + '\n');
}


async function main() {
  const [, , command, ...rest] = process.argv;
  const { positional, flags } = parseArgs(rest);

  switch (command) {
    case 'login': return cmdLogin(flags);
    case 'status': return cmdStatus(flags);
    case 'search': return cmdSearch(positional, flags);
    case 'recent': return cmdSearch({ ...flags, q: undefined });
    case 'read': return cmdRead(positional, flags);
    case 'create': return cmdCreate(positional, flags);
    case 'upload': return cmdUpload(positional, flags);
    case 'publish': return cmdPublish(positional, flags);
    case 'setup': return cmdSetup(positional, flags);
    case 'feedback': return cmdFeedback(positional, flags);
    case 'ack': return cmdAck(positional, flags);
    case 'card-update': return cmdCardUpdate(positional, flags);
    case 'correction': return cmdCorrection(positional, flags);
    case 'resolve': return cmdResolve(positional, flags);
    case 'reads': return cmdReads(positional, flags);
    case 'versions': return cmdVersions(positional, flags);
    case 'translate': return cmdTranslate(positional, flags);
    case 'collection': return cmdCollection(positional, flags);
    case 'collections': return cmdCollections(positional, flags);
    // Local mode (local-mode-2026-12-09, Step 1 only): render/lint/init-skill are fully offline,
    // zero-network, zero-token commands -- implemented in their own file (bin/local-render.mjs)
    // since none of their logic touches the agent-token/fetch machinery every other command in
    // THIS file depends on. Dynamic import (same pattern mcpToolNames() below already uses for
    // ../dist/tools.js) so a broken/unbuilt local-assets bundle never breaks the OTHER commands.
    case 'render': case 'lint': case 'doctor': case 'init-skill': {
      const { runLocalCli } = await import(new URL('./local-render.mjs', import.meta.url).href);
      const code = await runLocalCli([command, ...rest]);
      if (code) process.exitCode = code;
      return;
    }
    // Explanatory images (images-2026-12-09): `image` generates a metaphor illustration via
    // Bedrock and `diagram` rasterizes an agent-written SVG, both uploading through the same
    // uploadMediaFile() this file already exports for `upload`/`create --attach`. Own file
    // (mdshare-image.mjs) for the same reason local-render.mjs is separate: a broken/missing
    // dependency in ONE command (Bedrock reachability, playwright-core) must never break every
    // other command in this file.
    case 'image': case 'diagram': {
      const { runImageCli, runDiagramCli } = await import(new URL('./mdshare-image.mjs', import.meta.url).href);
      if (command === 'diagram') return runDiagramCli([command, ...rest], { uploadMediaFile });
      return runImageCli([command, ...rest], { uploadMediaFile, baseUrl: BASE_URL, authHeaders });
    }
    // Explainer videos (diagram-motion-2026-12-10): `video` renders a short muted Remotion clip
    // locally and uploads it through the same uploadMediaFile(). Own file + its own runtime folder
    // (Remotion/React are NOT dependencies of this package) so a missing runtime only ever affects
    // this one command.
    case 'video': {
      const { runVideoCli } = await import(new URL('./mdshare-video.mjs', import.meta.url).href);
      return runVideoCli([command, ...rest], { uploadMediaFile, baseUrl: BASE_URL, authHeaders });
    }
    // Real images (images-2026-12-09, decision cards on /v/yeDj9BItHu: AI images + screenshots
    // only, no stock photos): `screenshot` captures a real page (optionally cropped/highlighted)
    // and `logo` fetches a company's own icon from its site, both via the same Playwright
    // Chromium as `diagram` -- own file for the same broken-dependency isolation reason.
    case 'screenshot': case 'logo': {
      const { runScreenshotCli, runLogoCli } = await import(new URL('./mdshare-real.mjs', import.meta.url).href);
      if (command === 'logo') return runLogoCli([command, ...rest], { uploadMediaFile });
      return runScreenshotCli([command, ...rest], { uploadMediaFile });
    }
    default:
      process.stderr.write([
        'mdshare-cli — portable CLI for the mdshare agent API',
        '',
        'Commands:',
        '  login [--name NAME] [--scopes documents:read,documents:write,...] [--days N]',
        '        [--token-file PATH] [--stdout] [--never-expires]',
        '      New-machine setup: hidden password prompt -> owner login -> issues a scoped',
        '      token -> writes it to a 0600 file (default ~/.mdshare/token). --stdout prints',
        '      ONLY the token to stdout (for piping into e.g. a secrets-store CLI) instead of',
        '      writing a file. Never pass the password as an argument — type it when prompted,',
        '      or set MDSHARE_OWNER_PASSWORD for non-interactive use.',
        '  status',
        '  search "<text>" [--limit N] [--offset N] [--json]   full text over titles + bodies (中文 too)',
        '  search [--q TERM] [--kind paste|diagram|archify|all] [--limit N] [--offset N]   catalog',
        '  recent [--kind K] [--limit N] [--offset N]',
        '  read <id | https://<site>/v/<id> link> [--kind paste|diagram|archify]',
        '  create paste|diagram <file> [--ttl SECONDS] [--title TITLE] [--keep]',
        '        [--parent ID] [--origin SESSION] [--strict]   (prints publish checks to stderr)',
        '        [--lang zh|en] [--translation-of ID] [--collection SLUG] [--attach]',
        '      --translation-of links the same text in the other language (中文/English switch on both',
        '      pages); --collection files it under /c/<slug>. Versions keep both. --attach uploads every',
        '      local image/video path already in the markdown and rewrites it to media:<id> first.',
        '  upload <file> [--doc <id>]   direct-to-storage image/video upload; prints {id, markdown}',
        '      (png/jpeg/webp/gif/mp4(h264)/webm; 15MB image / 100MB video cap; needs documents:write)',
        '  image "<scene prompt>" [--style ink|oil|paper] [--aspect 16:9|1:1|4:3|3:4|9:16] [--doc ID] [--alt TEXT]',
        '      the SERVER draws ONE metaphor illustration (nothing to install, no AWS) and prints the',
        '      ![alt](media:ID) to paste; 50 free per month (owner unlimited), identical requests are free',
        '      (cached server-side). --style defaults to ink. `image --status` shows your quota.',
        '      `image "<scene>" --local-bedrock [--model ID] [--region R] [--force]` = the old advanced',
        '      path (Bedrock from this machine, needs an EC2 instance role). Refuses prompts asking for',
        '      text/words drawn INSIDE the image -- see public/agents.md image guidance.',
        '  video <flow|compare|timeline|architecture|metaphor> (--data spec.json | --from diagram.mmd) [--doc ID]',
        '      [--skin BASE] [--theme light|dark] [--caption "..."] [--force] [--no-upload]   render a 10-30 s muted',
        '      720p explainer video locally (Remotion; one-time `mdshare-cli video --setup`), upload it and print a',
        '      ready `:::video` block. Colours/fonts come from the doc\'s skin. Only when you need an MP4 FILE to share',
      '      elsewhere (inside a document write `:::motion <template>` instead: no render, the reader\'s browser plays it). Change over time / flows only,',
        '      max 1-2 per doc. `mdshare-cli video --help` lists every template\'s data shape.',
        '  diagram <file.svg> [--doc ID]   rasterize an agent-written SVG to PNG and upload it (for a',
        '      :::gallery slot only -- an inline ![alt](data:image/svg+xml;base64,...) needs no upload)',
        '  screenshot <url> [--selector CSS] [--highlight "CSS or text"] [--width 1280|390] [--full]',
        '      [--doc ID] [--alt "..."]   capture a REAL page (company site, product, job post,',
        '      published chart), dismiss common cookie banners (best effort), optionally highlight',
        '      an element/text, crop to --selector, upload, and print the snippet plus a caption line',
        '      with the source URL and capture date. Refuses non-http(s) and private/localhost URLs.',
        '  logo <domain> [--doc ID]   fetch the company\'s OWN logo from its site (apple-touch-icon,',
        '      <link rel="icon">, og:image fallback, or a header SVG logo) and upload it -- no',
        '      third-party logo API, no signup.',
        '  translate <id> --of <original id> [--lang zh|en]  |  translate <id> --unlink',
        '  collection <id> <slug>  |  collection <id> --none   (the whole version family)',
        '  collections [<slug>] [--json]   list collections, or one collection\'s contents',
        '  feedback [<doc id>] [--status open|resolved|dismissed]   (default: all open feedback)',
        '  ack <fb_id>... [--note TEXT]   mark a submitted item picked up (shows live on the owner\'s page)',
        '  card-update <card_id> (--answer TEXT | --answer-file PATH) [--model NAME]',
        '      update an inline answer card after the owner taps "让 Kit 核实" (cards:write; refused unless',
        '      that exact card has an open "让 Kit 核实" request)',
        '  correction --label <id> --note <text> [--quote TEXT] [--task-type T] [--doc ID] [--session ID]',
        '      record a correction said in CHAT (not on a page) -- counts toward a rule proposal (corrections:write)',
        '  resolve <fb_id>... [--in <new doc id>] [--status resolved|dismissed|open] [--reply TEXT]',
        '  reads [<doc id>...] [--days N]   (no ids: documents the owner has not opened yet)',
        '  versions <id>',
        '  publish <id> --kind K --public true|false',
        '  setup <claude-code|codex|cursor|openclaw|curl> [--base-url URL]   print a copy-paste MCP',
        '        config snippet for that agent (never a real token -- always the <your-token> placeholder)',
        '',
        '  render <file.md> [-o out.html] [--skin NAME] [--motion calm|lively|off] [--no-inline-media]',
        '        local-mode-2026-12-09: offline, one-file export of the hosted reader page. No token,',
        '        no network -- works without ever running `login`.',
        '  lint <file.md> [--json] [--strict]   the same checks a hosted publish receipt shows.',
        '  doctor <file.md> [--json] [--strict]   lint + block suggestions: where prose or the wrong block',
        '        carries a decision, sequence, numbers or a change that another block shows better (/choose.md).',
        '  init-skill [--target claude-skill|agents-md]   write the bundled, generic mdshare',
        '        writing/formatting conventions into this project (not a personal rulebook).',
        '',
        'Token: set MDSHARE_AGENT_TOKEN or MDSHARE_AGENT_TOKEN_FILE (env), or --token-file <path>.',
        'Never pass a token as a bare CLI argument.',
      ].join('\n') + '\n');
      process.exit(command ? 1 : 0);
  }
}

// Only actually run as a CLI (parse real process.argv, call process.exit on error/usage) when
// this file is the process entrypoint. Importing it as a module (tests/cli-login.test.mjs) must
// never trigger argv parsing or process.exit — it only wants the exported functions below with
// global.fetch mocked.
//
// H1 (adversarial review, 2026-12-02): same bug as mcp/src/index.ts's isDirectRun -- comparing
// import.meta.url to a raw `file://${argv[1]}` string never matched when argv[1] was a SYMLINK,
// which is exactly how the documented install path runs this file (`npx -y -p mdshare
// mdshare-cli ...` resolves through node_modules/.bin/mdshare-cli, an npm-managed symlink).
// realpathSync() resolves both sides before comparing, so the symlink (or any other alias to
// this exact file) still counts as a direct run.
const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
})();
if (isDirectRun) {
  main().catch((err) => {
    process.stderr.write((err && err.message ? err.message : String(err)) + '\n');
    process.exit(1);
  });
}

export {
  parseArgs, resolveToken, authHeaders, readHiddenPassword,
  cmdLogin, cmdStatus, cmdSearch, cmdFullTextSearch, cmdRead, parseReadTarget, cmdCreate, cmdUpload, cmdPublish, cmdFeedback, cmdAck, cmdCorrection, cmdResolve, cmdReads, cmdVersions,
  cmdTranslate, cmdCollection, cmdCollections, cmdSetup, mcpToolNames, SETUP_AGENTS, main,
  DEFAULT_TOKEN_FILE, CliError, applyAskFrontmatter, uploadMediaFile, attachLocalMedia, mimeForFile,
};
