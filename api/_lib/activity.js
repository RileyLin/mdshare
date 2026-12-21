// Reading-loop data: read receipts, paragraph feedback and version links (migration 009).
// Underscore directory: not a Vercel function. api/doc.js is the HTTP surface; api/render.js and
// api/share.js use versionInfo()/canUseParent().
//
// Contract: this module never writes a content table. activityWrite() only accepts
// ACTIVITY_TABLES (checked by scripts/check-invariants.mjs "activity-writes-allowlist" and
// tests/activity.test.mjs); content rows are only read here.
// Multi-user (2026-11-27): every query goes through api/_lib/tenant.js scoped to `me`, the
// request's principal (ownerOf): a user's reads, feedback, versions and translations are their own.
import { hasScope } from './agent-tokens.js';
import { isValidId, ownerOf, rowOwner, readOwned, selectOwned, selectOwnedOptional, patchOwned, insertOwned, insertOwnedOptional, insertManyOwned, deleteOwnedWhere, SITE_OWNER_UID } from './tenant.js';
import { randomBytes } from 'crypto';
import { LABEL_IDS, LEGACY_LABEL_IDS, VERDICT_IDS, INTENT_IDS, labelTip } from './labels.js';
import { isReservedOrigin, CORRECTIONS_DOC_ORIGIN, RESERVED_CORRECTIONS_ORIGIN_PREFIX, isReservedCorrectionsOrigin } from './reserved-origins.js';
export { CORRECTIONS_DOC_ORIGIN, RESERVED_CORRECTIONS_ORIGIN_PREFIX, isReservedCorrectionsOrigin };

export const ACTIVITY_TABLES = ['mdshare_reads', 'mdshare_feedback', 'mdshare_quiz_results'];
// `label`, `verdict` and `answer` are new (R1, 2026-12-03, migration 025): a quick label with no
// legacy mapping, the whole-document verdict bar, and a :::question-card answer (R2, a parallel
// agent's feature, built against this same contract). The original five are unchanged; a client
// that still sends one of them with no `label` keeps working exactly as before.
export const FEEDBACK_KINDS = ['example', 'unclear', 'wrong', 'expand', 'note', 'label', 'verdict', 'answer'];
// 'draft' (R3, 2026-12-03, migration 026): the owner's interactive annotation session saves
// every tap as a draft as it happens; only POST ?action=feedback {submit:true, doc} flips a
// document's drafts to 'open' in one request. Never the default -- see validateFeedback()'s
// `draft` flag below. A caller that filters status=open (the existing watcher convention) or
// simply never asks about drafts already excludes them for free; GET ?action=feedback additionally
// refuses an explicit status=draft from anything but the owner's own cookie session (doc.js).
export const FEEDBACK_STATUSES = ['draft', 'open', 'resolved', 'dismissed'];
// Columns migration 025 adds that application code may start writing/selecting before that
// migration has actually run in production -- the same C2a H1 lesson OPTIONAL_COLUMNS/byId()
// apply to mdshare_pastes.style_meta, generalized here via tenant.js's selectOwnedOptional()/
// insertOwnedOptional(). tests/feedback-ship-safety.test.mjs proves every one of these degrades
// gracefully (never a 500) against a fake Supabase that rejects them outright.
// `card_intent` (F1+F2 adversarial review fix, 2026-12-06, migration 028): the card's own
// declared `Intent:` for a `kind:'answer'` row -- its OWN column now, never `verdict` (see
// validateAnswer()'s own comment below for why reusing `verdict` was wrong: migration 025's
// `verdict IS NULL OR verdict IN ('approved','approved-with-notes','denied')` CHECK rejects
// every other value on production, so every answer with no Intent: line, or any Intent other
// than one that happens to collide with a verdict id, 500ed).
// `ack_at`/`ack_note`/`reply`/`replied_at` (migration 029, 2026-12-06, "live feedback loop"
// PRD): an agent (or the owner) picking a submitted item up, and resolve()'s optional inline
// reply -- see ackFeedback()/resolveFeedback() below. Added to the SAME optional-column list so
// the GET side degrades the same way every other optional column here already does; the two new
// WRITE actions (ack, and resolve's `reply`) are brand-new surface with nothing to preserve, so
// unlike `card_intent` above they are not given a matching write-side column-strip retry --
// migration 029 is applied before this code ships (see that migration file's own header).
const OPTIONAL_FEEDBACK_COLUMNS = ['label', 'label_tip', 'verdict', 'question_key', 'answer', 'source', 'client', 'agent_host', 'agent_session', 'task_type', 'card_intent', 'ack_at', 'ack_note', 'reply', 'replied_at'];
const FEEDBACK_SELECT_CORE = 'id,doc_id,kind,quote,note,context,status,resolved_in,created_at,resolved_at';
const FEEDBACK_SELECT_LABELS = OPTIONAL_FEEDBACK_COLUMNS.join(',');

// The only write path in this module. Refuses anything but the activity tables; rows are `me`'s.
// A POST body is one row (insertOwned, or insertOwnedOptional when `optionalCols` is given -- the
// C2a H1 lesson above) or an array of rows (insertManyOwned, batch clean's bulk archive,
// 2026-12-01) -- all three are tenant.js's own sanctioned insert paths, this just picks one.
// `degrade` (H1 review fix, 2026-12-03): forwarded to insertOwnedOptional()'s own CHECK-violation
// fallback (tenant.js) -- see degradeFeedbackRow() below for the one real caller.
export async function activityWrite(table, me, method, query, body, optionalCols, degrade) {
  if (!ACTIVITY_TABLES.includes(table)) throw new Error(`activityWrite: ${table} is not an activity table`);
  if (method === 'POST' && optionalCols?.length && !Array.isArray(body)) return insertOwnedOptional(table, me, body, optionalCols, { returning: true }, degrade);
  if (method === 'POST') return Array.isArray(body) ? insertManyOwned(table, me, body, { returning: true }) : insertOwned(table, me, body, { returning: true });
  if (method !== 'PATCH') throw new Error(`activityWrite: unsupported method ${method}`);
  const r = await patchOwned(table, me, query, body);
  if (!r.ok) throw new Error(`Supabase PATCH ${table} failed: ${r.error}`);
  return r.rows;
}

const nowIso = () => new Date().toISOString();
const alive = (r) => !!r && (r.pinned === true || !r.expires_at || new Date(r.expires_at) >= new Date());
const clampInt = (v, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; };
const clip = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);
const inList = (ids) => encodeURIComponent(`(${ids.join(',')})`);

// ---------- Auth ----------
// Who may call an activity action. 'owner' = a signed-in user's session cookie (acting on their own
// documents). 'owner|<scope>' = that, or a valid scoped agent token holding <scope> (acting for its
// own user); 'owner|<a>,<b>' = holding either. A present Bearer decides (ownerOf). Never anonymous,
// never a legacy token. 'admin|<scope>' (P3, the owner's stats) is the same, but only for user #1.
export function allowed(auth, req, res, agentAuth) {
  const me = ownerOf(req, res, agentAuth || null);
  if (!me) return false;
  if (auth.startsWith('admin') && me.uid !== SITE_OWNER_UID) return false;
  if (me.via === 'cookie') return true;
  if (auth === 'owner' || auth === 'admin') return false;
  const scopes = (auth.split('|')[1] || '').split(',').filter(Boolean);
  return !!(scopes.length && agentAuth && agentAuth.valid && scopes.some((s) => hasScope(agentAuth, s)));
}

// ---------- Versions ----------
// Every version stores root_id (the first version's id) and version_no at write time
// (migration 010), so reads cost one query per page view and two for the API, however long the
// chain gets. The first version keeps root_id/version_no NULL (its own id, version 1). An earlier
// build walked parent links one query per hop on every page view; the 2026-11-25 adversarial
// review showed a 25-long chain turned one anonymous view into 21 sequential queries.
// tests/reading-loop.test.mjs pins the query counts.
export const MAX_VERSIONS = 100;
const rootOf = (row, id) => (row && row.root_id) || id;
const versionNoOf = (row) => (row && Number.isInteger(row.version_no) && row.version_no > 0 ? row.version_no : 1);
const byVersion = (a, b) => versionNoOf(a) - versionNoOf(b) || String(a.created_at || '').localeCompare(String(b.created_at || ''));

// root_id + version_no for a new version of parentRow (needs id, root_id, version_no).
export function versionFields(parentRow) {
  return { root_id: rootOf(parentRow, parentRow.id), version_no: versionNoOf(parentRow) + 1 };
}

// May this request create a new version of `parentId`? Only a document of the requester's own user:
// the signed-in user, or an agent token of that user that can read the parent (documents:read, or
// it created the parent). Anonymous creates never can: a stranger must not be able to attach a
// "newer version" banner to someone's document (invariant "version-parent-gated"); another user's
// document is the same "not found". Translations use the stricter canLinkTranslation().
//
// `style_meta` is selected here too (C2a): a new version inherits its parent's style_meta
// unconditionally (api/share.js's version-create block), the same pattern lang/translation_of/
// collection already use below.
export async function canUseParent(parentId, req, res, agentAuth) {
  if (typeof parentId !== 'string' || !isValidId(parentId)) return { ok: false };
  const me = ownerOf(req, res, agentAuth || null);
  const { row, dbError } = await readOwned('mdshare_pastes', me, parentId, 'id,created_by_token,expires_at,pinned,root_id,version_no,lang,translation_of,collection,style_meta');
  if (dbError) return { ok: false, dbError: true };
  if (!row) return { ok: false };
  if (me.via === 'cookie') return { ok: true, row };
  if (agentAuth && agentAuth.valid && (hasScope(agentAuth, 'documents:read') || row.created_by_token === agentAuth.id)) return { ok: true, row };
  return { ok: false };
}

// Version + translation facts for the reader page, from ONE query however large the family:
// my version family (root_id = R) plus the translation group G (its root's family and every row
// whose translation_of is G). Owner: parent id, version number, newest later version, the
// translation. Reader: the newest later version and the translation only when they are public.
// "Later" means a higher version number in the same family, so a branch (two v2s of one v1)
// points at the newest of them. A DB error degrades to "no version info" rather than breaking the page.
export async function versionInfo(id, row, { owner }) {
  const mine = versionNoOf(row);
  const out = { parentId: row && row.parent_id ? row.parent_id : null, versionNo: owner ? mine : null, newerId: null, newerTitle: null, translation: null, lang: (row && row.lang) || null };
  try {
    const root = rootOf(row, id);
    const group = (row && row.translation_of) || root;
    if (!isValidId(root) || !isValidId(group)) return out;
    const conds = group === root ? `root_id.eq.${root},id.eq.${root},translation_of.eq.${root}` : `root_id.eq.${root},id.eq.${group},root_id.eq.${group},translation_of.eq.${group}`;
    const family = (await selectOwned('mdshare_pastes', rowOwner(row), `or=${encodeURIComponent(`(${conds})`)}&select=id,title,is_public,expires_at,pinned,version_no,created_at,root_id,lang,translation_of&order=created_at.desc&limit=${MAX_VERSIONS * 2}`))
      .filter((r) => alive(r) && r.id !== id);
    const later = family.filter((r) => r.root_id === root && versionNoOf(r) > mine).sort((a, b) => byVersion(b, a));
    const newest = later[0];
    if (newest && (owner || newest.is_public === true)) {
      out.newerId = newest.id;
      out.newerTitle = newest.title || null;
    }
    // The translation: outside my version family, in another language, visible to this viewer.
    const myLang = out.lang;
    const sibling = family
      .filter((r) => r.id !== root && r.root_id !== root && (owner || r.is_public === true))
      .filter((r) => (myLang ? (r.lang || otherLang(myLang)) !== myLang : !!r.lang))
      .sort((a, b) => byVersion(b, a))[0];
    if (sibling) {
      const lang = sibling.lang || otherLang(myLang);
      out.translation = { id: sibling.id, lang, title: sibling.title || null, isPublic: sibling.is_public === true };
      out.lang = myLang || otherLang(lang);
    }
  } catch {
    return { parentId: owner ? out.parentId : null, versionNo: owner ? out.versionNo : null, newerId: null, newerTitle: null, translation: null, lang: (row && row.lang) || null };
  }
  return out;
}

