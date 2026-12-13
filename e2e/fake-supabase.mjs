// e2e/fake-supabase.mjs
//
// A tiny in-memory HTTP server implementing exactly the PostgREST subset that mdshare's api/*.js
// files actually use (verified by reading every `fetch(`${SUPABASE_URL}/rest/v1/...`)` call in
// api/** and api/_lib/**). No real network, no real Supabase — pure Node http + an in-memory Map
// per table, fresh on every startFakeSupabase() call.
//
// Supported shapes (see E2E-PLAN.md for the full list this was derived from):
//   GET    /rest/v1/<table>?select=...&id=eq.<id>                                (single row)
//   GET    /rest/v1/<table>?select=...&token_hash=eq.<hash>                      (token lookup)
//   GET    /rest/v1/<table>?select=...&or=(expires_at.gt.<iso>,pinned.eq.true)
//            &[or=(col.ilike.*term*,...)]&order=<col.dir[,col.dir]>&limit=N[&offset=N]
//   POST   /rest/v1/<table>                      (insert one row, or an array of rows for a bulk
//            insert -- api/_lib/tenant.js insertManyOwned, batch clean 2026-12-01; Prefer:
//            return=minimal|representation)
//   PATCH  /rest/v1/<table>?id=eq.<id>[&revoked_at=is.null]  (partial update; also doc_id=eq., id=in.())
//   GET    ...&<col>=in.(a,b,c)  &<col>=gte.<iso>                (activity tables, migration 009)
//   DELETE /rest/v1/<table>?id=eq.<id>
//   POST   /rest/v1/rpc/mdshare_search_owned {p_owner, q, lim, skip}   (migrations 011 + 013; same
//            semantics as the SQL; a call without an integer p_owner is a 404 like PostgREST's PGRST202)
//   POST   /rest/v1/rpc/mdshare_semantic_search_owned {p_owner, q_embedding, lim, exclude_ids}
//            (migration 020, v0.1 fix round: cosine distance over mdshare_doc_embeddings, same
//            p_owner-404 convention as mdshare_search_owned above)
//   GET    ...&or=(id.in.(a,b),root_id.in.(a,b),translation_of.eq.x)  &collection=not.is.null  (migration 012)
//   mdshare_users (migrations 013/014): GET/PATCH by id or entry_hash, POST with a generated id
//            (identity starting at 2; user #1 is seeded on every reset), POST rpc/mdshare_user_stats
//   POST   /rest/v1/rpc/mdshare_signup_user {p_label, p_entry_hash, p_max}  (migration 016: count users
//            with id > 1 and insert in one step -> the new id, or null when full)
//   POST   /rest/v1/rpc/mdshare_signup_gate {p_ip_hash, p_ip_max, p_global_max}  (migration 037: sliding-hour per-network
//            and global sign-up counts -> {code 0|1|2, retry_after, first_trip})
//   POST   /rest/v1/rpc/mdshare_reserve_doc {p_owner, p_max}  (migration 016: mdshare_quota_usage
//            (owner_id, day) n + 1 while n < p_max -> n, or null when full)
//   POST   /rest/v1/rpc/mdshare_reserve_skin_generate {p_owner, p_max, p_id}  (migration 017,
//            review fixes 2026-12-01: count mdshare_skin_generates in the last 24h, insert the
//            caller's row only while under p_max -> true, or false when full, no row inserted)
// Each rpc reads its body and then runs synchronously, so like the SQL (an advisory lock / one
// INSERT ... ON CONFLICT statement) concurrent calls can't interleave between the check and the write.
//
// Anything that doesn't match one of the above shapes gets a 501 naming the unmatched
// method+path+query, so a harness gap is loud (visible in report.json / terminal) instead of a
// silently-wrong response.
import http from 'node:http';

// Migration 013: every user table has owner_id. A seeded row defaults to user #1 (what the
// migration's DEFAULT 1 backfilled); an insert from the app must name its owner explicitly
// (api/_lib/tenant.js insertOwned always does), so a code path that forgets is a loud 400 here.
const PK_UNIQUE_TABLES = ['mdshare_doc_structure'];
// Non-PK UNIQUE constraints under test (migration 027's (owner_id, source_question_key) partial
// index, adversarial review F7, 2026-12-04: two concurrent proposeRules() calls -- an owner click
// racing a rules:propose token -- raced the application-level check-then-insert and created 3
// duplicate rows). `cols`: the columns the real index covers; `partial(row)`: true when a row
// participates (mirrors the index's own `WHERE source_question_key IS NOT NULL` -- a row that
// doesn't participate, e.g. a seeded rule with no question_key, never conflicts with anything).
const UNIQUE_CONSTRAINTS = {
  // migration 034: one pending-or-ready image job per (owner, cache_key).
  mdshare_image_jobs: [{ name: 'mdshare_image_jobs_cache_uniq', cols: ['owner_id', 'cache_key'], partial: (r) => r.status === 'pending' || r.status === 'ready' }],
  mdshare_rules: [{ name: 'mdshare_rules_owner_qkey_uniq', cols: ['owner_id', 'source_question_key'], partial: (r) => r.source_question_key != null }],
};
function uniqueConstraintViolation(table, newRows, existingRows) {
  const constraints = UNIQUE_CONSTRAINTS[table] || [];
  for (const c of constraints) {
    const seen = new Set();
    for (const r of existingRows) {
      if (c.partial && !c.partial(r)) continue;
      seen.add(c.cols.map((k) => r[k]).join('\u0000'));
    }
    for (const r of newRows) {
      if (c.partial && !c.partial(r)) continue;
      const key = c.cols.map((k) => r[k]).join('\u0000');
      if (seen.has(key)) return { code: '23505', message: `duplicate key value violates unique constraint "${c.name}"` };
      seen.add(key);
    }
  }
  return null;
}
const OWNER_TABLES = ['mdshare_pastes', 'mdshare_diagrams', 'mdshare_archify', 'mdshare_agent_tokens', 'mdshare_events', 'mdshare_reads', 'mdshare_feedback', 'mdshare_skins', 'mdshare_skin_generates', 'mdshare_topics', 'mdshare_doc_topics', 'mdshare_doc_embeddings', 'mdshare_doc_structure', 'mdshare_structure_generates', 'mdshare_quiz_results', 'mdshare_rules', 'mdshare_inline_cards', 'mdshare_inline_card_generates', 'mdshare_media', 'mdshare_oauth_codes', 'mdshare_image_jobs'];
// mdshare_users (013) is the accounts table itself: no owner_id, ids from an identity.
// mdshare_oauth_clients (033) is a registry with no owner_id, like mdshare_users.
const KNOWN_TABLES = [...OWNER_TABLES, 'mdshare_users', 'mdshare_oauth_clients'];
// User #1, the owner, as migrations 013 + 014 leave it (quotas NULL = unlimited, G2).
const OWNER_USER = () => ({ id: 1, created_at: '2026-11-27T07:58:07.865Z', label: 'owner', entry_hash: null, disabled: false, quota_docs_per_day: null, quota_bytes: null, sessions_valid_after: null });

