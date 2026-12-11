#!/usr/bin/env node
// Deterministic repo invariants. Each check encodes a mistake that already happened (or a
// security property CLAUDE.md used to ask agents to remember). When review catches a new
// recurring mistake, add a check here instead of another paragraph of prose.
// Usage: node scripts/check-invariants.mjs [--root <dir>]   (exit 1 on any violation)
import { readFileSync, readdirSync, existsSync, statSync, lstatSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const argRoot = process.argv.indexOf('--root');
const ROOT = argRoot > -1 ? process.argv[argRoot + 1] : join(dirname(fileURLToPath(import.meta.url)), '..');

const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const exists = (p) => existsSync(join(ROOT, p));
const lines = (p) => read(p).split('\n');
const isCommentLine = (l) => /^\s*(\/\/|\*|\/\*)/.test(l);

function walk(dir, filter) {
  const out = [];
  if (!exists(dir)) return out;
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, name);
    if (name === 'node_modules' || name.startsWith('.')) continue;
    if (statSync(join(ROOT, rel)).isDirectory()) out.push(...walk(rel, filter));
    else if (filter(rel)) out.push(rel);
  }
  return out;
}

// Extracts every top-level function body in `src` (`(export )?(async )?function NAME(...) { ... }`
// ending at a line that is just `}` -- this codebase's consistent 0-indent style for every
// top-level function) PLUS api/doc.js's own 2-space-indented ACTIONS entries (`name: { ... },`),
// as one block each, so a check that cares whether two things happen "in the same function" (not
// just "in the same call" or "on the same line") can test the whole block at once. Adversarial
// review L4 (2026-12-02) mutant M1: a `patch` object built on one line, passed into patchOwned()
// by name two lines later, inside the SAME function -- neither a per-line nor a per-call-argument
// scan sees them together; this does.
function topLevelFunctionBodies(src) {
  const out = [];
  const fnRe = /^(?:export )?(?:async )?function (\w+)\([^)]*\)[^{\n]*\{\n/gm;
  let m;
  while ((m = fnRe.exec(src))) {
    const end = src.indexOf('\n}', m.index);
    if (end < 0) continue;
    out.push({ name: m[1], text: src.slice(m.index, end + 2), line: src.slice(0, m.index).split('\n').length });
  }
  const actionRe = /\n {2}(\w+): \{\n/g;
  while ((m = actionRe.exec(src))) {
    const end = src.indexOf('\n  },', m.index);
    if (end < 0) continue;
    out.push({ name: m[1], text: src.slice(m.index, end + 5), line: src.slice(0, m.index).split('\n').length });
  }
  return out;
}

const apiTopLevel = () => readdirSync(join(ROOT, 'api')).filter((f) => f.endsWith('.js') && !f.startsWith('_')).sort();
const apiFiles = () => walk('api', (f) => f.endsWith('.js'));

// Content routes: each one returns stored content and must gate it and keep it out of caches.
// api/_lib/diagram-page.js is the /d/:id page, dispatched from api/render.js (kind=diagram) since 2026-11-25.
// api/share.js GET (/raw/:id) serves through api/_lib/raw.js since 2026-11-26 ("markdown-route-gating").
const CONTENT_ROUTES = ['api/render.js', 'api/_lib/diagram-page.js', 'api/archify-render.js', 'api/_lib/raw.js', 'api/diagram.js', 'api/archify.js', 'api/_lib/media.js'];
const CREATE_ROUTES = ['api/share.js', 'api/diagram.js', 'api/archify.js'];

const checks = [
  {
    id: 'function-cap',
    why: 'Vercel Hobby fails the whole production build at 13 functions (happened 2026-09; fixed by merging visibility into pin.js, 0068952).',
    run() {
      const fns = apiTopLevel();
      return fns.length > 12
        ? [`api/ has ${fns.length} top-level functions (max 12): ${fns.join(', ')}. Merge the new endpoint into an existing handler (dispatch on a request field) or move helpers under api/_lib/.`]
        : [];
    },
  },
  {
    id: 'rewrites',
    why: 'vercel.json rewrites must point at real functions and each pretty path must be declared once.',
    run() {
      const v = JSON.parse(read('vercel.json'));
      const errs = [];
      const seen = new Set();
      for (const r of v.rewrites || []) {
        if (seen.has(r.source)) errs.push(`vercel.json: duplicate rewrite source "${r.source}" — delete the extra entry.`);
        seen.add(r.source);
        const m = /^\/api\/([^?/]+)/.exec(r.destination);
        if (m && !exists(`api/${m[1]}.js`)) errs.push(`vercel.json: "${r.source}" -> ${r.destination} but api/${m[1]}.js does not exist.`);
      }
      return errs;
    },
  },
  {
    id: 'migrations-additive',
    why: 'Migrations are applied by hand and may be rerun; a backfill UPDATE silently reset owner choices on rerun (fixed in 2cf0397).',
    run() {
      const errs = [];
      // CREATE OR REPLACE: a rerun of an old migration would silently overwrite a newer function or
      // view body (2026-11-26); create only if absent (DO block + pg_proc check), like 011.
      // `ON CONFLICT ... DO UPDATE SET` is the upsert clause of an INSERT (e.g. an atomic counter inside a
      // function body), not a table UPDATE: it is not matched. A real `UPDATE <table> SET` still is.
      const bad = /\b((?<!\bDO\s+)UPDATE\s+(?!SET\b)\w+|DELETE\s+FROM|TRUNCATE|DROP\s+(TABLE|COLUMN|SCHEMA|INDEX|TYPE|FUNCTION)|CREATE\s+OR\s+REPLACE)\b/i;
      for (const f of walk('migrations', (p) => p.endsWith('.sql'))) {
        lines(f).forEach((l, i) => {
          const code = l.replace(/--.*$/, '');
          if (bad.test(code) && !/--\s*invariant-allow:\s*\S/.test(l)) {
            errs.push(`${f}:${i + 1}: destructive statement in a migration: "${l.trim()}". Make it additive (ADD COLUMN ... DEFAULT already backfills once; CREATE FUNCTION inside IF NOT EXISTS (SELECT 1 FROM pg_proc ...)) or mark the line "-- invariant-allow: <reason>" after the owner agrees.`);
          }
        });
      }
      return errs;
    },
  },
  {
    id: 'private-by-default',
    why: 'Creation routes must always insert is_public: false and never read visibility from the request body; only the auth-gated pin.js toggle may flip it.',
    run() {
      const errs = [];
      for (const f of CREATE_ROUTES) {
        const src = read(f);
        if (!/is_public:\s*false/.test(src)) errs.push(`${f}: create payload must set is_public: false explicitly.`);
        lines(f).forEach((l, i) => {
          if (isCommentLine(l)) return;
          if (/\bbody\??\.is_public\b|\bis_public\s*:\s*(?!false\b)[^\s,}]/.test(l) || /\.\.\.\s*(req\.)?body\b/.test(l)) {
            errs.push(`${f}:${i + 1}: visibility must not come from the request ("${l.trim()}"). Build an explicit field list with is_public: false; publishing goes through PATCH /api/pin.`);
          }
        });
      }
      return errs;
    },
  },
  {
    id: 'content-route-gating',
    why: 'Every content route checks isVisible() (fail closed) and sets private, no-store headers so a cache never leaks private content or stale visibility.',
    run() {
      const errs = [];
      for (const f of CONTENT_ROUTES) {
        const src = read(f);
        if (!/\bisVisible\(/.test(src)) errs.push(`${f}: content route must call isVisible(row, req) before returning content.`);
        if (!/\bsetPrivacyHeaders\(res\)/.test(src)) errs.push(`${f}: content route must call setPrivacyHeaders(res) (private, no-store; noindex; no-referrer).`);
      }
      const html = read('api/archify-html.js');
      if (!/Cache-Control['"],\s*['"]private, no-store/.test(html)) errs.push('api/archify-html.js: must send Cache-Control: private, no-store.');
      if (!/\bisVisible\(/.test(html)) errs.push('api/archify-html.js: must call isVisible(row, req) before serving stored HTML.');
      return errs;
    },
  },
  {
    id: 'postgrest-id-encoding',
    why: 'Row ids are interpolated into PostgREST filter strings; unencoded input enables filter injection.',
    run() {
      const errs = [];
      for (const f of apiFiles()) {
        lines(f).forEach((l, i) => {
          if (/=(eq|neq|ilike|like)\.\$\{(?!encodeURIComponent\()/.test(l)) {
            errs.push(`${f}:${i + 1}: wrap interpolated filter values in encodeURIComponent() after isValidId(): "${l.trim()}"`);
          }
        });
      }
      return errs;
    },
  },
  {
    id: 'archify-sandbox',
    why: 'Stored archify HTML is attacker-controlled; allow-scripts + allow-same-origin would give it the real origin\'s cookies and APIs.',
    run() {
      const errs = [];
      for (const f of apiFiles()) {
        for (const m of read(f).matchAll(/sandbox="([^"]*)"/g)) {
          if (/allow-same-origin/.test(m[1])) errs.push(`${f}: iframe sandbox="${m[1]}" must not include allow-same-origin.`);
        }
      }
      if (!/sandbox="allow-scripts"/.test(read('api/archify-render.js'))) errs.push('api/archify-render.js: archify iframe must use sandbox="allow-scripts".');
      return errs;
    },
  },
  {
    id: 'timers-unref',
    why: 'Module-level setInterval handles kept the test process alive; tests needed --test-force-exit until 2026-11-19.',
    run() {
      const errs = [];
      for (const f of apiFiles()) {
        const src = read(f);
        const timers = (src.match(/\bsetInterval\(/g) || []).length;
        const unrefs = (src.match(/\.unref\??\.?\(\)/g) || []).length;
        if (timers > unrefs) errs.push(`${f}: ${timers} setInterval() but ${unrefs} .unref() — keep the handle and call handle.unref?.() so serverless/test processes can exit.`);
      }
      return errs;
    },
  },
  {
    id: 'activity-actions-auth',
    why: 'api/doc.js exposes reading-loop actions; an action added without an explicit auth rule would be reachable by anyone (2026-11-25).',
    run() {
      if (!exists('api/doc.js')) return [];
      const src = read('api/doc.js');
      const m = /const ACTIONS = \{\n([\s\S]*?)\n\};/.exec(src);
      if (!m) return ['api/doc.js: keep the actions in one `const ACTIONS = { ... };` table so each one declares its auth.'];
      const scopes = (/ALLOWED_SCOPES = \[([^\]]*)\]/.exec(read('api/_lib/agent-tokens.js')) || [null, ''])[1].match(/'[^']+'/g)?.map((x) => x.slice(1, -1)) || [];
      const errs = [];
      const entries = m[1].split(/\n(?= {2}[a-z]+: \{)/);
      for (const e of entries) {
        const name = (/^\s*([a-z]+): \{/.exec(e) || [])[1];
        if (!name) continue;
        const auth = /\bauth:\s*('[^']*'|\{[^}]*\})/.exec(e);
        if (!auth) { errs.push(`api/doc.js: action "${name}" has no auth. Add auth: 'owner' or 'owner|<scope>' (or one per method).`); continue; }
        for (const rule of auth[1].match(/'[^']*'/g) || []) {
          const r = rule.slice(1, -1);
          if (['POST', 'GET'].includes(r)) continue;
          // 'owner|a,b' (since 2026-11-26): the owner, or a token holding either scope. 'admin|<scope>'
          // (P3): the same, for user #1 only (invariant "owner-only-admin").
          const [who, scope] = r.split('|');
          if (!['owner', 'admin'].includes(who) || (scope !== undefined && !scope.split(',').every((x) => scopes.includes(x)))) errs.push(`api/doc.js: action "${name}" auth '${r}' must be 'owner', 'owner|<one or more of ${scopes.join(', ')}, comma-separated>' or 'admin|<scope>'.`);
        }
      }
      if (!entries.some((e) => /^\s*[a-z]+: \{/.test(e))) errs.push('api/doc.js: ACTIONS table is empty or unparseable.');
      // Every action has a run(); an entry the splitter can't see (computed or quoted key) would
      // dodge the auth check above, so the counts must agree.
      const named = entries.filter((e) => /^\s*[a-z]+: \{/.test(e)).length;
      const runs = (m[1].match(/\basync run\(/g) || []).length;
      if (runs !== named) errs.push(`api/doc.js: ACTIONS has ${runs} run() bodies but ${named} plain \`name: {\` entries. Write each action as a plain lowercase key at two-space indent so its auth is checked.`);
      return errs;
    },
  },
  {
    id: 'activity-writes-allowlist',
    why: 'Feedback and read receipts must never change stored content or visibility: only api/_lib/activity.js writes, and only to the activity tables (2026-11-25).',
    run() {
      const errs = [];
      if (exists('api/doc.js')) {
        lines('api/doc.js').forEach((l, i) => {
          if (isCommentLine(l)) return;
          if (/\bfetch\(|method:\s*['"](POST|PATCH|PUT|DELETE)/.test(l)) errs.push(`api/doc.js:${i + 1}: write through api/_lib/activity.js (activityWrite), never fetch() directly: "${l.trim()}"`);
        });
      }
      if (exists('api/_lib/activity.js')) {
        const src = read('api/_lib/activity.js');
        const list = (/ACTIVITY_TABLES = \[([^\]]*)\]/.exec(src) || [null, ''])[1];
        if (!list || /mdshare_(pastes|diagrams|archify|agent_tokens|events)/.test(list)) errs.push(`api/_lib/activity.js: ACTIVITY_TABLES must list only activity tables (got [${list}]).`);
        if (!/export async function activityWrite\(table[^)]*\) \{\n\s*if \(!ACTIVITY_TABLES\.includes\(table\)\) throw/.test(src)) errs.push('api/_lib/activity.js: activityWrite() must start by throwing for any table not in ACTIVITY_TABLES.');
        const writes = src.split('\n').filter((l) => /^\s*method\s*[,:]/.test(l) && !isCommentLine(l)).length;
        if (writes > 1) errs.push('api/_lib/activity.js: only activityWrite() may send a non-GET request.');
      }
      for (const f of apiFiles()) {
        if (f === 'api/_lib/activity.js') continue;
        lines(f).forEach((l, i) => {
          if (!isCommentLine(l) && /rest\/v1\/mdshare_(reads|feedback)/.test(l)) errs.push(`${f}:${i + 1}: activity tables are only touched by api/_lib/activity.js.`);
        });
      }
      return errs;
    },
  },
  {
    id: 'version-parent-gated',
    why: 'A version link puts a "newer version" banner on another document; only the owner or a token that can read the parent may create one, never based on is_public (2026-11-25).',
    run() {
      const errs = [];
      const share = read('api/share.js');
      if (/parent_id:/.test(share) && !/await canUseParent\(/.test(share)) errs.push('api/share.js: stores parent_id without calling canUseParent() first.');
      if (exists('api/_lib/activity.js')) {
        const body = (/export async function canUseParent\([\s\S]*?\n\}/.exec(read('api/_lib/activity.js')) || [''])[0];
        if (!body) errs.push('api/_lib/activity.js: canUseParent() is missing.');
        else if (/is_public/.test(body)) errs.push('api/_lib/activity.js: canUseParent() must not grant access because a parent is public.');
      }
      return errs;
    },
  },
  {
    id: 'loop-owner-only',
    why: 'The feedback/read-receipt script records the owner\'s reading; it must load only on owner pages (2026-11-25).',
    run() {
      const errs = [];
      for (const f of apiFiles()) {
        lines(f).forEach((l, i) => {
          if (isCommentLine(l) || !/'loop'/.test(l)) return;
          if (!(f === 'api/render.js' && /scripts\(owner \? \[[^\]]*'loop'[^\]]*\] : \[(?![^\]]*'loop')/.test(l))) errs.push(`${f}:${i + 1}: load the 'loop' script only as scripts(owner ? [..., 'loop'] : [...]) in api/render.js.`);
        });
        // The asset path itself may appear only in the scripts() map in api/_lib/ui.js.
        lines(f).forEach((l, i) => {
          if (!isCommentLine(l) && /\bloop\.js\b/.test(l) && f !== 'api/_lib/ui.js') errs.push(`${f}:${i + 1}: don't reference loop.js directly; add 'loop' through scripts(owner ? [...] : [...]) in api/render.js.`);
        });
      }
      return errs;
    },
  },
  {
    id: 'qcards-owner-only',
    why: 'The question-card tap-to-answer script writes owner-only answers (question-cards.js); it must load only on owner pages, same rule as loop-owner-only, twin invariant added integrating agent/loop-r12 (2026-12-03).',
    run() {
      const errs = [];
      for (const f of apiFiles()) {
        lines(f).forEach((l, i) => {
          if (isCommentLine(l) || !/'qcards'/.test(l)) return;
          if (!(f === 'api/render.js' && /scripts\(owner \? \[[^\]]*'qcards'[^\]]*\] : \[(?![^\]]*'qcards')/.test(l))) errs.push(`${f}:${i + 1}: load the 'qcards' script only as scripts(owner ? [..., 'qcards'] : [...]) in api/render.js.`);
        });
        lines(f).forEach((l, i) => {
          if (!isCommentLine(l) && /\bquestion-cards\.js\b/.test(l) && f !== 'api/_lib/ui.js') errs.push(`${f}:${i + 1}: don't reference question-cards.js directly; add 'qcards' through scripts(owner ? [...] : [...]) in api/render.js.`);
        });
      }
      return errs;
    },
  },
  {
    id: 'version-reads-constant',
    why: 'Version lookups once walked parent links one query per hop on every page view (adversarial review 2026-11-25); root_id/version_no make them one query.',
    run() {
      if (!exists('api/_lib/activity.js')) return [];
      const src = read('api/_lib/activity.js');
      const m = /\/\/ -{10} Versions -{10}([\s\S]*?)\/\/ -{10} /.exec(src);
      if (!m) return ['api/_lib/activity.js: keep the version helpers in the "// ---------- Versions ----------" section.'];
      const errs = [];
      m[1].split('\n').forEach((l, i) => {
        if (!isCommentLine(l) && /\b(for|while)\s*\(|\.(forEach|map|reduce)\([^)]*\bawait\b|\bawait\b[^;]*\b(for|while)\b/.test(l)) {
          errs.push(`api/_lib/activity.js (Versions section, line ${i + 1}): no loops in version lookups ("${l.trim()}"). Query by root_id/version_no instead of walking parent links.`);
        }
      });
      const selects = (m[1].match(/\bawait (sbSelect|selectOwned)\(/g) || []).length;
      if (selects > 3) errs.push(`api/_lib/activity.js: the Versions section makes ${selects} queries (max 3: page view 1, API 2).`);
      if (!/root_id: links\.rootId/.test(read('api/share.js'))) errs.push('api/share.js: a new version must store root_id and version_no (versionFields(parentRow)).');
      return errs;
    },
  },
  {
    id: 'search-no-filter-injection',
    why: 'PostgREST parses "," "(" ")" "*" inside filter values, so search text spliced into or=(...ilike...) can rewrite the filter; search goes through the mdshare_search rpc with a JSON body (2026-11-26).',
    run() {
      if (!exists('api/_lib/search.js')) return ['api/_lib/search.js is missing: full-text search must live there (rpc mdshare_search, migration 011).'];
      const errs = [];
      const src = read('api/_lib/search.js');
      if (!/rest\/v1\/rpc\/mdshare_search_owned`/.test(src)) errs.push('api/_lib/search.js: call `${SUPABASE_URL}/rest/v1/rpc/mdshare_search_owned` (migrations 011, 013).');
      if (!/body: JSON\.stringify\(\{ q,/.test(src)) errs.push('api/_lib/search.js: send the search text in the JSON body: body: JSON.stringify({ q, lim, skip }).');
      if ((src.match(/\bfetch\(/g) || []).length !== 1) errs.push('api/_lib/search.js: exactly one fetch() per search (one database call, however many rows match).');
      const filterish = /rest\/v1\/mdshare_|[?&]or=|\bor=\(|\.(i?like|fts|plfts|phfts|wfts|match|imatch)\.|=(i?like|fts|plfts|phfts|wfts|match|imatch)\./;
      for (const f of ['api/_lib/search.js', 'api/doc.js']) {
        lines(f).forEach((l, i) => {
          if (!isCommentLine(l) && filterish.test(l)) errs.push(`${f}:${i + 1}: no PostgREST filter strings on the search path ("${l.trim()}"). Pass the text to searchDocs(), which sends it as an rpc JSON body.`);
        });
      }
      const doc = read('api/doc.js');
      const action = (/\n {2}search: \{([\s\S]*?)\n {2}\},/.exec(doc) || [])[1];
      if (!action) errs.push('api/doc.js: the search action must be a plain `search: { ... }` ACTIONS entry.');
      else {
        if (!/auth: 'owner\|documents:read'/.test(action)) errs.push("api/doc.js: search must be auth: 'owner|documents:read'.");
        if (!/validateSearch\(query\)/.test(action) || !/searchDocs\(me, v\.value\)/.test(action)) errs.push('api/doc.js: search must pass the query only through validateSearch(query) -> searchDocs(me, v.value).');
        if (/query\.q\b/.test(action)) errs.push('api/doc.js: the search action must not read query.q itself; validateSearch() trims and bounds it.');
      }
      return errs;
    },
  },
  {
    id: 'embeddings-single-writer-and-no-second-db-fetch',
    why: 'Semantic search (migration 020, 2026-12-01 v0.1 fix): mdshare_doc_embeddings is read/written only by api/_lib/embeddings.js (same "one allowlisted writer" shape as topics.js/skins.js), and its one Supabase call is a literal rpc/mdshare_semantic_search_owned fetch (never a filter string built from the query text -- the text only ever becomes an OpenAI embedding vector, same reasoning as "search-no-filter-injection").',
    run() {
      const errs = [];
      if (!exists('api/_lib/embeddings.js')) return errs; // optional feature; other checks below are no-ops until it exists
      for (const f of apiFiles()) {
        if (f === 'api/_lib/embeddings.js') continue;
        lines(f).forEach((l, i) => {
          if (isCommentLine(l)) return;
          if (/'mdshare_doc_embeddings'/.test(l) && /\b(insertOwned|selectOwned|deleteOwned|deleteOwnedWhere|patchOwned)\(/.test(l)) errs.push(`${f}:${i + 1}: mdshare_doc_embeddings is only read or written from api/_lib/embeddings.js ("${l.trim()}").`);
        });
      }
      const src = read('api/_lib/embeddings.js');
      if (!/rest\/v1\/rpc\/mdshare_semantic_search_owned`/.test(src)) errs.push('api/_lib/embeddings.js: call `${SUPABASE_URL}/rest/v1/rpc/mdshare_semantic_search_owned` for the ranked read (migration 020).');
      const dbFetches = (src.match(/rest\/v1\//g) || []).length;
      if (dbFetches !== 1) errs.push(`api/_lib/embeddings.js: exactly one Supabase URL (the semantic-search rpc) -- found ${dbFetches}. Writes go through insertOwned/deleteOwnedWhere, not a second raw fetch.`);
      const filterish = /rest\/v1\/mdshare_|[?&]or=|\bor=\(|\.(i?like|fts|plfts|phfts|wfts|match|imatch)\.|=(i?like|fts|plfts|phfts|wfts|match|imatch)\./;
      lines('api/_lib/embeddings.js').forEach((l, i) => {
        if (!isCommentLine(l) && filterish.test(l)) errs.push(`api/_lib/embeddings.js:${i + 1}: no PostgREST filter strings built from the query text ("${l.trim()}"); only an embedding vector reaches the rpc body.`);
      });
      return errs;
    },
  },
  {
    id: 'markdown-route-gating',
    why: '/v/:id serves Markdown to Bearer requests; it must use the exact /raw/:id rules, so both go through sendRawMarkdown() in api/_lib/raw.js, which checks isVisible() (2026-11-26).',
    run() {
      if (!exists('api/_lib/raw.js')) return ['api/_lib/raw.js is missing: /raw/:id and /v/:id Markdown share sendRawMarkdown() there.'];
      const errs = [];
      const raw = read('api/_lib/raw.js');
      const body = (/export async function sendRawMarkdown\([\s\S]*?\n\}/.exec(raw) || [''])[0];
      if (!body) errs.push('api/_lib/raw.js: sendRawMarkdown() is missing.');
      else {
        const pos = (re) => { const m = re.exec(body); return m ? m.index : -1; };
        const vis = pos(/isVisible\(row, req, res, \{ agentOwns \}\)/);
        const send = pos(/\.send\(row\.content\)/);
        if (vis < 0) errs.push('api/_lib/raw.js: sendRawMarkdown() must check isVisible(row, req, res, { agentOwns }).');
        if (send < 0 || send < vis) errs.push('api/_lib/raw.js: sendRawMarkdown() may send row.content only after the isVisible() check.');
        if (!/setPrivacyHeaders\(res\)/.test(body)) errs.push('api/_lib/raw.js: sendRawMarkdown() must call setPrivacyHeaders(res).');
        if (!/agentAuth\.present && !agentAuth\.valid\) return authHint\(/.test(body)) errs.push('api/_lib/raw.js: an invalid Bearer must be a 401 (authHint), never a fallback to the owner/public check.');
        if (/is_public === true\) return|row\.is_public\s*\)/.test(body)) errs.push('api/_lib/raw.js: decide visibility only with isVisible().');
      }
      const render = read('api/render.js');
      if (!/if \(wantsMarkdown\(req, res\)\) return sendRawMarkdown\(req, res, \{ contentType: 'text\/markdown; charset=utf-8' \}\);/.test(render)) errs.push("api/render.js: answer agent requests with `if (wantsMarkdown(req, res)) return sendRawMarkdown(req, res, { contentType: 'text/markdown; charset=utf-8' });`.");
      lines('api/render.js').forEach((l, i) => {
        if (!isCommentLine(l) && /text\/markdown|text\/plain|\.send\(row\.content\)|\.send\(markdown\)/.test(l) && !/sendRawMarkdown\(/.test(l)) errs.push(`api/render.js:${i + 1}: Markdown leaves this route only through sendRawMarkdown() ("${l.trim()}").`);
      });
      if (!/if \(req\.method === 'GET'\) return sendRawMarkdown\(req, res\);/.test(read('api/share.js'))) errs.push("api/share.js: GET (/raw/:id) must be `if (req.method === 'GET') return sendRawMarkdown(req, res);`.");
      return errs;
    },
  },
  {
    id: 'agent-auth-hints',
    why: 'Agents failed silently on bare 401s and on tokens sent as x-api-key (diagnosis 2026-11-15); every agent-facing 401 says how to authenticate. A misplaced key once 401ed the owner and public links (adversarial review 2026-11-26): it may only change the hint on a request that is refused anyway.',
    run() {
      const errs = [];
      const raw = exists('api/_lib/raw.js') ? read('api/_lib/raw.js') : '';
      if (!/export function authHint\([^)]*\) \{\n\s*res\.setHeader\('WWW-Authenticate', `Bearer/.test(raw)) errs.push("api/_lib/raw.js: authHint() must start by setting WWW-Authenticate: Bearer.");
      for (const f of ['api/doc.js', 'api/_lib/raw.js', 'api/share.js']) {
        lines(f).forEach((l, i) => {
          if (!isCommentLine(l) && /status\(401\)/.test(l) && !/Unauthorized/.test(l)) errs.push(`${f}:${i + 1}: send agent-facing 401s through authHint() (WWW-Authenticate + hint + guide): "${l.trim()}"`);
        });
      }
      // apiKeyMisuse() is read only by refusalHint(), and refusalHint() only after the request was refused.
      const helper = (/export function refusalHint\(req, fallback\) \{\n([\s\S]*?)\n\}/.exec(raw) || [])[1];
      if (!helper || !/apiKeyMisuse\(req\) \? HINTS\.misplaced : fallback/.test(helper)) errs.push('api/_lib/raw.js: keep `export function refusalHint(req, fallback) { return apiKeyMisuse(req) ? HINTS.misplaced : fallback; }`.');
      for (const f of apiFiles()) {
        lines(f).forEach((l, i) => {
          if (isCommentLine(l) || /export function apiKeyMisuse\(/.test(l) || (f === 'api/_lib/raw.js' && /apiKeyMisuse\(req\) \? HINTS\.misplaced : fallback/.test(l))) return;
          if (/apiKeyMisuse\(/.test(l)) errs.push(`${f}:${i + 1}: don't decide anything on apiKeyMisuse(); on a refusal path use refusalHint(req, <hint>) so the owner, a valid Bearer and public documents are never refused for a stray ?token= ("${l.trim()}").`);
        });
      }
      const wants = (/export function wantsMarkdown\([\s\S]*?\n\}/.exec(raw) || [''])[0];
      if (/refusalHint\(|HINTS\.misplaced/.test(wants)) errs.push('api/_lib/raw.js: wantsMarkdown() must not look at misplaced keys; a stray ?token= must keep the HTML page.');
      const after = (file, src, gate, label) => {
        const g = src.search(gate);
        const uses = [...src.matchAll(/refusalHint\(/g)].map((m) => m.index);
        if (g < 0) errs.push(`${file}: expected ${label}.`);
        else if (uses.some((u) => u < g)) errs.push(`${file}: call refusalHint() only after ${label}, on the refusal path.`);
      };
      const send = (/export async function sendRawMarkdown\([\s\S]*?\n\}/.exec(raw) || [''])[0];
      if (/HINTS\.misplaced/.test(send)) errs.push('api/_lib/raw.js: sendRawMarkdown() gives the misplaced-key hint only through refusalHint().');
      after('api/_lib/raw.js sendRawMarkdown()', send, /if \(!row \|\| !isVisible\(row, req, res, \{ agentOwns \}\)\) \{/, 'the isVisible() check');
      const doc = read('api/doc.js');
      const handler = (/async function handler\([\s\S]*?\n\}/.exec(doc) || [''])[0];
      if (/HINTS\.misplaced/.test(doc)) errs.push('api/doc.js: give the misplaced-key hint only through refusalHint().');
      after('api/doc.js handler()', handler, /if \(!allowed\(auth, req, res, agentAuth\)\) \{/, 'the allowed() check');
      if (!/hint: refusalHint\(req, HINTS\.missing\)/.test(handler)) errs.push('api/doc.js: the refused-request authHint() uses hint: refusalHint(req, HINTS.missing).');
      after('api/render.js', read('api/render.js'), /if \(!isVisible\(row, req, res\)\) \{/, 'the isVisible() check');
      return errs;
    },
  },
  {
    id: 'doc-reads-rate-limited',
    why: 'Reads cost real queries and documents:read/activity:read tokens go to third-party agents: search had no backstop (ADV-A, 2026-11-26), then action=collection had none either (ADV-B). Every GET action in api/doc.js declares its own rate limiter, and handler() checks it after the auth check and before run().',
    run() {
      if (!exists('api/doc.js')) return [];
      const doc = read('api/doc.js');
      const errs = [];
      if (!/export const READ_RATE_LIMIT = \d+;/.test(doc)) errs.push('api/doc.js: keep `export const READ_RATE_LIMIT = <calls a minute>;`.');
      if (!/const readLimiter = \(what\) => \(\{ what, \.\.\.rateLimiter\(\{ limit: READ_RATE_LIMIT, windowMs: 60 \* 1000 \}\) \}\);/.test(doc)) errs.push('api/doc.js: keep `const readLimiter = (what) => ({ what, ...rateLimiter({ limit: READ_RATE_LIMIT, windowMs: 60 * 1000 }) });` (api/_lib/rate-limit.js).');
      // Each GET action carries its own limiter (a shared one would let page views eat search).
      const table = (/const ACTIONS = \{\n([\s\S]*?)\n\};/.exec(doc) || [])[1] || '';
      const entries = table.split(/\n(?= {2}[a-z]+: \{)/);
      const seen = new Set();
      for (const e of entries) {
        const name = (/^\s*([a-z]+): \{/.exec(e) || [])[1];
        if (!name) continue;
        const method = (/\bhttpMethod:\s*('[^']*'|\[[^\]]*\])/.exec(e) || [])[1] || '';
        if (!/'GET'/.test(method)) continue;
        const rate = /\brate: readLimiter\('([^']+)'\)/.exec(e);
        if (!rate) errs.push(`api/doc.js: GET action "${name}" has no limiter. Add rate: readLimiter('<what, plural>') next to its auth.`);
        else if (seen.has(rate[1])) errs.push(`api/doc.js: GET action "${name}" reuses the limiter label '${rate[1]}'; give each action its own readLimiter().`);
        else seen.add(rate[1]);
      }
      if (/searchRate|rateLimiter\(\{/.test(table)) errs.push('api/doc.js: actions use rate: readLimiter(...), checked once in handler(); no limiter calls inside run().');
      const fn = (/async function handler\(req, res\) \{\n([\s\S]*?)\n\}/.exec(doc) || [])[1] || '';
      const refused = fn.indexOf('if (!allowed(auth, req, res, agentAuth)) {');
      const guard = fn.indexOf("  if (req.method === 'GET') {\n    const rate = action.rate.check(agentAuth.valid ? `token:${agentAuth.id}` : `owner:${clientIp(req)}`);\n    if (!rate.allowed) {");
      const runAt = fn.indexOf('await action.run(');
      if (guard < 0) errs.push("api/doc.js handler(): every GET counts with `if (req.method === 'GET') { const rate = action.rate.check(agentAuth.valid ? `token:${agentAuth.id}` : `owner:${clientIp(req)}`); if (!rate.allowed) {` (token id, or owner IP).");
      else {
        if (refused < 0 || refused > guard) errs.push('api/doc.js handler(): check the rate limit after the auth check, so refused requests use up no one\'s allowance.');
        if (runAt < 0 || runAt < guard) errs.push('api/doc.js handler(): answer 429 before action.run(), so a limited caller costs no query.');
        const block = fn.slice(guard, runAt);
        if (!/res\.setHeader\('Retry-After', String\(rate\.retryAfter\)\);\n\s*return res\.status\(429\)/.test(block)) errs.push('api/doc.js handler(): a limited read answers 429 with Retry-After.');
      }
      return errs;
    },
  },
  {
    id: 'guide-link-origin',
    why: 'The guide link in agent hints echoed the request Host header (adversarial review 2026-11-26); hint links use the canonical origin (api/_lib/content.js guideUrl/siteOrigin).',
    run() {
      const errs = [];
      const content = read('api/_lib/content.js');
      const origin = (/export function siteOrigin\(req\) \{\n([\s\S]*?)\n\}/.exec(content) || [])[1];
      if (!origin || !/LOOPBACK_HOST\.test\(host\) \? `http:\/\/\$\{host\}` : SITE_ORIGIN/.test(origin)) errs.push('api/_lib/content.js: siteOrigin() returns SITE_ORIGIN unless the Host is a loopback dev server (LOOPBACK_HOST.test(host)).');
      if (!/export const guideUrl = \(req\) => `\$\{siteOrigin\(req\)\}\$\{FORMAT_GUIDE_PATH\}`;/.test(content)) errs.push('api/_lib/content.js: guideUrl(req) must be `${siteOrigin(req)}${FORMAT_GUIDE_PATH}`.');
      lines('api/_lib/raw.js').forEach((l, i) => {
        if (!isCommentLine(l) && /baseUrl\(|headers\.host|headers\[['"]host/.test(l)) errs.push(`api/_lib/raw.js:${i + 1}: hint bodies link with guideUrl(req), never baseUrl()/the Host header ("${l.trim()}").`);
      });
      for (const f of apiFiles()) {
        lines(f).forEach((l, i) => {
          if (!isCommentLine(l) && /\bguide: /.test(l) && /baseUrl\(|headers\.host|headers\[['"]host|\$\{base\}/.test(l)) errs.push(`${f}:${i + 1}: build the guide link with guideUrl(req) (canonical origin), not the request Host ("${l.trim()}").`);
        });
      }
      return errs;
    },
  },
  {
    id: 'translation-gated',
    why: 'A translation link puts a 中文/English switch on every page of a group. The owner links any pair; a token only a pair it created, target and group (ADV-B, 2026-11-26: documents:read let a token plant a switch on the owner\'s private document); never because it is public; a document never joins its own family or translation; a reader sees the switch only when the translation is public (2026-11-26).',
    run() {
      const errs = [];
      const act = exists('api/_lib/activity.js') ? read('api/_lib/activity.js') : '';
      const gateFn = (/export async function canLinkTranslation\(targetId, req, res, agentAuth\) \{\n([\s\S]*?)\n\}/.exec(act) || [])[1];
      if (gateFn === undefined) errs.push('api/_lib/activity.js: keep `export async function canLinkTranslation(targetId, req, res, agentAuth)`, the one gate for translation links.');
      else {
        const body = gateFn.split('\n').filter((l) => !isCommentLine(l)).join('\n');
        if (/is_public|hasScope|documents:read/.test(body)) errs.push('api/_lib/activity.js: canLinkTranslation() must not grant a link because the target is public or the token has a scope; a token links only documents it created.');
        if (!/const mine = \(r\) => !!\(r && agentAuth && agentAuth\.valid && r\.created_by_token && r\.created_by_token === agentAuth\.id\);/.test(body)) errs.push('api/_lib/activity.js: canLinkTranslation() defines `const mine = (r) => !!(r && agentAuth && agentAuth.valid && r.created_by_token && r.created_by_token === agentAuth.id);`.');
        // Multi-user (2026-11-27): the target is read from the requester's own rows, then the
        // signed-in user may link any of theirs.
        const scopedRead = body.indexOf("const { row, dbError } = await readOwned('mdshare_pastes', me, targetId, ");
        if (scopedRead < 0) errs.push("api/_lib/activity.js: canLinkTranslation() reads the target with readOwned('mdshare_pastes', me, targetId, ...) so another user's document is never linkable.");
        const owner = body.indexOf("if (me.via === 'cookie') return { ok: true, row };");
        const target = body.indexOf('if (!mine(row)) return { ok: false };');
        const group = body.indexOf('const group = translationRoot(row);');
        const groupOk = body.indexOf('return mine(g.row) ? { ok: true, row } : { ok: false };');
        if (owner < 0 || target < 0 || owner > target) errs.push("api/_lib/activity.js: canLinkTranslation(): the signed-in user first (`if (me.via === 'cookie') return { ok: true, row };`), then `if (!mine(row)) return { ok: false };` for a token.");
        if (group < 0 || groupOk < 0 || group < target) errs.push('api/_lib/activity.js: canLinkTranslation() also requires the token to have created the group it joins (`const group = translationRoot(row);` ... `return mine(g.row) ? { ok: true, row } : { ok: false };`), since that is what gets stored.');
        const lookup = body.indexOf("if (group === row.id) return { ok: true, row };\n  const g = await readOwned('mdshare_pastes', me, group, ");
        if (lookup < 0 || lookup < group || lookup > groupOk) errs.push("api/_lib/activity.js: canLinkTranslation() skips the group lookup only when the target is its own group root: `if (group === row.id) return { ok: true, row };` then `const g = await readOwned('mdshare_pastes', me, group, ...)`.");
        if ((body.match(/return \{ ok: true, row \};/g) || []).length !== 2) errs.push('api/_lib/activity.js: canLinkTranslation() grants only for the owner and for a target that is its own group root.');
      }
      const share = read('api/share.js');
      if (/translation_of:/.test(share)) {
        const gate = share.search(/const t = await canLinkTranslation\(body\.translation_of, req, res, agentAuth\);/);
        const store = share.search(/translationOf = translationFields\(t\.row\)\.translation_of;/);
        const self = share.search(/if \(version\.root_id && \(t\.row\.root_id \|\| t\.row\.id\) === version\.root_id\) return res\.status\(400\)/);
        if (gate < 0) errs.push('api/share.js: check `const t = await canLinkTranslation(body.translation_of, req, res, agentAuth);` before linking a translation.');
        if (store < 0 || store < gate) errs.push('api/share.js: store the link as `translationOf = translationFields(t.row).translation_of;` after the canLinkTranslation() check, never from the request body.');
        if (self < 0 || self < gate || self > store) errs.push('api/share.js: between the gate and the store, refuse a translation of the own version family: `if (version.root_id && (t.row.root_id || t.row.id) === version.root_id) return res.status(400)...`.');
        if (!/translation_of: links\.translationOf \|\| null/.test(share)) errs.push('api/share.js: the insert stores `translation_of: links.translationOf || null` (set only from the gated row or the gated parent).');
        lines('api/share.js').forEach((l, i) => {
          if (!isCommentLine(l) && /body\??\.translation_of/.test(l) && !/canLinkTranslation\(body\.translation_of|body\?\.translation_of != null/.test(l)) errs.push(`api/share.js:${i + 1}: body.translation_of may only be passed to canLinkTranslation() ("${l.trim()}").`);
        });
      }
      const doc = read('api/doc.js');
      const action = (/\n {2}translation: \{([\s\S]*?)\n {2}\},/.exec(doc) || [])[1];
      if (action !== undefined) {
        const gate = action.indexOf('await canLinkTranslation(body.translation_of, req, res, agentAuth)');
        const write = action.indexOf('patchMeta(');
        if (gate < 0 || write < 0 || gate > write) errs.push('api/doc.js: the translation action checks canLinkTranslation(body.translation_of, ...) before patchMeta().');
        if (/canUseParent\(/.test(action)) errs.push('api/doc.js: the translation action gates with canLinkTranslation(), not canUseParent() (documents:read must not be enough).');
        if (!/patch\.translation_of = link;/.test(action) || !/const link = translationFields\(t\.row\)\.translation_of;/.test(action)) errs.push('api/doc.js: the translation action stores translationFields(t.row).translation_of, never the request body.');
        // Anti-cycle / self-link (ADV-B finding 3): a document never joins its own version family
        // or the group it already names, between the gate and the write.
        const own = action.indexOf('const own = e.row.root_id || e.row.id;');
        const cycle = action.indexOf("if ((t.row.root_id || t.row.id) === own || link === own) return [400,");
        if (own < 0 || cycle < 0 || cycle < gate || cycle > write || cycle < action.indexOf('const link = translationFields(t.row).translation_of;')) errs.push("api/doc.js: the translation action refuses a self/circular link between canLinkTranslation() and patchMeta(): `const own = e.row.root_id || e.row.id;` ... `if ((t.row.root_id || t.row.id) === own || link === own) return [400, ...]`.");
        if (!/auth: 'owner\|documents:write,documents:publish'/.test(action)) errs.push("api/doc.js: translation must be auth: 'owner|documents:write,documents:publish'.");
      }
      const info = (/export async function versionInfo\([\s\S]*?\n\}/.exec(act) || [''])[0];
      if (!/\.filter\(\(r\) => r\.id !== root && r\.root_id !== root && \(owner \|\| r\.is_public === true\)\)/.test(info)) errs.push('api/_lib/activity.js: versionInfo() picks the translation only from `(owner || r.is_public === true)` rows outside the own version family.');
      return errs;
    },
  },
  {
    id: 'collection-owner-only',
    why: 'Collection pages list private titles; /c and /c/:slug are owner-only and answer everyone else with the same gate before any query, so they never reveal whether a collection exists. Metadata writes can only touch lang/translation_of/collection, and a page costs a fixed number of queries (2026-11-26).',
    run() {
      const errs = [];
      if (!exists('api/_lib/collection-page.js')) return ['api/_lib/collection-page.js is missing: /c and /c/:slug render there (render.js kind=collection).'];
      const page = read('api/_lib/collection-page.js');
      const fn = (/export async function renderCollection\(req, res\) \{\n([\s\S]*?)\n\}/.exec(page) || [])[1] || '';
      const gate = fn.indexOf('if (!checkAuthAndRefresh(req, res)) {');
      const gated = fn.indexOf('return res.status(401).send(privateGateHtml(');
      const firstQuery = Math.min(...['listCollections(', 'collectionToc(', 'sbSelect(', 'selectOwned(', 'readOwned(', 'fetch('].map((k) => { const i = fn.indexOf(k); return i < 0 ? Infinity : i; }));
      if (!/setPrivacyHeaders\(res\);/.test(fn) || fn.indexOf('setPrivacyHeaders(res);') > gate) errs.push('api/_lib/collection-page.js: renderCollection() starts with setPrivacyHeaders(res).');
      if (gate < 0 || gated < 0 || gated < gate || firstQuery < gated) errs.push('api/_lib/collection-page.js: renderCollection() answers `if (!checkAuthAndRefresh(req, res)) { ... return res.status(401).send(privateGateHtml(...)); }` before any query or slug check.');
      if (fn.indexOf('parseCollection(') > -1 && fn.indexOf('parseCollection(') < gated) errs.push('api/_lib/collection-page.js: validate the slug only after the owner gate, so a bad slug looks like any other.');
      lines('api/_lib/collection-page.js').forEach((l, i) => {
        if (!isCommentLine(l) && /resolveAgentToken|parseBearer|isVisible\(|agentAuth|hasScope\(/.test(l)) errs.push(`api/_lib/collection-page.js:${i + 1}: collection pages are owner-only; no token or public-document access ("${l.trim()}").`);
      });
      if (!/if \(req\.query\.kind === 'collection'\) return renderCollection\(req, res\);/.test(read('api/render.js'))) errs.push("api/render.js: dispatch `if (req.query.kind === 'collection') return renderCollection(req, res);`.");
      const v = JSON.parse(read('vercel.json'));
      for (const [src, dest] of [['/c', '/api/render?kind=collection'], ['/c/:slug', '/api/render?kind=collection&slug=:slug']]) {
        if (!(v.rewrites || []).some((r) => r.source === src && r.destination === dest)) errs.push(`vercel.json: rewrite ${src} -> ${dest}.`);
      }
      const doc = read('api/doc.js');
      const action = (/\n {2}collection: \{([\s\S]*?)\n {2}\},/.exec(doc) || [])[1];
      if (!action) errs.push('api/doc.js: the collection action must be a plain `collection: { ... }` ACTIONS entry.');
      else {
        if (!/auth: \{ GET: 'owner\|documents:read', POST: 'owner\|documents:write,documents:publish' \}/.test(action)) errs.push("api/doc.js: collection must be auth: { GET: 'owner|documents:read', POST: 'owner|documents:write,documents:publish' }.");
        const check = action.indexOf('await canEditMeta(body.id, req, res, agentAuth)');
        const write = action.indexOf('patchMeta(');
        if (check < 0 || write < check) errs.push('api/doc.js: the collection action checks canEditMeta(body.id, ...) before patchMeta().');
        if (!/familyFilter\(e\.row, e\.owner \? null : agentAuth\.id\)/.test(action)) errs.push('api/doc.js: a token may change only rows it created: familyFilter(e.row, e.owner ? null : agentAuth.id).');
      }
      const lib = exists('api/_lib/collections.js') ? read('api/_lib/collections.js') : '';
      if (!/export const META_FIELDS = \['lang', 'translation_of', 'collection'\];/.test(lib)) errs.push("api/_lib/collections.js: META_FIELDS must be exactly ['lang', 'translation_of', 'collection'].");
      if (!/export async function patchMeta\(me, filter, patch\) \{\n\s*const keys = Object\.keys\(patch \|\| \{\}\);\n\s*if \(!keys\.length \|\| keys\.some\(\(k\) => !META_FIELDS\.includes\(k\)\)\) throw/.test(lib)) errs.push('api/_lib/collections.js: patchMeta(me, filter, patch) must start by throwing for any field outside META_FIELDS.');
      // Writes go through tenant.js (2026-11-27): one patchOwned() call, inside patchMeta().
      const patchMetaFn = (/export async function patchMeta\([\s\S]*?\n\}/.exec(lib) || [''])[0];
      if ((lib.match(/\b(patchOwned|insertOwned|deleteOwned)\(/g) || []).length !== 1 || !/\bpatchOwned\('mdshare_pastes', me, /.test(patchMetaFn) || /\bfetch\(|method: '(PATCH|POST|DELETE|PUT)'/.test(lib)) errs.push("api/_lib/collections.js: patchMeta() is the only write in this file: one patchOwned('mdshare_pastes', me, ...) call.");
      const can = (/export async function canEditMeta\([\s\S]*?\n\}/.exec(lib) || [''])[0];
      if (/is_public|hasScope/.test(can) || !/row\.created_by_token === agentAuth\.id/.test(can)) errs.push('api/_lib/collections.js: canEditMeta() allows the owner or the token that created the row, nothing else.');
      const toc = (/export async function collectionToc\([\s\S]*?\n\}/.exec(lib) || [''])[0];
      const queries = (toc.match(/\bawait (sbSelect|selectOwned|readsFor)\(/g) || []).length;
      if (!toc || queries > 3) errs.push(`api/_lib/collections.js: collectionToc() makes ${queries} queries (max 3: rows, families, reads).`);
      lib.split('\n').forEach((l, i) => {
        if (!isCommentLine(l) && /\b(for|while)\s*\(.*\bawait\b|\.(forEach|map|reduce|flatMap)\([^)]*\basync\b/.test(l)) errs.push(`api/_lib/collections.js:${i + 1}: no queries in loops ("${l.trim()}").`);
      });
      let depth = 0;
      lib.split('\n').forEach((l, i) => {
        if (isCommentLine(l)) return;
        if (depth > 0 && /\bawait\b/.test(l)) errs.push(`api/_lib/collections.js:${i + 1}: no await inside a loop body ("${l.trim()}").`);
        if (/^\s*for \(.*\{\s*$/.test(l)) depth++;
        else if (depth > 0) depth += (l.match(/\{/g) || []).length - (l.match(/\}/g) || []).length;
        if (depth < 0) depth = 0;
      });
      return errs;
    },
  },
  {
    id: 'tenant-scoped',
    why: 'Multi-user beta (2026-11-27): the server uses the Supabase service key, so one unscoped query leaks another user\'s documents. Every read and write of a user table goes through api/_lib/tenant.js, which puts owner_id first in every query; "signed in" never means "may see every row".',
    run() {
      const errs = [];
      const T = 'api/_lib/tenant.js';
      if (!exists(T)) return [`${T} is missing: it is the only file that talks to PostgREST tables.`];
      // 1. Nobody else builds a table URL, holds the service key, or keeps the old unscoped helpers.
      // api/_lib/storage.js (2026-12-09): the only module that talks to Supabase STORAGE's REST
      // API (a disjoint `/storage/v1/` surface from PostgREST's `/rest/v1/` the no-PostgREST-URL
      // check below still enforces for everyone else) — same service-key trust boundary as T.
      const KEY_FILES = [T, 'api/_lib/search.js', 'api/_lib/session.js', 'api/_lib/embeddings.js', 'api/_lib/storage.js'];
      for (const f of apiFiles()) {
        if (f === T) continue;
        lines(f).forEach((l, i) => {
          if (isCommentLine(l)) return;
          if (/rest\/v1\//.test(l) && !(f === 'api/_lib/search.js' && /rest\/v1\/rpc\/mdshare_search_owned`/.test(l)) && !(f === 'api/_lib/embeddings.js' && /rest\/v1\/rpc\/mdshare_semantic_search_owned`/.test(l))) errs.push(`${f}:${i + 1}: no PostgREST URL outside ${T}; use readOwned/selectOwned/patchOwned/deleteOwned/insertOwned with the request's principal ("${l.trim()}").`);
          if (/SUPABASE_SERVICE_KEY|SUPABASE_KEY\b/.test(l) && !KEY_FILES.includes(f)) errs.push(`${f}:${i + 1}: only ${T} (and the search rpc / session HMAC fallback) read the service key ("${l.trim()}").`);
          if (/\b(getRow|sbSelect|patchRow|deleteRow)\s*\(/.test(l)) errs.push(`${f}:${i + 1}: the unscoped helpers getRow/sbSelect/patchRow/deleteRow are gone; use ${T} (readForView only for a document's own page, then isVisible) ("${l.trim()}").`);
        });
      }
      // 2. Inside tenant.js: every exported function that queries is owner-scoped, an insert, or on the fixed UNSCOPED list.
      const src = read(T);
      const UNSCOPED = ['readForView', 'findTokenByHash', 'touchToken', 'pingDb', 'recentEventsAllUsers', 'ownerlessTables', 'findGrantByRefresh', 'findOAuthCode', 'imageSpendSince'];
      const listed = ((/export const UNSCOPED = \[([^\]]*)\];/.exec(src) || [])[1] || '').match(/'[^']+'/g)?.map((x) => x.slice(1, -1)) || [];
      if (listed.join() !== UNSCOPED.join()) errs.push(`${T}: UNSCOPED must be exactly [${UNSCOPED.join(', ')}] (got [${listed.join(', ')}]). A new unscoped read is a cross-user leak until proven otherwise: scope it with ownerFilter(me) instead.`);
      if ((src.match(/\bfetch\(/g) || []).length !== 1 || !/function request\(table, query, init = \{\}\) \{\n\s*if \(!USER_TABLES\.includes\(table\) && !ACCOUNT_PATHS\.includes\(table\)\) throw/.test(src)) errs.push(`${T}: exactly one fetch(), inside request(table, query, init), which throws for a table outside USER_TABLES and ACCOUNT_PATHS.`);
      // Accounts (P3): the users table and the stats rpc, only in the Accounts section, which touches nothing else.
      if (!/const USERS = 'mdshare_users';\nconst STATS_RPC = 'rpc\/mdshare_user_stats';\nconst SIGNUP_RPC = 'rpc\/mdshare_signup_user';\nconst QUOTA_RPC = 'rpc\/mdshare_reserve_doc';\nconst SKIN_QUOTA_RPC = 'rpc\/mdshare_reserve_skin_generate';\nconst STRUCTURE_QUOTA_RPC = 'rpc\/mdshare_reserve_structure_generate';\n(?:[^\n]*\n){7}const STYLE_PATCH_RPC = 'rpc\/mdshare_patch_style_meta';\nconst SKIN_SAVE_RPC = 'rpc\/mdshare_reserve_skin_save';\n(?:[^\n]*\n){3}const INLINE_CARD_QUOTA_RPC = 'rpc\/mdshare_reserve_inline_card_generate';\n(?:[^\n]*\n){0,10}const MEDIA_FINALIZE_RPC = 'rpc\/mdshare_finalize_media';\n(?:[^\n]*\n){0,6}const OAUTH_CLIENTS = 'mdshare_oauth_clients';\n(?:[^\n]*\n){0,6}const SPEND_RESERVE_RPC = 'rpc\/mdshare_reserve_spend';\nconst SPEND_REPORT_RPC = 'rpc\/mdshare_spend_report';\n(?:[^\n]*\n){0,6}const IMAGE_START_RPC = 'rpc\/mdshare_start_image_job';\nconst ACCOUNT_PATHS = \[USERS, STATS_RPC, SIGNUP_RPC, QUOTA_RPC, SKIN_QUOTA_RPC, STRUCTURE_QUOTA_RPC, STYLE_PATCH_RPC, SKIN_SAVE_RPC, INLINE_CARD_QUOTA_RPC, MEDIA_FINALIZE_RPC, OAUTH_CLIENTS, IMAGE_START_RPC, SPEND_RESERVE_RPC, SPEND_REPORT_RPC\];/.test(src)) errs.push(`${T}: keep the USERS/STATS_RPC/SIGNUP_RPC/QUOTA_RPC/SKIN_QUOTA_RPC/STRUCTURE_QUOTA_RPC/STYLE_PATCH_RPC/SKIN_SAVE_RPC/INLINE_CARD_QUOTA_RPC/MEDIA_FINALIZE_RPC consts and an ACCOUNT_PATHS listing all fifteen (OAUTH_CLIENTS is the remote-MCP client registry; IMAGE_START_RPC the image-job reservation; SPEND_RESERVE_RPC/SPEND_REPORT_RPC the spend ledger).`);
      const ACCOUNTS = ['userActive', 'gateSession', 'createUser', 'reserveDoc', 'reserveSkinGenerate', 'reserveStructureGenerate', 'patchStyleMetaAtomic', 'reserveSkinSave', 'reserveInlineCardGenerate', 'finalizeMedia', 'startImageJob', 'reserveSpend', 'spendReport', 'writeOwnerAlertDoc', 'findUserByEntry', 'rotateEntry', 'setUserDisabled', 'userStats', 'userProfile', 'registerOAuthClient', 'findOAuthClient', 'approveOAuthClient', 'purgeStaleOAuthClients', 'listOAuthClientIds'];
      const accList = ((/export const ACCOUNTS = \[([^\]]*)\];/.exec(src) || [])[1] || '').match(/'[^']+'/g)?.map((x) => x.slice(1, -1)) || [];
      if (accList.join() !== ACCOUNTS.join()) errs.push(`${T}: ACCOUNTS must be exactly [${ACCOUNTS.join(', ')}] (got [${accList.join(', ')}]).`);
      const accAt = src.indexOf('\n// ---------- Accounts (');
      const accounts = accAt < 0 ? '' : src.slice(accAt);
      if (accAt < 0) errs.push(`${T}: keep the users-table code in a final "// ---------- Accounts (...) ----------" section.`);
      for (const m of accounts.matchAll(/\brequest\((\w+)/g)) if (!['USERS', 'STATS_RPC', 'SIGNUP_RPC', 'QUOTA_RPC', 'SKIN_QUOTA_RPC', 'STRUCTURE_QUOTA_RPC', 'STYLE_PATCH_RPC', 'SKIN_SAVE_RPC', 'INLINE_CARD_QUOTA_RPC', 'MEDIA_FINALIZE_RPC', 'OAUTH_CLIENTS', 'IMAGE_START_RPC', 'SPEND_RESERVE_RPC', 'SPEND_REPORT_RPC'].includes(m[1])) errs.push(`${T}: the Accounts section queries only USERS / STATS_RPC / SIGNUP_RPC / QUOTA_RPC / SKIN_QUOTA_RPC / STRUCTURE_QUOTA_RPC / STYLE_PATCH_RPC / SKIN_SAVE_RPC / INLINE_CARD_QUOTA_RPC / MEDIA_FINALIZE_RPC (found request(${m[1]}, ...)); user tables go through the scoped helpers above.`);
      for (const m of src.slice(0, accAt < 0 ? src.length : accAt).matchAll(/\brequest\((USERS|STATS_RPC|SIGNUP_RPC|QUOTA_RPC|SKIN_QUOTA_RPC|STRUCTURE_QUOTA_RPC|STYLE_PATCH_RPC|SKIN_SAVE_RPC|INLINE_CARD_QUOTA_RPC|MEDIA_FINALIZE_RPC|OAUTH_CLIENTS|IMAGE_START_RPC|SPEND_RESERVE_RPC|SPEND_REPORT_RPC)\b/g)) errs.push(`${T}: request(${m[1]}, ...) outside the Accounts section; add an ACCOUNTS function instead.`);
      for (const m of accounts.matchAll(/\nexport (?:async )?function (\w+)\(/g)) if (!ACCOUNTS.includes(m[1]) && m[1] !== 'isAdmin' && m[1] !== 'maxUsers') errs.push(`${T}: ${m[1]}() is exported from the Accounts section but not listed in ACCOUNTS.`);
      if (/export (async )?function request\b/.test(src)) errs.push(`${T}: request() stays private; export scoped helpers instead.`);
      if (!/function ownerFilter\(me\) \{\n\s*return `owner_id=eq\.\$\{encodeURIComponent\(uidOf\(me\)\)\}`;\n\}/.test(src)) errs.push(`${T}: ownerFilter(me) returns \`owner_id=eq.\${encodeURIComponent(uidOf(me))}\`.`);
      if (!/const readable = \(me\) => !!me && PRINCIPALS\.has\(me\) && me\.via !== 'anonymous-create' && isUid\(me\.uid\);/.test(src)) errs.push(`${T}: readable(me) accepts only principals minted here, never the anonymous-create principal.`);
      if (!/export function uidOf\(me\) \{\n\s*if \(!readable\(me\)\) throw/.test(src)) errs.push(`${T}: uidOf(me) throws for anything but a readable principal.`);
      const fns = [...src.matchAll(/\nexport (?:async )?function (\w+)\([^)]*\) \{\n([\s\S]*?)\n\}/g)];
      for (const [, name, body] of fns) {
        const queries = /\b(request|byId)\(/.test(body);
        if (!queries || name === 'insertOwned' || name === 'insertManyOwned' || UNSCOPED.includes(name) || ACCOUNTS.includes(name)) continue;
        if (!/\$\{ownerFilter\(me\)\}/.test(body)) errs.push(`${T}: ${name}() queries without \${ownerFilter(me)}; every per-user query starts with the owner filter.`);
      }
      // 3. readForView (unscoped by id) is only for routes that then call isVisible().
      for (const f of apiFiles()) {
        if (f === T) continue;
        const code = read(f).split('\n').filter((l) => !isCommentLine(l)).join('\n');
        if (/\breadForView\(/.test(code) && !/\bisVisible\(row, req, res/.test(code)) errs.push(`${f}: readForView() is the unscoped read for a document's own page; pass the row through isVisible(row, req, res, ...) or use readOwned(table, me, id, ...).`);
      }
      // 4. "Signed in" is not "owns this": the any-session booleans only where any user is meant.
      const ANY_SESSION_OK = ['api/auth.js', 'api/dashboard.js', 'api/_lib/session.js', 'api/_lib/content.js', 'api/_lib/raw.js', 'api/_lib/collection-page.js'];
      for (const f of apiFiles()) {
        if (ANY_SESSION_OK.includes(f)) continue;
        lines(f).forEach((l, i) => {
          if (!isCommentLine(l) && /\b(checkAuthAndRefresh|isAuthenticated)\(/.test(l)) errs.push(`${f}:${i + 1}: a session alone doesn't say whose rows these are. Use sessionOwner()/ownerOf() with tenant.js, viewerOwns(row, req, res) or isVisible() ("${l.trim()}").`);
        });
      }
      const access = read('api/_lib/access.js');
      const vis = (/export function isVisible\(row, req, res, opts\) \{\n([\s\S]*?)\n\}/.exec(access) || [])[1] || '';
      if (!/if \(owns\(sessionOwner\(req, res\), row\)\) return true;/.test(vis)) errs.push('api/_lib/access.js: isVisible() grants a private row only to its owner: `if (owns(sessionOwner(req, res), row)) return true;`.');
      const tcr = (/export function tokenCanRead\(agentAuth, row\) \{\n([\s\S]*?)\n\}/.exec(access) || [])[1] || '';
      if (!/if \(!owns\(tokenOwner\(agentAuth\), row\)\) return false;/.test(tcr)) errs.push("api/_lib/access.js: tokenCanRead() first requires the token's own user to own the row: `if (!owns(tokenOwner(agentAuth), row)) return false;`.");
      for (const f of ['api/_lib/raw.js', 'api/diagram.js', 'api/archify.js']) {
        if (!/const agentOwns = tokenCanRead\(agentAuth, row\);/.test(read(f))) errs.push(`${f}: compute the token branch with \`const agentOwns = tokenCanRead(agentAuth, row);\` (api/_lib/access.js).`);
      }
      return errs;
    },
  },
  {
    id: 'owner-on-insert',
    why: 'Multi-user beta (2026-11-27): a row\'s owner decides who can see it, so owner_id is set only from the request\'s principal (ownerOf/creatorOf), never from the request body or any other code. Batch clean (2026-12-01) added the one other sanctioned insert, insertManyOwned, for small activity-table batches only -- it refuses CONTENT_TABLES outright so a bulk path can never skip insertOwned\'s per-document quota check.',
    run() {
      const errs = [];
      const T = 'api/_lib/tenant.js';
      if (!exists(T)) return [`${T} is missing.`];
      for (const f of apiFiles()) {
        if (f === T) continue;
        lines(f).forEach((l, i) => {
          if (!isCommentLine(l) && /owner_id/.test(l)) errs.push(`${f}:${i + 1}: owner_id is only written, filtered and compared in ${T} (insertOwned, ownerFilter, owns); pass a principal instead ("${l.trim()}").`);
        });
      }
      const src = read(T);
      const ins = (/export async function insertOwned\(table, owner, row, \{ returning = false \} = \{\}\) \{\n([\s\S]*?)\n\}/.exec(src) || [])[1];
      if (!ins) errs.push(`${T}: keep \`export async function insertOwned(table, owner, row, { returning = false } = {})\`, the one insert.`);
      else {
        if (!/^\s*assertNoOwner\(row, 'insertOwned'\);/.test(ins)) errs.push(`${T}: insertOwned() starts with assertNoOwner(row, 'insertOwned') so a row can't carry its own owner_id.`);
        if (!/if \(!PRINCIPALS\.has\(owner\) \|\| !isUid\(owner\.uid\)\) throw/.test(ins)) errs.push(`${T}: insertOwned() accepts only a principal minted by tenant.js (PRINCIPALS) as the owner.`);
        if (!/body: JSON\.stringify\(\{ \.\.\.row, owner_id: uid \}\)/.test(ins)) errs.push(`${T}: insertOwned() writes \`{ ...row, owner_id: uid }\` (the principal's uid last, so nothing in row overrides it).`);
      }
      const insM = (/export async function insertManyOwned\(table, owner, rows, \{ returning = false \} = \{\}\) \{\n([\s\S]*?)\n\}/.exec(src) || [])[1];
      if (!insM) errs.push(`${T}: keep \`export async function insertManyOwned(table, owner, rows, { returning = false } = {})\`, the only other insert.`);
      else {
        if (!/^\s*if \(CONTENT_TABLES\.includes\(table\)\) throw/.test(insM)) errs.push(`${T}: insertManyOwned() starts by refusing CONTENT_TABLES -- a bulk path must never skip insertOwned's per-document quota.`);
        if (!/rows\.forEach\(\(row\) => assertNoOwner\(row, 'insertManyOwned'\)\);/.test(insM)) errs.push(`${T}: insertManyOwned() runs assertNoOwner on every row so none can carry its own owner_id.`);
        if (!/if \(!PRINCIPALS\.has\(owner\) \|\| !isUid\(owner\.uid\)\) throw/.test(insM)) errs.push(`${T}: insertManyOwned() accepts only a principal minted by tenant.js (PRINCIPALS) as the owner.`);
        if (!/body: JSON\.stringify\(rows\.map\(\(row\) => \(\{ \.\.\.cleanStored\(table, row\), owner_id: uid \}\)\)\)/.test(insM)) errs.push(`${T}: insertManyOwned() writes \`{ ...cleanStored(table, row), owner_id: uid }\` per row (the principal's uid last, so nothing in a row overrides it).`);
      }
      if ((src.match(/method: 'POST'/g) || []).length !== 2) errs.push(`${T}: insertOwned() and insertManyOwned() are the only two POSTs (inserts) in this file; the Accounts section POSTs only with request(USERS|STATS_RPC|SIGNUP_RPC|QUOTA_RPC|SKIN_QUOTA_RPC|STRUCTURE_QUOTA_RPC|STYLE_PATCH_RPC|SKIN_SAVE_RPC|INLINE_CARD_QUOTA_RPC|MEDIA_FINALIZE_RPC|OAUTH_CLIENTS|IMAGE_START_RPC|SPEND_RESERVE_RPC|SPEND_REPORT_RPC, ..., jsonInit('POST', ...)).`);
      src.split('\n').forEach((l, i) => { if (/jsonInit\('POST'/.test(l) && !/request\((USERS|STATS_RPC|SIGNUP_RPC|QUOTA_RPC|SKIN_QUOTA_RPC|STRUCTURE_QUOTA_RPC|STYLE_PATCH_RPC|SKIN_SAVE_RPC|INLINE_CARD_QUOTA_RPC|MEDIA_FINALIZE_RPC|OAUTH_CLIENTS|IMAGE_START_RPC|SPEND_RESERVE_RPC|SPEND_REPORT_RPC), /.test(l)) errs.push(`${T}:${i + 1}: jsonInit('POST', ...) only for request(USERS|STATS_RPC|SIGNUP_RPC|QUOTA_RPC|SKIN_QUOTA_RPC|STRUCTURE_QUOTA_RPC|STYLE_PATCH_RPC|SKIN_SAVE_RPC|INLINE_CARD_QUOTA_RPC|MEDIA_FINALIZE_RPC, ...) ("${l.trim()}").`); });
      if (!/function assertNoOwner|const assertNoOwner = /.test(src) || !/assertNoOwner\(patch, 'patchOwned'\);/.test(src)) errs.push(`${T}: patchOwned() refuses a patch that sets owner_id (assertNoOwner(patch, 'patchOwned')).`);
      // Creates: the owner is creatorOf(req, res, agentAuth) (the token's user, the cookie's, or the site owner for anonymous).
      for (const f of CREATE_ROUTES) {
        const code = read(f);
        if (!/supabaseSet\(creatorOf\(req, res, agentAuth\), /.test(code)) errs.push(`${f}: the create passes creatorOf(req, res, agentAuth) as the owner: supabaseSet(creatorOf(req, res, agentAuth), ...).`);
        if (!/await insertOwned\('mdshare_\w+', me,/.test(code)) errs.push(`${f}: insert through insertOwned('<table>', me, {...}) with that owner.`);
      }
      for (const f of apiFiles()) {
        if (f === T || CREATE_ROUTES.includes(f)) continue;
        lines(f).forEach((l, i) => {
          if (!isCommentLine(l) && /\bcreatorOf\(/.test(l)) errs.push(`${f}:${i + 1}: creatorOf() (which maps anonymous to the site owner) is only for the create routes; reads use ownerOf()/sessionOwner() ("${l.trim()}").`);
        });
      }
      const other = { 'api/_lib/agent-tokens.js': /await insertOwned\(TABLE, me, insertBody, \{ returning: true \}\)/, 'api/_lib/activity.js': /if \(method === 'POST'\) return Array\.isArray\(body\) \? insertManyOwned\(table, me, body, \{ returning: true \}\) : insertOwned\(table, me, body, \{ returning: true \}\);/, 'api/_lib/events.js': /await insertOwned\('mdshare_events', owner, /};
      for (const [f, re] of Object.entries(other)) if (exists(f) && !re.test(read(f))) errs.push(`${f}: insert through insertOwned(<table>, <principal>, ...) (${re.source}).`);
      return errs;
    },
  },
  {
    id: 'search-owner-param',
    why: 'Multi-user beta (2026-11-27): full-text search runs in SQL over every row, so the rpc must always get p_owner (the requester\'s uid). It is a new function name, so a call without p_owner fails instead of reaching the unscoped mdshare_search.',
    run() {
      const errs = [];
      const src = exists('api/_lib/search.js') ? read('api/_lib/search.js') : '';
      const fn = (/export async function searchDocs\(me, \{ q, limit, offset \}\) \{\n([\s\S]*?)\n\}/.exec(src) || [])[1];
      if (!fn) errs.push('api/_lib/search.js: keep `export async function searchDocs(me, { q, limit, offset })`.');
      else {
        if (!/const owner = uidOf\(me\);/.test(fn)) errs.push('api/_lib/search.js: searchDocs() takes the owner from `const owner = uidOf(me);` (tenant.js; throws without a principal).');
        if (!/body: JSON\.stringify\(\{ q, lim: limit, skip: offset, p_owner: owner \}\)/.test(fn)) errs.push('api/_lib/search.js: the rpc body is `JSON.stringify({ q, lim: limit, skip: offset, p_owner: owner })`.');
        if (!/rest\/v1\/rpc\/mdshare_search_owned`/.test(fn)) errs.push('api/_lib/search.js: call rpc/mdshare_search_owned (migration 013), never the unscoped mdshare_search.');
      }
      for (const f of apiFiles()) {
        lines(f).forEach((l, i) => {
          if (!isCommentLine(l) && /rpc\/mdshare_search(?!_owned)\b/.test(l)) errs.push(`${f}:${i + 1}: the unscoped rpc/mdshare_search searches every user; call mdshare_search_owned with p_owner.`);
        });
      }
      const doc = read('api/doc.js');
      const action = (/\n {2}search: \{([\s\S]*?)\n {2}\},/.exec(doc) || [])[1] || '';
      if (!/await searchDocs\(me, v\.value\)/.test(action) || !/async run\(\{ query, me \}\)/.test(action)) errs.push("api/doc.js: the search action runs `searchDocs(me, v.value)` with the handler's `me` (ownerOf).");
      const mig = walk('migrations', (p) => p.endsWith('.sql')).map(read).join('\n');
      if (!/CREATE FUNCTION public\.mdshare_search_owned\(p_owner bigint, /.test(mig) || !/WHERE t\.owner_id = p_owner\b/.test(mig)) errs.push('migrations: mdshare_search_owned(p_owner bigint, ...) must filter `WHERE t.owner_id = p_owner` (013).');
      return errs;
    },
  },
  {
    id: 'signup-rate-limited-and-capped',
    why: 'Multi-user beta P3 (2026-11-27): open sign-up (no invite codes) is guarded only by 5 sign-ups per IP an hour and a seat cap (MDSHARE_MAX_USERS, default 50, user #1 not counted); the sign-up token can publish its own documents, never documents:publish:any.',
    run() {
      const errs = [];
      const src = read('api/auth.js');
      if (!/export const SIGNUP_LIMIT = rateLimiter\(\{ limit: 5, windowMs: 60 \* 60 \* 1000 \}\);/.test(src)) errs.push('api/auth.js: keep `export const SIGNUP_LIMIT = rateLimiter({ limit: 5, windowMs: 60 * 60 * 1000 });` (5 sign-ups per IP an hour).');
      if (!/export const SIGNUP_SCOPES = \['documents:read', 'documents:write', 'documents:publish'\];/.test(src)) errs.push("api/auth.js: SIGNUP_SCOPES is exactly ['documents:read', 'documents:write', 'documents:publish'] (documents:publish covers the skill's --public on its own documents; never documents:publish:any).");
      if (!/function tooMany\(res, rate, what\) \{\n\s*res\.setHeader\('Retry-After', String\(rate\.retryAfter\)\);\n\s*return res\.status\(429\)/.test(src)) errs.push("api/auth.js: tooMany() answers 429 with Retry-After.");
      const fn = (/async function signup\(req, res, body\) \{\n([\s\S]*?)\n\}/.exec(src) || [])[1];
      if (!fn) errs.push('api/auth.js: keep `async function signup(req, res, body)`.');
      else {
        const at = (re) => fn.search(re);
        const rate = at(/const rate = SIGNUP_LIMIT\.check\(clientIp\(req\)\);\n\s*if \(!rate\.allowed\) return tooMany\(res, rate, /);
        const cap = at(/const cap = maxUsers\(\);\n/);
        const create = at(/const me = await createUser\(\{ label, entryHash: entryHash\(secret\), max: cap \}\);\n\s*if \(!me\) return res\.status\(403\)\.json\(\{ error: 'beta full' \}\);/);
        if (rate < 0) errs.push('api/auth.js signup(): start with `const rate = SIGNUP_LIMIT.check(clientIp(req)); if (!rate.allowed) return tooMany(res, rate, ...)`.');
        if (cap < 0) errs.push('api/auth.js signup(): read the seat cap with `const cap = maxUsers();`.');
        if (create < 0) errs.push("api/auth.js signup(): create with `const me = await createUser({ label, entryHash: entryHash(secret), max: cap }); if (!me) return res.status(403).json({ error: 'beta full' });` (the seat check and the insert are one atomic SQL call).");
        if (create < rate || create < cap) errs.push('api/auth.js signup(): createUser() only after the rate limit and maxUsers().');
        if (!/await createToken\(me, \{[^}\n]*scopes: SIGNUP_SCOPES \}\)/.test(fn)) errs.push('api/auth.js signup(): the new token gets scopes: SIGNUP_SCOPES.');
        if (!/res\.status\(201\)\.json\(\{ user_id: me\.uid, token: created\.token, entry_url: entryUrl\(req, secret\), guide: guideUrl\(req\) \}\)/.test(fn)) errs.push('api/auth.js signup(): answer 201 { user_id: me.uid, token: created.token, entry_url: entryUrl(req, secret), guide: guideUrl(req) } (PLAN.md API contract).');
      }
      const t = read('api/_lib/tenant.js');
      if (!/export const DEFAULT_MAX_USERS = 50;/.test(t) || !/export function maxUsers\(\) \{\n\s*const n = Number\.parseInt\(process\.env\.MDSHARE_MAX_USERS \?\? '', 10\);/.test(t)) errs.push('api/_lib/tenant.js: maxUsers() reads MDSHARE_MAX_USERS, default DEFAULT_MAX_USERS = 50.');
      const cu = (/export async function createUser\(\{ label, entryHash, max \}\) \{\n([\s\S]*?)\n\}/.exec(t) || [])[1] || '';
      if (!/request\(SIGNUP_RPC, '', jsonInit\('POST', \{ p_label: [^\n]*p_entry_hash: entryHash, p_max: max \}\)\)/.test(cu) || !/if \(id === null\) return null;/.test(cu)) errs.push('api/_lib/tenant.js: createUser({ label, entryHash, max }) inserts only through rpc/mdshare_signup_user with p_max: max, and answers null (beta full) when it returns null.');
      if (/request\(USERS, [^\n]*jsonInit\('POST'/.test(t)) errs.push('api/_lib/tenant.js: no direct POST to mdshare_users; a check-then-insert can overshoot the seat cap (ADV-MU-B 2). Use rpc/mdshare_signup_user.');
      const mig = walk('migrations', (p) => p.endsWith('.sql')).map(read).join('\n');
      const fnSql = (/CREATE FUNCTION public\.mdshare_signup_user\(p_label text, p_entry_hash text, p_max integer\)([\s\S]*?)\$body\$\n\s*\$fn\$/.exec(mig) || [])[1] || '';
      if (!/PERFORM pg_advisory_xact_lock\(/.test(fnSql) || !/SELECT count\(\*\) INTO taken FROM mdshare_users WHERE id > 1;/.test(fnSql) || !/IF p_max IS NULL OR taken >= p_max THEN\n\s*RETURN NULL;/.test(fnSql) || /SECURITY DEFINER/i.test(fnSql)) errs.push('migrations: mdshare_signup_user (016) takes pg_advisory_xact_lock, counts users with id > 1, returns NULL when taken >= p_max, and is not SECURITY DEFINER.');
      for (const f of apiFiles()) {
        if (f === 'api/auth.js' || f === 'api/_lib/tenant.js') continue;
        lines(f).forEach((l, i) => { if (!isCommentLine(l) && /\bcreateUser\(/.test(l)) errs.push(`${f}:${i + 1}: users are created only by signup() in api/auth.js.`); });
      }
      if ((src.match(/\bcreateUser\(/g) || []).length !== 1) errs.push('api/auth.js: createUser() is called exactly once, in signup().');
      return errs;
    },
  },
  {
    id: 'entry-secret-hashed',
    why: 'Multi-user beta P3: the entry link is a password. Its secret lives only in the URL fragment (never sent to a server, so never in a log) and in the one response that creates it; the database keeps sha256 hex only, compared in constant time; /enter reads nothing but the fragment and removes it.',
    run() {
      const errs = [];
      const src = read('api/auth.js');
      if (!/const newEntrySecret = \(\) => randomBytes\(32\)\.toString\('base64url'\);/.test(src)) errs.push("api/auth.js: the secret is `randomBytes(32).toString('base64url')` (newEntrySecret).");
      if (!/export const entryHash = \(secret\) => sha256Hex\(`mdshare-entry-v1:\$\{secret\}`\);/.test(src)) errs.push('api/auth.js: keep `export const entryHash = (secret) => sha256Hex(`mdshare-entry-v1:${secret}`);`.');
      if (!/const entryUrl = \(req, secret\) => `\$\{siteOrigin\(req\)\}\/enter#\$\{secret\}`;/.test(src)) errs.push('api/auth.js: entryUrl(req, secret) is `${siteOrigin(req)}/enter#${secret}`: canonical origin, secret in the fragment only.');
      const OK_CALL = /createUser\(\{ label, entryHash: entryHash\(secret\), max: cap \}\)|rotateEntry\(me, entryHash\(secret\)\)|findUserByEntry\(entryHash\(secret\)\)/;
      for (const f of apiFiles()) {
        lines(f).forEach((l, i) => {
          if (isCommentLine(l) || /^import /.test(l)) return;
          if (f !== 'api/_lib/tenant.js' && /\b(createUser|rotateEntry|findUserByEntry)\(/.test(l) && !OK_CALL.test(l)) errs.push(`${f}:${i + 1}: pass the secret to the database only as entryHash(secret) ("${l.trim()}").`);
          if (/console\.\w+\(|recordEvent\(/.test(l) && /secret|entry/i.test(l)) errs.push(`${f}:${i + 1}: never log the entry secret or link ("${l.trim()}").`);
          if (/\/enter[?/]/.test(l)) errs.push(`${f}:${i + 1}: the entry secret goes only in the URL fragment (/enter#<secret>), never a path or query ("${l.trim()}").`);
          if (f !== 'api/_lib/tenant.js' && /entry_hash/.test(l)) errs.push(`${f}:${i + 1}: entry_hash is read and written only by api/_lib/tenant.js ("${l.trim()}").`);
        });
      }
      const t = read('api/_lib/tenant.js');
      if (!/const ENTRY_HASH = \/\^\[0-9a-f\]\{64\}\$\/;/.test(t)) errs.push('api/_lib/tenant.js: keep `const ENTRY_HASH = /^[0-9a-f]{64}$/;`.');
      for (const name of ['createUser', 'rotateEntry']) {
        const body = (new RegExp(`export async function ${name}\\([^)]*\\) \\{\\n([\\s\\S]*?)\\n\\}`).exec(t) || [])[1] || '';
        if (!/^\s*assertEntryHash\(/.test(body)) errs.push(`api/_lib/tenant.js: ${name}() starts with assertEntryHash(...) so a plain secret can never be stored.`);
      }
      if (!/function assertEntryHash\(hash\) \{\n\s*if \(typeof hash !== 'string' \|\| !ENTRY_HASH\.test\(hash\)\) throw/.test(t)) errs.push('api/_lib/tenant.js: assertEntryHash() throws for anything but 64 hex chars.');
      const find = (/export async function findUserByEntry\(hash\) \{\n([\s\S]*?)\n\}/.exec(t) || [])[1] || '';
      if (!/safeHexEqual\(String\(u\.entry_hash\), hash\)/.test(find) || /entry_hash ===|=== hash/.test(find)) errs.push('api/_lib/tenant.js: findUserByEntry() compares with safeHexEqual (constant time), never ===.');
      // entry_hash only inside createUser (insert), rotateEntry (patch) and findUserByEntry (lookup).
      const allowedSpans = ['createUser', 'rotateEntry', 'findUserByEntry'].map((n) => { const m = new RegExp(`export async function ${n}\\([^)]*\\) \\{\\n[\\s\\S]*?\\n\\}`).exec(t); return m ? [m.index, m.index + m[0].length] : [-1, -1]; });
      let pos = 0;
      for (const l of t.split('\n')) {
        if (!isCommentLine(l) && /entry_hash/.test(l) && !allowedSpans.some(([a0, b0]) => pos >= a0 && pos < b0)) errs.push(`api/_lib/tenant.js: entry_hash is touched only by createUser, rotateEntry and findUserByEntry ("${l.trim()}").`);
        pos += l.length + 1;
      }
      if (!exists('public/enter.html')) errs.push('public/enter.html is missing: /enter reads the secret from the URL fragment.');
      else {
        const html = read('public/enter.html');
        const code = html.replace(/<!--[\s\S]*?-->/g, '');
        if (!/var secret = location\.hash\.slice\(1\);\n\s*(\/\/[^\n]*\n\s*)?history\.replaceState\(null, '', location\.pathname\);/.test(code)) errs.push('public/enter.html: read `location.hash.slice(1)` and immediately `history.replaceState(null, \'\', location.pathname)`.');
        if (/location\.(search|href)|document\.(URL|referrer|cookie)|localStorage|sessionStorage|console\.|<script[^>]+src=/.test(code)) errs.push('public/enter.html: reads only the fragment and stores or logs nothing (no location.search/href, storage, console or external scripts).');
        if (!/fetch\('\/api\/auth\?action=enter', \{\n\s*method: 'POST',/.test(code) || code.indexOf('history.replaceState(') > code.indexOf("fetch('/api/auth?action=enter'")) errs.push("public/enter.html: POST the secret to '/api/auth?action=enter' after the fragment is cleared.");
        if (!/<meta name="referrer" content="no-referrer">/.test(code)) errs.push('public/enter.html: <meta name="referrer" content="no-referrer">.');
      }
      const v = JSON.parse(read('vercel.json'));
      if (!(v.rewrites || []).some((r) => r.source === '/enter' && r.destination === '/enter.html')) errs.push('vercel.json: rewrite /enter -> /enter.html.');
      return errs;
    },
  },
  {
    id: 'user-one-protected',
    why: 'COMPAT-CHECK G2 (accepted by Riley): the multi-user beta must not change how the owner uses mdshare. User #1 has no quotas, can never be disabled, never signs in by entry link, and is the only user the password signs in.',
    run() {
      const errs = [];
      const t = read('api/_lib/tenant.js');
      const body = (name) => (new RegExp(`export async function ${name}\\([^)]*\\) \\{\\n([\\s\\S]*?)\\n\\}`).exec(t) || [])[1] || '';
      if (!/export const SITE_OWNER_UID = 1;/.test(t)) errs.push('api/_lib/tenant.js: SITE_OWNER_UID = 1.');
      if (!/^\s*if \(uid === SITE_OWNER_UID\) return true;/.test(body('userActive'))) errs.push('api/_lib/tenant.js: userActive() starts with `if (uid === SITE_OWNER_UID) return true;` (never disabled, never looked up).');
      const quota = (/async function enforceQuota\(owner, row, \{ daily \}\) \{\n([\s\S]*?)\n\}/.exec(t) || [])[1] || '';
      if (!/^\s*if \(owner\.uid === SITE_OWNER_UID\) return;/.test(quota)) errs.push('api/_lib/tenant.js: enforceQuota() starts with `if (owner.uid === SITE_OWNER_UID) return;` (no quotas for user #1).');
      if (!/if \(CONTENT_TABLES\.includes\(table\)\) await enforceQuota\(owner, row, \{ daily: true \}\);/.test(body('insertOwned'))) errs.push('api/_lib/tenant.js: insertOwned() enforces quotas for content rows (enforceQuota(owner, row, { daily: true })).');
      if (!/if \(uid === SITE_OWNER_UID\) throw new Refused\(400, 'User #1 \(the owner\) can never be disabled'\);/.test(body('setUserDisabled'))) errs.push("api/_lib/tenant.js: setUserDisabled() refuses user #1: `if (uid === SITE_OWNER_UID) throw new Refused(400, 'User #1 (the owner) can never be disabled');`.");
      if (!/\|\| u\.id === SITE_OWNER_UID\) return null;/.test(body('findUserByEntry'))) errs.push('api/_lib/tenant.js: findUserByEntry() never returns user #1.');
      if (!/if \(uid === SITE_OWNER_UID\) throw new Refused\(403,/.test(body('rotateEntry'))) errs.push('api/_lib/tenant.js: rotateEntry() refuses user #1 (no entry link for the owner).');
      const a = read('api/auth.js');
      const cookies = [...a.matchAll(/freshSessionCookie\(([^)]*)\)/g)].map((m) => m[1]);
      if (cookies.join() !== 'uid,me.uid,OWNER_UID') errs.push(`api/auth.js: exactly three session cookies are issued: freshSessionCookie(uid) after an entry link, freshSessionCookie(me.uid) for the browser that rotated its own link, freshSessionCookie(OWNER_UID) after the password (found ${cookies.join(', ')}).`);
      if (!/if \(me\.uid === OWNER_UID\) return res\.status\(403\)[^\n]*\n[\s\S]*?if \(me\.via === 'cookie'\) res\.setHeader\('Set-Cookie', freshSessionCookie\(me\.uid\)\);/.test(a)) errs.push("api/auth.js rotateEntryLink(): re-issue the caller's own cookie only after refusing user #1.");
      if (!/if \(!safeHexEqual\(computeToken\(password\), computeToken\(PASSWORD\)\)\) \{\n[^\n]*\n\s*\}\n\n[^\n]*\n\s*res\.setHeader\('Set-Cookie', freshSessionCookie\(OWNER_UID\)\);/.test(a)) errs.push('api/auth.js: the password signs in only user #1: freshSessionCookie(OWNER_UID) right after the password check.');
      if (!/if \(!uid\) return res\.status\(401\)\.json\(\{ error: ENTRY_FAILED \}\);\n\s*res\.setHeader\('Set-Cookie', freshSessionCookie\(uid\)\);/.test(a)) errs.push('api/auth.js enter(): a cookie only for the uid findUserByEntry() returned.');
      if (!/if \(uid === OWNER_UID\) return res\.status\(400\)\.json\(\{ error: 'User #1 \(the owner\) can never be disabled' \}\);/.test(a)) errs.push('api/auth.js disableUser(): refuse user #1 with a 400.');
      if (!/if \(me\.uid === OWNER_UID\) return res\.status\(403\)/.test(a)) errs.push('api/auth.js rotateEntryLink(): user #1 has no entry link (403).');
      const mig = exists('migrations/014_signup_quotas_stats.sql') ? read('migrations/014_signup_quotas_stats.sql') : '';
      if (!/UPDATE mdshare_users SET quota_docs_per_day = NULL, quota_bytes = NULL WHERE id = 1\b/.test(mig) || !/ALTER COLUMN quota_docs_per_day DROP NOT NULL;/.test(mig) || !/ALTER COLUMN quota_bytes DROP NOT NULL;/.test(mig)) errs.push('migrations/014: quota columns nullable and user #1 NULL (unlimited).');
      return errs;
    },
  },
  {
    id: 'owner-only-admin',
    why: 'Multi-user beta P3: the stats (every user\'s activity) and the kill switch are the owner\'s, user #1. Checked twice: at the route and inside tenant.js.',
    run() {
      const errs = [];
      const doc = read('api/doc.js');
      const table = (/const ACTIONS = \{\n([\s\S]*?)\n\};/.exec(doc) || [])[1] || '';
      const stats = (/\n? {2}stats: \{([\s\S]*?)\n {2}\},/.exec(table) || [])[1];
      if (!stats) errs.push('api/doc.js: keep the plain `stats: { ... }` ACTIONS entry.');
      else {
        if (!/auth: 'admin\|activity:read'/.test(stats)) errs.push("api/doc.js: stats is auth: 'admin|activity:read' (user #1's session, or a user-#1 token with activity:read).");
        if (!/await userStats\(me\)/.test(stats)) errs.push('api/doc.js: stats reads only through userStats(me) (tenant.js).');
      }
      for (const m of table.matchAll(/auth: (?:'([^']*)'|\{([^}]*)\})/g)) {
        const rules = m[1] !== undefined ? [m[1]] : (m[2].match(/'[^']*'/g) || []).map((x) => x.slice(1, -1));
        if (rules.some((r) => r.startsWith('admin')) && !/auth: 'admin\|activity:read', httpMethod: 'GET', rate: readLimiter\('stats lookups'\)/.test(m[0] + table.slice(m.index + m[0].length, m.index + m[0].length + 60))) errs.push("api/doc.js: only the stats action is 'admin'.");
      }
      const act = read('api/_lib/activity.js');
      const allowedFn = (/export function allowed\(auth, req, res, agentAuth\) \{\n([\s\S]*?)\n\}/.exec(act) || [])[1] || '';
      const adminAt = allowedFn.indexOf("if (auth.startsWith('admin') && me.uid !== SITE_OWNER_UID) return false;");
      if (adminAt < 0 || adminAt > allowedFn.indexOf("if (me.via === 'cookie') return true;")) errs.push("api/_lib/activity.js allowed(): `if (auth.startsWith('admin') && me.uid !== SITE_OWNER_UID) return false;` before the cookie shortcut.");
      const t = read('api/_lib/tenant.js');
      if (!/export function isAdmin\(me\) \{\n\s*return readable\(me\) && me\.via === 'cookie' && me\.uid === SITE_OWNER_UID;\n\}/.test(t)) errs.push("api/_lib/tenant.js: isAdmin(me) is `readable(me) && me.via === 'cookie' && me.uid === SITE_OWNER_UID`.");
      if (!/export async function setUserDisabled\(me, uid, disabled\) \{\n\s*if \(!isAdmin\(me\)\) throw new Refused\(403/.test(t)) errs.push('api/_lib/tenant.js: setUserDisabled() starts with `if (!isAdmin(me)) throw new Refused(403, ...)`.');
      if (!/export async function userStats\(me\) \{\n\s*if \(!readable\(me\) \|\| me\.uid !== SITE_OWNER_UID\) throw new Refused\(403/.test(t)) errs.push('api/_lib/tenant.js: userStats() starts with `if (!readable(me) || me.uid !== SITE_OWNER_UID) throw new Refused(403, ...)`.');
      const a = read('api/auth.js');
      if (!/async function disableUser\(req, res, body\) \{\n\s*const me = sessionOwner\(req, res\);\n\s*if \(!isAdmin\(me\)\) return res\.status\(me \? 403 : 401\)/.test(a)) errs.push("api/auth.js: disableUser() starts with `const me = sessionOwner(req, res); if (!isAdmin(me)) return res.status(me ? 403 : 401)...` (the owner's session, not a token).");
      for (const f of apiFiles()) {
        lines(f).forEach((l, i) => {
          if (isCommentLine(l) || /^import /.test(l) || f === 'api/_lib/tenant.js') return;
          if (/\bsetUserDisabled\(/.test(l) && f !== 'api/auth.js') errs.push(`${f}:${i + 1}: setUserDisabled() only from api/auth.js disableUser().`);
          if (/\buserStats\(/.test(l) && f !== 'api/doc.js') errs.push(`${f}:${i + 1}: userStats() only from the api/doc.js stats action.`);
        });
      }
      return errs;
    },
  },
  {
    id: 'disabled-user-gated',
    why: 'Multi-user beta P3, the kill switch: a disabled user\'s pages all answer like missing ones (public too), their tokens are 401 and their sessions count as signed out, on every request. Gated in tenant.js and run by withErrors() before every handler.',
    run() {
      const errs = [];
      const ev = read('api/_lib/events.js');
      if (!/return async function wrapped\(req, res\) \{\n\s*try \{\n\s*await gateSession\(req\);\n\s*return await handler\(req, res\);/.test(ev)) errs.push('api/_lib/events.js: withErrors() runs `await gateSession(req);` right before `return await handler(req, res);`.');
      const se = read('api/_lib/session.js');
      if (!/export function sessionUid\(req, res, now = new Date\(\)\) \{\n\s*if \(sessionRejected\(req\)\) return null;/.test(se)) errs.push('api/_lib/session.js: sessionUid() starts with `if (sessionRejected(req)) return null;`.');
      const t = read('api/_lib/tenant.js');
      const body = (name) => (new RegExp(`export (?:async )?function ${name}\\([^)]*\\) \\{\\n([\\s\\S]*?)\\n\\}`).exec(t) || [])[1] || '';
      if (!/const u = await accountRow\(uid\);\n\s*if \(!u \|\| u\.disabled !== false \|\| signedInBefore\(req, u\.sessions_valid_after\)\) rejectSession\(req\);/.test(body('gateSession'))) errs.push('api/_lib/tenant.js: gateSession() rejects the session of a missing or disabled user, or one issued before the last entry-link rotation.');
      if (!/return !!u && u\.disabled === false;/.test(body('userActive'))) errs.push('api/_lib/tenant.js: userActive() is true only for an existing row with disabled === false.');
      const acc = (/async function accountRow\(uid\) \{\n([\s\S]*?)\n\}/.exec(t) || [])[1] || '';
      if (!/if \(!r\.ok\) return null;/.test(acc) || !/return rows\.length === 1 \? rows\[0\] : null;/.test(acc) || !/catch \{\n\s*return null;/.test(acc)) errs.push('api/_lib/tenant.js: accountRow() is null for a missing user and on any database error (fail closed).');
      if (!/jsonInit\('PATCH', \{ entry_hash: hash, sessions_valid_after: now \}\)/.test(t)) errs.push('api/_lib/tenant.js: rotateEntry() also sets sessions_valid_after, so sessions from the old link end.');
      if (!/if \(found\.row && found\.row\.owner_id !== SITE_OWNER_UID && !\(await userActive\(found\.row\.owner_id\)\)\) return \{ row: null \};/.test(body('readForView'))) errs.push("api/_lib/tenant.js: readForView() answers { row: null } for a row whose owner isn't userActive() (public rows too).");
      if (!/const ownerDisabled = isUid\(ownerId\) && ownerId !== SITE_OWNER_UID && !\(await userActive\(ownerId\)\);/.test(body('findTokenByHash'))) errs.push('api/_lib/tenant.js: findTokenByHash() reports ownerDisabled from userActive().');
      if (!/if \(sessionRejected\(req\)\) throw new Refused\(403, 'This account is disabled\.'\);\n[^\n]*\n?\s*return ANON_CREATE;/.test(body('creatorOf'))) errs.push("api/_lib/tenant.js: creatorOf() refuses a rejected session before falling back to the anonymous create.");
      const at = read('api/_lib/agent-tokens.js');
      const gate = at.indexOf("if (row.ownerDisabled) return { present: true, valid: false, reason: 'disabled' };");
      if (gate < 0 || gate > at.indexOf('touchToken(row.id);')) errs.push("api/_lib/agent-tokens.js: resolveAgentToken() fails a token of a disabled user (`if (row.ownerDisabled) return { present: true, valid: false, reason: 'disabled' };`) before touchToken().");
      return errs;
    },
  },
  {
    id: 'user-content-sandboxed',
    why: 'ADV-MU-A F1 (2026-11-27): GET /api/diagram served a stored SVG raw on the main origin with no CSP, so its <script> ran with the reader\'s cookie and could read their whole library. Raw user content always carries a sandbox CSP, diagram SVG is sanitised on every write, and /d/:id inserts SVG only through DOMPurify.',
    run() {
      const errs = [];
      const access = read('api/_lib/access.js');
      if (!access.includes(`export const USER_CONTENT_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";`)) errs.push(`api/_lib/access.js: keep \`export const USER_CONTENT_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";\` (no script, opaque origin).`);
      const fn = (/export function setUserContentHeaders\(res\) \{\n([\s\S]*?)\n\}/.exec(access) || [])[1] || '';
      if (!/res\.setHeader\('Content-Security-Policy', USER_CONTENT_CSP\);/.test(fn) || !/res\.setHeader\('X-Content-Type-Options', 'nosniff'\);/.test(fn)) errs.push("api/_lib/access.js: setUserContentHeaders(res) sets Content-Security-Policy: USER_CONTENT_CSP and X-Content-Type-Options: nosniff.");
      // Every raw user-content route (and any file that answers image/svg+xml) sends it.
      const RAW = ['api/diagram.js', 'api/_lib/raw.js', 'api/archify.js'];
      for (const f of apiFiles()) {
        const code = read(f).split('\n').filter((l) => !isCommentLine(l)).join('\n');
        if ((RAW.includes(f) || /'Content-Type', 'image\/svg\+xml/.test(code)) && !/\bsetUserContentHeaders\(res\);/.test(code)) errs.push(`${f}: serves raw user content; call setUserContentHeaders(res) (api/_lib/access.js) before answering.`);
      }
      const ah = read('api/archify-html.js');
      const csp = (/res\.setHeader\('Content-Security-Policy', "([^"]*)"\);/.exec(ah) || [])[1] || '';
      if (!/(^|;)\s*sandbox allow-scripts\s*(;|$)/.test(csp) || /allow-same-origin/.test(csp)) errs.push("api/archify-html.js: the archify HTML CSP ends with `sandbox allow-scripts` (never allow-same-origin), so opened directly it still has an opaque origin.");
      if (!/res\.setHeader\('X-Content-Type-Options', 'nosniff'\);/.test(ah)) errs.push("api/archify-html.js: also send X-Content-Type-Options: nosniff.");
      // Writes: the tenant layer sanitises a diagram's svg on insert and on patch.
      const t = read('api/_lib/tenant.js');
      const clean = (/function cleanStored\(table, row\) \{\n([\s\S]*?)\n\}/.exec(t) || [])[1] || '';
      if (!/svg = sanitizeSvg\(row\.svg\);/.test(clean) || !/if \(table !== 'mdshare_diagrams' \|\| /.test(clean)) errs.push("api/_lib/tenant.js: cleanStored(table, row) runs `svg = sanitizeSvg(row.svg);` for mdshare_diagrams (api/_lib/svg-sanitize.js).");
      const ins = (/export async function insertOwned\([^)]*\) \{\n([\s\S]*?)\n\}/.exec(t) || [])[1] || '';
      const pat = (/export async function patchOwned\([^)]*\) \{\n([\s\S]*?)\n\}/.exec(t) || [])[1] || '';
      if (!/\n\s*row = cleanStored\(table, row\);\n\s*if \(CONTENT_TABLES\.includes\(table\)\) await enforceQuota/.test(ins)) errs.push('api/_lib/tenant.js: insertOwned() runs `row = cleanStored(table, row);` before the quota check and the insert.');
      if (!/\n\s*patch = cleanStored\(table, patch\);\n/.test(pat)) errs.push('api/_lib/tenant.js: patchOwned() runs `patch = cleanStored(table, patch);` before the update.');
      const san = exists('api/_lib/svg-sanitize.js') ? read('api/_lib/svg-sanitize.js') : '';
      const drop = ((/const DROP_SUBTREE = new Set\(\[([^\]]*)\]\);/.exec(san) || [])[1] || '');
      for (const tag of ['script', 'foreignobject', 'iframe', 'set']) if (!drop.includes(`'${tag}'`)) errs.push(`api/_lib/svg-sanitize.js: DROP_SUBTREE must include '${tag}'.`);
      if (!/if \(local\.startsWith\('on'\)\) continue;/.test(san)) errs.push("api/_lib/svg-sanitize.js: cleanAttrs() drops every on* attribute (`if (local.startsWith('on')) continue;`).");
      // /d/:id: the SVG reaches the page only as JSON, and the browser inserts it through DOMPurify.
      const page = read('api/_lib/diagram-page.js');
      if (/\$\{\s*(row\.)?svg\b/.test(page)) errs.push('api/_lib/diagram-page.js: never interpolate the SVG into the HTML; pass it in dataBlock() and let app.js sanitise it.');
      if (exists('public/assets/app.js')) {
        const app = read('public/assets/app.js');
        if (!/frame\.innerHTML = DOMPurify\.sanitize\(svg, \{ USE_PROFILES: \{ svg: true, svgFilters: true \}, FORBID_TAGS: \['script', 'foreignObject'\]/.test(app)) errs.push("public/assets/app.js: the diagram SVG goes into the page only via `frame.innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ['script', 'foreignObject'], ...})`.");
      }
      return errs;
    },
  },
  {
    id: 'creates-limited',
    why: 'ADV-MU-B 4 (2026-11-27): anonymous POST /api/diagram and /api/archify had no rate limit and no size cap and every row went to user #1, so anyone could fill the owner\'s library. All three create routes: 50 per IP an hour and the paste size cap (archify: the cap without an account); MDSHARE_ANON_CREATE=off refuses every anonymous create in creatorOf().',
    run() {
      const errs = [];
      const c = read('api/_lib/content.js');
      if (!/export const CREATES_PER_HOUR = 50;/.test(c) || !/export const MAX_PASTE_SIZE = 100000;/.test(c)) errs.push('api/_lib/content.js: keep `export const CREATES_PER_HOUR = 50;` and `export const MAX_PASTE_SIZE = 100000;`.');
      const share = read('api/share.js');
      if (!/const RATE_LIMIT = CREATES_PER_HOUR;/.test(share) || !/const rateCheck = checkRateLimit\(clientIp\(req\)\);\n[\s\S]*?if \(!rateCheck\.allowed\) \{/.test(share)) errs.push('api/share.js: the POST checks checkRateLimit(clientIp(req)) with RATE_LIMIT = CREATES_PER_HOUR.');
      if (!/if \(markdown\.length > MAX_PASTE_SIZE\) \{/.test(share)) errs.push('api/share.js: refuse markdown longer than MAX_PASTE_SIZE (413).');
      for (const f of ['api/diagram.js', 'api/archify.js']) {
        const code = read(f);
        if (!/const CREATE_LIMIT = rateLimiter\(\{ limit: CREATES_PER_HOUR, windowMs: 60 \* 60 \* 1000 \}\);/.test(code)) errs.push(`${f}: keep \`const CREATE_LIMIT = rateLimiter({ limit: CREATES_PER_HOUR, windowMs: 60 * 60 * 1000 });\`.`);
        const post = code.slice(code.indexOf("if (req.method === 'POST') {"), code.indexOf("if (req.method === 'DELETE') {"));
        const rate = post.search(/const rate = CREATE_LIMIT\.check\(clientIp\(req\)\);\n[\s\S]*?if \(!rate\.allowed\) \{\n\s*res\.setHeader\('Retry-After'/);
        const insert = post.indexOf('await supabaseSet(');
        if (rate < 0 || insert < 0 || rate > insert) errs.push(`${f}: the POST checks \`const rate = CREATE_LIMIT.check(clientIp(req)); if (!rate.allowed) { res.setHeader('Retry-After', ...); return 429 }\` before it creates anything.`);
      }
      if (!/if \(svg\.length > MAX_PASTE_SIZE \|\| \(typeof markdown === 'string' && markdown\.length > MAX_PASTE_SIZE\)\) \{\n\s*return res\.status\(413\)/.test(read('api/diagram.js'))) errs.push('api/diagram.js: refuse an SVG or Markdown longer than MAX_PASTE_SIZE with 413.');
      const arch = read('api/archify.js');
      if (!/const maxSize = ownerOf\(req, res, agentAuth\) \? MAX_ARCHIFY_SIZE : MAX_PASTE_SIZE;\n\s*if \(size > maxSize\) \{\n\s*return res\.status\(413\)/.test(arch)) errs.push('api/archify.js: an anonymous create is capped at MAX_PASTE_SIZE, a signed-in one at MAX_ARCHIFY_SIZE (413).');
      const t = read('api/_lib/tenant.js');
      const cr = (/export function creatorOf\(req, res, agentAuth\) \{\n([\s\S]*?)\n\}/.exec(t) || [])[1] || '';
      if (!/if \(!anonCreateAllowed\(\)\) throw new Refused\(401, [^\n]*\{ extra: ANON_CREATE_OFF \}\);\n\s*return ANON_CREATE;/.test(cr)) errs.push("api/_lib/tenant.js: creatorOf() throws `new Refused(401, ..., { extra: ANON_CREATE_OFF })` when !anonCreateAllowed(), right before `return ANON_CREATE;`.");
      if (!/return String\(process\.env\.MDSHARE_ANON_CREATE \?\? 'on'\)\.trim\(\)\.toLowerCase\(\) !== 'off';/.test(t)) errs.push("api/_lib/tenant.js: anonCreateAllowed() is false only for MDSHARE_ANON_CREATE=off (default on).");
      if (!/res\.status\(err\.status\)\.json\(\{ \.\.\.\(err\.extra \|\| \{\}\), error: err\.message/.test(read('api/_lib/events.js'))) errs.push('api/_lib/events.js: a Refused answer includes err.extra (the sign-up hint).');
      return errs;
    },
  },
  {
    id: 'client-ip-one-helper',
    why: 'ADV-MU-B 1 (2026-11-27): the per-IP limits (sign-up, entry links, password login, creates) keyed on the first x-forwarded-for hop, which the client writes, and four routes parsed the header inline. One helper, api/_lib/rate-limit.js clientIp(): x-vercel-forwarded-for, x-real-ip, the LAST x-forwarded-for hop, the socket.',
    run() {
      const errs = [];
      const R = 'api/_lib/rate-limit.js';
      for (const f of apiFiles()) {
        if (f === R) continue;
        lines(f).forEach((l, i) => {
          if (!isCommentLine(l) && /x-forwarded-for|x-real-ip|x-vercel-forwarded-for|remoteAddress/i.test(l)) errs.push(`${f}:${i + 1}: read the client address only through clientIp(req) (${R}); it documents which headers are trusted ("${l.trim()}").`);
        });
      }
      const src = read(R);
      if (!/const lastHop = \(v\) => String\(v \|\| ''\)\.split\(','\)\.map\(\(s\) => s\.trim\(\)\)\.filter\(Boolean\)\.pop\(\) \|\| '';/.test(src)) errs.push(`${R}: keep lastHop(v): the LAST comma-separated hop (a proxy appends; the first hop is the client's own text).`);
      if (!/const ip = lastHop\(h\['x-vercel-forwarded-for'\]\) \|\| lastHop\(h\['x-real-ip'\]\) \|\| lastHop\(h\['x-forwarded-for'\]\) \|\| req\?\.socket\?\.remoteAddress \|\| 'unknown';/.test(src)) errs.push(`${R}: clientIp() prefers x-vercel-forwarded-for, then x-real-ip, then lastHop(x-forwarded-for), then the socket.`);
      if (!/Trust boundary:/.test(src)) errs.push(`${R}: keep the "Trust boundary:" comment above clientIp() (which proxy sets which header).`);
      return errs;
    },
  },
  {
    id: 'migration-grants-locked',
    why: 'ADV-MU-A F2 (2026-11-27): 008 created mdshare_events with RLS on but never revoked the default anon/authenticated grants, unlike every sibling table; anyone with the public anon key would have been one RLS policy away from reading and writing every user\'s events. The app uses only the service key.',
    run() {
      const errs = [];
      const files = walk('migrations', (p) => p.endsWith('.sql'));
      const all = files.map(read).join('\n').replace(/--[^\n]*/g, '');
      const tables = new Set([...all.matchAll(/\b(?:CREATE TABLE(?: IF NOT EXISTS)?|ALTER TABLE)\s+(mdshare_\w+)/gi)].map((m) => m[1]));
      for (const t of tables) {
        if (!new RegExp(`ALTER TABLE\\s+${t}\\s+ENABLE ROW LEVEL SECURITY`, 'i').test(all)) errs.push(`migrations: table ${t} needs \`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;\`.`);
        if (!new RegExp(`REVOKE ALL ON\\s+${t}\\s+FROM anon, authenticated`, 'i').test(all)) errs.push(`migrations: table ${t} needs \`REVOKE ALL ON ${t} FROM anon, authenticated;\` (Supabase grants both by default; the app uses only the service key).`);
      }
      for (const m of all.matchAll(/CREATE FUNCTION public\.(mdshare_\w+)\(/g)) {
        const fn = m[1];
        if (!new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\([^)]*\\) FROM PUBLIC, anon, authenticated`).test(all)) errs.push(`migrations: function ${fn} needs \`REVOKE ALL ON FUNCTION public.${fn}(<arg types>) FROM PUBLIC, anon, authenticated;\` and a GRANT EXECUTE to service_role only.`);
      }
      for (const m of all.matchAll(/GRANT\s+[^;]*\bTO\s+([^;]+);/gi)) if (/\b(anon|authenticated|PUBLIC)\b/i.test(m[1])) errs.push(`migrations: "${m[0].trim()}" grants to anon/authenticated/PUBLIC; grant to service_role only.`);
      if (/SECURITY DEFINER/i.test(all)) errs.push('migrations: no SECURITY DEFINER functions; they run with their owner\'s rights whoever calls them.');
      return errs;
    },
  },
  {
    id: 'skins-single-writer',
    why: 'Restyle (migration 017, 2026-12-01): mdshare_skins / mdshare_skin_generates are read and written only by api/_lib/skins.js, through tenant.js\'s scoped helpers — the same "one allowlisted writer" shape as mdshare_reads/mdshare_feedback (invariant "activity-writes-allowlist"), so api/doc.js\'s 4 new actions can never touch a row directly. Extended 2026-12-02 (C2a) for mdshare_pastes.style_meta: unlike mdshare_skins this is a COLUMN on an already-multi-writer table, so the rule is scoped to PATCH only (mutating an EXISTING row\'s style) — api/share.js legitimately sets it at INSERT time when a new version inherits its parent\'s style_meta, the exact same precedent api/_lib/collections.js\'s META_FIELDS (lang/translation_of/collection) already set: inserted in api/share.js, patched thereafter only through one allowlisted module (collections.js\'s patchMeta() there; api/_lib/style.js\'s patchStyle() here).',
    run() {
      const errs = [];
      for (const f of apiFiles()) {
        if (f === 'api/_lib/skins.js') continue;
        lines(f).forEach((l, i) => {
          if (isCommentLine(l)) return;
          if (/'mdshare_skins'|'mdshare_skin_generates'/.test(l) && /\b(insertOwned|selectOwned|deleteOwned|patchOwned)\(/.test(l)) errs.push(`${f}:${i + 1}: mdshare_skins/mdshare_skin_generates are only read or written from api/_lib/skins.js ("${l.trim()}").`);
        });
      }
      if (!exists('api/_lib/skins.js')) { errs.push('api/_lib/skins.js is missing.'); return errs; }
      const doc = read('api/doc.js');
      for (const name of ['skingenerate', 'skinlist', 'skinsave', 'skindelete']) {
        const action = (new RegExp(`\\n {2}${name}: \\{([\\s\\S]*?)\\n {2}\\},`).exec(doc) || [])[1];
        if (action === undefined) { errs.push(`api/doc.js: the ${name} action is missing.`); continue; }
        if (/\b(insertOwned|selectOwned|deleteOwned|patchOwned)\(|rest\/v1\//.test(action)) errs.push(`api/doc.js: the ${name} action must call api/_lib/skins.js's exported functions, never touch a table directly.`);
      }
      const src = read('api/_lib/skins.js');
      if (/rest\/v1\//.test(src)) errs.push('api/_lib/skins.js: no PostgREST URL of its own; write through tenant.js\'s scoped helpers like every other module.');
      if (!/from '\.\/tenant\.js'/.test(src) || !/\b(insertOwned|reserveSkinSave)\(/.test(src)) errs.push("api/_lib/skins.js: import and use tenant.js's selectOwned/deleteOwned/reserveSkinSave (the atomic save, migration 024) or insertOwned.");

      // style_meta (C2a; adversarial review L4, 2026-12-02): PATCH-shaped writes (patchOwned, and
      // the one atomic PATCH-equivalent patchStyleMetaAtomic) may mention style_meta only from
      // api/_lib/style.js; INSERT-shaped writes (insertOwned/insertManyOwned) may mention it only
      // from api/_lib/style.js or api/share.js's version-inherit path (the one documented
      // exception above). Scanned per ENCLOSING FUNCTION, not per physical line and not even per
      // call's own argument list: topLevelFunctionBodies() captures each top-level function (or
      // api/doc.js ACTIONS entry) as one block, so a `patch` object BUILT on an earlier line and
      // passed into patchOwned() by name two lines later (L4 mutant M1: a multi-line PATCH in
      // pin.js) is still caught, and a computed key assembled on its own line
      // (`const field = 'style' + '_meta'; ...; { [field]: … }`, mutant M2) is too — a
      // quote/concatenation-agnostic pattern, not just the literal token.
      const STYLE_META_LOOSE = /style_meta|['"`]style['"`]\s*\+\s*['"`]_meta['"`]/;
      for (const f of apiFiles()) {
        if (f === 'api/_lib/style.js') continue;
        const blockSrc = read(f);
        for (const blk of topLevelFunctionBodies(blockSrc)) {
          if (!STYLE_META_LOOSE.test(blk.text)) continue;
          if (/\bpatchOwned\(|\bpatchStyleMetaAtomic\(/.test(blk.text)) errs.push(`${f}:${blk.line}: style_meta is only ever PATCHed from api/_lib/style.js (function/action "${blk.name}" mentions it alongside a patchOwned()/patchStyleMetaAtomic() call).`);
          if (/\binsertOwned\(|\binsertManyOwned\(/.test(blk.text) && f !== 'api/share.js') errs.push(`${f}:${blk.line}: style_meta is only ever inserted by api/share.js's version-inherit path or api/_lib/style.js (function/action "${blk.name}" mentions it alongside an insertOwned()/insertManyOwned() call).`);
        }
      }
      // api/share.js's version-inherit path (L4 mutants M4/M7): the only ALLOWED shapes, pinned
      // exactly — a parent's style_meta reaches a child only through sanitizeStyleMeta() (never
      // copied verbatim, so a stale-invalid axis on the parent is never copied raw, M7), and the
      // insert's own styleMeta field comes only from that gated, sanitized `inherited` value,
      // never the request body (a body.style_meta on ANY create must be ignored, M4).
      const shareSrcForStyle = read('api/share.js');
      if (/style_meta|\bstyleMeta\b/.test(shareSrcForStyle)) {
        if (!/sanitizeStyleMeta\(p\.row\.style_meta\)/.test(shareSrcForStyle)) errs.push("api/share.js: inherit style only as `sanitizeStyleMeta(p.row.style_meta)` (the parent's row) — never copy a parent's style_meta verbatim (adversarial review M7).");
        if (!/styleMeta: inherited\.styleMeta \?\? null/.test(shareSrcForStyle)) errs.push("api/share.js: pass `styleMeta: inherited.styleMeta ?? null` into supabaseSet()'s links — never from the request body.");
        lines('api/share.js').forEach((l, i) => {
          if (!isCommentLine(l) && /\bbody\??\.(style_meta|style|styleMeta)\b/.test(l)) errs.push(`api/share.js:${i + 1}: a create's style_meta comes only from the gated parent's row, never the request body (adversarial review M4, 2026-12-02) ("${l.trim()}").`);
        });
      }
      if (!exists('api/_lib/style.js')) { errs.push('api/_lib/style.js is missing.'); return errs; }
      const styleAction = (/\n {2}style: \{([\s\S]*?)\n {2}\},/.exec(doc) || [])[1];
      if (styleAction === undefined) errs.push('api/doc.js: the style action is missing.');
      else if (/\b(insertOwned|selectOwned|deleteOwned|patchOwned)\(|rest\/v1\//.test(styleAction)) errs.push("api/doc.js: the style action must call api/_lib/style.js's exported functions, never touch a table directly.");
      const styleSrc = read('api/_lib/style.js');
      if (/rest\/v1\//.test(styleSrc)) errs.push('api/_lib/style.js: no PostgREST URL of its own; write through tenant.js\'s scoped helpers like every other module.');
      if (!/from '\.\/tenant\.js'/.test(styleSrc) || !/\bpatchStyleMetaAtomic\(/.test(styleSrc)) errs.push("api/_lib/style.js: import and use tenant.js's patchStyleMetaAtomic (the atomic merge, migration 024) — and readOwned via canEditMeta().");
      if (!/patchStyleMetaAtomic\(uidOf\(me\), id, value, clears\)/.test(styleSrc)) errs.push("api/_lib/style.js: patchStyle() must call `patchStyleMetaAtomic(uidOf(me), id, value, clears)` — only validateStyleMeta()'s own validated `value` ever reaches the write, never the caller's rawPatch/body (adversarial review L4 mutant M5).");
      if (!/from '\.\/skins\.js'/.test(styleSrc) || !/\bgetSkin\(/.test(styleSrc)) errs.push("api/_lib/style.js: check a saved skin id's ownership only through skins.js's getSkin() — no second ownership query (adversarial review L7).");
      if (!/from '\.\/contract\.js'/.test(styleSrc) || !/\bvalidateStyleMeta\(/.test(styleSrc)) errs.push("api/_lib/style.js: validate only through contract.js's validateStyleMeta() — no second enum list.");
      if (!/from '\.\/collections\.js'/.test(styleSrc) || !/\bcanEditMeta\(/.test(styleSrc)) errs.push("api/_lib/style.js: gate ownership only through collections.js's canEditMeta() — no second ownership check.");
      return errs;
    },
  },
  {
    id: 'skins-validator-only',
    why: 'Restyle (SPEC B, 2026-12-01): "never trust model output" — validateTokens() (api/_lib/skins.js) is the one function that turns the model\'s JSON, or a client\'s skin-save body, into the token set a browser will ever receive; api/doc.js\'s skingenerate/skinsave actions only call generateSkin()/saveSkin(), never build a tokens object themselves.',
    run() {
      const errs = [];
      const doc = read('api/doc.js');
      const gen = (/\n {2}skingenerate: \{([\s\S]*?)\n {2}\},/.exec(doc) || [])[1];
      if (gen === undefined || !/\bgenerateSkin\(me, v\.value\)/.test(gen)) errs.push('api/doc.js: the skingenerate action must call generateSkin(me, v.value) (api/_lib/skins.js) and return its result unmodified.');
      const save = (/\n {2}skinsave: \{([\s\S]*?)\n {2}\},/.exec(doc) || [])[1];
      if (save === undefined || !/\bsaveSkin\(me, v\.value\)/.test(save)) errs.push('api/doc.js: the skinsave action must call saveSkin(me, v.value) (api/_lib/skins.js).');
      if (!exists('api/_lib/skins.js')) { errs.push('api/_lib/skins.js is missing.'); return errs; }
      const src = read('api/_lib/skins.js');
      const genFn = (/export async function generateSkin\([\s\S]*?\n\}/.exec(src) || [''])[0];
      if (!/validateTokens\(result\.raw\)/.test(genFn)) errs.push("api/_lib/skins.js: generateSkin() must pipe the model's raw JSON through validateTokens() before returning (`const { value } = validateTokens(result.raw);`).");
      const saveFn = (/export async function saveSkin\([\s\S]*?\n\}/.exec(src) || [''])[0];
      if (!/validateTokens\(/.test(saveFn)) errs.push("api/_lib/skins.js: saveSkin() must re-validate its tokens through validateTokens(), never store a caller's object verbatim.");
      if (!/tokens: \{ base: value\.base, dark: value\.dark, backdrop: value\.backdrop, css: value\.css, raw: value\.raw \}/.test(saveFn)) errs.push("api/_lib/skins.js: saveSkin() must store only validateTokens()'s own output shape (base/dark/backdrop/css/raw from the validated `value`), never the request's raw tokens object.");
      return errs;
    },
  },
  {
    id: 'restyle-no-raw-html',
    why: 'HIGH-1 (adversarial review, 2026-12-01): swatchHtml() built a skin card\'s swatch (paper/ink/accent/font straight off a skinlist/skin-generate response) by string concatenation and assigned it with .innerHTML — a stored row that bypasses saveSkin()\'s validateTokens() (a future validator bug, a second writer, a direct DB write) runs attacker JS in the owner\'s own session the next time the Restyle panel opens (proven: a planted `""><img src=x onerror=...>` row executed). restyle.js/skins.js (public/assets/) are the files a skin\'s untrusted values reach; they build every dynamic node with createElement/textContent/style.setProperty, never innerHTML/outerHTML/insertAdjacentHTML, so a stored-row problem can never become running script regardless of how it got into the table.',
    run() {
      const errs = [];
      for (const f of ['public/assets/restyle.js', 'public/assets/skins.js']) {
        if (!exists(f)) continue;
        lines(f).forEach((l, i) => {
          if (isCommentLine(l)) return;
          if (/\.(innerHTML|outerHTML)\s*=|\.insertAdjacentHTML\s*\(/.test(l)) errs.push(`${f}:${i + 1}: no innerHTML/outerHTML/insertAdjacentHTML here — build the node with createElement/textContent/style.setProperty instead ("${l.trim()}").`);
        });
      }
      return errs;
    },
  },
  {
    id: 'reading-modes-no-raw-html',
    why: 'Reading modes (migration 021, 2026-12-01): a concept\'s label/summary and a quiz question\'s text/options/explanation reach the browser straight from a model answer validated by api/_lib/structure.js\'s validateStructure() (never raw model output, but a future validator bug or a direct DB write is the same risk class "restyle-no-raw-html" already names). public/assets/reading-modes.js is the one file those values reach; it must build every dynamic node with createElement/textContent/style.setProperty, never innerHTML/outerHTML/insertAdjacentHTML, so a stored-structure problem can never become running script regardless of how it got into the table.',
    run() {
      const errs = [];
      const f = 'public/assets/reading-modes.js';
      if (!exists(f)) return errs;
      lines(f).forEach((l, i) => {
        if (isCommentLine(l)) return;
        if (/\.(innerHTML|outerHTML)\s*=|\.insertAdjacentHTML\s*\(/.test(l)) errs.push(`${f}:${i + 1}: no innerHTML/outerHTML/insertAdjacentHTML here — build the node with createElement/textContent/style.setProperty instead ("${l.trim()}").`);
      });
      return errs;
    },
  },
  {
    id: 'inline-cards-no-raw-html',
    why: 'Inline answer cards (migration 030, 2026-12-07): a card\'s model-written answer reaches the browser as untrusted markdown text (api/_lib/inline-cards.js never trusts it either, but a future validator bug or a direct DB write is the same risk class "restyle-no-raw-html"/"reading-modes-no-raw-html" already name). public/assets/inline-cards.js may set innerHTML ONLY from its own renderAnswerHtml() (the marked -> DOMPurify pipeline) or to clear a node (empty string); every other dynamic node (quote, heading, question, tags, buttons) must use createElement/textContent, never innerHTML/outerHTML/insertAdjacentHTML, so a stored-answer problem can never become running script.',
    run() {
      const errs = [];
      const f = 'public/assets/inline-cards.js';
      if (!exists(f)) return errs;
      lines(f).forEach((l, i) => {
        if (isCommentLine(l)) return;
        if (/\.outerHTML\s*=|\.insertAdjacentHTML\s*\(/.test(l)) errs.push(`${f}:${i + 1}: no outerHTML/insertAdjacentHTML here ("${l.trim()}").`);
        if (/\.innerHTML\s*=/.test(l) && !/\.innerHTML\s*=\s*(renderAnswerHtml\(|'')/.test(l)) errs.push(`${f}:${i + 1}: innerHTML here must be renderAnswerHtml(...) (the sanitized marked -> DOMPurify output) or '' to clear -- build anything else with createElement/textContent ("${l.trim()}").`);
      });
      return errs;
    },
  },
  {
    id: 'structure-single-writer',
    why: 'Reading modes (migration 021, 2026-12-01): mdshare_doc_structure / mdshare_structure_generates are read and written only by api/_lib/structure.js, through tenant.js\'s scoped helpers — the same "one allowlisted writer" shape as mdshare_skins (invariant "skins-single-writer"), so api/doc.js\'s structuregenerate action can never touch a row directly, and api/render.js can only read it through structure.js\'s own getStructure()/structureForPage().',
    run() {
      const errs = [];
      for (const f of apiFiles()) {
        if (f === 'api/_lib/structure.js') continue;
        lines(f).forEach((l, i) => {
          if (isCommentLine(l)) return;
          if (/'mdshare_doc_structure'|'mdshare_structure_generates'/.test(l) && /\b(insertOwned|selectOwned|deleteOwned|patchOwned)\(/.test(l)) errs.push(`${f}:${i + 1}: mdshare_doc_structure/mdshare_structure_generates are only read or written from api/_lib/structure.js ("${l.trim()}").`);
        });
      }
      if (!exists('api/_lib/structure.js')) { errs.push('api/_lib/structure.js is missing.'); return errs; }
      const doc = read('api/doc.js');
      const action = (/\n {2}structuregenerate: \{([\s\S]*?)\n {2}\},/.exec(doc) || [])[1];
      if (action === undefined) { errs.push('api/doc.js: the structuregenerate action is missing.'); return errs; }
      if (/\b(insertOwned|selectOwned|deleteOwned|patchOwned)\(|rest\/v1\//.test(action)) errs.push('api/doc.js: the structuregenerate action must call api/_lib/structure.js\'s exported functions, never touch a table directly.');
      const src = read('api/_lib/structure.js');
      if (/rest\/v1\//.test(src)) errs.push('api/_lib/structure.js: no PostgREST URL of its own; write through tenant.js\'s scoped helpers like every other module.');
      if (!/from '\.\/tenant\.js'/.test(src) || !/\binsertOwned\(/.test(src)) errs.push("api/_lib/structure.js: import and use tenant.js's insertOwned/selectOwned/patchOwned.");
      return errs;
    },
  },
  {
    id: 'rules-single-writer',
    why: '"Corrections become rules" step 5 (migration 027, 2026-12-04): mdshare_rules is read and written only by api/_lib/rules.js, through tenant.js\'s scoped helpers — the same "one allowlisted writer" shape as mdshare_doc_structure (invariant "structure-single-writer"), so api/doc.js\'s rules action can never touch a row directly. An agent token can never activate/retire a rule either way: this check also pins that the rules action\'s POST branch refuses anything but `propose: true` unless the caller is the owner\'s own cookie session.',
    run() {
      const errs = [];
      for (const f of apiFiles()) {
        if (f === 'api/_lib/rules.js') continue;
        lines(f).forEach((l, i) => {
          if (isCommentLine(l)) return;
          if (/'mdshare_rules'/.test(l) && /\b(insertOwned|selectOwned|deleteOwned|patchOwned)\(/.test(l)) errs.push(`${f}:${i + 1}: mdshare_rules is only read or written from api/_lib/rules.js ("${l.trim()}").`);
        });
      }
      if (!exists('api/_lib/rules.js')) { errs.push('api/_lib/rules.js is missing.'); return errs; }
      const doc = read('api/doc.js');
      const action = (/\n {2}rules: \{([\s\S]*?)\n {2}\},/.exec(doc) || [])[1];
      if (action === undefined) { errs.push('api/doc.js: the rules action is missing.'); return errs; }
      if (/\b(insertOwned|selectOwned|deleteOwned|patchOwned)\(|rest\/v1\//.test(action)) errs.push("api/doc.js: the rules action must call api/_lib/rules.js's exported functions, never touch a table directly.");
      if (!/me\.via !== 'cookie'/.test(action) || !/isValidRuleId\(body\.id\)/.test(action)) errs.push('api/doc.js: the rules action must explicitly refuse a non-cookie caller before setRuleStatus (an agent token can never activate/retire a rule).');
      const src = read('api/_lib/rules.js');
      if (/rest\/v1\//.test(src)) errs.push('api/_lib/rules.js: no PostgREST URL of its own; write through tenant.js\'s scoped helpers like every other module.');
      if (!/from '\.\/tenant\.js'/.test(src) || !/\binsertOwned\(/.test(src)) errs.push("api/_lib/rules.js: import and use tenant.js's insertOwned/selectOwned/patchOwned.");
      if (!/export async function applyRuleAnswers/.test(src) || !/export async function listRulesForOwner/.test(src)) errs.push('api/_lib/rules.js: listRulesForOwner() must exist and call applyRuleAnswers() (an owner GET is the sync point for a tapped answer).');
      return errs;
    },
  },
  {
    id: 'mermaid-vendored',
    why: 'Diagrams must draw with one pinned library in production, e2e and the preview tool, and never with a script-capable security level: with securityLevel "loose" a click/call line in a diagram ran script on the owner\'s session (adversarial review 2026-11-25).',
    run() {
      if (!exists('public/assets/render.js')) return [];
      const errs = [];
      const m = /MERMAID_SRC = '\/vendor\/(mermaid-\d+\.\d+\.\d+\.min\.js)'/.exec(read('public/assets/render.js'));
      if (!m) errs.push("public/assets/render.js: load mermaid from a pinned vendored file: var MERMAID_SRC = '/vendor/mermaid-<x.y.z>.min.js'.");
      const files = [...walk('api', (p) => /\.(js|mjs|html)$/.test(p)), ...walk('public', (p) => /\.(js|html)$/.test(p) && !p.startsWith('public/vendor/'))];
      for (const f of files) {
        lines(f).forEach((l, i) => {
          if (/https?:\/\/[^'"\s)]*mermaid/i.test(l)) errs.push(`${f}:${i + 1}: mermaid must come from public/vendor, not a remote URL.`);
          for (const v of l.matchAll(/\/vendor\/(mermaid-[\w.-]+\.js)/g)) if (!exists(`public/vendor/${v[1]}`)) errs.push(`${f}:${i + 1}: /vendor/${v[1]} does not exist in public/vendor/.`);
          const lvl = /securityLevel\s*:\s*['"]?(\w+)/.exec(l);
          if (lvl && lvl[1] !== 'strict') errs.push(`${f}:${i + 1}: mermaid securityLevel must be 'strict' (got '${lvl[1]}'); anything else lets a document run script.`);
        });
      }
      return errs;
    },
  },
  {
    id: 'budoux-vendored',
    why: 'A Chinese titleVariant headline\'s word-phrase boundaries must come from one pinned library in production, e2e and the preview tool, never a remote CDN that could change or disappear underneath a render (same reasoning as mermaid-vendored, 2026-12-02 CJK-word-break fix).',
    run() {
      if (!exists('public/assets/app.js')) return [];
      const errs = [];
      const src = read('public/assets/app.js');
      const m = /BUDOUX_SRC = \{ parser: '\/vendor\/(budoux-\d+\.\d+\.\d+)\/parser\.js', model: '\/vendor\/budoux-\d+\.\d+\.\d+\/data\/models\/zh-hans\.js' \}/.exec(src);
      if (!m) errs.push("public/assets/app.js: load BudouX from a pinned vendored path: var BUDOUX_SRC = { parser: '/vendor/budoux-<x.y.z>/parser.js', model: '/vendor/budoux-<x.y.z>/data/models/zh-hans.js' }.");
      else {
        for (const rel of ['parser.js', 'data/html_spec.js', 'data/models/zh-hans.js']) {
          if (!exists(`public/vendor/${m[1]}/${rel}`)) errs.push(`public/assets/app.js: /vendor/${m[1]}/${rel} does not exist in public/vendor/.`);
        }
      }
      const files = [...walk('api', (p) => /\.(js|mjs|html)$/.test(p)), ...walk('public', (p) => /\.(js|html)$/.test(p) && !p.startsWith('public/vendor/'))];
      for (const f of files) {
        lines(f).forEach((l, i) => {
          if (/https?:\/\/[^'"\s)]*budoux/i.test(l)) errs.push(`${f}:${i + 1}: BudouX must come from public/vendor, not a remote URL.`);
        });
      }
      return errs;
    },
  },
  {
    id: 'publish-checks',
    why: 'Agents rely on the create response telling them about a broken page before the reader sees it (2026-11-25).',
    run() {
      return /checks: lintMarkdown\(markdown\)/.test(read('api/share.js')) ? [] : ['api/share.js: the POST response must include `checks: lintMarkdown(markdown)`.'];
    },
  },
  {
    id: 'contract-generated-in-sync',
    why: 'The customization contract (contract/PLAN.md §1.3): public/assets/contract.generated.js is a generated-and-committed client asset (api/_lib/contract.js\'s buildStaticContract()), not a runtime build step — render.js/skins.js read it instead of each keeping its own literal copy of the variant/skin-axis lists, so a stale committed copy would silently desync what the browser enforces from what api/_lib/contract.js actually says.',
    run() {
      const assetPath = 'public/assets/contract.generated.js';
      const genScript = 'scripts/build-contract-assets.mjs';
      // Adversarial review L2 (2026-12-02): the ORIGINAL version of this skip condition was "any
      // of the three is missing" -- which fails OPEN (returns [], not an error) the moment the
      // committed asset, the generator, or contract.js itself is ever deleted or renamed, exactly
      // the drift this check exists to catch. The only state that should skip is a genuine
      // partial checkout that never had public/ at all (tests/invariants.test.mjs's default
      // copyRepo()) -- same posture, and the same canary file, as the 'mermaid-vendored' check
      // immediately above this one: public/assets/render.js is always present together with
      // contract.generated.js whenever public/ was actually checked out, so its absence is the
      // one reliable "nothing to compare" signal. Once render.js is present, every other absence
      // below is a real failure, never a skip.
      if (!exists('public/assets/render.js')) return [];
      if (!exists('api/_lib/contract.js')) return [`api/_lib/contract.js is missing; ${assetPath} can't be verified against its source.`];
      if (!exists(genScript)) return [`${genScript} is missing; ${assetPath} can't be regenerated or verified.`];
      if (!exists(assetPath)) return [`${assetPath} is missing: run \`node ${genScript}\` and commit the result.`];
      let expected;
      try {
        expected = execFileSync(process.execPath, [join(ROOT, genScript), '--stdout'], {
          cwd: ROOT,
          encoding: 'utf8',
          // contract.js imports skins.js -> tenant.js -> session.js, which throws at import time
          // without one of these two set; a dummy value is fine here since this subprocess never
          // touches a database. Only this subprocess's env gets the fallback, never this check's
          // own process.env.
          env: { ...process.env, MDSHARE_HMAC_SECRET: process.env.MDSHARE_HMAC_SECRET || process.env.SUPABASE_SERVICE_KEY || 'check-invariants-dummy-secret' },
        });
      } catch (e) {
        return [`${genScript} --stdout failed to run: ${e.message}`];
      }
      // L3: a generator that exits 0 but silently prints/writes nothing (the space-path/symlink
      // bug) must never read as "matches" -- the committed file is never empty, but this is belt-
      // and-suspenders against that ever changing, and gives a clearer message than a plain diff.
      if (!expected) return [`${genScript} --stdout produced no output; the generator silently did nothing (see L3 in ADVERSARIAL-REVIEW-C1.md).`];
      const actual = read(assetPath);
      return actual === expected
        ? []
        : [`${assetPath} is stale: run \`node ${genScript}\` and commit the result.`];
    },
  },
  {
    id: 'labels-generated-in-sync',
    why: '"Corrections become rules" R1 (2026-12-03): public/assets/labels.generated.js is a generated-and-committed client asset (api/_lib/labels.js\'s LABELS/VERDICTS/LEGACY_LABEL_IDS), the same scripts/build-contract-assets.mjs pattern contract.generated.js uses -- a stale committed copy would silently desync the quick-label chips/verdict bar the browser shows from the catalog api/_lib/activity.js validates against.',
    run() {
      const assetPath = 'public/assets/labels.generated.js';
      const genScript = 'scripts/build-labels-assets.mjs';
      // Same posture as contract-generated-in-sync just above: skip only on a genuine partial
      // checkout that never had public/ at all (render.js's presence is the canary), never on a
      // missing source/generator/asset once public/ is actually checked out.
      if (!exists('public/assets/render.js')) return [];
      if (!exists('api/_lib/labels.js')) return [`api/_lib/labels.js is missing; ${assetPath} can't be verified against its source.`];
      if (!exists(genScript)) return [`${genScript} is missing; ${assetPath} can't be regenerated or verified.`];
      if (!exists(assetPath)) return [`${assetPath} is missing: run \`node ${genScript}\` and commit the result.`];
      let expected;
      try {
        expected = execFileSync(process.execPath, [join(ROOT, genScript), '--stdout'], { cwd: ROOT, encoding: 'utf8' });
      } catch (e) {
        return [`${genScript} --stdout failed to run: ${e.message}`];
      }
      if (!expected) return [`${genScript} --stdout produced no output; the generator silently did nothing.`];
      const actual = read(assetPath);
      return actual === expected
        ? []
        : [`${assetPath} is stale: run \`node ${genScript}\` and commit the result.`];
    },
  },
  {
    id: 'no-secrets',
    why: 'The GitHub repo is public.',
    run() {
      const errs = [];
      const patterns = [
        /ghp_[A-Za-z0-9]{30,}/, /github_pat_[A-Za-z0-9_]{30,}/, /vcp_[A-Za-z0-9]{20,}/, /sk-ant-[A-Za-z0-9_-]{20,}/,
        /AKIA[0-9A-Z]{16}/, /eyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
      ];
      let files;
      try { files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().split('\n').filter(Boolean); }
      catch { files = walk('.', () => true); }
      for (const f of files) {
        if (f === 'package-lock.json' || f.endsWith('.png') || !existsSync(join(ROOT, f))) continue;
        // A worktree's node_modules is a symlink to a directory (`node_modules/` in .gitignore only
        // matches a real directory, so git lists the link): skip links and directories (EISDIR).
        const st = lstatSync(join(ROOT, f));
        if (st.isSymbolicLink() || st.isDirectory()) continue;
        const src = readFileSync(join(ROOT, f), 'utf8');
        for (const p of patterns) if (p.test(src)) errs.push(`${f}: looks like a credential (${p.source.slice(0, 16)}…). Remove it and rotate the key.`);
      }
      return errs;
    },
  },
  {
    id: 'error-reporting',
    why: 'An uncaught exception in a function used to vanish into Vercel logs that nobody reads; every handler must record it (api/_lib/events.js) so the monitor can alert.',
    run() {
      return apiTopLevel().filter((f) => !/export default withErrors\('[\w-]+', handler\);/.test(read(`api/${f}`)))
        .map((f) => `api/${f}: export the handler as \`export default withErrors('<route>', handler);\` (import from ./_lib/events.js).`);
    },
  },
  {
    id: 'no-redacted-placeholders',
    why: 'Tool output redaction once wrote a literal "***" in place of a credential expression; the code looked fine and failed only against the real database (2026-11-19).',
    run() {
      const errs = [];
      for (const f of walk('api', (p) => p.endsWith('.js')).concat(walk('public/assets', (p) => p.endsWith('.js')))) {
        if (read(f).includes('***')) errs.push(`${f}: contains a literal "***" (a redacted value). Rebuild the expression from source, never from tool output.`);
      }
      return errs;
    },
  },
  {
    id: 'root-markdown',
    why: 'Stale agent plan/result docs get copied as "established patterns" (Lauren Tan, "stop agents from writing unsolicited Markdown").',
    run() {
      const allowed = new Set(['README.md', 'CLAUDE.md']);
      const extra = readdirSync(ROOT).filter((f) => f.endsWith('.md') && !allowed.has(f));
      return extra.length ? [`root has unexpected Markdown: ${extra.join(', ')}. Put finished plans/results in docs/history/ or outside the repo.`] : [];
    },
  },
  {
    id: 'claude-md-size',
    why: 'Prose is the least reliable layer; rules that can be checks belong in this file or eslint.config.js.',
    run() {
      const src = read('CLAUDE.md');
      const n = src.split('\n').length;
      return n > 90 || src.length > 7000
        ? [`CLAUDE.md is ${n} lines / ${src.length} chars (max 90 / 7000). Move history to docs/history/ and turn enforceable rules into checks.`]
        : [];
    },
  },
  {
    id: 'mcp-pack-complete',
    why: 'L8 (adversarial review, 2026-12-02): npm publish from a clean checkout shipped 2 files -- dist/ is gitignored and nothing built it first (no prepack/prepare script), and mcp/package.json\'s "files" listed a README.md that never existed, so bin.mdshare pointed at a missing file. Nothing caught it: CI never touched mcp/, and the dist-drift test (tests/agents-page.test.mjs) only runs when dist/ happens to already exist.',
    run() {
      const errs = [];
      const pkg = JSON.parse(read('mcp/package.json'));
      if (!pkg.scripts || !/\btsc\b/.test(pkg.scripts.prepack || '')) {
        errs.push('mcp/package.json: no "prepack" script that runs tsc -- `npm publish`/`npm pack` from a clean checkout (dist/ is gitignored) would ship without dist/.');
      }
      for (const f of pkg.files || []) {
        const p = f.replace(/\/$/, '');
        // dist/ is gitignored and only exists after a build -- the prepack check above is what
        // guarantees it exists at PACK time, not at every commit; everything else "files" lists
        // must exist right now (that is exactly how README.md went missing unnoticed).
        if (p === 'dist') continue;
        if (!exists(`mcp/${p}`)) errs.push(`mcp/package.json: "files" lists "${f}", but mcp/${f} does not exist.`);
      }
      return errs;
    },
  },
  {
    id: 'video-deps-isolated',
    why: 'diagram-motion-2026-12-10 (Riley approved /v/3oNUK8g12q): Remotion videos must not put Remotion or React into the web app\'s or mdshare-cli\'s dependencies, nor into any CLI entrypoint\'s imports -- they are installed on demand into their own runtime folder (`mdshare-cli video --setup`, mcp/video/package.json), so the zero-dependency CLI commands and every Vercel build stay light and a missing runtime only affects `video`.',
    run() {
      const errs = [];
      const banned = (name) => name === 'remotion' || name === 'react' || name === 'react-dom' || name.startsWith('@remotion/');
      for (const f of ['package.json', 'mcp/package.json']) {
        if (!exists(f)) continue;
        const pkg = JSON.parse(read(f));
        for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
          for (const d of Object.keys(pkg[k] || {})) if (banned(d)) errs.push(`${f} lists "${d}" in ${k}. Remotion/React belong only in mcp/video/package.json (installed by \`mdshare-cli video --setup\`), never in the app or CLI dependencies.`);
        }
      }
      if (!exists('mcp/video/package.json')) errs.push('mcp/video/package.json is missing: the Remotion templates need their own package.json.');
      for (const dir of ['mcp/bin', 'mcp/lib', 'mcp/src', 'api', 'public/assets']) {
        for (const f of walk(dir, (x) => /\.(m?js|ts)$/.test(x))) {
          lines(f).forEach((l, i) => {
            if (isCommentLine(l)) return;
            if (/^\s*(import|export)\b[^'"]*\bfrom\s+['"](remotion|react|react-dom|@remotion\/[^'"]*)['"]/.test(l) || /^\s*import\s+['"](remotion|react|react-dom|@remotion\/[^'"]*)['"]/.test(l)) {
              errs.push(`${f}:${i + 1}: static import of Remotion/React. Only mcp/video/** may import them; the CLI reaches them through the runtime folder (spawn render.mjs).`);
            }
          });
        }
      }
      return errs;
    },
  },
  {
    id: 'motion-island-safe',
    why: 'motion-block-2026-12-10 (Riley approved): the `:::motion` player is an island, not part of the page. (1) Only blocks.js may name the bundle, and only inside loadMotionIsland() called from hydrate(): a page-wide <script> would put ~200 KB of Remotion/React on every page. (2) The island and the templates it reuses must never build HTML from document text (innerHTML, dangerouslySetInnerHTML, eval, new Function): block data is untrusted Markdown and React draws it as text nodes only. (3) The committed bundle must be the one the sources produce (cd motion-island && npm run build).',
    run() {
      const errs = [];
      const have = (f) => exists(f);
      for (const dir of ['api', 'public/assets']) {
        for (const f of walk(dir, (x) => /\.(m?js|html)$/.test(x))) {
          if (f.endsWith('public/assets/blocks.js')) continue;
          lines(f).forEach((l, i) => { if (/motion-island/.test(l)) errs.push(`${f}:${i + 1}: names the :::motion island. Only public/assets/blocks.js (loadMotionIsland, called from hydrate) may load it; a page-wide loader would ship the Player to every page.`); });
        }
      }
      if (have('public/assets/blocks.js')) {
        const b = read('public/assets/blocks.js');
        if ((b.match(/loadMotionIsland\(/g) || []).length !== 2 || !/hydrate\(\) \{[\s\S]{0,400}loadMotionIsland\(\)/.test(b)) errs.push('public/assets/blocks.js: loadMotionIsland() must be defined once and called only from the <mdshare-motion> hydrate() (lazy: when the block nears the viewport).');
      }
      for (const dir of ['motion-island/src', 'mcp/video/src']) {
        if (!have(dir)) continue;
        for (const f of walk(dir, (x) => /\.(jsx?|mjs)$/.test(x))) {
          lines(f).forEach((l, i) => {
            if (isCommentLine(l)) return;
            if (/dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML|\beval\s*\(|new\s+Function\s*\(|document\.write/.test(l)) errs.push(`${f}:${i + 1}: builds HTML or code from data. The :::motion island must draw document text as React text nodes only (labels are untrusted Markdown).`);
          });
        }
      }
      if (have('public/vendor/motion-island.manifest.json')) {
        // same recipe as motion-island/hash.mjs (sourceHash): sorted src + mcp/video/src files, then package.json
        const h = createHash('sha256');
        const files = [...walk('motion-island/src', (x) => /\.(jsx?|mjs)$/.test(x) && !/render\.mjs$/.test(x)).sort(), ...walk('mcp/video/src', (x) => /\.(jsx?|mjs)$/.test(x) && !/render\.mjs$/.test(x)).sort(), 'motion-island/package.json'];
        for (const f of files) { h.update(f); h.update('\0'); h.update(readFileSync(join(ROOT, f))); h.update('\0'); }
        const m = JSON.parse(read('public/vendor/motion-island.manifest.json'));
        if (m.sourceSha256 !== h.digest('hex')) errs.push('public/vendor/motion-island-*.js is stale: mcp/video/src or motion-island/src changed after the last build. Run `cd motion-island && npm run build` and commit the bundle + manifest.');
      } else errs.push('public/vendor/motion-island.manifest.json is missing: build the island (cd motion-island && npm run build).');
      return errs;
    },
  },
  {
    id: 'license-split',
    why: '2026-12-04 (Riley approved /v/cwniY0KxiC): mcp/ (the published agent-facing npm package) stays MIT; everything else moves to FSL-1.1-MIT, forward-only. A mismatch here would silently relicense the wrong half, or drop the notice that already-published code stays MIT and that forked third-party code keeps its own licence.',
    run() {
      const errs = [];
      if (!exists('mcp/LICENSE')) {
        errs.push('mcp/LICENSE is missing -- the published mdshare npm package (MCP server + CLI) must ship its own MIT LICENSE file.');
      } else {
        const t = read('mcp/LICENSE');
        if (!/MIT License/.test(t) || !/Riley Lin/.test(t)) errs.push('mcp/LICENSE must be the MIT license text, (c) Riley Lin.');
      }
      if (!exists('LICENSE')) {
        errs.push('root LICENSE is missing.');
      } else {
        const t = read('LICENSE');
        if (!/Functional Source License/.test(t) || !/FSL-1\.1-MIT/.test(t)) errs.push('root LICENSE must contain the Functional Source License, Version 1.1, MIT Future License (FSL-1.1-MIT) text.');
        if (!/mcp\/LICENSE/.test(t) || !/stays MIT|stay MIT/.test(t)) errs.push('root LICENSE must carry a header note that mcp/ stays MIT.');
        if (!/stays MIT forever|stay MIT forever/.test(t)) errs.push('root LICENSE must say that every commit published before the licence split stays MIT forever.');
      }
      if (!exists('docs/third-party/plannotator.md')) {
        errs.push('docs/third-party/plannotator.md is missing -- third-party fork notices (MIT/Apache-2.0) must stay indexed regardless of this repo\'s own licence.');
      } else if (!/keeps its own original licence|stays under the original licence|regardless of (which licence covers the rest of mdshare|this split)/.test(read('docs/third-party/plannotator.md'))) {
        errs.push('docs/third-party/plannotator.md must say the forked pieces keep their own original licence regardless of mdshare\'s own licence.');
      }
      if (exists('package.json')) {
        const pkg = JSON.parse(read('package.json'));
        if (pkg.license !== 'FSL-1.1-MIT' && pkg.license !== 'SEE LICENSE IN LICENSE') errs.push(`package.json "license" is "${pkg.license}" -- expected "FSL-1.1-MIT" (its registered SPDX id) or "SEE LICENSE IN LICENSE".`);
      }
      if (exists('mcp/package.json')) {
        const pkg = JSON.parse(read('mcp/package.json'));
        if (pkg.license !== 'MIT') errs.push(`mcp/package.json "license" is "${pkg.license}" -- expected "MIT".`);
      }
      return errs;
    },
  },
  {
    id: 'diagram-recipe-no-hardcoded-colours',
    why: 'Diagram recipes (diagram-motion-2026-12-10): a Mermaid diagram must take its colours and fonts from the skin\'s design tokens. A colour literal in the recipe code (render.js @diagram-recipe region) or a colour/font name in a DIAGRAM_RECIPES entry looks wrong in the other skins, in dark mode and under the press shell\'s redefined tokens.',
    run() {
      if (!exists('public/assets/render.js')) return []; // partial checkout without public/
      const errs = [];
      const src = read('public/assets/render.js');
      const a = src.indexOf('// @diagram-recipe:begin'), b = src.indexOf('// @diagram-recipe:end');
      if (a < 0 || b < a) return ['public/assets/render.js: the `// @diagram-recipe:begin` ... `// @diagram-recipe:end` region is missing; keep the recipe code between those markers so this check can see it.'];
      const region = src.slice(a, b).split('\n');
      // Every non-comment line is scanned whole (a `//` inside a string must not hide a literal), so keep
      // comments on their own lines in this region.
      const NAMED = /(['"`])\s*(?:red|green|blue|black|white|gr[ae]y|orange|yellow|purple|pink|brown|cyan|magenta|navy|teal|crimson|gold|silver|maroon|olive|lime|aqua|coral|salmon|indigo|violet|tomato)\s*\1/i;
      const FN = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix|color)\(/;
      const TRIPLET = /\[\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\]/g;
      region.forEach((l, i) => {
        if (isCommentLine(l)) return;
        const triplets = [...l.matchAll(TRIPLET)].filter((t) => ![t[1], t[2], t[3]].every((v) => v === '0') && ![t[1], t[2], t[3]].every((v) => v === '255'));
        if (/#[0-9a-fA-F]{3,8}\b/.test(l) || FN.test(l) || NAMED.test(l) || /['"]#['"]\s*\+\s*['"`\d]/.test(l) || triplets.length) errs.push(`public/assets/render.js (recipe region, +${i + 1}): colour literal \`${l.trim().slice(0, 80)}\` (read it from a skin token; only [0, 0, 0] / [255, 255, 255] fallbacks are allowed)`);
      });
      if (exists('api/_lib/contract.js')) {
        const c = read('api/_lib/contract.js');
        const m = /export const DIAGRAM_RECIPES = \{([\s\S]*?)\n\};/.exec(c);
        if (!m) errs.push('api/_lib/contract.js: DIAGRAM_RECIPES is missing.');
        else {
          if (/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix|color)\(/.test(m[1]) || NAMED.test(m[1])) errs.push('api/_lib/contract.js: DIAGRAM_RECIPES holds a colour literal; recipes name tokens and derive colours from the skin.');
          for (const f of m[1].matchAll(/\b(?:text|title|small):\s*(['"`])(.*?)\1/g)) if (!['sans', 'serif', 'head', 'mono'].includes(f[2])) errs.push(`api/_lib/contract.js: DIAGRAM_RECIPES font "${f[2]}" must be a font token (sans | serif | head | mono), not a font name.`);
        }
      }
      return errs;
    },
  },
  {
    id: 'oauth-secrets-hashed',
    why: 'Remote MCP (2026-12-10): an OAuth access token, refresh token or authorization code is a credential. A leaked database must not hand out sessions, so only SHA-256 digests are stored: migrations may not define a raw-secret column, and every token_hash / refresh_hash / prev_refresh_hash / code_hash value written by the OAuth code is sha256Hex(...) or a previously hashed value.',
    run() {
      const errs = [];
      for (const f of walk('migrations', (n) => n.endsWith('.sql'))) {
        lines(f).forEach((l, i) => {
          if (/^\s*--/.test(l)) return;
          if (/\b(access_token|refresh_token|client_secret|authorization_code|auth_code|code|secret|token)\s+(text|varchar|bytea)\b/i.test(l) && /oauth|refresh/i.test(read(f))) errs.push(`${f}:${i + 1}: a raw-secret column (${l.trim()}); store only the SHA-256 digest in a *_hash column.`);
        });
      }
      for (const f of ['api/_lib/oauth.js', 'api/_lib/agent-tokens.js']) {
        if (!exists(f)) { errs.push(`${f} is missing.`); continue; }
        lines(f).forEach((l, i) => {
          if (isCommentLine(l)) return;
          const m = /\b(token_hash|refresh_hash|code_hash)\s*:\s*(.+?)(?:,|\s*\}|$)/.exec(l);
          if (m && !/^(sha256Hex\(|hash\b|row\.|newHash|refresh\.hash)/.test(m[2].trim())) errs.push(`${f}:${i + 1}: ${m[1]} must be written as sha256Hex(<secret>), never the secret itself ("${l.trim()}").`);
          if (/\b(access_token|refresh_token|authorization_code)\s*:/.test(l) && /insertOwned|patchOwned|request\(/.test(l)) errs.push(`${f}:${i + 1}: a raw OAuth secret is passed to the database layer ("${l.trim()}").`);
        });
      }
      return errs;
    },
  },
  {
    id: 'oauth-redirect-exact',
    why: 'Remote MCP (2026-12-10): the authorization endpoint redirects the browser, so a redirect target that is not an exact, registered URI is an open redirect (and a code leak). Every redirect goes through redirectTo(), which only receives the registered URI returned by checkAuthRequest(), and registration refuses everything but https / loopback http.',
    run() {
      const errs = [];
      const F = 'api/_lib/oauth.js';
      if (!exists(F)) return [`${F} is missing.`];
      const src = read(F);
      const code = src.split('\n').filter((l) => !isCommentLine(l)).join('\n');
      if ((code.match(/setHeader\('Location'/g) || []).length !== 1 || !/function redirectTo\(req, res, redirectUri, params\) \{[\s\S]*?setHeader\('Location'/.test(code)) errs.push(`${F}: exactly one Location header, set inside redirectTo(req, res, redirectUri, params).`);
      for (const m of code.matchAll(/redirectTo\(req, res, ([^,]+),/g)) if (!/^c\.redirectUri$/.test(m[1].trim()) && !/^redirectUri$/.test(m[1].trim())) errs.push(`${F}: redirectTo() may only be given the validated c.redirectUri, got ${m[1].trim()}.`);
      if (!/client\.redirect_uris\.some\(\(u\) => equalStrings\(u, redirectUri\)\)/.test(code)) errs.push(`${F}: checkAuthRequest() must compare redirect_uri to the client's registered URIs with exact string equality (equalStrings).`);
      if (!/function validRedirectUri\(value\)/.test(code) || !/u\.protocol === 'https:'/.test(code) || !/LOOPBACK\.has\(u\.hostname\)/.test(code)) errs.push(`${F}: validRedirectUri() accepts only https URLs and http on a loopback host.`);
      const a = code.indexOf('async function checkAuthRequest');
      const fatal = code.indexOf("return { fatal", a);
      const later = code.indexOf("const fail = (error, description)", a);
      if (a < 0 || fatal < 0 || later < 0 || fatal > later) errs.push(`${F}: checkAuthRequest() validates the client and redirect_uri (a fatal, never redirected, error) BEFORE any error that is redirected.`);
      return errs;
    },
  },
  {
    id: 'oauth-consent-csrf',
    why: 'Remote MCP (2026-12-10): approving an app is a state-changing request made with the user\'s cookie, so it must not be forgeable from another site. The consent POST checks the Origin (sameOrigin), the signed ticket bound to this user (verifyTicket) and only then writes the authorization code; the consent page may not be framed.',
    run() {
      const errs = [];
      const F = 'api/_lib/oauth.js';
      if (!exists(F)) return [`${F} is missing.`];
      const src = read(F);
      const m = /async function authorizePost\(req, res\) \{\n([\s\S]*?)\n\}/.exec(src);
      if (!m) return [`${F}: authorizePost() is missing.`];
      const body = m[1];
      const at = (re) => body.search(re);
      const o = at(/sameOrigin\(req\)/), t = at(/verifyTicket\(TICKET_LABEL/), u = at(/t\.uid !== me\.uid/), w = at(/insertOwned\('mdshare_oauth_codes'/);
      if (o < 0 || t < 0 || u < 0 || w < 0 || !(o < t && t < w && u < w)) errs.push(`${F}: authorizePost() must check sameOrigin(req), verifyTicket(TICKET_LABEL, ...) and t.uid !== me.uid BEFORE insertOwned('mdshare_oauth_codes', ...).`);
      if (!/exp: Math\.floor\(Date\.now\(\) \/ 1000\) \+ TICKET_TTL_SECONDS/.test(src) || !/t\.exp < Math\.floor\(Date\.now\(\) \/ 1000\)/.test(body)) errs.push(`${F}: the consent ticket expires (TICKET_TTL_SECONDS) and authorizePost() refuses an expired one.`);
      if (!/frame-ancestors 'none'/.test(src) || !/X-Frame-Options', 'DENY'/.test(src)) errs.push(`${F}: the consent page must not be frameable (CSP frame-ancestors 'none' and X-Frame-Options DENY).`);
      if (!/const posted = \[\]\.concat\(p\.scope \?\? \[\]\)/.test(body) || /\bc\.requested\b/.test(body.slice(body.indexOf('const posted')))) errs.push(`${F}: the granted scopes are the boxes the user ticked (p.scope), never what the app requested (c.requested).`);
      return errs;
    },
  },
  {
    id: 'oauth-pkce-s256',
    why: 'Remote MCP (2026-12-10): authorization codes are bearer credentials in a URL. PKCE with S256 is mandatory (the MCP spec requires it; `plain` offers no protection when the challenge is observed): the authorization endpoint refuses a missing challenge or any method but S256, the token endpoint verifies the verifier with a constant-time compare, and the metadata advertises S256 only.',
    run() {
      const errs = [];
      const F = 'api/_lib/oauth.js';
      if (!exists(F)) return [`${F} is missing.`];
      const code = read(F).split('\n').filter((l) => !isCommentLine(l)).join('\n');
      if (!/code_challenge_methods_supported: \['S256'\]/.test(code)) errs.push(`${F}: metadata must advertise code_challenge_methods_supported: ['S256'] and nothing else.`);
      if (!/one\(p\.code_challenge_method\) !== 'S256'/.test(code) || !/\^\[A-Za-z0-9_-\]\{43\}\$/.test(code)) errs.push(`${F}: the authorization endpoint must require code_challenge_method S256 and a 43-character challenge.`);
      if (!/equalStrings\(b64urlSha256\(verifier\), row\.code_challenge\)/.test(code)) errs.push(`${F}: the token endpoint must compare base64url(SHA-256(code_verifier)) to the stored challenge with equalStrings (constant time).`);
      if (/['"]plain['"]/.test(code)) errs.push(`${F}: the 'plain' PKCE method must not appear.`);
      if (!/used_at=is\.null/.test(code)) errs.push(`${F}: redeeming a code must be one conditional update (used_at=is.null) so a second redemption cannot succeed.`);
      return errs;
    },
  },
  {
    id: 'mcp-bearer-only',
    why: 'Remote MCP (2026-12-10): POST /mcp is a public endpoint that acts as the caller. It authenticates by Authorization: Bearer only (an agent token or an OAuth access token), never by cookie (a visited web page could ride a browser session), never anonymously; the in-process handlers it calls get the bearer token and no cookie; and an Origin allow-list guards browsers.',
    run() {
      const errs = [];
      const F = 'api/_lib/mcp-remote.js';
      if (!exists(F)) return [`${F} is missing.`];
      const code = read(F).split('\n').filter((l) => !isCommentLine(l)).join('\n');
      if (/\b(sessionOwner|ownerOf|sessionUid|checkAuthAndRefresh|isAuthenticated)\b/.test(code)) errs.push(`${F}: /mcp must not use cookie sessions (sessionOwner/ownerOf/sessionUid/checkAuthAndRefresh/isAuthenticated); it is bearer-only.`);
      if (/\bcookie\b/i.test(code.replace(/cookies: \{\}/g, ''))) errs.push(`${F}: never forward or read a cookie in the MCP endpoint.`);
      const h = /export default async function handleMcp\(req, res\) \{\n([\s\S]*)\n\}/.exec(code);
      if (!h) errs.push(`${F}: handleMcp(req, res) is missing.`);
      else {
        const b = h[1];
        const o = b.search(/originAllowed\(req\)/), p = b.search(/parseBearer\(req\)/), r = b.search(/resolveAgentToken\(req\)/), d = b.search(/dispatch\(req, body/);
        if (o < 0 || p < 0 || r < 0 || d < 0 || !(o < p && p < r && r < d)) errs.push(`${F}: handleMcp() checks originAllowed(req), parseBearer(req) and resolveAgentToken(req) before dispatch().`);
        if (!/send\(res, 401, [\s\S]*?'WWW-Authenticate': challenge\(req\)/.test(b) || !/!auth\.valid\) return send\(res, 401/.test(b)) errs.push(`${F}: a missing or invalid token is a 401 with WWW-Authenticate: challenge(req) (resource_metadata), never anonymous access.`);
      }
      if (!/\.\.\.clientAddressHeaders\(origReq\)/.test(code) || !/authorization: `Bearer \$\{token\}`/.test(code)) errs.push(`${F}: the in-process request carries the caller's bearer token and address (clientAddressHeaders) and nothing else of theirs.`);
      if (/\.\.\.\s*origReq(\.headers)?\b|Object\.assign\([^)]*origReq|\borigReq\.headers\s*[,)}]|headers:\s*origReq/.test(code)) errs.push(`${F}: never spread or pass the caller's headers (origReq.headers) to an in-process handler; copy only the names in FORWARDED.`);
      if (!/const FORWARDED = \['user-agent', 'host'\];/.test(code) || !/for \(const h of FORWARDED\) if \(origReq\.headers\?\.\[h\]\) headers\[h\] = origReq\.headers\[h\];/.test(code)) errs.push(`${F}: shimRequest() copies only the FORWARDED allow-list (user-agent, host) from the caller's headers.`);
      return errs;
    },
  },
  {
    id: 'oauth-no-session-minting',
    why: 'Remote MCP (2026-12-10): a token with documents:write can ask api/auth.js for an entry link, which is a full browser session (every scope, including creating more tokens). An app connected through OAuth must never be able to do that, or the consent screen\'s scope choice means nothing.',
    run() {
      const errs = [];
      const src = read('api/auth.js');
      const m = /async function rotateEntryLink\(req, res\) \{\n([\s\S]*?)\n\}/.exec(src);
      if (!m) return ['api/auth.js: rotateEntryLink() is missing.'];
      const a = m[1].search(/agentAuth\.present && agentAuth\.oauth\) return res\.status\(403\)/), b = m[1].search(/const me = ownerOf\(req, res, agentAuth\)/);
      if (a < 0 || b < 0 || a > b) errs.push('api/auth.js: rotateEntryLink() refuses an OAuth-connected token (agentAuth.oauth -> 403) before it resolves the owner.');
      if (!/oauth: !!row\.oauthClientId/.test(read('api/_lib/agent-tokens.js'))) errs.push('api/_lib/agent-tokens.js: resolveAgentToken() reports oauth: !!row.oauthClientId.');
      return errs;
    },
  },
  {
    id: 'mcp-one-tool-table',
    why: 'Remote MCP (2026-12-10): the stdio server (`npx mdshare`) and the hosted endpoint must expose the same tools. The table and its implementation live once, in mcp/src/tools-core.js; tools.ts and api/_lib/mcp-remote.js only wrap it, and /mcp is routed through api/auth.js by rewrites (no thirteenth function).',
    run() {
      const errs = [];
      const core = 'mcp/src/tools-core.js';
      if (!exists(core)) return [`${core} is missing: the one definition of the MCP tools.`];
      if (!/export const TOOLS = \[/.test(read(core)) || !/export async function callTool\(toolName, args, ctx\)/.test(read(core))) errs.push(`${core}: must export TOOLS and callTool(toolName, args, ctx).`);
      if (/\bprocess\.env\b|from ["']fs["']/.test(read(core).split('\n').filter((l) => !isCommentLine(l)).join('\n'))) errs.push(`${core}: no process.env or fs here; the transports build the context (tools.ts from the environment, mcp-remote.js per request).`);
      for (const f of ['mcp/src/tools.ts', 'api/_lib/mcp-remote.js']) {
        if (!exists(f)) { errs.push(`${f} is missing.`); continue; }
        const t = read(f);
        if (!/tools-core\.js/.test(t)) errs.push(`${f}: import the tool table from tools-core.js.`);
        if (/inputSchema/.test(t)) errs.push(`${f}: defines a tool schema; tools are defined only in ${core}.`);
      }
      const v = JSON.parse(read('vercel.json'));
      const want = { '/mcp': '/api/auth?mcp=1', '/oauth/register': '/api/auth?oauth=register', '/oauth/authorize': '/api/auth?oauth=authorize', '/oauth/token': '/api/auth?oauth=token', '/oauth/revoke': '/api/auth?oauth=revoke', '/.well-known/oauth-protected-resource': '/api/auth?oauth=prm', '/.well-known/oauth-protected-resource/mcp': '/api/auth?oauth=prm', '/.well-known/oauth-authorization-server': '/api/auth?oauth=as' };
      for (const [src, dest] of Object.entries(want)) if (!(v.rewrites || []).some((r) => r.source === src && r.destination === dest)) errs.push(`vercel.json: rewrite ${src} -> ${dest} is missing (remote MCP routes through api/auth.js, not a new function).`);
      return errs;
    },
  },
  {
    id: 'image-spend-guarded',
    why: 'Server-side images (2026-12-11) spend real money on every call. All provider calls and downloads live in api/_lib/image-gen.js; a job (and its quota unit) is created only by the atomic startImageJob(); a provider-supplied URL is fetched only after the host allow-list and never through a redirect; only user #1 is unlimited; the provider key stays in the environment and out of logs.',
    run() {
      const errs = [];
      const F = 'api/_lib/image-gen.js';
      if (!exists(F)) return [`${F} is missing: the one place that calls the image provider.`];
      const src = read(F);
      const code = src.split('\n').filter((l) => !isCommentLine(l)).join('\n');
      // 1. The provider key, hosts and job table are named nowhere else a request can reach.
      for (const g of apiFiles()) {
        if (g === F) continue;
        lines(g).forEach((l, i) => {
          if (isCommentLine(l)) return;
          if (/MONID_API_KEY|api\.monid\.ai|sfs\.monid\.ai|MDSHARE_MONID_BASE/.test(l)) errs.push(`${g}:${i + 1}: the image provider's key/host belongs only in ${F} ("${l.trim()}").`);
          if (/mdshare_image_jobs/.test(l) && g !== 'api/_lib/tenant.js') errs.push(`${g}:${i + 1}: the image job table is touched only by ${F} and tenant.js ("${l.trim()}").`);
        });
      }
      for (const g of walk('mcp', (f) => /\.(m?js|ts)$/.test(f) && !/node_modules|[\\/]dist[\\/]/.test(f)).concat(walk('public', (f) => /\.js$/.test(f)))) {
        if (/MONID_API_KEY/.test(read(g))) errs.push(`${g}: MONID_API_KEY must never reach client-side or package code.`);
      }
      // 2. Exactly two outbound fetches here: the Monid call (no redirects) and the image download (allow-listed, no redirects).
      const fetches = code.match(/\bfetch\(/g) || [];
      if (fetches.length !== 2) errs.push(`${F}: exactly two fetch() calls are allowed (monidFetch and downloadImage), found ${fetches.length}.`);
      if (!/await fetch\(`\$\{monidBase\(\)\}\$\{path\}`[\s\S]{0,500}?redirect: 'error'/.test(code)) errs.push(`${F}: monidFetch() must fetch only monidBase()+path with redirect: 'error'.`);
      if (!/const u = allowedImageUrl\(url\);\s*\n\s*if \(!u\) return \{ error: 'url_not_allowed' \};[\s\S]{0,200}?fetch\(u\.href, \{ redirect: 'manual'/.test(code)) errs.push(`${F}: downloadImage() must run allowedImageUrl() first and fetch with redirect: 'manual' (a provider-supplied URL is never followed blindly: SSRF).`);
      if (!/const MONID_FILE_HOST = 'sfs\.monid\.ai';/.test(code) || !/const ALIBABA_HOST = \/\^dashscope\[a-z0-9-\]\*\\\.\(\?:\[a-z0-9-\]\+\\\.\)\*aliyuncs\\\.com\$\/;/.test(code) || !/u\.protocol !== 'https:' \|\| u\.username \|\| u\.password \|\| u\.port/.test(code)) errs.push(`${F}: allowedImageUrl() keeps the host allow-list (sfs.monid.ai, dashscope*.aliyuncs.com) and refuses http, credentials and ports.`);
      if (!/if \(!process\.env\.MDSHARE_MONID_BASE\) return null;/.test(code)) errs.push(`${F}: the test-only extra download host exists only while MDSHARE_MONID_BASE is set.`);
      // 3. Quota: the job row is created only by the atomic reservation, never by a plain insert; the cap is never lifted for non-owners.
      if (!/startImageJob\(uid,/.test(code)) errs.push(`${F}: a job is created only through startImageJob() (the atomic quota reservation).`);
      if (/insertOwned\(|insertManyOwned\(/.test(code.replace(/storeGeneratedImage/g, ''))) errs.push(`${F}: no direct inserts here; jobs come from startImageJob(), media from storeGeneratedImage().`);
      if (!/const maxMonth = owner \? null : monthlyLimit\(\);/.test(code) || !/const owner = uid === SITE_OWNER_UID;/.test(code)) errs.push(`${F}: only user #1 has an unlimited monthly quota: const maxMonth = owner ? null : monthlyLimit().`);
      if (!/const maxDay = owner \? ownerDailyLimit\(\) : monthlyLimit\(\);/.test(code)) errs.push(`${F}: every user, user #1 included, has a daily ceiling (the runaway-cost rail).`);
      const mig = walk('migrations', (f) => f.endsWith('.sql')).map((f) => read(f)).join('\n');
      if (!/IF p_max_month IS NULL AND p_owner <> 1 THEN\s+RAISE EXCEPTION/.test(mig)) errs.push('migrations: mdshare_start_image_job must refuse an unlimited monthly cap for anyone but user 1.');
      if (!/function startImageJob/.test(read('api/_lib/tenant.js')) || !/maxMonth === null && uid !== SITE_OWNER_UID/.test(read('api/_lib/tenant.js'))) errs.push('api/_lib/tenant.js: startImageJob() refuses maxMonth null for anyone but user #1.');
      // 4. The key never leaves the Authorization header, and nothing here logs.
      if ((code.match(/\$\{key\}/g) || []).length !== 1 || !/Authorization: `Bearer \$\{key\}`/.test(code)) errs.push(`${F}: the provider key is used once, in monidFetch()'s Authorization header, and nowhere else.`);
      if (/\bconsole\.\w+\(/.test(code)) errs.push(`${F}: no console output here (a prompt, a URL or the key must not reach logs); record an event instead.`);
      if (/process\.env\.MONID_API_KEY/.test(code.replace(/const key = process\.env\.MONID_API_KEY;|!{1,2}process\.env\.MONID_API_KEY|if \(process\.env\.MONID_API_KEY\)/g, ''))) errs.push(`${F}: MONID_API_KEY is read only to build the header and to check it is set.`);
      return errs;
    },
  },
  {
    id: 'paid-calls-through-ledger',
    why: 'Launch P4 (2026-12-11): no outside user may make mdshare spend unbounded money. Every outbound call to a paid provider reserves its estimated cost in the spend ledger (api/_lib/spend.js -> migration 035 mdshare_reserve_spend: per-user daily cap, one global daily budget, user #1 exempt) BEFORE it is sent; openaiRequest() is the only function that names the provider and it reserves, then fetches.',
    run() {
      const errs = [];
      const F = 'api/_lib/spend.js';
      if (!exists(F)) return [`${F} is missing: the one gate every paid provider call passes.`];
      const code = (f) => read(f).split('\n').filter((l) => !isCommentLine(l)).join('\n');
      const src = code(F);
      // 1. spend.js: one fetch(), inside openaiRequest(), after the reservation.
      const fetches = src.match(/\bfetch\(/g) || [];
      if (fetches.length !== 1) errs.push(`${F}: exactly one fetch() (inside openaiRequest), found ${fetches.length}. A second outbound call is a second unledgered paid path.`);
      const fn = (/export async function openaiRequest\([^)]*\) \{\n([\s\S]*?)\n\}/.exec(src) || [])[1] || '';
      const reserveAt = fn.indexOf('await reserveSpend(me, feature,');
      const fetchAt = fn.indexOf('fetch(');
      if (!fn || reserveAt < 0 || fetchAt < 0 || reserveAt > fetchAt) errs.push(`${F}: openaiRequest() must \`await reserveSpend(me, feature, ...)\` BEFORE it calls fetch(): the cost is reserved, then spent.`);
      if (!/const out = await ledgerReserve\(uidOf\(me\), feature, estMicro, userDailyCap\(feature\), dailyCapMicro\(\)\);/.test(src)) errs.push(`${F}: reserveSpend() asks the ledger with the principal's own uid, the feature's per-user cap and dailyCapMicro() (no caller-supplied limits).`);
      if (!/if \(out\.code === 1\) \{\n\s*throw new Refused\(429,/.test(src) || !/if \(out\.code === 2\) \{\n\s*throw new Refused\(429,/.test(src)) errs.push(`${F}: a per-user refusal (code 1) and a global-budget refusal (code 2) are both a 429 Refused.`);
      if (!/Math\.round\(\(positiveNumber\(process\.env\.MDSHARE_DAILY_SPEND_CAP_USD\) \?\? DEFAULT_DAILY_SPEND_CAP_USD\) \* 1e6\)/.test(src) || !/DEFAULT_DAILY_SPEND_CAP_USD = 5;/.test(src)) errs.push(`${F}: the daily budget is MDSHARE_DAILY_SPEND_CAP_USD, default 5, and a missing/zero/garbage value is the default, never "no cap".`);
      if (/\bSITE_OWNER_UID\b|\bisAdmin\b|(?:\buid|\bowner_?[iI]d|\buidOf\([^)]*\))\s*[!=]==?\s*1\b/.test(src)) errs.push(`${F}: user #1's exemption lives only in the SQL function (p_owner <> 1); the app never decides who is exempt.`);
      const FEATURES = [...((/export const FEATURES = \{([\s\S]*?)\n\};/.exec(src) || [])[1] || '').matchAll(/\n {2}(\w+): \{ label: '[^']+', userDaily: (\d+) \}/g)];
      if (!FEATURES.length || FEATURES.some((m) => !(Number(m[2]) >= 1))) errs.push(`${F}: every FEATURES entry has a label and a positive userDaily cap.`);
      const featureNames = FEATURES.map((m) => m[1]);
      // 2. Nobody else names the provider; no other module may call it behind the ledger's back.
      for (const f of apiFiles()) {
        if (f === F) continue;
        const text = code(f);
        for (const m of text.matchAll(/api\.openai\.com|OPENAI_BASE_URL|OPENAI_API_KEY/g)) errs.push(`${f}: names the OpenAI host/key (${m[0]}); call openaiRequest()/openaiConfigured() from ${F} instead, so the call is reserved in the spend ledger first.`);
        for (const m of text.matchAll(/\bfetch\(\s*[`'"]https?:\/\/[^`'"$]*/g)) errs.push(`${f}: fetch() to a literal external URL (${m[0].replace(/\s+/g, ' ')}). A paid provider goes through ${F} (reserveSpend before the call); a free one needs this check's author to allow it.`);
        for (const m of text.matchAll(/\bopenaiRequest\(\s*[\w.]+\s*,\s*'([^']*)'/g)) if (!featureNames.includes(m[1])) errs.push(`${f}: openaiRequest(..., '${m[1]}') names a feature that is not in FEATURES (${featureNames.join(', ')}); add it with a per-user daily cap.`);
      }
      // 3. Images (agent/server-image): once api/_lib/image-gen.js exists it must reserve before it calls the image provider.
      const img = 'api/_lib/image-gen.js';
      if (exists(img) && !/\breserveSpend\(/.test(code(img))) errs.push(`${img}: image generation is a paid provider call; it must \`await reserveSpend(me, 'image', estimateMicro...)\` from ${F} before the first provider request (add 'image' to FEATURES).`);
      // 4. The SQL function: global lock, owner exemption by id, per-user cap, global budget, trip once.
      const mig = walk('migrations', (f) => f.endsWith('.sql')).map((f) => read(f)).join('\n');
      const body = (/CREATE FUNCTION public\.mdshare_reserve_spend\([\s\S]*?\$body\$([\s\S]*?)\$body\$/.exec(mig) || [])[1] || '';
      if (!body) errs.push('migrations: mdshare_reserve_spend (migration 035) is missing.');
      else {
        if (!/pg_advisory_xact_lock\(hashtext\('mdshare_reserve_spend'\)::bigint\);/.test(body)) errs.push('migrations: mdshare_reserve_spend takes ONE global advisory lock, so concurrent callers cannot overshoot the budget.');
        if (!/IF p_owner <> 1 THEN/.test(body)) errs.push('migrations: mdshare_reserve_spend exempts exactly user #1 (IF p_owner <> 1) from the caps.');
        if (!/v_tripped OR v_total \+ p_est_micro > p_cap_micro/.test(body)) errs.push('migrations: mdshare_reserve_spend refuses a call that would pass the global budget (v_total + p_est_micro > p_cap_micro) and everything after the day tripped.');
        if (!/WHERE u\.calls < p_user_max/.test(body)) errs.push('migrations: mdshare_reserve_spend counts per-user calls atomically and only while under p_user_max.');
        if (!/v_total >= p_cap_micro AND NOT v_tripped/.test(body)) errs.push('migrations: mdshare_reserve_spend trips the day when the budget is reached, not only when it is exceeded.');
        if ((body.match(/ON CONFLICT \(day\) DO NOTHING;\s*GET DIAGNOSTICS v_rows = ROW_COUNT;\s*v_first := v_rows > 0;/g) || []).length !== 2 || (body.match(/INSERT INTO mdshare_spend_trip/g) || []).length !== 2) errs.push('migrations: the trip row is inserted once per day and only that insert reports first_trip (one alert per day).');
      }
      return errs;
    },
  },
  {
    id: 'bounded-text-regex',
    why: 'Red-team 2026-12-11: `![alt](url)` / `[text](url)` regexes with an unbounded `[^\\]]*`, `[^)]*` or `[^)\\s]+` are quadratic or cubic on `![![![...` (6 KB held a function for 15 s, 100 KB for minutes) and ran on EVERY publish (lint, tagging, embedding), including anonymous ones; so were `\\s*\\|\\s*` and `(\\s*·\\s*){2,}` on a long whitespace run. Bound the repeat (`[^\\]]{0,500}`, `[^)]{0,2000}`) and keep the pieces unambiguous; tests/redos-budget.test.mjs times every text function at 100 KB.',
    run() {
      const errs = [];
      const BAD = [
        [/\[\^\\\]\][*+](?!\?)/, 'an unbounded `[^\\]]*`/`[^\\]]+`'],
        [/\[\^\)\\?s?\][*+]/, 'an unbounded `[^)]*`/`[^)\\s]+`'],
        [/\\s\*\\\|\\s\*/, '`\\s*\\|\\s*`'],
        [/\(\\s\*·\\s\*\)\{/, '`(\\s*·\\s*){n,}`'],
      ];
      for (const f of apiFiles()) {
        lines(f).forEach((l, i) => {
          if (isCommentLine(l)) return;
          const code = l.replace(/\/\/ .*$/, '');
          for (const [re, what] of BAD) if (re.test(code)) errs.push(`${f}:${i + 1}: ${what} in a regex over text; bound it (see why).`);
        });
      }
      return errs;
    },
  },
  {
    id: 'abuse-reports-safe',
    why: 'Launch P2 (2026-12-11): anyone can file a report on a public page, and three distinct reporters unpublish it, so the path must stay narrow. Only tenant.js and api/_lib/abuse.js name the table; unpublishing goes through pin.js patchVisibility (the Share toggle\'s own write), never a second is_public write; the intake rate-limits by client address and stores a keyed hash, never the address; the form page runs no script; the Report link is only for a public page and a non-owner; and only the owner\'s session reads or acts on reports.',
    run() {
      const errs = [];
      const F = 'api/_lib/abuse.js', T = 'api/_lib/tenant.js';
      if (!exists(F)) return [`${F} is missing.`];
      const code = (f) => read(f).split('\n').filter((l) => !isCommentLine(l)).join('\n');
      for (const f of apiFiles()) if (f !== T && f !== F && /mdshare_abuse_reports/.test(code(f))) errs.push(`${f}: the abuse table is named only in ${T} (the abuse functions) and ${F}.`);
      const a = code(F);
      if (/mdshare_abuse_reports/.test(a)) errs.push(`${F}: go through the tenant.js abuse functions (addAbuseReport, abuseReportsForDoc, abuseReportsFromIp, openAbuseReports, abuseReportById, settleAbuseReports, withdrawAbuseReport), not the table.`);
      if (!/import \{ patchVisibility \} from '\.\.\/pin\.js';/.test(a) || !/return patchVisibility\(table, rowOwner\(row\), id, \{ is_public: false \}\);/.test(a)) errs.push(`${F}: unpublishDoc() must end with \`return patchVisibility(table, rowOwner(row), id, { is_public: false });\` (api/pin.js, scoped to that one document's own owner).`);
      if (/\b(patchOwned|insertOwned|deleteOwned|insertManyOwned|fetch)\(/.test(a)) errs.push(`${F}: no direct writes or fetches; use the named tenant.js functions and patchVisibility.`);
      a.split('\n').forEach((l, i) => { if (/\bis_public\b/.test(l) && !/is_public (?:===|!==) true|isPublic === true|patchVisibility\(table, rowOwner\(row\), id, \{ is_public: false \}\)|select|readForView/.test(l) && !/'is_public,expires_at'/.test(l)) errs.push(`${F}:${i + 1}: is_public is only ever read here or set to false through patchVisibility ("${l.trim()}").`); });
      if (!/rateLimiter\(/.test(a) || !/REPORT_LIMIT\.check\(clientIp\(req\)\)/.test(a)) errs.push(`${F}: the report intake must call REPORT_LIMIT.check(clientIp(req)).`);
      if (!/keyedHash\('abuse-ip', ipKey\(clientIp\(req\)\)\)/.test(a)) errs.push(`${F}: the reporter is stored only as keyedHash('abuse-ip', ipKey(clientIp(req))), never the address.`);
      if (/ip_hash:(?!\s*ipHash\b)/.test(a) || /\bip:\s/.test(a)) errs.push(`${F}: a report row carries ip_hash: ipHash only; no raw address field.`);
      const form = (/function formPage\([^)]*\) \{\n([\s\S]*?)\n\}/.exec(a) || [])[1] || '';
      if (!form || /<script|<iframe|https?:\/\//i.test(form)) errs.push(`${F}: the report form page loads no script, frame or third-party URL.`);
      const links = (/export function docFooterLinks\([^)]*\) \{\n([\s\S]*?)\n\}/.exec(a) || [])[1] || '';
      if (!/isPublic === true && !owner/.test(links)) errs.push(`${F}: docFooterLinks() shows Report only when \`isPublic === true && !owner\`.`);
      if (!/if \(crossSite\(req\)\) return done\(403/.test(a)) errs.push(`${F}: fileReport() refuses a browser post from another site first (crossSite(req) -> 403), or a page elsewhere could turn its visitors into distinct reporters.`);
      if (!/reportable\(req, res, kind, body\.id\)/.test(a) || !/row\.is_public !== true \|\| viewerOwns\(row, req, res\)/.test(a)) errs.push(`${F}: a report is accepted only for a public, visible document the reporter does not own (reportable()).`);
      const t = read(T);
      for (const fn of ['openAbuseReports', 'abuseReportById']) if (!new RegExp(`export async function ${fn}\\(me[^)]*\\) \\{\\n\\s*if \\(!isAdmin\\(me\\)\\) throw new Refused\\(403`).test(t)) errs.push(`${T}: ${fn}() starts with \`if (!isAdmin(me)) throw new Refused(403, ...)\` (only user #1's session reads reports).`);
      if (!/export async function settleAbuseReports\(actor, kind, docId, status\) \{[\s\S]*?actor === 'auto' \? status !== 'auto_unpublished' : \(!isAdmin\(actor\)/.test(t)) errs.push(`${T}: settleAbuseReports() accepts only the owner's session or the 'auto' threshold, and 'auto' may only set auto_unpublished.`);
      if (/addAbuseReport[\s\S]{0,200}insertOwned\(ABUSE, (?!ANON_CREATE)/.test(t)) errs.push(`${T}: addAbuseReport() inserts through the insert-only anonymous principal (ANON_CREATE), which can write and never read.`);
      const au = read('api/auth.js');
      const act = (/async function abuseAction\(req, res, body, act\) \{\n([\s\S]*?)\n\}/.exec(au) || [])[1] || '';
      if (!/^\s*const me = sessionOwner\(req, res\);\n\s*if \(!isAdmin\(me\)\) return res\.status\(me \? 403 : 401\)/.test(act)) errs.push("api/auth.js: abuseAction() starts with `const me = sessionOwner(req, res); if (!isAdmin(me)) return res.status(me ? 403 : 401)...` (the owner's session, not a token).");
      for (const f of apiFiles()) lines(f).forEach((l, i) => { if (!isCommentLine(l) && !/^import /.test(l) && /\b(takedownReport|dismissReport)\b/.test(l) && f !== 'api/auth.js' && f !== F) errs.push(`${f}:${i + 1}: takedownReport/dismissReport only from api/auth.js abuseAction().`); });
      const render = code('api/render.js');
      if (!/req\.query\.kind === 'report'\) return reportRoute\(req, res\)/.test(render)) errs.push('api/render.js: /report is served by reportRoute (no thirteenth function).');
      return errs;
    },
  },
];

let failed = 0;
for (const c of checks) {
  let errs;
  try { errs = c.run(); } catch (e) { errs = [`check crashed: ${e.message}`]; }
  if (errs.length) {
    failed += errs.length;
    console.log(`✗ ${c.id} — ${c.why}`);
    for (const e of errs) console.log(`    ${e}`);
  } else {
    console.log(`✓ ${c.id}`);
  }
}
console.log(failed ? `\n${failed} invariant violation(s) in ${relative(process.cwd(), ROOT) || '.'}` : `\nall ${checks.length} invariants hold`);
process.exit(failed ? 1 : 0);