// The whole family for the API, oldest first: one query for the row, one for the family. Both are
// `me`'s rows only: another user's id is the same null as a missing one.
export async function versionChain(me, id) {
  const self = await selectOwned('mdshare_pastes', me, `id=eq.${encodeURIComponent(id)}&select=id,root_id`);
  if (!self[0]) return null;
  const root = rootOf(self[0], id);
  if (!isValidId(root)) return null;
  const family = await selectOwned('mdshare_pastes', me, `or=${encodeURIComponent(`(id.eq.${root},root_id.eq.${root})`)}&select=id,title,created_at,parent_id,expires_at,pinned,version_no&limit=${MAX_VERSIONS}`);
  return family.sort(byVersion).map((r) => ({ id: r.id, title: r.title || null, created_at: r.created_at || null, version: versionNoOf(r), parent: r.parent_id || null, expired: !alive(r) }));
}

// ---------- Translations (migration 012) ----------
// A translation group is named by its root: the version root of the original document. Linking to
// any member stores that root, so one query finds the whole group (see versionInfo).
export const LANGS = ['zh', 'en'];
export const translationRoot = (row) => (row && row.translation_of) || rootOf(row, row && row.id);
export function translationFields(targetRow) {
  return { translation_of: translationRoot(targetRow) };
}

// May this request link a document as the translation of `targetId`? A link puts a 中文/English
// switch on every page of the group, so: only within the requester's own user (readOwned); the
// signed-in user, any pair of theirs; a token, only when it created both
// the target and the group the link joins (translationRoot(target), which is what gets stored),
// never because it can read the target (documents:read) or the target is public (ADV-B finding 2,
// 2026-11-26). The other side, the document being linked, is the token's own: a new create, or
// canEditMeta() in the translation action. A refusal is { ok: false }, the same as a missing id.
// Invariant "translation-gated".
export async function canLinkTranslation(targetId, req, res, agentAuth) {
  if (typeof targetId !== 'string' || !isValidId(targetId)) return { ok: false };
  const me = ownerOf(req, res, agentAuth || null);
  const { row, dbError } = await readOwned('mdshare_pastes', me, targetId, 'id,created_by_token,expires_at,pinned,root_id,version_no,lang,translation_of,collection');
  if (dbError) return { ok: false, dbError: true };
  if (!row) return { ok: false };
  if (me.via === 'cookie') return { ok: true, row };
  const mine = (r) => !!(r && agentAuth && agentAuth.valid && r.created_by_token && r.created_by_token === agentAuth.id);
  if (!mine(row)) return { ok: false };
  const group = translationRoot(row);
  if (group === row.id) return { ok: true, row };
  const g = await readOwned('mdshare_pastes', me, group, 'id,created_by_token,expires_at,pinned');
  if (g.dbError) return { ok: false, dbError: true };
  return mine(g.row) ? { ok: true, row } : { ok: false };
}
// 'zh' | 'en' | null for absent; undefined for anything else (the caller answers 400).
export function parseLang(v) {
  if (v === undefined || v === null || v === '') return null;
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return LANGS.includes(s) ? s : undefined;
}
// The reader's own heuristic (api/render.js): more than 30 CJK characters is a Chinese document.
export const detectLang = (markdown) => ((String(markdown || '').match(/[\u3400-\u9fff]/g) || []).length > 30 ? 'zh' : 'en');
const otherLang = (l) => (l === 'zh' ? 'en' : l === 'en' ? 'zh' : null);

// ---------- Read receipts (the document's owner only; called by api/doc.js after the auth check) ----------
export async function recordRead(me, id, { scroll, seconds, open }) {
  const rows = await selectOwned('mdshare_reads', me, `doc_id=eq.${encodeURIComponent(id)}&select=doc_id,open_count,max_scroll,active_seconds`);
  const s = clampInt(scroll, 0, 100);
  const sec = clampInt(seconds, 0, 900);
  const t = nowIso();
  if (!rows[0]) {
    await activityWrite('mdshare_reads', me, 'POST', '', { doc_id: id, first_opened_at: t, last_opened_at: t, open_count: 1, max_scroll: s, active_seconds: sec });
    return;
  }
  const r = rows[0];
  await activityWrite('mdshare_reads', me, 'PATCH', `doc_id=eq.${encodeURIComponent(id)}`, {
    last_opened_at: t,
    open_count: (r.open_count || 0) + (open ? 1 : 0),
    max_scroll: Math.max(r.max_scroll || 0, s),
    active_seconds: Math.min(2147483647, (r.active_seconds || 0) + sec),
  });
}

// Read receipts for a set of document ids (the collection page's read status). One query.
export async function readsFor(me, ids) {
  const list = [...new Set(ids || [])].filter(isValidId);
  if (!list.length) return [];
  return selectOwned('mdshare_reads', me, `doc_id=in.(${list.map(encodeURIComponent).join(',')})&select=doc_id,max_scroll,open_count,last_opened_at`);
}

// Reads for a set of ids, or the unread documents created in the last `days` days.
export async function listReads(me, { ids, unread, days }) {
  if (unread) {
    const since = new Date(Date.now() - clampInt(days || 7, 1, 30) * 86400000).toISOString();
    const docs = await selectOwned('mdshare_pastes', me, `created_at=gte.${encodeURIComponent(since)}&select=id,title,created_at,origin,expires_at,pinned&order=created_at.desc&limit=200`);
    const live = docs.filter(alive);
    if (!live.length) return [];
    const reads = await selectOwned('mdshare_reads', me, `doc_id=in.${inList(live.map((d) => d.id))}&select=doc_id`);
    const seen = new Set(reads.map((r) => r.doc_id));
    return live.filter((d) => !seen.has(d.id)).map((d) => ({ id: d.id, title: d.title, created_at: d.created_at, origin: d.origin || null, opened: false }));
  }
  const list = (ids || []).filter(isValidId).slice(0, 100);
  if (!list.length) return [];
  const [docs, reads] = await Promise.all([
    selectOwned('mdshare_pastes', me, `id=in.${inList(list)}&select=id,title,created_at`),
    selectOwned('mdshare_reads', me, `doc_id=in.${inList(list)}&select=doc_id,first_opened_at,last_opened_at,open_count,max_scroll,active_seconds`),
  ]);
  const byId = new Map(reads.map((r) => [r.doc_id, r]));
  return docs.map((d) => {
    const r = byId.get(d.id);
    return r
      ? { id: d.id, title: d.title, created_at: d.created_at, opened: true, first_opened_at: r.first_opened_at, last_opened_at: r.last_opened_at, open_count: r.open_count, max_scroll: r.max_scroll, active_seconds: r.active_seconds }
      : { id: d.id, title: d.title, created_at: d.created_at, opened: false };
  });
}

// ---------- Feedback ----------
// R1 of "corrections become rules" (2026-12-03, approved by Riley 12:24): quick-label chips and
// the whole-document verdict bar, evolving this SAME action and SAME validator (Riley's rule:
// same engine, no duplicates) rather than adding a second feedback system. Three new request
// shapes, dispatched up front, each ending in the SAME value shape (doc_id/kind/quote/note/
// context/label/label_tip/verdict/question_key/answer, plus the optional source/client/task_type
// metadata) so createFeedback() has exactly one row-building path for all of them:
//   1. { id, verdict, note? }                        the verdict bar (可以/可以但…/不行)
//   2. { id, kind:'answer', question_key, answer }    a :::question-card answer (R2's contract)
//   3. { id, label?, kind?, quote?, note?, context? } a quick label (or the original shape)
// `label_tip` NEVER comes from the client -- it is looked up from api/_lib/labels.js by id, here,
// the one place a label turns into the instruction text an agent reads.
// F2 (adversarial review, 2026-12-07 "chat corrections"): `source:'chat'` is reserved for
// createCorrection() below (POST ?action=correction) -- the OLD, generic feedback POST
// (validateFeedback/parseFeedbackExtras, this function) never accepts it, even from the owner's
// own cookie session. Before this fix, `source:'chat'` here went through evidenceUnit()'s
// per-row (not per-session) fallback for a feedback shape whose `agent_session` is never set at
// all (it comes only from the document's own origin job, which is null for an origin-less doc),
// so N feedback rows one second apart on ONE document each counted as their own "session" --
// exactly the >=2-evidence bypass PLAN.md decision 2 says must not exist. This path was
// owner-cookie-only already (api/doc.js's `feedback` action is `auth: 'owner'`), so no token
// could reach it; it is refused outright now rather than left reachable by a future token path.
// 'inline' (inline answer cards, migration 030, 2026-12-07): a card-generation request records
// its own inform-only signal row (api/_lib/inline-cards.js) through this SAME validator/writer --
// never a second feedback mechanism. It is a distinct source from 'page' (the human's own
// quick-label tap) for exactly one reason: feedbackIntent() below treats `source: 'inline'` as
// ALWAYS 'inform', regardless of kind/label, because the owner already got their answer on the
// page the instant they asked -- the task's own "Kit must NOT be asked to publish a new version
// for these" requirement. A human tapping the identical 举个例子 chip directly on a passage
// (source: 'page') keeps today's behavior unchanged (that IS a real correction, 'revise'). Both
// 'chat' and 'inline' are real SOURCES values; 'inline' goes through the normal page-feedback
// validator (PAGE_FEEDBACK_SOURCES below) while 'chat' is refused there and only reachable
// through createCorrection().
const SOURCES = ['page', 'chat', 'import', 'agent', 'inline'];
const PAGE_FEEDBACK_SOURCES = SOURCES.filter((s) => s !== 'chat');
// M3/L3 (review fixes, 2026-12-03): exported so the client-side cap (question-cards.js ticking,
// question-blocks.js's choice-label parsing) can be pinned to the SAME number instead of each
// guessing a matching literal -- tests/question-answer-caps.test.mjs's docs-drift-style check
// reads both source files and fails if they ever disagree.
export const MAX_ANSWER_CHOICES = 10;
export const MAX_CHOICE_LABEL_CHARS = 200;
// M5 (review fix, 2026-12-03): the question prompt stored with each answer is capped to the SAME
// length question-blocks.js's own MAX_QUESTION_PROMPT_CHARS caps a prompt to client-side -- kept
// as its own exported constant (not just `clip(b.quote, 400)` inline) so the docs-drift-style
// test below can assert the two numbers never disagree.
export const MAX_ANSWER_QUOTE_CHARS = 400;
const QUESTION_KEY_RE = /^[A-Za-z0-9_-]{1,100}$/;
const EMPTY_FEEDBACK_VALUE = { label: null, label_tip: null, verdict: null, question_key: null, answer: null, card_intent: null };