// Column defaults mirroring migrations/001-009 *.sql. Only applied to a field the insert body did
// not already set (the app always sets most of these explicitly on create; this only covers what
// a real Postgres DEFAULT would silently fill in).
const TABLE_DEFAULTS = {
  mdshare_pastes: () => ({ owner_id: 1, is_public: false, pinned: false, created_at: new Date().toISOString(), created_by_token: null, title: null, parent_id: null, root_id: null, version_no: null, origin: null, lang: null, translation_of: null, collection: null, doc_kind: null, style_meta: null }),
  mdshare_diagrams: () => ({ owner_id: 1, is_public: false, pinned: false, created_at: new Date().toISOString(), created_by_token: null, markdown: null }),
  mdshare_archify: () => ({ owner_id: 1, is_public: false, pinned: false, created_at: new Date().toISOString(), created_by_token: null, ir: null, markdown: null }),
  mdshare_agent_tokens: () => ({ owner_id: 1, created_at: new Date().toISOString(), revoked_at: null, last_used_at: null, scopes: null, expires_at: null, oauth_client_id: null, refresh_family: null, refresh_hash: null, refresh_expires_at: null }),
  // remote MCP (migration 033)
  mdshare_oauth_clients: () => ({ created_at: new Date().toISOString(), last_used_at: null }),
  mdshare_oauth_codes: () => ({ owner_id: 1, created_at: new Date().toISOString(), used_at: null, token_id: null, replayed_at: null, resource: null }),
  mdshare_events: () => ({ owner_id: 1, created_at: new Date().toISOString(), detail: null, commit: null }),
  mdshare_reads: () => ({ owner_id: 1, first_opened_at: new Date().toISOString(), last_opened_at: new Date().toISOString(), open_count: 0, max_scroll: 0, active_seconds: 0, archived_at: null }),
  mdshare_feedback: () => ({ owner_id: 1, created_at: new Date().toISOString(), status: 'open', resolved_in: null, resolved_at: null, quote: null, note: null, context: null }),
  mdshare_skins: () => ({ owner_id: 1, created_at: new Date().toISOString() }),
  mdshare_skin_generates: () => ({ owner_id: 1, created_at: new Date().toISOString() }),
  mdshare_topics: () => ({ owner_id: 1, created_at: new Date().toISOString(), is_seed: false }),
  mdshare_doc_topics: () => ({ owner_id: 1, created_at: new Date().toISOString(), confidence: 1, source: 'llm' }),
  mdshare_doc_embeddings: () => ({ owner_id: 1, created_at: new Date().toISOString(), model: 'text-embedding-3-small' }),
  mdshare_doc_structure: () => ({ owner_id: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), prompt: null, concepts: [], quiz: [], events: [], schema_version: 1 }),
  mdshare_structure_generates: () => ({ owner_id: 1, created_at: new Date().toISOString() }),
  mdshare_quiz_results: () => ({ owner_id: 1, created_at: new Date().toISOString(), answers: [], prompt: null }),
  mdshare_rules: () => ({ owner_id: 1, created_at: new Date().toISOString(), scope: 'global', sync_to_agents: false, status: 'proposed', source_feedback_ids: [], source_question_key: null, approved_at: null, retired_at: null, last_read_at: null, read_count: 0, violation_count: 0 }),
  mdshare_inline_cards: () => ({ owner_id: 1, anchor_heading: null, question: null, answer: null, previous_answer: null, source: 'builtin', model: null, status: 'ok', vote: null, is_public: false, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
  mdshare_inline_card_generates: () => ({ owner_id: 1, created_at: new Date().toISOString() }),
  // media-2026-12-09 (migration 031): mirrors the real table's defaults exactly.
  mdshare_media: () => ({ owner_id: 1, doc_id: null, width: null, height: null, duration_ms: null, sha256: null, status: 'pending', created_at: new Date().toISOString(), finalized_at: null }),
  // server-image-2026-12-11 (migration 034): mirrors the real table's defaults.
  mdshare_image_jobs: () => ({ owner_id: 1, status: 'pending', alt: null, doc_id: null, attempt: 1, run_id: null, cost_usd: 0, media_id: null, error_code: null, error_message: null, seconds: null, claim_at: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
  mdshare_users: () => ({ created_at: new Date().toISOString(), label: null, entry_hash: null, disabled: false, quota_docs_per_day: 200, quota_bytes: 524288, sessions_valid_after: null }),
};

class UnsupportedQueryError extends Error {}

function escapeRegExp(ch) {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// PostgREST ilike pattern -> RegExp. '*' is the wildcard (maps to SQL '%'); a backslash escapes
// the character after it literally (matches api/_lib/catalog.js's escapeLikeWildcards, which
// backslash-escapes literal '%'/'_'/'\\' in the search term before this wildcard-wrapping step).
function ilikePatternToRegExp(pattern) {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\' && i + 1 < pattern.length) {
      out += escapeRegExp(pattern[i + 1]);
      i++;
      continue;
    }
    if (c === '*') {
      out += '.*';
      continue;
    }
    out += escapeRegExp(c);
  }
  return new RegExp(`^${out}$`, 'is');
}

function coerceEq(fieldVal, rawVal) {
  if (rawVal === 'true') return fieldVal === true;
  if (rawVal === 'false') return fieldVal === false;
  if (rawVal === 'null') return fieldVal === null || fieldVal === undefined;
  if (typeof fieldVal === 'number' && rawVal !== '' && !Number.isNaN(Number(rawVal))) {
    return fieldVal === Number(rawVal);
  }
  return String(fieldVal) === rawVal;
}

// Splits "col.op.value" on the first two dots (value itself may contain dots, e.g. ISO timestamps).
function parseConditionString(cond) {
  const i1 = cond.indexOf('.');
  if (i1 < 0) throw new UnsupportedQueryError(`malformed condition (no operator): ${cond}`);
  const col = cond.slice(0, i1);
  const rest = cond.slice(i1 + 1);
  const i2 = rest.indexOf('.');
  if (i2 < 0) throw new UnsupportedQueryError(`malformed condition (no value): ${cond}`);
  const op = rest.slice(0, i2);
  const val = rest.slice(i2 + 1);
  return { col, op, val };
}

// Range filters: numbers compare as numbers (version_no=gt.2), everything else as timestamps.
// A NULL column never satisfies a range filter, like SQL.
function compareRange(fieldVal, rawVal) {
  if (fieldVal === null || fieldVal === undefined) return NaN;
  if (typeof fieldVal === 'number') return fieldVal - Number(rawVal);
  return new Date(fieldVal).getTime() - new Date(rawVal).getTime();
}

function evalCondition(row, { col, op, val }) {
  switch (op) {
    case 'eq':
      return coerceEq(row[col], val);
    case 'neq':
      return !coerceEq(row[col], val);
    case 'is':
      return val === 'null' ? row[col] === null || row[col] === undefined : coerceEq(row[col], val);
    case 'not': {
      // not.<op>.<value>, e.g. collection=not.is.null
      const inner = parseConditionString(`${col}.${val}`);
      return !evalCondition(row, inner);
    }
    case 'gt':
      return compareRange(row[col], val) > 0;
    case 'gte':
      return compareRange(row[col], val) >= 0;
    case 'lt':
      return compareRange(row[col], val) < 0;
    case 'lte':
      return compareRange(row[col], val) <= 0;
    case 'ilike':
      return row[col] != null && ilikePatternToRegExp(val).test(String(row[col]));
    case 'in': {
      // in.(a,b,c) — values never contain commas or parens here (validated ids only).
      if (!val.startsWith('(') || !val.endsWith(')')) throw new UnsupportedQueryError(`malformed in.() list: ${val}`);
      const list = val.slice(1, -1).split(',').filter(Boolean);
      return list.some((v) => coerceEq(row[col], v));
    }
    default:
      throw new UnsupportedQueryError(`unsupported filter operator "${op}" on column "${col}"`);
  }
}

// Parses one `or=(cond,cond,...)` group into a list of {col,op,val}. Commas inside a nested
// in.(a,b) list belong to that list (migration 012's family queries); values themselves never
// contain commas or parens (validated ids, ISO timestamps, escaped search terms).
function parseOrGroup(group) {
  const trimmed = group.trim();
  const inner = trimmed.startsWith('(') && trimmed.endsWith(')') ? trimmed.slice(1, -1) : trimmed;
  const parts = [];
  let depth = 0, cur = '';
  for (const ch of inner) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts.map(parseConditionString);
}

function buildFilterFn(searchParams) {
  const andFns = [];
  for (const key of new Set(searchParams.keys())) {
    if (['select', 'order', 'limit', 'offset', 'or'].includes(key)) continue;
    const value = searchParams.get(key);
    const cond = parseConditionString(`${key}.${value}`);
    andFns.push((row) => evalCondition(row, cond));
  }
  for (const group of searchParams.getAll('or')) {
    const conds = parseOrGroup(group);
    andFns.push((row) => conds.some((c) => evalCondition(row, c)));
  }
  return (row) => andFns.every((fn) => fn(row));
}

function applyOrder(rows, orderParam) {
  if (!orderParam) return rows;
  const fields = orderParam.split(',').map((f) => {
    const [col, dir] = f.split('.');
    return { col, dir: dir || 'asc' };
  });
  const toSortVal = (v) => {
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v === null || v === undefined) return -Infinity;
    const asDate = Date.parse(v);
    if (!Number.isNaN(asDate) && typeof v === 'string' && /\d{4}-\d{2}-\d{2}/.test(v)) return asDate;
    if (typeof v === 'number') return v;
    return v;
  };
  return [...rows].sort((a, b) => {
    for (const { col, dir } of fields) {
      const av = toSortVal(a[col]);
      const bv = toSortVal(b[col]);
      let cmp = av < bv ? -1 : av > bv ? 1 : 0;
      if (dir === 'desc') cmp = -cmp;
      if (cmp !== 0) return cmp;
    }
    return 0;
  });
}

function project(row, selectParam) {
  if (!selectParam || selectParam === '*') return { ...row };
  const cols = selectParam.split(',');
  const out = {};
  for (const c of cols) out[c] = row[c] !== undefined ? row[c] : null;
  return out;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parsePrefer(req) {
  const header = req.headers['prefer'] || '';
  const parts = header.split(',').map((s) => s.trim());
  const ret = parts.find((p) => p.startsWith('return='));
  return { return: ret ? ret.slice('return='.length) : null };
}

// Default CHECK constraints, mirroring migrations 025-028 exactly (F1 adversarial review fix,
// 2026-12-06, doc-endings-2026-12-06/ADVERSARIAL-REVIEW.md): the fake now enforces, by default,
// every value-level CHECK the current migration set actually puts on these tables, so writing a
// value real Postgres would reject with 23514 fails here too, in every test that doesn't
// deliberately ask for an older schema state. Before this fix, the fake applied NO checks unless
// a test explicitly passed `checks: {...}` (two tests did, to model a PRE-migration state) --
// which is exactly why the F1 bug (an answer's `verdict` set to its own Intent, violating 025's
// `verdict` CHECK) passed `npm run verify`/`npm run e2e` while still 500ing on real production:
// nothing in the suite ever wrote a value against anything that behaves like Postgres actually
// does. A test that still needs to model an OLDER schema state (migration N applied, N+1 not)
// passes its own narrower `checks` for just the columns that differ in that state -- merged
// per-column OVER these defaults (mergeChecks below), so every other column still gets today's
// real constraint, matching the exact production state the test claims to model (see
// tests/feedback-ship-safety.test.mjs's PRE_025_OPTS and tests/feedback-draft-submit.test.mjs's
// PRE_026_OPTS for the pattern this generalizes).
const DEFAULT_CHECKS = {
  mdshare_feedback: {
    // 009 (original five) widened by 025 to add label/verdict/answer.
    kind: ['example', 'unclear', 'wrong', 'expand', 'note', 'label', 'verdict', 'answer'],
    // 025: the verdict bar's three buttons. NEVER an Intent id (F1's own bug) -- `card_intent`
    // (028) is its own column/check, never shares this one again.
    verdict: [null, 'approved', 'approved-with-notes', 'denied'],
    // 025: the four feedback origins, widened by 030 to add 'inline' (the inline-answer-card
    // signal row's own distinguishing value -- see api/_lib/activity.js's SOURCES comment).
    source: [null, 'page', 'chat', 'import', 'agent', 'inline'],
    // 026: draft added to the original three.
    status: ['draft', 'open', 'resolved', 'dismissed'],
    // 028: a :::question card's own declared Intent -- additive, nullable, its own enum.
    card_intent: [null, 'decision', 'improve', 'understanding', 'depth', 'rating', 'other'],
  },
  // 034: the job's status check.
  mdshare_image_jobs: {
    status: ['pending', 'ready', 'failed', 'stale', 'lost'],
  },
  mdshare_rules: {
    // 027.
    category: ['writing', 'communication', 'process', 'work'],
    status: ['proposed', 'active', 'retired'],
  },
};
// Per-table, per-column: a test's own `checks` wins over the default for any column it names;
// every OTHER column of that same table still gets the real, current default.
function mergeChecks(custom) {
  const out = {};
  for (const table of new Set([...Object.keys(DEFAULT_CHECKS), ...Object.keys(custom || {})])) {
    out[table] = { ...(DEFAULT_CHECKS[table] || {}), ...((custom || {})[table] || {}) };
  }
  return out;
}

export async function startFakeSupabase({ port = 0, unknownColumns = {}, checks: checksOpt = {}, missingTables = [] } = {}) {
  const checks = mergeChecks(checksOpt);
  /** @type {Record<string, any[]>} */
  const tables = Object.fromEntries(KNOWN_TABLES.map((t) => [t, []]));
  tables.mdshare_users.push(OWNER_USER());
  // Migration 016; reached only through rpc/mdshare_reserve_doc, never as a REST table.
  tables.mdshare_quota_usage = [];
  // Migration 035 (spend ledger); reached only through rpc/mdshare_reserve_spend and rpc/mdshare_spend_report.
  tables.mdshare_spend_feature_day = [];
  tables.mdshare_spend_user_day = [];
  tables.mdshare_spend_trip = [];
  // Migration 037 (sign-up gate); reached only through rpc/mdshare_signup_gate. `at` is epoch milliseconds (Date.now(), so a test can move the clock).
  tables.mdshare_signup_hits = [];
  tables.mdshare_signup_alerts = [];

  // H1 (adversarial review, 2026-12-02): `unknownColumns` lets a test simulate a column whose
  // migration hasn't actually run yet (`{ mdshare_pastes: ['style_meta'] }`) and prove the
  // application code degrades the way real PostgREST would, rather than this fake always
  // accepting any column name the app asks for. Real PostgREST answers an unknown column in a
  // select= with 400 code 42703, and an unknown KEY in an insert/PATCH body with 400 code
  // PGRST204 ("Could not find the '<col>' column of '<table>' in the schema cache") -- see
  // contract/c2a/ADVERSARIAL-REVIEW-C2A.md H1 for the exact bodies this mirrors. Empty by
  // default, so every existing test keeps seeing every column.
  function unknownColumnSelectError(table, col) {
    return { code: '42703', details: null, hint: null, message: `column ${table}.${col} does not exist` };
  }
  function unknownColumnWriteError(table, col) {
    return { code: 'PGRST204', details: null, hint: null, message: `Could not find the '${col}' column of '${table}' in the schema cache` };
  }

  // H1 (adversarial review fix, 2026-12-03): `checks` lets a test model a real Postgres CHECK
  // constraint PRECISELY (migration 009's `mdshare_feedback_kind_check`: kind IN ('example',
  // 'unclear', 'wrong', 'expand', 'note')) BEFORE a later migration (025) widens it --
  // `unknownColumns` above only models a column that doesn't exist yet, never a value the
  // column's own CHECK rejects once the column DOES exist. Without this, the fake accepted any
  // `kind` string the app sent, so tests/feedback-ship-safety.test.mjs's "pre-migration" claims
  // were never checked against anything that behaves like Postgres actually does -- the real
  // deploy-order failure (12 of 15 feedback shapes return 500 before 025 runs, adversarial
  // review H1) passed verify/e2e anyway. Shape: `{ <table>: { <column>: [<allowed values>] } }`;
  // `null` is never itself in the allowed list (009's `kind` is NOT NULL, same as every other
  // NOT NULL column these tables already enforce via TABLE_DEFAULTS), so a row missing the
  // column entirely still fails the same way a real NOT NULL violation would via a different,
  // pre-existing path. Returns PostgREST's real 23514 body (code, message naming the real
  // constraint name Postgres derives by default: `<table>_<column>_check`) -- the shape the
  // review's pg-migration.mjs/deploy-order.mjs probes captured against real Postgres (PGlite).
  function checkViolationError(table, column, value) {
    return { code: '23514', details: null, hint: null, message: `new row for relation "${table}" violates check constraint "${table}_${column}_check"` };
  }
  function checkViolation(table, row) {
    const cols = checks[table];
    if (!cols) return null;
    for (const column of Object.keys(cols)) {
      if (!Object.prototype.hasOwnProperty.call(row, column)) continue; // TABLE_DEFAULTS already fills it; nothing to check
      if (!cols[column].includes(row[column])) return checkViolationError(table, column, row[column]);
    }
    return null;
  }

  function handleGet(table, searchParams, res) {
    const selectCols = String(searchParams.get('select') || '').split(',');
    const badSelect = (unknownColumns[table] || []).find((c) => selectCols.includes(c));
    if (badSelect) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(unknownColumnSelectError(table, badSelect)));
      return;
    }
    const filterFn = buildFilterFn(searchParams);
    let rows = tables[table].filter(filterFn);
    rows = applyOrder(rows, searchParams.get('order'));
    const offset = searchParams.get('offset');
    const limit = searchParams.get('limit');
    if (offset) rows = rows.slice(Number(offset));
    if (limit) rows = rows.slice(0, Number(limit));
    const projected = rows.map((r) => project(r, searchParams.get('select')));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(projected));
  }

  async function handlePost(table, req, res) {
    const bodyText = await readBody(req);
    let body;
    try {
      body = JSON.parse(bodyText || '{}');
    } catch {
      throw new UnsupportedQueryError(`POST body was not valid JSON: ${bodyText.slice(0, 200)}`);
    }
    const bodies = Array.isArray(body) ? body : [body];
    const badWriteKey = (unknownColumns[table] || []).find((c) => bodies.some((b) => Object.prototype.hasOwnProperty.call(b, c)));
    if (badWriteKey) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(unknownColumnWriteError(table, badWriteKey)));
      return;
    }
    if (OWNER_TABLES.includes(table) && bodies.some((b) => !Object.prototype.hasOwnProperty.call(b, 'owner_id'))) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `fake-supabase: insert into ${table} without owner_id (the app must always set it, migration 013)` }));
      return;
    }
    const defaults = TABLE_DEFAULTS[table] ? TABLE_DEFAULTS[table]() : {};
    const rows = bodies.map((b) => ({ ...defaults, ...b }));
    // H1: a CHECK violation on any row in the batch refuses the whole insert, same as a real
    // single-statement multi-row INSERT would (Postgres checks every row before committing any).
    const violated = rows.map((r) => checkViolation(table, r)).find(Boolean);
    if (violated) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(violated));
      return;
    }
    if (table === 'mdshare_users') {
      // GENERATED BY DEFAULT AS IDENTITY (START WITH 2); entry_hash is UNIQUE. Never bulk-inserted
      // in practice (insertManyOwned refuses CONTENT_TABLES and mdshare_users isn't one anyway),
      // kept here only so a single-row mdshare_users POST (the real path) still works unchanged.
      for (const row of rows) {
        if (row.id === undefined) row.id = Math.max(1, ...tables.mdshare_users.map((u) => u.id)) + 1;
        if (row.entry_hash != null && tables.mdshare_users.some((u) => u.entry_hash === row.entry_hash)) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: '23505', message: 'duplicate key value violates unique constraint "mdshare_users_entry_hash_key"' }));
          return;
        }
        tables.mdshare_users.push(row);
      }
      const prefer = parsePrefer(req);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(prefer.return === 'representation' ? JSON.stringify(rows) : '');
      return;
    }
    // Primary-key uniqueness, as real Postgres enforces it, for tables whose concurrent-insert
    // handling is under test (adversarial review 2026-12-02 F3: two first generations racing on
    // the same document id).
    if (PK_UNIQUE_TABLES.includes(table) && rows.some((r, i) => r.id != null && (tables[table].some((t) => t.id === r.id) || rows.findIndex((x) => x.id === r.id) !== i))) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: '23505', message: `duplicate key value violates unique constraint "${table}_pkey"` }));
      return;
    }
    // Other UNIQUE constraints under test (see UNIQUE_CONSTRAINTS above).
    const uniqueViolation = uniqueConstraintViolation(table, rows, tables[table]);
    if (uniqueViolation) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(uniqueViolation));
      return;
    }
    tables[table].push(...rows);
    const prefer = parsePrefer(req);
    res.writeHead(201, { 'Content-Type': 'application/json' });
    if (prefer.return === 'representation') {
      res.end(JSON.stringify(rows));
    } else {
      res.end('');
    }
  }

  async function handlePatch(table, searchParams, req, res) {
    const bodyText = await readBody(req);
    let patch;
    try {
      patch = JSON.parse(bodyText || '{}');
    } catch {
      throw new UnsupportedQueryError(`PATCH body was not valid JSON: ${bodyText.slice(0, 200)}`);
    }
    const badPatchKey = (unknownColumns[table] || []).find((c) => Object.prototype.hasOwnProperty.call(patch, c));
    if (badPatchKey) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(unknownColumnWriteError(table, badPatchKey)));
      return;
    }
    // H1: a PATCH that would leave a row violating a CHECK constraint fails the same way -- a
    // PATCH changing `kind` to a new value while the old constraint is still in force.
    const patchViolation = checkViolation(table, patch);
    if (patchViolation) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(patchViolation));
      return;
    }
    const filterFn = buildFilterFn(searchParams);
    const matched = [];
    for (const row of tables[table]) {
      if (filterFn(row)) {
        Object.assign(row, patch);
        matched.push(row);
      }
    }
    const prefer = parsePrefer(req);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (prefer.return === 'representation') {
      res.end(JSON.stringify(matched));
    } else {
      res.end(matched.length ? JSON.stringify(matched) : '[]');
    }
  }

  function handleDelete(table, searchParams, res) {
    const filterFn = buildFilterFn(searchParams);
    const kept = [];
    const removed = [];
    for (const row of tables[table]) {
      if (filterFn(row)) removed.push(row);
      else kept.push(row);
    }
    tables[table] = kept;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(removed));
  }

  // Mirrors migrations/013 mdshare_search_owned (011's body + `owner_id = p_owner`): only p_owner's
  // rows; literal, case-insensitive substring of the trimmed q in
  // title or content (LIKE wildcards escaped there, so a plain includes() here); expired unkept
  // rows excluded; title matches first, then newest, then id; lim 1-50, skip 0-1000; an excerpt
  // window around the first match; total = all matching rows.
  // Mirrors migrations/014 mdshare_user_stats(): per user, counts only. Weeks are rolling 7 days.
  function userStats() {
    const now = Date.now();
    const DAY = 86400000;
    const ms = (v) => (v ? new Date(v).getTime() : NaN);
    const docs = ['mdshare_pastes', 'mdshare_diagrams', 'mdshare_archify'].flatMap((t) => tables[t]);
    return [...tables.mdshare_users].sort((a, b) => a.id - b.id).map((u) => {
      const mine = docs.filter((d) => d.owner_id === u.id);
      const reads = tables.mdshare_reads.filter((r) => r.owner_id === u.id);
      const toks = tables.mdshare_agent_tokens.filter((t) => t.owner_id === u.id);
      const times = [...mine.map((d) => ms(d.created_at)), ...reads.map((r) => ms(r.last_opened_at)), ...toks.map((t) => ms(t.last_used_at))].filter((n) => !Number.isNaN(n));
      return {
        user_id: u.id, label: u.label ?? null, created_at: u.created_at, disabled: u.disabled === true,
        docs_this_week: mine.filter((d) => ms(d.created_at) >= now - 7 * DAY).length,
        docs_last_week: mine.filter((d) => ms(d.created_at) >= now - 14 * DAY && ms(d.created_at) < now - 7 * DAY).length,
        docs_total: mine.length,
        opened_by_owner: reads.length,
        opened_this_week: reads.filter((r) => ms(r.last_opened_at) >= now - 7 * DAY).length,
        last_active: times.length ? new Date(Math.max(...times)).toISOString() : null,
      };
    });
  }

  function reserveSpendRpc(a, day) {
    const bad = !Number.isInteger(a.p_owner) || a.p_owner < 1 || typeof a.p_feature !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(a.p_feature)
      || !Number.isInteger(a.p_est_micro) || a.p_est_micro < 0 || a.p_est_micro > 100000000 || !Number.isInteger(a.p_user_max) || a.p_user_max <= 0 || !Number.isInteger(a.p_cap_micro) || a.p_cap_micro <= 0;
    if (bad) return { code: 3, first_trip: false };
    const feat = (feature) => {
      let f = tables.mdshare_spend_feature_day.find((r) => r.day === day && r.feature === feature);
      if (!f) { f = { day, feature, calls: 0, est_micro: 0, denied_user: 0, denied_global: 0 }; tables.mdshare_spend_feature_day.push(f); }
      return f;
    };
    const user = () => {
      let u = tables.mdshare_spend_user_day.find((r) => r.owner_id === a.p_owner && r.day === day && r.feature === a.p_feature);
      if (!u) { u = { owner_id: a.p_owner, day, feature: a.p_feature, calls: 0, est_micro: 0 }; tables.mdshare_spend_user_day.push(u); }
      return u;
    };
    let total = tables.mdshare_spend_feature_day.filter((r) => r.day === day).reduce((n, r) => n + r.est_micro, 0);
    const tripped = tables.mdshare_spend_trip.some((r) => r.day === day);
    let first = false;
    const trip = () => { tables.mdshare_spend_trip.push({ day, tripped_at: new Date(Date.now()).toISOString(), total_micro: total, cap_micro: a.p_cap_micro }); first = true; };
    if (a.p_owner !== 1) {
      if (tripped || total + a.p_est_micro > a.p_cap_micro) {
        if (!tripped) trip();
        feat(a.p_feature).denied_global += 1;
        return { code: 2, first_trip: first, total_micro: total, cap_micro: a.p_cap_micro };
      }
      const u = user();
      if (u.calls >= a.p_user_max) {
        feat(a.p_feature).denied_user += 1;
        return { code: 1, first_trip: false, max: a.p_user_max, total_micro: total, cap_micro: a.p_cap_micro };
      }
      u.calls += 1; u.est_micro += a.p_est_micro;
    } else {
      const u = user(); u.calls += 1; u.est_micro += a.p_est_micro;
    }
    const f = feat(a.p_feature); f.calls += 1; f.est_micro += a.p_est_micro;
    total += a.p_est_micro;
    if (total >= a.p_cap_micro && !tripped) trip();
    return { code: 0, first_trip: first, total_micro: total, cap_micro: a.p_cap_micro };
  }
  function spendReportRpc(day) {
    const feats = tables.mdshare_spend_feature_day.filter((r) => r.day === day);
    const byUser = new Map();
    for (const u of tables.mdshare_spend_user_day.filter((r) => r.day === day)) {
      const cur = byUser.get(u.owner_id) || { user_id: u.owner_id, calls: 0, est_micro: 0 };
      cur.calls += u.calls; cur.est_micro += u.est_micro; byUser.set(u.owner_id, cur);
    }
    const perDay = new Map();
    const from = new Date(Date.parse(`${day}T00:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10);
    for (const r of tables.mdshare_spend_feature_day.filter((x) => x.day >= from && x.day <= day)) perDay.set(r.day, (perDay.get(r.day) || 0) + r.est_micro);
    const trip = tables.mdshare_spend_trip.find((r) => r.day === day);
    return {
      day,
      total_micro: feats.reduce((n, r) => n + r.est_micro, 0),
      tripped_at: trip ? trip.tripped_at : null,
      features: [...feats].sort((x, y) => y.est_micro - x.est_micro || x.feature.localeCompare(y.feature)).map((f) => ({ feature: f.feature, calls: f.calls, est_micro: f.est_micro, denied_user: f.denied_user, denied_global: f.denied_global })),
      top_users: [...byUser.values()].sort((x, y) => y.est_micro - x.est_micro || x.user_id - y.user_id).slice(0, 10),
      recent_days: [...perDay.entries()].sort((x, y) => (x[0] < y[0] ? 1 : -1)).map(([d, est_micro]) => ({ day: d, est_micro })),
    };
  }

  async function handleRpc(name, req, res) {
    if (name === 'mdshare_signup_user' || name === 'mdshare_reserve_doc') {
      let args;
      try { args = JSON.parse((await readBody(req)) || '{}'); } catch { throw new UnsupportedQueryError('rpc body was not valid JSON'); }
      // From here to the response: no await, so this is atomic like the SQL.
      let out = null;
      if (name === 'mdshare_signup_user') {
        const taken = tables.mdshare_users.filter((u) => u.id > 1).length;
        if (Number.isInteger(args.p_max) && taken < args.p_max) {
          if (args.p_entry_hash != null && tables.mdshare_users.some((u) => u.entry_hash === args.p_entry_hash)) {
            res.writeHead(409, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ code: '23505', message: 'duplicate key value violates unique constraint "mdshare_users_entry_hash_key"' }));
            return;
          }
          const row = { ...TABLE_DEFAULTS.mdshare_users(), id: Math.max(1, ...tables.mdshare_users.map((u) => u.id)) + 1, label: args.p_label ?? null, entry_hash: args.p_entry_hash ?? null };
          tables.mdshare_users.push(row);
          out = row.id;
        }
      } else {
        const day = new Date().toISOString().slice(0, 10);
        if (Number.isInteger(args.p_max) && args.p_max > 0 && Number.isInteger(args.p_owner)) {
          let q = tables.mdshare_quota_usage.find((r) => r.owner_id === args.p_owner && r.day === day);
          if (!q) { q = { owner_id: args.p_owner, day, n: 1 }; tables.mdshare_quota_usage.push(q); out = 1; }
          else if (q.n < args.p_max) { q.n += 1; out = q.n; }
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
      return;
    }
    // migrations/037_signup_gate.sql mdshare_signup_gate(p_ip_hash, p_ip_max, p_global_max): the same logic as the SQL
    // (no await between the reads and the writes = the advisory lock), a sliding hour over Date.now().
    if (name === 'mdshare_signup_gate') {
      let args;
      try { args = JSON.parse((await readBody(req)) || '{}'); } catch { throw new UnsupportedQueryError('rpc body was not valid JSON'); }
      const now = Date.now();
      const since = now - 3600 * 1000;
      const reply = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (typeof args.p_ip_hash !== 'string' || !/^[0-9a-f]{64}$/.test(args.p_ip_hash) || !(args.p_ip_max > 0) || !(args.p_global_max > 0)) return reply({ code: 3, first_trip: false });
      const retry = (hits, over) => Math.max(1, Math.ceil((hits.sort((a, b) => a.at - b.at)[over].at + 3600 * 1000 - now) / 1000));
      const mine = tables.mdshare_signup_hits.filter((h) => h.ip_hash === args.p_ip_hash && h.at > since);
      if (mine.length >= args.p_ip_max) return reply({ code: 1, first_trip: false, retry_after: retry(mine, mine.length - args.p_ip_max) });
      const all = tables.mdshare_signup_hits.filter((h) => h.at > since);
      if (all.length >= args.p_global_max) {
        const hour = Math.floor(now / 3600000) * 3600000;
        const first = !tables.mdshare_signup_alerts.some((a) => a.hour_start === hour);
        if (first) tables.mdshare_signup_alerts.push({ hour_start: hour, hits: all.length, ceiling: args.p_global_max, alerted_at: now });
        return reply({ code: 2, first_trip: first, used: all.length, ceiling: args.p_global_max, retry_after: retry(all, all.length - args.p_global_max) });
      }
      tables.mdshare_signup_hits.push({ ip_hash: args.p_ip_hash, at: now });
      return reply({ code: 0, first_trip: false, used: all.length + 1, ceiling: args.p_global_max });
    }
    // migrations/035_spend_ledger.sql mdshare_reserve_spend(p_owner, p_feature, p_est_micro, p_user_max,
    // p_cap_micro) and mdshare_spend_report(p_day): the same logic as the SQL (one global lock = no
    // await between the reads and the writes, so concurrent fake calls cannot interleave), over the
    // UTC day of Date.now() so a test can move the clock with mock.timers.
    if (name === 'mdshare_reserve_spend' || name === 'mdshare_spend_report') {
      let args;
      try { args = JSON.parse((await readBody(req)) || '{}'); } catch { throw new UnsupportedQueryError('rpc body was not valid JSON'); }
      if ((missingTables || []).includes('mdshare_spend_feature_day')) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'PGRST202', details: null, hint: null, message: `Could not find the function public.${name} in the schema cache` }));
        return;
      }
      const today = () => new Date(Date.now()).toISOString().slice(0, 10);
      const out = name === 'mdshare_spend_report' ? spendReportRpc(args.p_day || today()) : reserveSpendRpc(args, today());
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
      return;
    }
    // migrations/017_skins.sql mdshare_reserve_skin_generate(p_owner, p_max, p_id): a rolling 24h
    // count of the owner's mdshare_skin_generates rows, then an insert, with NO await between the
    // count and the push — exactly like the real function's advisory-lock-then-count-then-insert,
    // so concurrent fake-supabase calls for the same owner can't interleave either (review fixes
    // 2026-12-01, MEDIUM-1: this is the fix for the proven 10-concurrent-callers-all-succeed race).
    if (name === 'mdshare_reserve_skin_generate') {
      let args;
      try { args = JSON.parse((await readBody(req)) || '{}'); } catch { throw new UnsupportedQueryError('rpc body was not valid JSON'); }
      let allowed = false;
      if (Number.isInteger(args.p_owner) && Number.isInteger(args.p_max) && args.p_max > 0 && typeof args.p_id === 'string' && args.p_id) {
        const since = Date.now() - 24 * 3600 * 1000;
        const used = tables.mdshare_skin_generates.filter((r) => r.owner_id === args.p_owner && new Date(r.created_at).getTime() >= since).length;
        if (used < args.p_max) {
          tables.mdshare_skin_generates.push({ id: args.p_id, owner_id: args.p_owner, created_at: new Date().toISOString() });
          allowed = true;
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(allowed));
      return;
    }
    // migrations/021_reading_modes.sql mdshare_reserve_structure_generate(p_owner, p_max, p_id):
    // the same shape as mdshare_reserve_skin_generate just above, over mdshare_structure_generates.
    if (name === 'mdshare_reserve_structure_generate') {
      let args;
      try { args = JSON.parse((await readBody(req)) || '{}'); } catch { throw new UnsupportedQueryError('rpc body was not valid JSON'); }
      let allowed = false;
      if (Number.isInteger(args.p_owner) && Number.isInteger(args.p_max) && args.p_max > 0 && typeof args.p_id === 'string' && args.p_id) {
        const since = Date.now() - 24 * 3600 * 1000;
        const used = tables.mdshare_structure_generates.filter((r) => r.owner_id === args.p_owner && new Date(r.created_at).getTime() >= since).length;
        if (used < args.p_max) {
          tables.mdshare_structure_generates.push({ id: args.p_id, owner_id: args.p_owner, created_at: new Date().toISOString() });
          allowed = true;
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(allowed));
      return;
    }
    // migrations/030_inline_cards.sql mdshare_reserve_inline_card_generate(p_owner, p_max_day,
    // p_max_month, p_id) (F10 fix, 2026-12-07): ONE atomic check over BOTH the daily and monthly
    // counters (never two separate reads), `count(*)`-style, synchronous with no `await` between
    // read and write so concurrent fake calls can't interleave either -- same reasoning as every
    // other reserve_* rpc above. Returns an integer: 0 = reserved, 1 = daily cap hit, 2 = monthly
    // cap hit (never a boolean -- the caller needs to tell the two apart for its error message).
    if (name === 'mdshare_reserve_inline_card_generate') {
      // Pre-migration simulation (api/_lib/inline-cards.js's own isMissingTableError/
      // isMissingFunctionError fallback, F10 fix 2026-12-07): this RPC's SQL body reads AND
      // writes mdshare_inline_card_generates directly, so a real Postgres call against a
      // database where that table doesn't exist yet would fail the same way any other query
      // against a missing table does -- simulate that here (PGRST205-shaped, the same code
      // isMissingTableError() already matches) rather than silently succeeding, now that the
      // DAILY+MONTHLY check is ONE atomic call with no separate plain SELECT in front of it to
      // catch this first.
      if ((missingTables || []).includes('mdshare_inline_card_generates')) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'PGRST205', details: null, hint: null, message: "Could not find the table 'public.mdshare_inline_card_generates' in the schema cache" }));
        return;
      }
      let args;
      try { args = JSON.parse((await readBody(req)) || '{}'); } catch { throw new UnsupportedQueryError('rpc body was not valid JSON'); }
      let code = 1;
      if (Number.isInteger(args.p_owner) && Number.isInteger(args.p_max_day) && args.p_max_day > 0 && Number.isInteger(args.p_max_month) && args.p_max_month > 0 && typeof args.p_id === 'string' && args.p_id) {
        const sinceMonth = Date.now() - 30 * 24 * 3600 * 1000;
        const usedMonth = tables.mdshare_inline_card_generates.filter((r) => r.owner_id === args.p_owner && new Date(r.created_at).getTime() >= sinceMonth).length;
        if (usedMonth >= args.p_max_month) {
          code = 2;
        } else {
          const sinceDay = Date.now() - 24 * 3600 * 1000;
          const usedDay = tables.mdshare_inline_card_generates.filter((r) => r.owner_id === args.p_owner && new Date(r.created_at).getTime() >= sinceDay).length;
          if (usedDay >= args.p_max_day) {
            code = 1;
          } else {
            tables.mdshare_inline_card_generates.push({ id: args.p_id, owner_id: args.p_owner, created_at: new Date().toISOString() });
            code = 0;
          }
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(code));
      return;
    }
    // migrations/024_style_atomic.sql mdshare_patch_style_meta(p_owner, p_id, p_set, p_clears)
    // (L2, 2026-12-02): the atomic jsonb merge `style_meta = (style_meta || p_set) - p_clears`,
    // done here with no `await` between the read and the write so two "concurrent" fake calls
    // for the same row can't interleave either, same reasoning as the skin-generate rpc above.
    // Returns the row's style_meta AFTER the merge, or null when p_id/p_owner match no row.
    if (name === 'mdshare_patch_style_meta') {
      let args;
      try { args = JSON.parse((await readBody(req)) || '{}'); } catch { throw new UnsupportedQueryError('rpc body was not valid JSON'); }
      // Mirrors reality: this function's SQL body references mdshare_pastes.style_meta directly,
      // so if that column isn't in the schema yet (migration 023 not applied; `unknownColumns`
      // simulating exactly that, adversarial review H1), calling it fails the same way a SELECT
      // naming the column would -- 400 42703 -- not a silent success.
      if ((unknownColumns.mdshare_pastes || []).includes('style_meta')) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(unknownColumnSelectError('mdshare_pastes', 'style_meta')));
        return;
      }
      let result = null;
      if (Number.isInteger(args.p_owner) && typeof args.p_id === 'string' && args.p_id) {
        const row = tables.mdshare_pastes.find((r) => r.id === args.p_id && r.owner_id === args.p_owner);
        if (row) {
          const set = args.p_set && typeof args.p_set === 'object' ? args.p_set : {};
          const clears = Array.isArray(args.p_clears) ? args.p_clears : [];
          const merged = { ...(row.style_meta || {}), ...set };
          for (const k of clears) delete merged[k];
          row.style_meta = merged;
          result = merged;
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      return;
    }
    // migrations/024_style_atomic.sql mdshare_reserve_skin_save(p_owner, p_max, p_id, p_name,
    // p_prompt, p_base, p_tokens) (L6, 2026-12-02): the same count-then-insert-as-one-statement
    // shape as mdshare_reserve_skin_generate above, over mdshare_skins' own 50-per-user cap
    // instead of mdshare_skin_generates' daily one -- the actual data row is inserted only while
    // under p_max, no `await` between the count and the push.
    if (name === 'mdshare_reserve_skin_save') {
      let args;
      try { args = JSON.parse((await readBody(req)) || '{}'); } catch { throw new UnsupportedQueryError('rpc body was not valid JSON'); }
      let allowed = false;
      if (Number.isInteger(args.p_owner) && Number.isInteger(args.p_max) && args.p_max > 0 && typeof args.p_id === 'string' && args.p_id) {
        const used = tables.mdshare_skins.filter((r) => r.owner_id === args.p_owner).length;
        if (used < args.p_max) {
          tables.mdshare_skins.push({ ...TABLE_DEFAULTS.mdshare_skins(), id: args.p_id, owner_id: args.p_owner, name: args.p_name, prompt: args.p_prompt, base: args.p_base, tokens: args.p_tokens });
          allowed = true;
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(allowed));
      return;
    }
    // migrations/034_image_jobs.sql mdshare_start_image_job(p_owner, p_id, p_cache_key, p_style, p_aspect,
    // p_prompt, p_alt, p_doc_id, p_model, p_max_month, p_max_day): reuse an identical pending/ready job, else
    // count the owner's non-failed jobs this UTC month/day, refuse over the caps, else insert. No `await`
    // between the reads and the push, so concurrent fake calls cannot interleave (like the SQL's advisory lock).
    if (name === 'mdshare_start_image_job') {
      let args;
      try { args = JSON.parse((await readBody(req)) || '{}'); } catch { throw new UnsupportedQueryError('rpc body was not valid JSON'); }
      const bad = (message) => { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ code: 'P0001', message })); };
      if (!Number.isInteger(args.p_owner) || !args.p_id || !args.p_cache_key || !Number.isInteger(args.p_max_day) || args.p_max_day <= 0) return bad('mdshare_start_image_job: owner, id, cache key and a positive daily cap are required');
      if (args.p_max_month === null && args.p_owner !== 1) return bad('mdshare_start_image_job: only user 1 may be unlimited');
      if (args.p_max_month !== null && !(Number.isInteger(args.p_max_month) && args.p_max_month > 0)) return bad('mdshare_start_image_job: the monthly cap must be positive');
      const now = new Date();
      const m = now.toISOString().slice(0, 7);
      const d = now.toISOString().slice(0, 10);
      const jobs = tables.mdshare_image_jobs;
      const existing = jobs.filter((r) => r.owner_id === args.p_owner && r.cache_key === args.p_cache_key && (r.status === 'pending' || r.status === 'ready')).sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
      let out;
      if (existing) {
        out = { result: 'hit', job_id: existing.id, status: existing.status };
      } else {
        const usedM = jobs.filter((r) => r.owner_id === args.p_owner && r.period_month === m && r.status !== 'failed').length;
        const usedD = jobs.filter((r) => r.owner_id === args.p_owner && r.period_day === d && r.status !== 'failed').length;
        if (args.p_max_month !== null && usedM >= args.p_max_month) out = { result: 'month_cap', used_month: usedM, used_day: usedD };
        else if (usedD >= args.p_max_day) out = { result: 'day_cap', used_month: usedM, used_day: usedD };
        else {
          jobs.push({ ...TABLE_DEFAULTS.mdshare_image_jobs(), id: args.p_id, owner_id: args.p_owner, status: 'pending', cache_key: args.p_cache_key, style: args.p_style, aspect: args.p_aspect, prompt: args.p_prompt, alt: args.p_alt ?? null, doc_id: args.p_doc_id ?? null, model: args.p_model, period_month: m, period_day: d });
          out = { result: 'created', job_id: args.p_id, status: 'pending', used_month: usedM + 1, used_day: usedD + 1 };
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
      return;
    }
    if (name === 'mdshare_user_stats') {
      await readBody(req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(userStats()));
      return;
    }
    // migrations/032_media_quota.sql mdshare_finalize_media(p_owner, p_id, p_max_total,
    // p_storage_path, p_mime, p_bytes, p_width, p_height, p_duration_ms, p_sha256): the same
    // "re-check a per-owner cap and write in one statement, under a per-owner lock" shape as
    // mdshare_reserve_skin_save above — sums every OTHER 'ready' row's bytes for this owner, and
    // only flips `p_id` from 'pending' to 'ready' while under p_max_total. Returns an array
    // (SETOF, like a real `UPDATE ... RETURNING *`): the updated row, or [] when refused (over
    // quota, not owned by p_owner, or not currently 'pending').
    if (name === 'mdshare_finalize_media') {
      let args;
      try { args = JSON.parse((await readBody(req)) || '{}'); } catch { throw new UnsupportedQueryError('rpc body was not valid JSON'); }
      let updated = null;
      if (Number.isInteger(args.p_owner) && typeof args.p_id === 'string' && args.p_id && Number.isSafeInteger(args.p_bytes) && args.p_bytes > 0) {
        const row = tables.mdshare_media.find((r) => r.id === args.p_id && r.owner_id === args.p_owner && r.status === 'pending');
        if (row) {
          const used = tables.mdshare_media.filter((r) => r.owner_id === args.p_owner && r.status === 'ready' && r.id !== args.p_id).reduce((sum, r) => sum + (r.bytes || 0), 0);
          if (!(Number.isSafeInteger(args.p_max_total) && used + args.p_bytes > args.p_max_total)) {
            Object.assign(row, {
              storage_path: args.p_storage_path, mime: args.p_mime, bytes: args.p_bytes,
              width: args.p_width ?? null, height: args.p_height ?? null, duration_ms: args.p_duration_ms ?? null, sha256: args.p_sha256 ?? null,
              status: 'ready', finalized_at: new Date().toISOString(),
            });
            updated = row;
          }
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(updated ? [updated] : []));
      return;
    }
    if (name === 'mdshare_semantic_search_owned') {
      let semArgs;
      try { semArgs = JSON.parse((await readBody(req)) || '{}'); } catch { throw new UnsupportedQueryError('rpc body was not valid JSON'); }
      if (!Number.isSafeInteger(semArgs.p_owner)) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'PGRST202', message: 'Could not find the function public.mdshare_semantic_search_owned without p_owner' }));
        return;
      }
      const parseVec = (s) => String(s).replace(/^\[|\]$/g, '').split(',').map(Number);
      const qv = parseVec(semArgs.q_embedding);
      const excludeIds = new Set(Array.isArray(semArgs.exclude_ids) ? semArgs.exclude_ids : []);
      const semLim = Math.min(50, Math.max(1, Number.isInteger(semArgs.lim) ? semArgs.lim : 10));
      const semNow = Date.now();
      // pgvector's `<=>` is cosine DISTANCE (1 - cosine similarity); smaller is closer, matching
      // migration 020's `ORDER BY embedding <=> q_embedding ASC`.
      const cosineDistance = (a, b) => {
        let dot = 0, na = 0, nb = 0;
        for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
        return 1 - dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
      };
      const semRows = tables.mdshare_doc_embeddings
        .filter((e) => e.owner_id === semArgs.p_owner && !excludeIds.has(e.doc_id))
        .map((e) => {
          const p = tables.mdshare_pastes.find((x) => x.id === e.doc_id && x.owner_id === e.owner_id);
          if (!p || !(p.pinned === true || !p.expires_at || new Date(p.expires_at).getTime() > semNow)) return null;
          return { p, distance: cosineDistance(parseVec(e.embedding), qv) };
        })
        .filter(Boolean)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, semLim)
        .map(({ p, distance }) => ({ id: p.id, title: p.title ?? null, created_at: p.created_at, expires_at: p.expires_at ?? null, pinned: p.pinned === true, is_public: p.is_public === true, excerpt: String(p.content || '').slice(0, 720), distance }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(semRows));
      return;
    }
    if (name !== 'mdshare_search_owned') throw new UnsupportedQueryError(`unknown rpc: ${name} (the app searches only through mdshare_search_owned/mdshare_semantic_search_owned with p_owner)`);
    let args;
    try { args = JSON.parse((await readBody(req)) || '{}'); } catch { throw new UnsupportedQueryError('rpc body was not valid JSON'); }
    if (!Number.isSafeInteger(args.p_owner)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 'PGRST202', message: 'Could not find the function public.mdshare_search_owned without p_owner' }));
      return;
    }
    const q = String(args.q ?? '').trim();
    const lq = q.toLowerCase();
    const clamp = (v, d, lo, hi) => { const n = Number.isInteger(v) ? v : d; return Math.min(hi, Math.max(lo, n)); };
    const lim = clamp(args.lim, 20, 1, 50);
    const skip = clamp(args.skip, 0, 0, 1000);
    const now = Date.now();
    const hits = !q || [...q].length > 200 ? [] : tables.mdshare_pastes
      .filter((r) => r.owner_id === args.p_owner)
      .filter((r) => r.pinned === true || !r.expires_at || new Date(r.expires_at).getTime() > now)
      .map((r) => ({ r, tm: r.title != null && String(r.title).toLowerCase().includes(lq), pos: String(r.content || '').toLowerCase().indexOf(lq) }))
      .filter((h) => h.tm || h.pos >= 0)
      .sort((a, b) => (b.tm - a.tm) || (new Date(b.r.created_at) - new Date(a.r.created_at)) || String(a.r.id).localeCompare(String(b.r.id)));
    const page = hits.slice(skip, skip + lim).map(({ r, tm, pos }) => {
      const from = Math.max(0, pos - 240);
      return { id: r.id, title: r.title ?? null, created_at: r.created_at, expires_at: r.expires_at ?? null, pinned: r.pinned === true, is_public: r.is_public === true, title_match: tm, excerpt: String(r.content || '').slice(from, from + 480 + q.length), total: hits.length };
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(page));
  }

  // ---------- Storage emulation (media-2026-12-09) ----------
  // A tiny in-memory stand-in for Supabase Storage's REST API, covering exactly the shapes
  // api/_lib/storage.js uses: signed-upload-URL creation + the client's own direct PUT to it (no
  // apikey needed — the token IS the authorization, matching Supabase's real documented
  // behaviour for this exact feature), signed-download-URL creation + GET, and a plain
  // service-key GET/PUT/DELETE by path (server-side finalize/re-upload/cleanup). Buckets are not
  // modelled (there is exactly one, 'mdshare-media', same as production) — objects are keyed by
  // path alone.
  const storageObjects = new Map(); // path -> { buffer, mime }
  const storageTokens = new Map(); // token -> path (both upload and download tokens; never expire here — unit-test scope)
  function readRawBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }
  function newToken() {
    return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  }
  async function handleStorage(req, res, url) {
    const signUpload = url.pathname.match(/^\/storage\/v1\/object\/upload\/sign\/[^/]+\/(.+)$/);
    const signDownload = url.pathname.match(/^\/storage\/v1\/object\/sign\/[^/]+\/(.+)$/);
    const plain = url.pathname.match(/^\/storage\/v1\/object\/[^/]+\/(.+)$/);
    if (signUpload && req.method === 'POST') {
      await readRawBody(req); // request body ({}), ignored
      const token = newToken();
      storageTokens.set(token, signUpload[1]);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ url: `/object/upload/sign/mdshare-media/${signUpload[1]}?token=${token}` }));
      return true;
    }
    if (signUpload && req.method === 'PUT') {
      const token = url.searchParams.get('token');
      if (!token || storageTokens.get(token) !== signUpload[1]) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid or expired upload token' }));
        return true;
      }
      const buf = await readRawBody(req);
      storageObjects.set(signUpload[1], { buffer: buf, mime: req.headers['content-type'] || 'application/octet-stream' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ Key: `mdshare-media/${signUpload[1]}` }));
      return true;
    }
    if (signDownload && req.method === 'POST') {
      await readRawBody(req); // {expiresIn}, ignored (never expires in this fake)
      if (!storageObjects.has(signDownload[1])) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'object not found' }));
        return true;
      }
      const token = newToken();
      storageTokens.set(token, signDownload[1]);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ signedURL: `/object/sign/mdshare-media/${signDownload[1]}?token=${token}` }));
      return true;
    }
    if (signDownload && req.method === 'GET') {
      const token = url.searchParams.get('token');
      const obj = token && storageTokens.get(token) === signDownload[1] ? storageObjects.get(signDownload[1]) : null;
      if (!obj) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid or expired download token' }));
        return true;
      }
      res.writeHead(200, { 'Content-Type': obj.mime });
      res.end(obj.buffer);
      return true;
    }
    if (plain && req.method === 'GET') {
      const obj = storageObjects.get(plain[1]);
      if (!obj) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'object not found' })); return true; }
      res.writeHead(200, { 'Content-Type': obj.mime, 'Content-Length': String(obj.buffer.length) });
      res.end(obj.buffer);
      return true;
    }
    if (plain && req.method === 'PUT') {
      const buf = await readRawBody(req);
      storageObjects.set(plain[1], { buffer: buf, mime: req.headers['content-type'] || 'application/octet-stream' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ Key: `mdshare-media/${plain[1]}` }));
      return true;
    }
    if (plain && req.method === 'DELETE') {
      storageObjects.delete(plain[1]);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({}));
      return true;
    }
    return false;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://fake-supabase.local');
      if (url.pathname.startsWith('/storage/v1/')) {
        if (await handleStorage(req, res, url)) return;
        throw new UnsupportedQueryError(`unrecognized storage path: ${url.pathname}`);
      }
      const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/([a-zA-Z_]+)\/?$/);
      if (rpc && req.method === 'POST') return await handleRpc(rpc[1], req, res);
      const m = url.pathname.match(/^\/rest\/v1\/([a-zA-Z_]+)\/?$/);
      if (!m) {
        throw new UnsupportedQueryError(`unrecognized path: ${url.pathname}`);
      }
      const table = m[1];
      if (!KNOWN_TABLES.includes(table)) {
        throw new UnsupportedQueryError(`unknown table: ${table}`);
      }
      // H1-style pre-migration simulation for a BRAND NEW table (not just a new column --
      // OPTIONAL_COLUMNS/`unknownColumns` above model that case): `missingTables` lets a test
      // model a table whose migration (e.g. 027's mdshare_rules) hasn't run yet at all. Real
      // PostgREST answers that with 404 PGRST205 ("Could not find the table ... in the schema
      // cache") for every method, GET included -- api/_lib/rules.js must degrade every one of
      // its entry points to a graceful "not available yet" rather than a 500.
      if ((missingTables || []).includes(table)) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'PGRST205', details: null, hint: null, message: `Could not find the table 'public.${table}' in the schema cache` }));
        return;
      }
      if (req.method === 'GET') {
        handleGet(table, url.searchParams, res);
      } else if (req.method === 'POST') {
        await handlePost(table, req, res);
      } else if (req.method === 'PATCH') {
        await handlePatch(table, url.searchParams, req, res);
      } else if (req.method === 'DELETE') {
        handleDelete(table, url.searchParams, res);
      } else {
        throw new UnsupportedQueryError(`unsupported method: ${req.method}`);
      }
    } catch (err) {
      if (err instanceof UnsupportedQueryError) {
        res.writeHead(501, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: 'fake-supabase: unsupported PostgREST query',
          method: req.method,
          url: req.url,
          reason: err.message,
        }));
      } else {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: String((err && err.stack) || err) }));
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const actualPort = server.address().port;

  return {
    url: `http://127.0.0.1:${actualPort}`,
    port: actualPort,
    tables,
    reset() {
      for (const t of KNOWN_TABLES) tables[t] = [];
      tables.mdshare_users.push(OWNER_USER());
      tables.mdshare_quota_usage = [];
      tables.mdshare_spend_feature_day = [];
      tables.mdshare_spend_user_day = [];
      tables.mdshare_spend_trip = [];
      tables.mdshare_signup_hits = [];
      tables.mdshare_signup_alerts = [];
      storageObjects.clear();
      storageTokens.clear();
    },
    seed(table, row) {
      const defaults = TABLE_DEFAULTS[table] ? TABLE_DEFAULTS[table]() : {};
      const full = { ...defaults, ...row };
      tables[table].push(full);
      return full;
    },
    // media-2026-12-09: lets a test seed/inspect the fake storage bucket directly, skipping the
    // real signed-upload-URL round trip when a test only cares about finalize/serve behaviour.
    storage: {
      put(path, buffer, mime) { storageObjects.set(path, { buffer: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer), mime: mime || 'application/octet-stream' }); },
      get(path) { return storageObjects.get(path) || null; },
      has(path) { return storageObjects.has(path); },
    },
    close() {
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
