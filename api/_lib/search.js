// Full-text search over one user's documents (migrations 011, 013). api/doc.js `search` action is
// the HTTP surface. Underscore directory: not a Vercel function.
//
// Contract (scripts/check-invariants.mjs "search-no-filter-injection", "search-owner-param"): the
// search text reaches Postgres only as a JSON body to /rest/v1/rpc/mdshare_search_owned, never
// inside a PostgREST filter
// string, where "," "(" ")" "*" would restructure the filter, and always with p_owner = the
// requester's user id (tenant.js uidOf), so results never include another user's documents.
// One database call per search,
// however many rows match (tests/search.test.mjs pins it). Results carry a short plain-text
// snippet built here from a window of the body; the full content never leaves this module.

import { uidOf } from './tenant.js';

export const SEARCH_MAX_QUERY = 200;
export const SEARCH_MAX_LIMIT = 50;
export const SEARCH_MAX_OFFSET = 1000;
const SNIPPET_RADIUS = 80;

const int = (v, dflt, lo, hi) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

// q: 1-200 characters after trimming; limit 1-50 (default 20); offset 0-1000.
// Bookshelf v0 (2026-12-01): three optional post-filters -- topic (a topic slug), agent (an
// api/_lib/activity.js parseOrigin() `job` key, e.g. "cron:morning-brief" or "other"), date_from/
// date_to (YYYY-MM-DD, inclusive). They are validated here (shape only -- a slug/job-key pattern,
// a real calendar date) but never reach this module's rpc call or any filter string; api/doc.js's
// search action applies them to the rpc's own results via api/_lib/tenant.js's scoped selects
// (never a second network call in this file, so "search-no-filter-injection"'s one-call rule still
// holds). Known v0 limitation, stated plainly (bookshelf-2026-12-01/REPORT.md): a filter narrows
// THIS PAGE of substring-search results, not the underlying query -- a filtered search can return
// fewer than `limit` rows even when more unfiltered matches exist further out; browsing the topic
// page (action=topic) is the exhaustive path for "everything tagged X", not filtered search.
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const JOB_RE = /^[A-Za-z0-9_:-]{1,100}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function validDate(s) {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
export function validateSearch(query) {
  const raw = query && typeof query.q === 'string' ? query.q : '';
  const q = raw.trim();
  if (!q) return { error: 'Pass q=<text to search for> (1-200 characters)' };
  if ([...q].length > SEARCH_MAX_QUERY) return { error: `q is too long (max ${SEARCH_MAX_QUERY} characters)` };
  // Postgres text can't hold NUL or a lone surrogate; refuse them here instead of a 503 from the database.
  if (q.includes(String.fromCharCode(0)) || !q.isWellFormed()) return { error: 'q contains characters that cannot be searched' };
  const topicRaw = query && typeof query.topic === 'string' ? query.topic.trim().toLowerCase() : '';
  if (topicRaw && !SLUG_RE.test(topicRaw)) return { error: 'topic must be a topic slug' };
  const agentRaw = query && typeof query.agent === 'string' ? query.agent.trim() : '';
  if (agentRaw && !JOB_RE.test(agentRaw)) return { error: 'agent must be a job key (e.g. "cron:morning-brief" or "other")' };
  const dateFrom = query && typeof query.date_from === 'string' ? query.date_from.trim() : '';
  if (dateFrom && !validDate(dateFrom)) return { error: 'date_from must be YYYY-MM-DD' };
  const dateTo = query && typeof query.date_to === 'string' ? query.date_to.trim() : '';
  if (dateTo && !validDate(dateTo)) return { error: 'date_to must be YYYY-MM-DD' };
  if (dateFrom && dateTo && dateFrom > dateTo) return { error: 'date_from must not be after date_to' };
  return {
    value: {
      q, limit: int(query.limit, 20, 1, SEARCH_MAX_LIMIT), offset: int(query.offset ?? query.cursor, 0, 0, SEARCH_MAX_OFFSET),
      topic: topicRaw || null, agent: agentRaw || null, dateFrom: dateFrom || null, dateTo: dateTo || null,
    },
  };
}

// A leading frontmatter block ("---\nask: decide\n---"): only key: value lines between the fences, so a
// horizontal rule that happens to start a text window is never mistaken for one. Library rows and
// search snippets must not show it as text (P5 B12).
export function stripFrontmatter(s) {
  return String(s || '').replace(/^\uFEFF?\s*---[ \t]*\r?\n(?:[\w-]+[ \t]*:[^\n]*\n)+---[ \t]*(?:\r?\n|$)/, '');
}

// Markdown/HTML -> readable plain text. Tags are removed (and any "<" that could start one), so
// the snippet is HTML-free even when the window cut a tag in half.
// Regexes over document text must be linear (tests/redos-budget.test.mjs): this runs on every publish
// (tagging + embedding) and every search, over text any user can write. Unbounded `[^\]]*` / `\s*X\s*`
// shapes are quadratic on `![![![...` and on long whitespace runs (100 KB held a function for minutes).
// Bounded lengths, no `\s*X\s*` shapes, and a lookbehind that only lets a whitespace run start a match keep every scan O(n).
const IMAGE_RE = /!\[([^\]]{0,500})\]\((?:data:[^)\s\][(]*|[^)]{0,2000})\)/g; // data: URIs (inline SVG diagrams) can be far longer than 2000 chars; that branch stops at the next ( [ ] or space, so it stays linear
const LINK_RE = /\[([^\]]{1,500})\]\([^)]{0,2000}\)/g;
const PIPE_RE = /\|/g; // surrounding whitespace is folded by the `\s+` step below, so a bare `|` is enough (`\s*\|\s*` is quadratic on whitespace runs)
const DOTS_RE = /(?<!\s)\s*·(?:\s*·)+\s*/g;
export function plainText(s) {
  return stripFrontmatter(s)
    .replace(/<!--[\s\S]*?(-->|$)/g, ' ')
    .replace(/<\/?[A-Za-z][^>]*(>|$)/g, ' ')
    .replace(/<(?=[A-Za-z/!?])/g, '')
    .replace(/^-{3,}\s*$/gm, ' ')
    .replace(/```[\w-]*|~~~[\w-]*/g, ' ')
    .replace(IMAGE_RE, '$1')
    .replace(LINK_RE, '$1')
    .replace(/^\s{0,3}(#{1,6}|>+|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/:::\s*[\w-]*/g, ' ')
    .replace(/\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/gi, ' ')
    .replace(/:badge\[([^\]]{0,200})\](\{\w+\})?/g, '$1')
    .replace(/(\*\*|__|==|~~|`)/g, '')
    .replace(/\*+(?=\S)|(?<=\S)\*+/g, '')
    .replace(PIPE_RE, ' · ')
    .replace(DOTS_RE, ' · ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ±80 characters of plain text around the first match of q in the excerpt window.
export function snippetFor(excerpt, q) {
  const text = plainText(excerpt);
  const chars = [...text];
  const lower = text.toLowerCase();
  const at = lower.length === text.length ? lower.indexOf(String(q).toLowerCase()) : -1;
  if (at < 0) return chars.slice(0, SNIPPET_RADIUS * 2).join('') + (chars.length > SNIPPET_RADIUS * 2 ? '…' : '');
  const start = [...text.slice(0, at)].length;
  const len = [...String(q)].length;
  let from = Math.max(0, start - SNIPPET_RADIUS);
  let to = Math.min(chars.length, start + len + SNIPPET_RADIUS);
  // Don't cut a Latin word in half at either edge (CJK has no spaces; leave it as is).
  const word = (c) => /[A-Za-z0-9]/.test(c || '');
  for (let k = 0; k < 20 && from > 0 && from < start && word(chars[from - 1]) && word(chars[from]); k++) from++;
  for (let k = 0; k < 20 && to < chars.length && to > start + len && word(chars[to - 1]) && word(chars[to]); k++) to--;
  return (from > 0 ? '…' : '') + chars.slice(from, to).join('').trim() + (to < chars.length ? '…' : '');
}

const kept = (r) => r.pinned === true || (typeof r.expires_at === 'string' && r.expires_at >= '2099');

// One POST to the mdshare_search_owned function for `me` (a tenant.js principal). Returns
// {results, total, limit, offset, next_offset} or {dbError: true}.
export async function searchDocs(me, { q, limit, offset }) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  const owner = uidOf(me);
  let rows;
  try {
    const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/mdshare_search_owned`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, apikey: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ q, lim: limit, skip: offset, p_owner: owner }),
    });
    if (!res.ok) return { dbError: true };
    rows = await res.json();
  } catch {
    return { dbError: true };
  }
  if (!Array.isArray(rows)) return { dbError: true };
  const total = rows.length ? Number(rows[0].total) || rows.length : 0;
  const results = rows.map((r) => ({
    id: r.id,
    title: r.title || 'Untitled',
    snippet: snippetFor(r.excerpt, q),
    created_at: r.created_at || null,
    kept: kept(r),
    is_public: r.is_public === true,
    expires_at: r.expires_at || null,
    kind: 'paste',
    url: `/v/${encodeURIComponent(r.id)}`,
  }));
  const next = offset + results.length;
  return { q, results, total, limit, offset, next_offset: results.length === limit && next < total && next <= SEARCH_MAX_OFFSET ? next : null };
}