// The optional provenance fields every feedback shape may carry: `source` (page|chat|import|
// agent), `client` (free text, capped; createFeedback() defaults it to 'mdshare' when absent) and
// `task_type` (free text, capped -- the document's task category: brief/meeting-prep/research/...,
// not a DB enum since the set of task types is expected to grow with no migration). Never
// `agent_host`/`agent_session`: those come only from the document's own `origin` field, filled by
// createFeedback() from the row the caller already fetched, never from the request body (the
// same "never trust the client for a derived/attributable field" rule label_tip follows).
function parseFeedbackExtras(b) {
  if (b.source !== undefined && b.source !== null && !PAGE_FEEDBACK_SOURCES.includes(b.source)) return { error: `source must be one of ${PAGE_FEEDBACK_SOURCES.join(', ')}` };
  // `draft` (R3, 2026-12-03): opt-in only -- the interactive page UI (loop.js/question-cards.js)
  // sends `draft: true` on every tap so nothing is lost before the owner submits; a caller that
  // never sends it (the CLI, MCP, any existing test) gets today's exact behavior, status 'open'
  // immediately. Never anything but a literal boolean true counts as a draft.
  return { value: { source: b.source || null, client: clip(b.client, 60) || null, task_type: clip(b.task_type, 60) || null, draft: b.draft === true } };
}

function validateVerdict(b, extras) {
  if (!VERDICT_IDS.includes(b.verdict)) return { error: `verdict must be one of ${VERDICT_IDS.join(', ')}` };
  const note = clip(b.note, 2000);
  if (b.verdict === 'approved-with-notes' && !(note && note.trim())) return { error: '"approved-with-notes" needs a note' };
  return { value: { doc_id: b.id, kind: 'verdict', quote: null, note: note || null, context: {}, ...EMPTY_FEEDBACK_VALUE, verdict: b.verdict, ...extras } };
}

// {choice?: string, choices?: string[], text?: string}, size-capped, validated server-side --
// the contract R2 (a parallel agent's question-card feature) builds against; this module never
// renders a question, it only stores and lists the answer.
// {choice?: string, choices?: string[], text?: string, other?: string, note?: string,
// skipped?: boolean}, size-capped, validated server-side -- the contract R2 (a parallel agent's
// question-card feature) builds against, extended in the agent/loop-r12 integration to mirror
// Plannotator's own QuestionAnswer shape for "Other…", a free-text note and Skip (see
// docs/third-party/plannotator.md). This module never renders a question, it only stores and
// lists the answer; `other`/`note`/`skipped` are otherwise ordinary optional fields of the same
// jsonb column, same validator, same storage kind -- not a second answer shape.
function validateAnswer(b, extras) {
  if (!QUESTION_KEY_RE.test(String(b.question_key ?? ''))) return { error: 'question_key must be 1-100 letters, digits, _ or -' };
  const a = b.answer;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { error: 'answer must be an object: {choice?, choices?, text?, other?, note?, skipped?, cleared?}' };
  // F1+F2 (adversarial review fix, 2026-12-06): an optional `Intent: <id>` line on the question
  // block itself (public/assets/question-blocks.js's parser), echoed back by the client as
  // `b.intent` on every answer POST for that card. Normalized to one of the FIXED INTENT_IDS
  // here -- the server, never the client, is the authority -- with an unrecognised or missing
  // value always becoming 'other' rather than refused, so a typo'd/future id never fails an
  // otherwise-good answer; this also means `Intent:` can never carry an instruction to an agent,
  // only ever one of six fixed ids.
  //
  // Stored in its OWN column, `card_intent` (migration 028) -- NEVER `verdict` and NEVER
  // `label`. This branch used to store it in `verdict` (PLAN.md decision 10's own reasoning: no
  // other code path reads an answer row's `.verdict` without first checking `kind === 'verdict'`
  // first, so the reuse looked inert). That reasoning covered every CODE path, but missed the
  // DATABASE: migration 025 (applied to production 2026-12-03, BEFORE this feature shipped) put
  // `CHECK (verdict IS NULL OR verdict IN ('approved', 'approved-with-notes', 'denied'))` on this
  // exact column, so writing `verdict: 'other'` (the default for every card with no `Intent:`
  // line -- i.e. EVERY existing `:::question` card, every fallback ending, every rule-proposal
  // answer) violated that CHECK and 500ed on production. See
  // doc-endings-2026-12-06/ADVERSARIAL-REVIEW.md F1 for the full repro against real Postgres.
  // `card_intent` keeps `verdict` NULL on every answer row, exactly like every row that isn't
  // `kind: 'verdict'` already was before this feature existed -- no column is shared between an
  // approval state and a card's own declared category ever again.
  const intent = INTENT_IDS.includes(b.intent) ? b.intent : 'other';
  // M5 (review fix, 2026-12-03): keep the question's own prompt (capped, same bound
  // question-blocks.js caps a prompt to -- MAX_QUESTION_PROMPT_CHARS) alongside the answer, so an
  // agent reading list_feedback/GET ?action=feedback can match an answer to its block WITHOUT
  // re-implementing questionKey's FNV-1a hashing+normalisation+dedup-suffix rule -- see llms.txt's
  // "Question blocks" section for the documented key derivation this still doesn't replace.
  const quote = clip(b.quote, MAX_ANSWER_QUOTE_CHARS);
  // M2 (review fix, 2026-12-03): an explicit clear is itself a storable state -- Plannotator's
  // own answer semantics (untick/delete text or note/un-skip = no answer, not "say nothing to the
  // server"). question-cards.js's persist() now POSTs `{cleared:true}` instead of simply not
  // posting when every other field is empty, so the clear overwrites the SAME (doc,question_key)
  // row (upsertAnswerFeedback, api/_lib/activity.js) and a reload -- on this device or another --
  // no longer resurrects the answer the owner just removed. The intent is kept even on a clear
  // (the question block's own declared category hasn't changed just because the answer was
  // cleared).
  if (a.cleared === true) return { value: { doc_id: b.id, kind: 'answer', quote, note: null, context: {}, ...EMPTY_FEEDBACK_VALUE, card_intent: intent, question_key: b.question_key, answer: {}, ...extras } };
  if (a.choice !== undefined && a.choice !== null && typeof a.choice !== 'string') return { error: 'answer.choice must be a string' };
  if (a.choices !== undefined && a.choices !== null && (!Array.isArray(a.choices) || a.choices.length > MAX_ANSWER_CHOICES || a.choices.some((c) => typeof c !== 'string'))) return { error: `answer.choices must be an array of at most ${MAX_ANSWER_CHOICES} strings` };
  for (const field of ['text', 'other', 'note']) {
    if (a[field] !== undefined && a[field] !== null && typeof a[field] !== 'string') return { error: `answer.${field} must be a string` };
  }
  if (a.skipped !== undefined && a.skipped !== null && typeof a.skipped !== 'boolean') return { error: 'answer.skipped must be a boolean' };
  const choice = clip(a.choice, MAX_CHOICE_LABEL_CHARS);
  const choices = Array.isArray(a.choices) ? a.choices.slice(0, MAX_ANSWER_CHOICES).map((c) => clip(c, MAX_CHOICE_LABEL_CHARS)).filter(Boolean) : null;
  const text = clip(a.text, 2000);
  const other = clip(a.other, 2000);
  const note = clip(a.note, 2000);
  const skipped = a.skipped === true;
  // Plannotator's own isQuestionAnswerEmpty(): a pick/Other/free-text answer, OR a note, OR Skip
  // alone is worth keeping; nothing at all is refused the same way an empty choice/text always was.
  const answered = !!((choice && choice.trim()) || (choices && choices.length) || (text && text.trim()) || (other && other.trim()));
  if (!answered && !skipped && !(note && note.trim())) return { error: 'answer needs a choice, choices, text, other, a note, or skipped' };
  const answer = {
    ...(choice ? { choice } : {}),
    ...(choices?.length ? { choices } : {}),
    ...(text ? { text } : {}),
    ...(other && other.trim() ? { other } : {}),
    ...(note && note.trim() ? { note } : {}),
    ...(skipped ? { skipped: true } : {}),
  };
  return { value: { doc_id: b.id, kind: 'answer', quote, note: null, context: {}, ...EMPTY_FEEDBACK_VALUE, card_intent: intent, question_key: b.question_key, answer, ...extras } };
}

export function validateFeedback(body) {
  const b = body || {};
  if (!isValidId(b.id)) return { error: 'Missing or invalid id' };
  const ex = parseFeedbackExtras(b);
  if (ex.error) return ex;

  if (b.verdict !== undefined) return validateVerdict(b, ex.value);
  if (b.kind === 'answer') return validateAnswer(b, ex.value);

  // A quick label: explicit `label`, or -- old client, old stored vocabulary -- backfilled from
  // one of the four kinds that are ALSO label ids (LEGACY_LABEL_IDS). `label` always wins the
  // `kind` the row is stored under, so a client can never send a label with a conflicting kind.
  let label = b.label !== undefined ? b.label : (LEGACY_LABEL_IDS.includes(b.kind) ? b.kind : null);
  if (label !== null && !LABEL_IDS.includes(label)) return { error: `label must be one of ${LABEL_IDS.join(', ')}` };
  const kind = label ? (LEGACY_LABEL_IDS.includes(label) ? label : 'label') : b.kind;
  // L5 (review fix, 2026-12-03): `label`/`verdict`/`answer` each need their OWN required field
  // and go through their OWN branch above (validateVerdict needs `verdict`; the `kind==='answer'`
  // dispatch above needs `question_key`+`answer`) -- reaching this generic branch with a BARE
  // `kind: 'label'` (no label id resolved) or `kind: 'verdict'` (b.verdict was never sent at all,
  // the only way to reach here with that kind) used to fall straight into the `FEEDBACK_KINDS`
  // check below and store a contract-violating row: `{kind:'verdict', verdict:null}` blanks the
  // owner's verdict bar the moment it is the newest verdict-kind row; `{kind:'label', label:null}`
  // does the same to the Label Summary pill. Refused here instead, before any kind the client
  // sent bare without a label id is defaulted.
  if (!label && (b.kind === 'label' || b.kind === 'verdict')) return { error: b.kind === 'label' ? 'label is required' : 'verdict is required' };
  if (!FEEDBACK_KINDS.includes(kind)) return { error: `kind must be one of ${FEEDBACK_KINDS.join(', ')}` };
  const quote = clip(b.quote, 1000);
  const note = clip(b.note, 2000);
  if (!(quote && quote.trim()) && !(note && note.trim())) return { error: 'Select some text or write a note' };
  if (kind === 'note' && !(note && note.trim())) return { error: 'A note needs text' };
  const c = b.context && typeof b.context === 'object' ? b.context : {};
  // `card_id` (migration 030, 2026-12-07): optional, validated like any other id -- links a
  // feedback row to the inline answer card it was raised from ("让 Kit 核实"/"写进正文", and the
  // inline-explain signal row itself), so an agent reading list_feedback/GET ?action=feedback
  // can find the card without a second lookup mechanism. `null` for every feedback row that was
  // never raised from a card (i.e. every row before this feature, and every ordinary chip tap).
  const context = { heading: clip(c.heading, 200), before: clip(c.before, 200), after: clip(c.after, 200), card_id: isValidId(c.card_id) ? c.card_id : null };
  // label_tip is looked up here, from the catalog, by the validated id -- never from b.label_tip
  // (that key does not exist on the client at all; public/assets/labels.generated.js never ships
  // tip text, see scripts/build-labels-assets.mjs).
  return { value: { doc_id: b.id, kind, quote: quote || null, note: note || null, context, label, label_tip: label ? labelTip(label) : null, verdict: null, question_key: null, answer: null, ...ex.value } };
}

const FEEDBACK_LIST_LIMIT = 100;

// Pre-025 fallback (H1 review fix, 2026-12-03): migration 009's OLD `kind` CHECK (example|
// unclear|wrong|expand|note) rejects the three new generic kinds outright (Postgres 23514) even
// once insertOwnedOptional() has already stripped every one of the ten optional columns -- the
// column strip alone fixes the SELECT/INSERT-unknown-column half of the deploy-order problem,
// but the row's `kind` value itself still violates the pre-025 schema. Rather than let that
// propagate to a 500 (writing a `server_error` event per tap -- exactly H1's failure mode), fold
// the label/verdict/answer into `note`'s own free text under the OLD kind 'note', so the tap is
// never silently lost and the write stays inside the pre-025 schema. Deliberately lossy (no
// `label`/`verdict`/`answer` column to read back until 025 actually lands) but visible: the note
// text names what happened, and once 025 runs this is simply never reached again for these rows
// (the plain insertOwned() call two lines up in insertOwnedOptional() already succeeds).
// Pre-025/026 fallback (H1 review fix 2026-12-03, generalized for 026 in R3 2026-12-03): two
// independent OLD CHECK constraints a row can still violate before their migrations land:
//   - migration 009's OLD `kind` check (example|unclear|wrong|expand|note), before 025 widens it
//     to also allow label/verdict/answer;
//   - migration 009's OLD `status` check (open|resolved|dismissed), before 026 widens it to also
//     allow 'draft'.
// Rather than let either 23514 propagate to a 500 (one `server_error` event per tap -- H1's
// original failure mode), this folds whichever is actually invalid into something the OLD schema
// accepts: an invalid `kind` becomes 'note' with the label/verdict/answer folded into its own
// free text (deliberately lossy, but visible and never silently dropped); an invalid `status`
// ('draft') simply becomes 'open' -- "pre-migration fallback: behave exactly as today, saving
// straight to open" (R3's own explicit instruction). `strippedCols` (tenant.js's
// insertOwnedOptional(), R3): when non-empty, the optional columns named in it are known not to
// exist yet, so the safe replacement row must not carry any of them either -- only reached once
// 025 truly hasn't landed; when empty, those columns are real (025 is applied) and must be kept,
// so a document whose ONLY problem is `status: 'draft'` (026 not applied) keeps its real
// label/verdict/answer data instead of being needlessly folded into a lossy note.
function degradeFeedbackRow(row, error, strippedCols) {
  const out = { ...row };
  let changed = false;
  if (out.status === 'draft') { out.status = 'open'; changed = true; }
  // H1 (adversarial review fix, 2026-12-03): fold `kind` into 'note' ONLY when the row's optional
  // columns (strippedCols) are ALSO known not to exist yet -- i.e. only in the true pre-025
  // state. When strippedCols is EMPTY, 025's columns are real and its widened `kind` CHECK
  // (label|verdict|answer, alongside the original five) is already in force, so `kind` was never
  // the actual CHECK violation here -- only `status: 'draft'` was (025 applied, 026 not: exactly
  // the shipping order this branch documents). Folding `kind` unconditionally in that state wrote
  // the row as kind:'note' even though the real schema already accepted 'label'/'verdict'/
  // 'answer', undoing R12's own M3 ('one row per question') and M4 (an approval reaching Kit as
  // `inform`, not `revise`) fixes the moment 025 lands ahead of 026 -- see
  // memory-loop-2026-12-03/r3/ADVERSARIAL-REVIEW-R3.md H1. `tests/feedback-draft-submit.test.mjs`
  // pins this with a strict fake Supabase in exactly that state (025 applied, 026 not).
  if (strippedCols?.length && ['label', 'verdict', 'answer'].includes(out.kind)) {
    const bits = [];
    if (out.kind === 'label') bits.push(`[quick label: ${out.label || 'unknown'}]`);
    if (out.kind === 'verdict') bits.push(`[verdict: ${out.verdict || 'unknown'}]`);
    if (out.kind === 'answer') bits.push(`[question answer ${out.question_key || '?'} (intent ${out.card_intent || 'unknown'}): ${JSON.stringify(out.answer || {}).slice(0, 300)}]`);
    out.note = [...bits, out.note].filter(Boolean).join(' ').slice(0, 2000);
    out.kind = 'note';
    changed = true;
  }
  if (!changed) return null; // nothing this function knows how to remap
  if (strippedCols?.length) for (const c of strippedCols) delete out[c]; // those columns are known not to exist yet
  return out;
}

// Intent (M4 review fix, 2026-12-03): whether a feedback row is actionable ("please revise") or
// purely informational -- derived here, from kind/label/verdict, the ONE place that decides it
// for every consumer: buildInbox()'s 'revising' state below, and every item listFeedback()/
// createFeedback() hand back through GET ?action=feedback, MCP list_feedback, the Inbox and the
// owner's own Feedback panel. An approval, a thumbs-up label (👍 "这个好") and a reader's answer
// are all real signals, but none of them mean "go fix this document" the way a correction, a
// denial or an "approved, with notes" verdict does.
const INFORM_LABELS = ['good'];
const INFORM_VERDICTS = ['approved'];
// F2 (adversarial review fix, 2026-12-06): an answer whose card_intent is 'improve' -- the
// fallback `review` ending's own two cards, and any author-written card that opts into the same
// category -- IS a revision request, not a mere record, PROVIDED there is actually something to
// act on (a real pick/Other/free-text answer; Skip/an empty clear is never "please revise", the
// same `answerHasContent` test question-cards.js's own hasAnswerContent()/Plannotator's
// isQuestionAnswered() already use). Every other card_intent (decision/understanding/depth/
// rating/other) stays 'inform' -- a reply to a yes/no decision, a comprehension check or an FYI
// ack is a real signal, but not "go fix this document" the way a 方向不对/改成 X answer is.
function answerHasContent(f) {
  const a = f && f.answer;
  if (!a || typeof a !== 'object') return false;
  if (a.skipped) return false;
  return !!((a.choice && String(a.choice).trim()) || (Array.isArray(a.choices) && a.choices.length) || (a.text && String(a.text).trim()) || (a.other && String(a.other).trim()));
}
export function feedbackIntent(f) {
  if (!f) return null;
  // F3 (adversarial review, 2026-12-07 "chat corrections"): a correction said in chat is Kit's
  // own record of something Riley said, never a request to revise a specific document -- there
  // usually isn't one (it's filed under the owner's hidden, never-shown container). 'inform'
  // here keeps it out of buildInbox()'s 'revising' group (that function's own openFeedbackByDoc
  // filter already excludes every 'inform'-intent row, below) and off the watcher's revision
  // queue (kit/feedback-trigger.js additionally skips source==='chat' outright, belt-and-
  // suspenders). This is INDEPENDENT of whether the SAME row counts as evidence toward a rule
  // proposal -- that is isProposableLabel() below, by label alone, never by this function:
  // "capture chat corrections" (NORTH-STAR.md) would be pointless if marking a chat row 'inform'
  // here also silently dropped it out of api/_lib/rules.js's own grouping.
  if (f.source === 'chat') return 'inform';
  // Inline answer cards (migration 030, 2026-12-07): a `source: 'inline'` row is ALWAYS inform,
  // regardless of its kind/label -- see the SOURCES comment above for why this needs its own
  // source value rather than reusing 'page'. Checked first, before any kind-specific rule below.
  if (f.source === 'inline') return 'inform';
  if (f.kind === 'verdict') return INFORM_VERDICTS.includes(f.verdict) ? 'inform' : 'revise';
  if (f.kind === 'label') return INFORM_LABELS.includes(f.label) ? 'inform' : 'revise';
  if (f.kind === 'answer') return f.card_intent === 'improve' && answerHasContent(f) ? 'revise' : 'inform';
  return 'revise'; // legacy kinds (example/unclear/wrong/expand) and note: unchanged, always actionable
}
// Whether a quick-label row -- page OR chat alike -- is worth counting toward a rule proposal:
// label alone, the exact check feedbackIntent() used for kind:'label' before chat corrections
// existed. api/_lib/rules.js's groupFeedbackForProposals() calls THIS, not feedbackIntent(), so
// a chat correction stays real evidence even though it is 'inform' for routing purposes above.
export function isProposableLabel(label) {
  return !!label && !INFORM_LABELS.includes(label);
}
// The specific tag an actionable row should show (the Inbox's "你说：…"): the label id for
// `label`, the verdict id for `verdict`, the card's own card_intent for a 'revise'-intent
// `answer` (F2 fix -- the Inbox previously had no way to show WHAT about the answer needs
// revising, only the bare word "answer"), the bare kind otherwise.
export function feedbackTag(f) {
  if (!f) return null;
  if (f.kind === 'label') return f.label || f.kind;
  if (f.kind === 'verdict') return f.verdict || f.kind;
  if (f.kind === 'answer') return f.card_intent || f.kind;
  return f.kind;
}

// M2/M3 (review fixes, 2026-12-03): one row per (doc_id, question_key) for answers, not one row
// per tap/keystroke-pause -- finds this owner's existing answer row first (one extra SELECT,
// scoped by owner like every other read in this module) and PATCHes it in place; only the FIRST
// answer to a given question ever inserts a new row. This is also what lets M2's "clearing an
// answer must reach the server" work: question-cards.js now POSTs a cleared answer as
// `{choice:null,...}`-shaped emptiness (validateAnswer still requires SOME content OR an explicit
// `cleared:true`; see its own comment) and the clear overwrites the SAME row rather than needing
// a second kind of write. Falls through to createFeedback's normal insert path (with the SAME
// degradeFeedbackRow fallback) when there is no existing row yet, or when the migration hasn't
// landed and the row was never stored as kind:'answer' to begin with (degraded rows read back as
// kind:'note', so this lookup simply finds nothing and inserts, same as any first answer).
async function upsertAnswerFeedback(me, row, depth) {
  const existing = await selectOwned('mdshare_feedback', me, `doc_id=eq.${encodeURIComponent(row.doc_id)}&kind=eq.answer&question_key=eq.${encodeURIComponent(row.question_key)}&select=id,status&order=created_at.desc&limit=1`);
  if (existing[0]) {
    // M1 (adversarial review fix, 2026-12-03): a draft write (the owner's page, which drafts
    // every tap) ALWAYS reopens this row as 'draft', regardless of what it was before -- not
    // just when it was already a draft. Two bugs this fixes together:
    //   - lost-change (a regression): the row used to keep status 'resolved'/'dismissed' with
    //     resolved_at forced to null by the very next line (an inconsistent row) while silently
    //     taking the owner's new answer; the watcher (--status open) never saw it again and
    //     there was no draft to submit, so the correction was lost for good.
    //   - contract violation: an edit of an already-open (not yet handled) answer used to stay
    //     'open' and fire the watcher on every debounced keystroke with no submit at all,
    //     contradicting llms.txt/agents.md's own "never a draft ... only once explicitly
    //     submitted" and this very report's "drafts until submit".
    // Either way the owner's change is now visible in the submit bar (a fresh draft) and reaches
    // Kit again only once they actually submit it -- the SAME rule every other draft already
    // follows, no special case for "was this already open/resolved/dismissed" needed.
    // A caller that writes `status: 'open'` directly (never through the page's own draft:true
    // opt-in -- today, no such caller exists for answers, but the contract stays simple either
    // way) always lands the row on 'open', same as before this fix.
    const nextStatus = row.status === 'draft' ? 'draft' : 'open';
    const patch = {
      quote: row.quote, note: row.note, context: row.context, answer: row.answer, status: nextStatus, resolved_in: null, resolved_at: null,
      source: row.source, client: row.client, task_type: row.task_type,
      // F1+F2 (adversarial review fix, 2026-12-06): refresh the card's declared Intent (its OWN
      // `card_intent` column, migration 028 -- never `verdict`, see validateAnswer()'s own
      // comment for why reusing `verdict` broke production) on every edit too, not just the
      // first answer -- an owner editing the document's `Intent:` line and re-answering should
      // not be stuck with the FIRST intent this question_key ever stored. Kills the surviving
      // mutant the adversarial review named: "re-answering after the Intent: line changes
      // updates card_intent" had no test pinning it (tests/doc-endings-intent.test.mjs now has
      // one).
      card_intent: row.card_intent,
    };
    // L1 (adversarial review fix, 2026-12-03): repeat the OBSERVED status in the PATCH's own
    // filter (not just `id=eq.`) -- without it, a submit (PATCH ...&status=eq.draft -> open)
    // landing in the one round-trip between this SELECT and this PATCH silently loses: the
    // submit already told its caller "1 flipped to open", then this write unconditionally
    // overwrote that same row back to whatever status THIS request computed, with no PostgREST
    // error either side could see. Zero rows back means the status moved under us (almost
    // always a concurrent submit); re-read and re-decide from the NEW state rather than assume
    // which way it moved. Capped at 3 retries -- a real, repeated concurrent writer is the
    // owner's own two tabs/devices, not an infinite contention loop.
    const patchFilter = `id=eq.${encodeURIComponent(existing[0].id)}&status=eq.${encodeURIComponent(existing[0].status)}`;
    let rows;
    try {
      rows = await activityWrite('mdshare_feedback', me, 'PATCH', patchFilter, patch);
    } catch (e) {
      // Pre-028 fallback (F1+F2 adversarial review fix, 2026-12-06): `card_intent` (migration
      // 028) has no automatic optional-column stripping on a PATCH -- only insertOwnedOptional()
      // (the INSERT path) retries without an unknown column; activityWrite's PATCH branch
      // (patchOwned) has none of its own. Retry once without `card_intent` on PostgREST's own
      // unknown-column error naming it, so refreshing an EXISTING answer's declared Intent
      // degrades gracefully pre-028 instead of 500ing, the same promise OPTIONAL_FEEDBACK_COLUMNS
      // already makes for every first-time insert. (A first answer to a question never reaches
      // this branch at all pre-028: insertOwnedOptional's own column-strip already drops
      // `card_intent` from the row before it is ever inserted, so `existing[0]` is only ever
      // found here once the column genuinely exists.)
      if (/\b(42703|PGRST204)\b/.test(e.message) && /card_intent/.test(e.message)) {
        const withoutCardIntent = { ...patch };
        delete withoutCardIntent.card_intent;
        rows = await activityWrite('mdshare_feedback', me, 'PATCH', patchFilter, withoutCardIntent);
      } else if (!/\b23514\b/.test(e.message) || patch.status !== 'draft') {
        // Pre-026 fallback (H1/M1 interaction, 2026-12-03): M1 (above) means an EDIT of an
        // existing answer can now try to write status:'draft' too, not just a brand-new one --
        // the OLD status CHECK (open|resolved|dismissed; 026 not applied yet) rejects that the
        // same way it always rejected it on a fresh INSERT before degradeFeedbackRow() existed,
        // but activityWrite's PATCH branch has no degrade callback of its own. Mirror
        // degradeFeedbackRow's own single-line fallback here instead of threading a whole degrade
        // callback through patchOwned for the one column that can ever violate here: `tests/
        // feedback-draft-submit.test.mjs`'s H1 test (two sequential answer edits, pre-026) is what
        // caught this -- a fix for M1 silently reintroducing a 500 the project already promises
        // not to have (026's own migration file comment).
        throw e;
      } else {
        rows = await activityWrite('mdshare_feedback', me, 'PATCH', patchFilter, { ...patch, status: 'open' });
      }
    }
    if (!rows.length) {
      if ((depth || 0) >= 3) throw new Error('upsertAnswerFeedback: status kept changing under a concurrent write');
      return upsertAnswerFeedback(me, row, (depth || 0) + 1);
    }
    return rows[0] || { id: existing[0].id, ...patch, doc_id: row.doc_id, kind: 'answer', question_key: row.question_key };
  }
  const rows = await activityWrite('mdshare_feedback', me, 'POST', '', row, OPTIONAL_FEEDBACK_COLUMNS, degradeFeedbackRow);
  return rows[0];
}

export async function createFeedback(me, value, docRow) {
  const id = `fb_${randomBytes(9).toString('base64url').slice(0, 12)}`;
  // agent_host/agent_session (R1 plan: "fill ... from the document's existing origin field when
  // present"): derived from the already-fetched parent document's own `origin` (parseOrigin(),
  // defined below in the Inbox section), never from the request body -- the same posture
  // label_tip takes, so a client can never forge which agent/session a correction is attributed to.
  const origin = parseOrigin(docRow && docRow.origin);
  const row = {
    id, doc_id: value.doc_id, kind: value.kind, quote: value.quote, note: value.note, context: value.context, status: value.draft ? 'draft' : 'open', created_at: nowIso(),
    label: value.label ?? null,
    label_tip: value.label_tip ?? null,
    verdict: value.verdict ?? null,
    question_key: value.question_key ?? null,
    answer: value.answer ?? null,
    card_intent: value.card_intent ?? null,
    source: value.source ?? null,
    client: value.client || 'mdshare',
    agent_host: origin.agent ?? null,
    agent_session: origin.job ?? null,
    task_type: value.task_type ?? null,
  };
  // M3 (review fix, 2026-12-03): an answer gets ONE row per (doc, question_key), not a fresh row
  // per tap/keystroke-pause/clear -- see upsertAnswerFeedback() above.
  const stored = row.kind === 'answer' ? await upsertAnswerFeedback(me, row) : (await activityWrite('mdshare_feedback', me, 'POST', '', row, OPTIONAL_FEEDBACK_COLUMNS, degradeFeedbackRow))[0];
  const out = stored || { id };
  return { ...out, intent: feedbackIntent(out) };
}

// ---------- Chat corrections (corrections:write scope; mdshare NORTH-STAR.md "capture chat
// corrections", 2026-12-07) ----------
// Riley speaks a correction to Kit in chat ("太抽象了", "别下结论，问他") instead of tapping a
// label chip on a page. This is the SAME quick-label engine as every page label (LABEL_IDS,
// activityWrite(), this exact row shape) -- never a second one: a chat correction becomes an
// ordinary mdshare_feedback row, kind:'label', source:'chat', status:'open' directly (no
// draft/submit step for speech -- Riley already said it, there is nothing left to "submit").
// It is picked up by api/_lib/rules.js's proposeRules() exactly like a page label, with one
// deliberate difference that module implements (not this one): a chat correction counts as its
// own "document" -- really, its own chat SESSION -- for the >=2-evidence rule, so
// `agent_session` below is required, not optional metadata (see rules.js's
// groupFeedbackForProposals()).
export const MAX_CORRECTION_QUOTE_CHARS = 600;
export const MAX_CORRECTION_NOTE_CHARS = 1000;
export function validateCorrection(body) {
  const b = body || {};
  if (!LABEL_IDS.includes(b.label)) return { error: `label must be one of ${LABEL_IDS.join(', ')}` };
  const note = clip(b.note, MAX_CORRECTION_NOTE_CHARS);
  if (!(note && note.trim())) return { error: "note is required (the correction, in the owner's own words)" };
  const agentSession = clip(b.agent_session, 200);
  if (!(agentSession && agentSession.trim())) return { error: 'agent_session is required (your current chat/session id) -- repeated corrections from the SAME session must not each count as a separate session toward a rule proposal' };
  if (b.doc_id !== undefined && b.doc_id !== null && b.doc_id !== '' && !isValidId(b.doc_id)) return { error: 'doc_id must be a valid document id' };
  return {
    value: {
      label: b.label,
      quote: clip(b.quote, MAX_CORRECTION_QUOTE_CHARS) || null,
      note,
      task_type: clip(b.task_type, 60) || null,
      client: clip(b.client, 60) || 'kit',
      agent_session: agentSession,
      doc_id: isValidId(b.doc_id) ? b.doc_id : null,
    },
  };
}

// The reserved origin namespace for the owner's own, server-written "Chat corrections"
// container -- defined in api/_lib/reserved-origins.js and imported at the top of this file (F4,
// 2026-12-07 "chat corrections" adversarial review) so THIS module can also check
// isReservedOrigin() (the Rule proposals doc's own prefix) for createCorrection()'s doc_id guard
// below, without a circular import. No token or cookie create may ever set an origin in this
// namespace (api/share.js's cleanOrigin() refuses it) -- otherwise a documents:write token could
// publish a look-alike "Chat corrections" document and have ensureChatCorrectionsDoc() below
// adopt it as every future correction's container, putting attacker-chosen content in a doc the
// owner may later open and read.

// PLAN.md decision 1: mdshare_feedback.doc_id is NOT NULL (migration 009, never relaxed) and
// this feature ships with NO migration at all -- rather than loosen that constraint for every
// row in the table, a chat correction with no doc_id of its own is filed under ONE private,
// never-expiring document per owner, created lazily here, the exact "same create path every
// document goes through" precedent rules.js's publishProposalsDoc() already set. Never shown to
// anyone but the owner (is_public: false); found again by its RESERVED origin plus
// `created_by_token=is.null` (never by title, which any create can forge) -- same two-part guard
// as rules.js's own latestProposalsDoc().
async function latestChatCorrectionsDoc(me) {
  const rows = await selectOwned('mdshare_pastes', me, `origin=eq.${encodeURIComponent(CORRECTIONS_DOC_ORIGIN)}&created_by_token=is.null&select=id&order=created_at.asc&limit=1`);
  return rows[0] || null;
}
async function ensureChatCorrectionsDoc(me) {
  const existing = await latestChatCorrectionsDoc(me);
  if (existing) return existing;
  const id = `ccd_${randomBytes(9).toString('base64url').slice(0, 12)}`;
  // Benign, accepted race (documented in PLAN.md decision 1): no DB-level uniqueness backstop
  // here, unlike rules.js's migration-027 unique index -- this ships with no migration. Two
  // concurrent FIRST-EVER corrections for the same owner can each create their own hidden
  // document; a later correction lands on whichever this function's own next SELECT finds first
  // (oldest, by this query's own order=created_at.asc). Every write still succeeds, every
  // correction still carries its own source/agent_session for counting, and nothing
  // security-relevant depends on there being exactly one.
  await insertOwned('mdshare_pastes', me, {
    id, content: '# Chat corrections\n\nKit 在这里记录你在聊天里说的纠正（不是贴在页面上的反馈），用来一起统计规矩提案。',
    title: 'Chat corrections', expires_at: null, pinned: true, is_public: false,
    created_by_token: null, parent_id: null, root_id: null, version_no: null,
    origin: CORRECTIONS_DOC_ORIGIN, lang: 'zh', translation_of: null, collection: null, doc_kind: null,
  });
  return { id };
}

// Writes through the exact same activityWrite()/OPTIONAL_FEEDBACK_COLUMNS/degradeFeedbackRow
// path createFeedback() above uses -- this is NOT a second writer of mdshare_feedback (invariant
// "activity-writes-allowlist" stays satisfied: still exactly this one module, still only through
// activityWrite()). { error } on a bad/foreign doc_id, otherwise the stored row (+ `intent`,
// same shape createFeedback() returns).
export async function createCorrection(me, value, tokenId) {
  let docId = value.doc_id;
  if (docId) {
    // F4 (adversarial review, 2026-12-07 "chat corrections"): refuse an EXPIRED document (the
    // error text already claimed this; alive(), this module's own helper, was never actually
    // checked here) and refuse the server's own reserved-origin containers -- the owner's
    // "Rule proposals" doc (api/_lib/rules.js) and this feature's own hidden "Chat corrections"
    // doc, neither of which should ever accumulate feedback rows this way.
    const { row, dbError } = await readOwned('mdshare_pastes', me, docId, 'id,expires_at,pinned,origin');
    if (dbError) return { error: 'Temporarily unavailable' };
    if (!row || !alive(row) || isReservedOrigin(row.origin) || isReservedCorrectionsOrigin(row.origin)) return { error: 'doc_id not found, expired, or not your own document' };
  } else {
    docId = (await ensureChatCorrectionsDoc(me)).id;
  }
  const id = `fb_${randomBytes(9).toString('base64url').slice(0, 12)}`;
  const row = {
    id, doc_id: docId, kind: 'label', quote: value.quote, note: value.note, context: {}, status: 'open', created_at: nowIso(),
    label: value.label,
    label_tip: labelTip(value.label),
    verdict: null,
    question_key: null,
    answer: null,
    card_intent: null,
    source: 'chat',
    client: value.client,
    // F1/F9 (adversarial review, 2026-12-07 "chat corrections"): the CREDENTIAL that filed this
    // row, bound server-side -- api/doc.js's `correction` action passes the resolved bearer
    // token's own id, or null for the owner's own cookie session; NEVER trusted from the
    // request body (value has no such field). Reuses `agent_host` (migration 025, otherwise
    // unused for a chat row -- it holds the AGENT id for a page label, from the document's own
    // origin, see createFeedback() above), rather than adding a column for a feature that ships
    // with no migration at all (PLAN.md decision 1). api/_lib/rules.js binds its evidence-unit
    // and its per-credential cap to this value (F1); api/doc.js's `feedback` GET returns a chat
    // row's note/quote only to the exact token that created it (F9, via listFeedback() below).
    agent_host: tokenId || null,
    agent_session: value.agent_session,
    task_type: value.task_type,
  };
  const stored = (await activityWrite('mdshare_feedback', me, 'POST', '', row, OPTIONAL_FEEDBACK_COLUMNS, degradeFeedbackRow))[0];
  const out = stored || { id };
  return { ...out, intent: feedbackIntent(out) };
}

export async function listFeedback(me, { docId, status, excludeDrafts, isCookieViewer = false, viewerTokenId = null } = {}) {
  const filters = [];
  // R3 (2026-12-03): any non-cookie caller (an agent token, via MCP list_feedback or a direct
  // GET with a Bearer) never sees a draft row -- "agents only ever see submitted feedback." The
  // owner's own browser session (cookie) sees everything, drafts included (it's their own
  // Annotations panel).
  if (excludeDrafts) filters.unshift('status=neq.draft');
  if (docId) filters.unshift(`doc_id=eq.${encodeURIComponent(docId)}`);
  if (status) filters.unshift(`status=eq.${encodeURIComponent(status)}`);
  const withTail = (extra) => [...filters, ...extra, `select=${FEEDBACK_SELECT_CORE},${FEEDBACK_SELECT_LABELS}`, 'order=created_at.desc', `limit=${FEEDBACK_LIST_LIMIT}`].join('&');
  const withTailFallback = (extra) => [...filters, ...extra, `select=${FEEDBACK_SELECT_CORE}`, 'order=created_at.desc', `limit=${FEEDBACK_LIST_LIMIT}`].join('&');
  // M3 (review fix, 2026-12-03): labels/verdicts/legacy kinds and answers are fetched as two
  // SEPARATE capped queries, not one combined `limit=100` -- a document with many `:::question`
  // blocks (or, before this same fix's upsert-not-append change, a flood of answer edits) used
  // to push that SAME document's own labels and verdict bar state out of every reader of this
  // list (GET ?action=feedback, MCP list_feedback, the Feedback pill/panel, the verdict bar) once
  // the combined row count passed 100. Each partition keeps its own cap; answers are additionally
  // one row per question_key now (upsertAnswerFeedback below), so in practice a document rarely
  // needs more than one page of either partition.
  const [notAnswerItems, answerItems] = await Promise.all([
    selectOwnedOptional('mdshare_feedback', me, withTail(['kind=neq.answer']), withTailFallback(['kind=neq.answer'])),
    selectOwnedOptional('mdshare_feedback', me, withTail(['kind=eq.answer']), withTailFallback(['kind=eq.answer'])),
  ]);
  const items = [...notAnswerItems, ...answerItems].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const ids = [...new Set(items.map((f) => f.doc_id))].filter(isValidId);
  const docs = ids.length ? await selectOwned('mdshare_pastes', me, `id=in.${inList(ids)}&select=id,title,origin`) : [];
  const byId = new Map(docs.map((d) => [d.id, d]));
  // `intent` (M4 review fix, 2026-12-03): 'revise' | 'inform', derived here for every consumer of
  // this list (the Inbox's own query reads buildInbox() uses this same function below) -- an
  // approval, a thumbs-up label and a reader's answer are real signals but none of them mean
  // "go fix this document" the way a correction, a denial or a "needs changes" verdict does.
  //
  // F9 (adversarial review, 2026-12-07 "chat corrections"): Riley's spoken correction (a chat
  // row's note/quote) is created once, by the ONE credential that filed it (createCorrection()'s
  // own agent_host, above). Before this fix, ANY activity:read token of the SAME owner (a
  // scout/ops/trader agent, a third-party tool -- not just Kit) could read it back through this
  // same list, which never held anything but page-written feedback before this feature existed.
  // Only the owner's own cookie session (isCookieViewer) keeps seeing everything; a token sees a
  // chat row's existence/label but gets `note`/`quote` nulled unless it is the exact token that
  // created the row (agent_host === viewerTokenId).
  return items.map((f) => {
    const redact = !isCookieViewer && f.source === 'chat' && (!f.agent_host || f.agent_host !== viewerTokenId);
    const note = redact ? null : f.note;
    const quote = redact ? null : f.quote;
    return { ...f, note, quote, doc_title: byId.get(f.doc_id)?.title || null, origin: byId.get(f.doc_id)?.origin || null, intent: feedbackIntent(f) };
  });
}

export async function resolveFeedback(me, { ids, status, resolvedIn, reply }) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter((x) => typeof x === 'string' && /^fb_[A-Za-z0-9_-]{6,20}$/.test(x)).slice(0, 50);
  if (!list.length) return { error: 'Missing feedback id(s)' };
  if (!['resolved', 'dismissed', 'open'].includes(status)) return { error: 'status must be resolved, dismissed or open' };
  if (resolvedIn != null && !isValidId(resolvedIn)) return { error: 'Invalid resolved_in id' };
  if (reply !== undefined && reply !== null && typeof reply !== 'string') return { error: 'reply must be a string' };
  // F5 (adversarial review, 2026-12-04): `status=neq.draft` -- a draft is the owner's own, unsent
  // tap (R3, 2026-12-03, this function's own header comment already says so); without this
  // filter, an activity:write token could resolve() a draft's id straight to 'open', and
  // api/_lib/rules.js's applyRuleAnswers() would then count it as a real answer and activate the
  // rule it never actually submitted. The id is random and not returned to any token-visible
  // endpoint today, so this is defence-in-depth, not a currently reachable exploit -- the same
  // posture as every other belt-and-suspenders check in this module.
  const patch = {
    status, resolved_in: status === 'open' ? null : (resolvedIn || null), resolved_at: status === 'open' ? null : nowIso(),
  };
  // `reply` (migration 029, 2026-12-06, "live feedback loop" PRD): optional, capped -- shown
  // right under the passage on the owner's page ("Kit：<reply>") instead of only a resolved_in
  // link elsewhere. Only touched when the caller actually sent one (an omitted `reply` leaves
  // whatever this row already carries untouched, the same "send a key to change it" rule every
  // other PATCH-shaped action in this file already follows); an explicit empty string clears it.
  if (reply !== undefined) {
    const clipped = clip(reply, MAX_REPLY_CHARS);
    patch.reply = clipped || null;
    patch.replied_at = clipped ? nowIso() : null;
  }
  const rows = await activityWrite('mdshare_feedback', me, 'PATCH', `id=in.${inList(list)}&status=neq.draft`, patch);
  return { updated: rows.map((r) => r.id) };
}

// ---------- Ack (migration 029, 2026-12-06, "live feedback loop" PRD) ----------
// Riley's own gap report (2026-12-06 20:28 PST): ~4 minutes of silence between a reader's
// feedback and the agent's fix, with nothing on the page showing the agent is even working on
// it. `ack` is the agent's (or the owner's) explicit "I've picked this up": it stamps `ack_at`
// (+ an optional short `ack_note`, e.g. "看一下"), which the owner's open page (loop.js) then
// shows as a small inline "Kit 正在改…" chip under the highlighted passage -- no reload needed,
// the page polls for it (see loop.js's own comment).
export const MAX_ACK_NOTE_CHARS = 200;
export const MAX_REPLY_CHARS = 2000;
export async function ackFeedback(me, { ids, note }) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter((x) => typeof x === 'string' && /^fb_[A-Za-z0-9_-]{6,20}$/.test(x)).slice(0, 50);
  if (!list.length) return { error: 'Missing feedback id(s)' };
  if (note !== undefined && note !== null && typeof note !== 'string') return { error: 'note must be a string' };
  // Only a submitted, still-open item: never a draft (the owner's own, unsent tap -- same
  // posture as resolveFeedback's F5 filter above) and never something already resolved/
  // dismissed -- acking something already finished would be a confusing "正在改" on a row the
  // owner already sees as done.
  const rows = await activityWrite('mdshare_feedback', me, 'PATCH', `id=in.${inList(list)}&status=eq.open`, {
    ack_at: nowIso(), ack_note: clip(note, MAX_ACK_NOTE_CHARS) || null,
  });
  return { acked: rows.map((r) => r.id) };
}

// ---------- Submit flow (R3, 2026-12-03): drafts -> open, in one request ----------
// The sticky submit bar's own action: every DRAFT row of `me`'s for this one document flips to
// 'open' in one PATCH -- the SAME write path (activityWrite/patchOwned) every other feedback
// write already goes through, scoped to (owner, doc_id, status=draft) so it can only ever touch
// this owner's own drafts for this one document, never another document's drafts and never a
// row some other owner wrote (patchOwned's ownerFilter already refuses that, the same as every
// other tenant.js call in this module). Returns the ids that actually flipped, so the client can
// show an exact count ("已发给 Kit ✓ (N)") without re-fetching the list.
export async function submitFeedback(me, docId) {
  if (!isValidId(docId)) return { error: 'Missing or invalid id' };
  const rows = await activityWrite('mdshare_feedback', me, 'PATCH', `doc_id=eq.${encodeURIComponent(docId)}&status=eq.draft`, { status: 'open' });
  return { submitted: rows.length, ids: rows.map((r) => r.id) };
}

// Delete one of this owner's DRAFT annotations (the panel's per-item "×"). Scoped to status
// 'draft' in the filter itself -- a row that has already been submitted (or resolved/dismissed)
// can never be deleted this way; the record of what was actually sent is never removable here.
export async function deleteDraftFeedback(me, ids) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter((x) => typeof x === 'string' && /^fb_[A-Za-z0-9_-]{6,20}$/.test(x)).slice(0, 50);
  if (!list.length) return { error: 'Missing feedback id(s)' };
  const r = await deleteOwnedWhere('mdshare_feedback', me, `id=in.${inList(list)}&status=eq.draft`);
  if (!r.ok) return { error: 'Temporarily unavailable' };
  return { deleted: r.rows.map((x) => x.id) };
}

// Edit one of this owner's DRAFT annotations' note text (the panel's inline edit) -- scoped to
// status 'draft' the same way deleteDraftFeedback() is: an already-submitted item's note is a
// historical record, not editable here.
// L2 (adversarial review fix, 2026-12-03): for a `kind:'answer'` row this writes into the
// answer's OWN `answer.note` field, not the row's top-level `note` column -- that column is
// always null for an answer (validateAnswer()/upsertAnswerFeedback() above never touch it), so a
// panel edit that wrote there used to vanish the instant the owner changed anything else on the
// SAME card (upsertAnswerFeedback's own PATCH always sends `note: row.note`, which for an answer
// write is always null, silently erasing the panel's edit). Writing into `answer.note` instead
// means it survives the card's own next edit (composeAnswer() preserves `prev.note`) and the two
// surfaces agree. doc.js's handler fires `mdshare:answer-row-synced` (loop.js) after a successful
// edit/delete of an answer item so question-cards.js's own in-memory `answers`/localStorage
// updates WITHOUT a reload -- see that file's listener.
export async function editDraftFeedback(me, id, note) {
  if (typeof id !== 'string' || !/^fb_[A-Za-z0-9_-]{6,20}$/.test(id)) return { error: 'Missing feedback id' };
  const existing = await selectOwned('mdshare_feedback', me, `id=eq.${encodeURIComponent(id)}&status=eq.draft&select=id,kind,answer`);
  if (!existing[0]) return { error: 'Not found, or not an editable draft' };
  const clipped = clip(note, 2000);
  let patch;
  if (existing[0].kind === 'answer') {
    const nextAnswer = { ...(existing[0].answer || {}) };
    if (clipped) nextAnswer.note = clipped; else delete nextAnswer.note;
    patch = { answer: nextAnswer };
  } else {
    patch = { note: clipped || null };
  }
  // L1 (adversarial review fix, 2026-12-03): repeat `status=eq.draft` in the PATCH filter itself,
  // not just the SELECT above -- without it, a submit landing in between flips the row to
  // 'open' and this PATCH still silently rewrites its note/answer, so a "sent" item looks edited
  // after the fact with no error either side could see (the review's race B). Zero rows back now
  // means exactly that happened: refuse the same way a request that never found a draft does.
  const rows = await activityWrite('mdshare_feedback', me, 'PATCH', `id=eq.${encodeURIComponent(id)}&status=eq.draft`, patch);
  if (!rows.length) return { error: 'Not found, or not an editable draft' };
  return { feedback: rows[0] || { id } };
}

// ---------- Inbox (migration 018, 2026-12-01) ----------
// "What did my agents deliver, what needs me, what have I read" in one glanceable view, over
// data that already existed (origin/parent_id/root_id/version_no on mdshare_pastes, mdshare_reads,
// mdshare_feedback) plus the two additive columns 018 adds (doc_kind, archived_at). See
// inbox-v0-2026-12-01/REPORT.md for the full state-model writeup; this is that rule as code.
//
// Origin convention (documented for agents in public/llms.txt "Origin convention"):
//   agent:<agentId>:cron:<jobName>          a scheduled job published its own output
//   agent:<agentId>:telegram:group:<chatId> a reply/publish from a Telegram group chat
//   agent:<agentId>:telegram:dm:<chatId>    a reply/publish from a Telegram DM
//   agent:<agentId>:subagent:<taskName>     a delegated subagent's own publish
//   agent:<agentId>:main                    the main interactive chat, no specific job
// Anything else (empty, or an older shape like a bare "cron:<id>") is source "other": the inbox
// still shows it (grouped under its raw origin text, or "no origin" when there is none), it just
// has no agent/job breakdown to filter or label by.
const ORIGIN_RE = /^agent:([A-Za-z0-9_-]+):(cron|telegram|subagent|main)(?::(.+))?$/;
// Riley's current agents (2026-12-01): main = Kit, plus scout/ops/trader. A friendly label for an
// agentId this map doesn't know falls back to title-casing the id, so a new agent needs no code
// change to show up — only a nicer label is optional.
const AGENT_LABELS = { main: 'Kit', scout: 'Scout', ops: 'Ops', trader: 'Trader' };
// A few of Riley's real job names (2026-12-01) get a friendly label; anything else is title-cased.
const JOB_LABELS = {
  'morning-brief': 'Morning brief', 'chinese-ai-daily-digest': '中文 AI 日报',
  'investment-premarket-brief': 'Pre-market brief', 'territory-intel-daily': 'Territory intel',
  'nightly-learning-brief': 'Nightly learning brief', 'gtm-indie-hacker-brief': 'GTM indie-hacker brief',
  'overnight-idea-research': 'Overnight idea research', 'openclaw-wave-intel': 'OpenClaw wave intel',
  'content-repurposer': 'Content repurposer', 'glm-zai-daily-study': 'GLM/Z.ai daily study',
};
const titleCase = (s) => String(s || '').replace(/[-_]+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase());
// The name the owner's page shows for an agent (feedback toast, 2026-12-21). Kit's own token is named
// "kit-openclaw (reading loop)", and a document it publishes without an OpenClaw origin was signed with that
// whole string ("kit-openclaw (reading loop)：<reply>"). Any name that starts with "kit" as a word (case-
// insensitive, not followed by another letter, so "Kitchen helper" keeps its name) is Kit; others are unchanged.
export const KIT_NAME_RE = /^kit(?![a-z])/i;
export function agentDisplayName(name) {
  const s = typeof name === 'string' ? name.trim() : '';
  if (!s) return null;
  return KIT_NAME_RE.test(s) ? 'Kit' : s;
}

// Parses one document's `origin` into { agent, agentLabel, source, job, jobLabel, raw }. `job` is
// a stable filter key (e.g. "cron:morning-brief", "telegram:group:-5096572127", "subagent:x",
// "main"); `jobLabel` is what the inbox prints. Never throws; a missing/unmatched origin is
// source "other" with no agent and no job to filter by.
export function parseOrigin(origin) {
  const raw = typeof origin === 'string' && origin ? origin : null;
  const m = raw && ORIGIN_RE.exec(raw);
  if (!m) return { agent: null, agentLabel: null, source: 'other', job: raw ? `other:${raw}` : null, jobLabel: raw, raw };
  const [, agent, source, detail] = m;
  const job = `${source}${detail ? `:${detail}` : ''}`;
  const jobLabel = source === 'cron' ? (JOB_LABELS[detail] || titleCase(detail || ''))
    : source === 'telegram' ? (detail ? `Telegram · ${detail.replace(':', ' ')}` : 'Telegram')
      : source === 'subagent' ? `Subagent · ${titleCase(detail || '')}`
        : 'Main chat';
  return { agent, agentLabel: AGENT_LABELS[agent] || titleCase(agent), source, job, jobLabel, raw };
}

// The state rule (inbox-2026-12-01/PROPOSAL.zh.md section 2), in order, first match wins:
//   1. open feedback on the HEAD itself                      -> revising (你提了意见、在改)
//   2. the owner explicitly archived this HEAD (archived_at)  -> archived (explicit "done")
//   3. version_no > 1 and the HEAD was never opened           -> revised  (已改好)
//   4. never opened, or opened but max_scroll < 80            -> waiting  (等你看)
//   5. opened, max_scroll >= 80, no open feedback             -> archived (已读完/归档, inferred)
// Rule 2 sits ahead of 3/4 on purpose: an explicit "mark done" always wins over the inferred
// read-progress rules, but never over real open feedback (rule 1) — archiving a document you still
// owe a revision to would hide the thing that needs attention most.
function deriveState({ openFeedbackKind, isDone, versionNo, openedFlag, maxScroll }) {
  if (openFeedbackKind) return 'revising';
  if (isDone) return 'archived';
  if (versionNo > 1 && !openedFlag) return 'revised';
  if (!openedFlag || maxScroll < 80) return 'waiting';
  return 'archived';
}

const INBOX_LIMIT = 500;

// The owner's (or an activity:read token's) inbox: one "head" row per version family (the newest
// alive version), each decorated with its read/feedback/origin facts and sorted into the four
// groups, plus a per-agent digest of the three active (non-archived) groups. Three queries
// (pastes, reads, feedback) however many families there are — the same O(1)-in-chain-length shape
// as versionInfo()/versionChain() above, just over every family at once instead of one.
export async function buildInbox(me) {
  const rows = await selectOwned('mdshare_pastes', me, `select=id,title,created_at,origin,doc_kind,root_id,version_no,pinned,expires_at,created_by_token&order=created_at.desc&limit=${INBOX_LIMIT}`);
  // F3 (adversarial review, 2026-12-07 "chat corrections"): the hidden "Chat corrections"
  // container (api/_lib/activity.js's own ensureChatCorrectionsDoc(), just above) is never a
  // document Riley wrote or asked about -- it must never show up in his Inbox (as "waiting",
  // "revising" or anywhere else) or its per-agent digest counts, the same way the server's own
  // "Rule proposals" doc is a judgment call to keep showing (it IS something to answer) but this
  // one is purely internal bookkeeping. Same two-part guard (reserved origin AND
  // created_by_token IS NULL) every other reader of this reserved namespace uses.
  const live = rows.filter(alive).filter((r) => !(isReservedCorrectionsOrigin(r.origin) && r.created_by_token == null));
  // Keep only the newest alive version per family (root_id, or the row's own id for a v1 with no
  // family yet) — the same "head" every reader page banner already points at (versionInfo()).
  const heads = new Map();
  for (const r of live) {
    const key = r.root_id || r.id;
    const cur = heads.get(key);
    if (!cur || versionNoOf(r) > versionNoOf(cur) || (versionNoOf(r) === versionNoOf(cur) && new Date(r.created_at) > new Date(cur.created_at))) heads.set(key, r);
  }
  const headRows = [...heads.values()];
  const groups = { waiting: [], revising: [], revised: [], archived: [] };
  if (!headRows.length) return { digest: [], groups, agents: [], jobs: [] };
  const ids = headRows.map((h) => h.id);
  const [reads, feedback] = await Promise.all([
    selectOwned('mdshare_reads', me, `doc_id=in.${inList(ids)}&select=doc_id,open_count,max_scroll,archived_at`),
    // M4 (review fix, 2026-12-03): select label/verdict too (tolerant of a pre-025 database via
    // selectOwnedOptional, the same C2a H1 lesson every other optional-column read in this module
    // follows) so feedbackIntent()/feedbackTag() can tell an approval or a thumbs-up label apart
    // from something that actually needs a revision -- an open row that ISN'T actionable (M4's
    // `intent === 'inform'`) must never put a document in the 'revising' group at all. Ordered
    // newest-first so the one tag kept per document (openFeedbackByDoc) is its most recent.
    // F2 (adversarial review fix, 2026-12-06): also select card_intent/answer (tolerant of a
    // pre-028 database the same way -- selectOwnedOptional's own fallback below simply drops
    // them) so an 'improve'-intent answer with real content is ALSO treated as "needs revision"
    // here, agreeing with feedbackIntent()'s own derivation (api/_lib/activity.js) and the
    // watcher/Kit side (kit/feedback-trigger.js, kit/FEEDBACK.md) instead of every :::question
    // answer silently never reaching the 'revising' group no matter what it says.
    selectOwnedOptional(
      'mdshare_feedback', me,
      `doc_id=in.${inList(ids)}&status=eq.open&select=doc_id,kind,label,verdict,card_intent,answer&order=created_at.desc`,
      `doc_id=in.${inList(ids)}&status=eq.open&select=doc_id,kind&order=created_at.desc`,
    ),
  ]);
  const readByDoc = new Map(reads.map((r) => [r.doc_id, r]));
  const openFeedbackByDoc = new Map();
  for (const f of feedback) {
    if (feedbackIntent(f) !== 'revise') continue; // M4: an approval/thumbs-up/answer never counts as "needs revision"
    if (!openFeedbackByDoc.has(f.doc_id)) openFeedbackByDoc.set(f.doc_id, feedbackTag(f));
  }
  const now = Date.now();
  const items = headRows.map((h) => {
    const read = readByDoc.get(h.id) || null;
    const openedFlag = !!read && (read.open_count || 0) > 0;
    const maxScroll = read ? (read.max_scroll || 0) : 0;
    const versionNo = versionNoOf(h);
    const openFeedbackKind = openFeedbackByDoc.get(h.id) || null;
    const isDone = !!(read && read.archived_at);
    const state = deriveState({ openFeedbackKind, isDone, versionNo, openedFlag, maxScroll });
    const origin = parseOrigin(h.origin);
    const isNew = state === 'waiting' && !openedFlag && (now - new Date(h.created_at).getTime()) < 48 * 3600000;
    return {
      id: h.id, title: h.title || 'Untitled', createdAt: h.created_at, versionNo, kind: h.doc_kind || null,
      state, isNew, maxScroll, openCount: read ? (read.open_count || 0) : 0, openFeedbackKind, done: isDone,
      agent: origin.agent, agentLabel: origin.agentLabel, source: origin.source, job: origin.job, jobLabel: origin.jobLabel, originRaw: origin.raw,
    };
  });
  for (const it of items) groups[it.state].push(it);
  for (const k of Object.keys(groups)) groups[k].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  // Digest: per-agent counts across the three active (non-archived) states — "what's currently
  // active, per agent", the glanceable summary at the top of the page.
  const byAgent = new Map();
  for (const it of items) {
    if (it.state === 'archived') continue;
    const key = it.agent || '(none)';
    if (!byAgent.has(key)) byAgent.set(key, { agent: it.agent, agentLabel: it.agentLabel || 'Other', waiting: 0, revising: 0, revised: 0 });
    byAgent.get(key)[it.state]++;
  }
  const digest = [...byAgent.values()].sort((a, b) => (b.waiting + b.revising + b.revised) - (a.waiting + a.revising + a.revised));
  const agents = [...new Set(items.map((i) => i.agent).filter(Boolean))].sort();
  const jobs = [...new Set(items.map((i) => i.job).filter(Boolean))].sort();
  return { digest, groups, agents, jobs };
}

// The owner's explicit "mark done"/"un-mark" in the inbox. Upserts the read row (a document the
// owner archives without ever opening — marking a FYI done straight from the list, a real and
// expected path — gets a reads row with open_count 0; this document then also starts showing as
// "opened" to readsFor()/listReads() elsewhere, same as a real open would; a documented, accepted
// v0 gap — see REPORT.md). Only the owner may call this (api/doc.js "done" action, auth: 'owner');
// an activity:read token may list the inbox but never archive on the owner's behalf.
export async function markDone(me, id, done) {
  const rows = await selectOwned('mdshare_reads', me, `doc_id=eq.${encodeURIComponent(id)}&select=doc_id`);
  const t = nowIso();
  if (!rows[0]) {
    await activityWrite('mdshare_reads', me, 'POST', '', { doc_id: id, first_opened_at: t, last_opened_at: t, open_count: 0, max_scroll: 0, active_seconds: 0, archived_at: done ? t : null });
    return;
  }
  await activityWrite('mdshare_reads', me, 'PATCH', `doc_id=eq.${encodeURIComponent(id)}`, { archived_at: done ? t : null });
}

// ---------- Quiz results (reading modes, migration 021, 2026-12-01): one row per finished
// attempt, owner only (the mode is "考考我" on the owner's own documents; a public reader's
// score is never stored here — only the document owner's own attempts feed the later
// "读之后/复习" feature). Written through activityWrite() like every other activity row.
export function validateQuizResult(body) {
  const b = body || {};
  if (!isValidId(b.id)) return { error: 'Missing or invalid id' };
  if (!Number.isFinite(Number(b.score)) || !Number.isFinite(Number(b.total))) return { error: 'score and total must be numbers' };
  const total = clampInt(b.total, 1, 999);
  const score = clampInt(b.score, 0, total); // F7: never more right answers than questions
  const answers = Array.isArray(b.answers) ? b.answers.slice(0, 64).map((a) => ({
    anchor: clip(a && a.anchor, 80) || null,
    correct: a && a.correct === true,
  })) : [];
  const prompt = clip(b.prompt, 240);
  return { value: { doc_id: b.id, score, total, answers, prompt: prompt || null } };
}

export async function createQuizResult(me, value) {
  const id = `qz_${randomBytes(9).toString('base64url').slice(0, 12)}`;
  const rows = await activityWrite('mdshare_quiz_results', me, 'POST', '', {
    id, doc_id: value.doc_id, score: value.score, total: value.total, answers: value.answers, prompt: value.prompt, created_at: nowIso(),
  });
  return rows[0] || { id };
}

export async function listQuizResults(me, docId) {
  if (!isValidId(docId)) return [];
  return selectOwned('mdshare_quiz_results', me, `doc_id=eq.${encodeURIComponent(docId)}&select=id,score,total,prompt,created_at&order=created_at.desc&limit=20`);
}

// ---------- Batch clean (2026-12-01): bulk mark/un-mark, and "archive by rule" ----------
// Owner request: "there should be a batch clean option in the inbox itself." Both paths below are
// variants of markDone()'s own upsert/patch rule, applied to many ids in few round trips instead
// of one call per id: one query to find which ids are the owner's at all (selectOwned on
// mdshare_pastes), one to find which already have a mdshare_reads row, then at most one bulk
// PATCH (the ones that do) and one bulk INSERT (the ones that don't, via insertManyOwned) — four
// queries however many ids are in the batch, the same O(1)-in-batch-size shape buildInbox() uses
// for a whole inbox. Only the owner may call this (api/doc.js "done" action, auth: 'owner').
export const DONE_BULK_LIMIT = 500;

// Validates the "整理" menu's one-tap cleanup body (api/doc.js's done action, body.rule). `days`
// 0..3650 (0 = every waiting item, however old); `agent`/`job` are the same filter keys the inbox
// UI already uses (buildInbox()'s per-item `agent`/`job`, "other" for no parsed agent); `dryRun`
// previews the count instead of writing. { error } | { value: { days, agent, job, dryRun } }.
export function parseArchiveRule(body) {
  if (body.rule !== 'older_than') return { error: `rule must be "older_than" (got ${JSON.stringify(body.rule)})` };
  const days = Number(body.days);
  if (!Number.isFinite(days) || days < 0 || days > 3650) return { error: 'days must be a number from 0 to 3650' };
  const agent = body.agent == null ? null : String(body.agent);
  if (agent !== null && !/^[A-Za-z0-9_-]{1,40}$/.test(agent)) return { error: 'agent must be "other" or an agent id' };
  const job = body.job == null ? null : String(body.job);
  if (job !== null && !/^[A-Za-z0-9_:-]{1,100}$/.test(job)) return { error: 'Invalid job' };
  return { value: { days: Math.round(days), agent, job, dryRun: body.dryRun === true } };
}

// `me`'s ids among `ids` that actually exist (one query); the rest are reported back as
// `skipped` — missing, expired, or not this owner's, same as a single markDone()'s 404.
async function ownedIds(me, ids) {
  if (!ids.length) return new Set();
  const rows = await selectOwned('mdshare_pastes', me, `id=in.${inList(ids)}&select=id,expires_at,pinned`);
  return new Set(rows.filter(alive).map((r) => r.id));
}

// The shared write: given a set of ids already proven to be `me`'s, split by whether a
// mdshare_reads row exists yet and apply `done` to all of them in at most one PATCH + one INSERT.
// Returns the ids whose archived state actually changed (so the caller can offer an exact undo —
// re-calling this with the same ids and `!done` restores precisely those rows, nothing else).
async function applyDoneToOwnedIds(me, validIds, done) {
  if (!validIds.length) return [];
  const reads = await selectOwned('mdshare_reads', me, `doc_id=in.${inList(validIds)}&select=doc_id,archived_at`);
  const existing = new Map(reads.map((r) => [r.doc_id, r]));
  const changed = [];
  const toPatch = [];
  for (const id of validIds) {
    const r = existing.get(id);
    const was = !!(r && r.archived_at);
    if (was === done) continue; // already in the requested state: not a change, not re-written
    changed.push(id);
    if (r) toPatch.push(id);
  }
  // Marking "not done" an id with no read row yet is already a no-op (there is nothing to clear),
  // same as markDone()'s single-id path; only marking "done" ever creates a new row.
  const toInsert = done ? changed.filter((id) => !existing.has(id)) : [];
  const t = nowIso();
  const ops = [];
  if (toPatch.length) ops.push(activityWrite('mdshare_reads', me, 'PATCH', `doc_id=in.${inList(toPatch)}`, { archived_at: done ? t : null }));
  if (toInsert.length) ops.push(activityWrite('mdshare_reads', me, 'POST', '', toInsert.map((id) => ({ doc_id: id, first_opened_at: t, last_opened_at: t, open_count: 0, max_scroll: 0, active_seconds: 0, archived_at: t }))));
  await Promise.all(ops);
  return changed;
}

// Explicit id list (the inbox's select-mode "归档 N 篇" / "撤销完成", and the undo of a bulk
// archive — re-called with the exact `ids` a previous call changed and `done: false`).
// { done: n, ids: [...changed...], skipped: [...not this owner's / missing...] }
export async function markDoneBulk(me, ids, done) {
  const list = [...new Set((ids || []).filter(isValidId))].slice(0, DONE_BULK_LIMIT);
  const owned = await ownedIds(me, list);
  const skipped = list.filter((id) => !owned.has(id));
  const valid = list.filter((id) => owned.has(id));
  const changed = await applyDoneToOwnedIds(me, valid, done);
  return { done: changed.length, ids: changed, skipped };
}

// "Archive by rule": the inbox's one-tap cleanups ("整理" menu) over the SAME waiting group
// buildInbox() would show right now, so the rule always matches what's on screen — no separate
// filter logic to keep in sync. `days` 0 matches every waiting item regardless of age (the
// "归档所有未标来源的" cleanup is `{ days: 0, agent: 'other' }`); `agent: 'other'` matches an item
// with no parsed agent (an unrecognised or missing origin, buildInbox()'s source "other");
// anything else matches that exact agent/job key. `dryRun` returns the count only, for the menu's
// confirm-before-archiving preview — the owner sees the number before anything is written.
export async function archiveByRule(me, { days, agent, job, dryRun }) {
  const { groups } = await buildInbox(me);
  const cutoff = Date.now() - Math.max(0, days) * 86400000;
  const matches = (groups.waiting || []).filter((it) => {
    if (new Date(it.createdAt).getTime() > cutoff) return false;
    if (agent === 'other' ? it.agent !== null : agent && it.agent !== agent) return false;
    if (job && it.job !== job) return false;
    return true;
  });
  const ids = matches.map((it) => it.id).slice(0, DONE_BULK_LIMIT);
  if (dryRun) return { count: ids.length, ids: [] };
  const changed = await applyDoneToOwnedIds(me, ids, true); // every match came straight from this owner's own inbox
  return { done: changed.length, ids: changed, skipped: [] };
}

