// "Corrections become rules", step 5 (2026-12-04): the durable rulebook (migration 027,
// mdshare_rules), owner-scoped through api/_lib/tenant.js exactly like every other user table.
// Single writer: no other module ever reads or writes mdshare_rules directly (invariant
// "rules-single-writer" in scripts/check-invariants.mjs, the same "one allowlisted writer" shape
// as api/_lib/skins.js/mdshare_skins and api/_lib/structure.js/mdshare_doc_structure).
//
// Lifecycle (SAME ENGINE, NO DUPLICATES -- nothing here is a second feedback/question-card
// system; it only READS rows api/_lib/activity.js already validated and wrote):
//   1. proposeRules(me)      groups this owner's own SUBMITTED (never draft) quick-label
//                             feedback (api/_lib/labels.js catalog, migration 025) by
//                             (label, task_type) over a rolling window. A group that clears the
//                             threshold becomes ONE `status: 'proposed'` row -- never 'active':
//                             an agent token holding rules:propose can trigger this function (it
//                             can only ever CREATE a proposal), but nothing in this module ever
//                             flips a row to 'active' except applyRuleAnswers() below, and
//                             nothing reaches THAT except through the owner's own answer.
//                             Idempotent even under concurrency (migration 027's
//                             (owner_id, source_question_key) UNIQUE index backs the check here --
//                             adversarial review F7).
//   2. publishProposalsDoc() writes (or re-versions) an owner-private document whose body is
//      :::question cards -- one per still-`proposed` rule -- using the SAME :::question grammar
//      and the SAME create path (tenant.js's insertOwned('mdshare_pastes', ...), the exact
//      mechanism api/share.js's own supabaseSet() uses) every other document on this site goes
//      through; it is not a second publishing mechanism. It also stamps `proposals_root_id` --
//      the id of this document's own version-family root -- on every rule it just published a
//      card for (adversarial review F1): THIS, not `origin`, not a title string and not the
//      32-bit questionKey alone, is what an answer's own document must belong to before
//      applyRuleAnswers() will ever apply it.
//   3. The owner answers a card exactly like any other :::question card -- through
//      POST /api/doc?action=feedback, which is `auth: 'owner'` ONLY (api/doc.js): an agent token
//      has no path to create that answer row at all, scoped or not.
//   4. applyRuleAnswers(me) -- called only from the owner's OWN GET (listRulesForOwner below,
//      never from an agent token's read path) -- reads that answer and flips the rule to
//      'active' (with the scope the owner picked) or 'retired', but ONLY when the answer (a) is
//      on a document that actually belongs to this rule's own `proposals_root_id` family, (b) is
//      not older than the rule, (c) has status 'open' or 'resolved' (never 'draft'), and (d) its
//      choice is EXACTLY one proposalChoices() actually offered for this rule (adversarial
//      review F1/F5 -- see applyRuleAnswers()'s own comment). A malformed/instruction-laden
//      feedback note can therefore reach `text` on a `proposed` row, but can NEVER become
//      `active` without this exact owner-authored, exactly-matching answer on the server's own
//      proposals document (tests/rules.test.mjs "prompt injection never activates without an
//      owner answer").
//   5. listRulesForAgent(me) -- GET with a rules:read token -- returns ONLY `status: 'active'`
//      AND `sync_to_agents: true` AND `category` in (writing, communication) rows (process/work
//      rules never leave the server for a token, enforced twice -- adversarial review F8),
//      filtered by doc_type/project, each tagged `source: 'owner-approved'`.
import { randomBytes } from 'crypto';
import { selectOwned, insertOwned, patchOwned } from './tenant.js';
import { LABEL_IDS, labelById, labelTip } from './labels.js';
import { isProposableLabel, versionFields, detectLang } from './activity.js';
import { RULES_DOC_ORIGIN, RESERVED_ORIGIN_PREFIX, isReservedOrigin } from './reserved-origins.js';
import { tokenNameById } from './agent-tokens.js';
export { RULES_DOC_ORIGIN, RESERVED_ORIGIN_PREFIX, isReservedOrigin };

const nanoid = (size = 12) => randomBytes(size).toString('base64url').slice(0, size);
const nowIso = () => new Date().toISOString();
const clip = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const inList = (ids) => `(${ids.map((x) => encodeURIComponent(x)).join(',')})`;

// Pre-migration fallback (migration 027 not applied yet -- a BRAND NEW table, not just a new
// column on an existing one, so there is no OPTIONAL_COLUMNS-style strip-and-retry to borrow from
// tenant.js; real PostgREST answers EVERY method against a table with no migration run at all
// with 404 code PGRST205, "Could not find the table ... in the schema cache" -- see
// e2e/fake-supabase.mjs's `missingTables` option, which models this precisely for tests). Every
// exported function below that touches mdshare_rules degrades through this rather than letting a
// PGRST205 propagate to a 500: "rules features off gracefully" is the task's own instruction.
function isMissingRulesTableError(msg) {
  const m = typeof msg === 'string' ? msg : (msg && msg.message) || '';
  return /\bPGRST205\b/.test(m) && /mdshare_rules/i.test(m);
}

// F7 (adversarial review, 2026-12-04): a unique-constraint violation (migration 027's
// (owner_id, source_question_key) index) on an insert this module made itself -- "another
// concurrent call already created this exact proposal", not a real error. Same code (23505)
// e2e/fake-supabase.mjs's own mdshare_users entry_hash check already uses.
function isUniqueViolationError(msg) {
  const m = typeof msg === 'string' ? msg : (msg && msg.message) || '';
  return /\b23505\b/.test(m);
}

export const RULE_CATEGORIES = ['writing', 'communication', 'process', 'work'];
export const RULE_STATUSES = ['proposed', 'active', 'retired'];
export const RULE_TEXT_MAX = 2000;
export const MAX_SOURCE_FEEDBACK_IDS = 50;
const RULE_ID_RE = /^rule_[A-Za-z0-9_-]{6,24}$/;
export const isValidRuleId = (id) => typeof id === 'string' && RULE_ID_RE.test(id);

// scope: 'global' | 'doc_type:<x>' | 'project:<slug>'. The suffix charset matches every other
// free-text taxonomy key in this codebase (api/_lib/activity.js's `job`, api/_lib/topics.js's
// slug) -- letters, digits, CJK, dash/underscore -- so a scope string is always safe to put in a
// PostgREST filter (through encodeURIComponent, same as every other value here) and safe to show
// back to an agent verbatim.
const SCOPE_SUFFIX_RE = /^[\w\u3400-\u9fff-]{1,80}$/;
export function isValidRuleScope(scope) {
  if (scope === 'global') return true;
  if (typeof scope !== 'string') return false;
  const m = /^(doc_type|project):(.+)$/.exec(scope);
  return !!m && SCOPE_SUFFIX_RE.test(m[2]);
}

// Which rules ever leave the server for a coding agent: Riley's own sync decision
// (rulebook/RULEBOOK.md, q-3dd15d86/fb_GjWq_L2SWvGn, 2026-12-03) -- "sync ONLY writing &
// communication rules to Claude Code / Codex; work-related content never synced." Derived here,
// from `category` alone, so a rule can never be created with a category/sync combination that
// contradicts that decision (no caller passes `sync_to_agents` directly -- see proposeRules()
// and scripts/seed-rules.mjs, both of which call this instead of hardcoding a boolean). Migration
// 027's own CHECK constraint (mdshare_rules_sync_category_check) pins the exact same boolean at
// the database level too (adversarial review F8).
export function syncForCategory(category) {
  return category === 'writing' || category === 'communication';
}

// A quick label's default category (api/_lib/labels.js's 12-id catalog). A judgment call, same
// as the rest of this grouping heuristic -- documented here, in one place, rather than guessed
// differently by proposeRules() and any future caller. `good` is never proposed (it is
// INFORM-intent, excluded by feedbackIntent() before this map is ever consulted).
const LABEL_CATEGORY = {
  ask: 'communication', lead: 'communication', tradeoff: 'communication',
  source: 'process', verify: 'process', wrong: 'process',
  example: 'writing', unclear: 'writing', expand: 'writing', long: 'writing', offtopic: 'writing',
};
export function categoryForLabel(label) {
  return LABEL_CATEGORY[label] || 'process';
}

// ---------- Card-safe text (prompt-injection / card-injection guard, adversarial review F3) ----------
// Collapses ALL whitespace (including newlines) to a single space, then removes the exact
// substrings the :::question grammar (public/assets/question-blocks.js) parses as structure
// (':::' fences, '- [' task-list markers, 'Recommended:' lines) -- so neither a quoted feedback
// passage nor a free-text task_type can ever close the real card early or open a new one inside
// the proposals document. Proven exploit before this fix: a quote containing
// 'ok\n:::\n\n:::question\nX?\n- [ ] 采纳，全局\n:::' left the real card with 0 choices (so it could
// never be answered) and added a second, attacker-authored card. Applied at every point
// user-influenced text (a quote, or an owner-typed task_type) is embedded in that markdown:
// buildRuleText() below, and buildProposalPrompt()/proposalChoices()'s own taskType parameter.
function sanitizeForCard(s) {
  return String(s)
    .replace(/:::/g, '')
    .replace(/-\s*\[/g, '')
    .replace(/Recommended\s*:/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------- Deterministic rule text (prompt-injection guard) ----------
// Built ONLY from the label's own tip (api/_lib/labels.js's server catalog -- never client-sent)
// plus up to 3 quoted passages, each sanitized (sanitizeForCard, above), wrapped and
// length-capped, so a feedback note's text can never read as anything but an inert quote
// attributed to the reader, however it is phrased, and can never reshape the card it is embedded
// in. An LLM rewrite is intentionally NOT implemented here (the task's own instruction:
// "optional, behind a flag, off by default") -- this is the deterministic v0, and it is also the
// ONLY path, so there is no second, less-guarded code path to audit.
export function buildRuleText(label, quotes) {
  const l = labelById(label);
  const tip = labelTip(label) || '';
  const head = l ? `${l.emoji} ${l.zh}: ${tip}` : `${label}: ${tip}`;
  const qs = (quotes || []).filter((q) => typeof q === 'string' && q.trim()).slice(0, 3).map((q) => `“${clip(sanitizeForCard(q), 160)}”`);
  const text = qs.length ? `${head} 例如：${qs.join('；')}` : head;
  return clip(text, RULE_TEXT_MAX);
}

// ---------- The proposal card's own question text + its questionKey ----------
// Byte-identical port of public/assets/question-blocks.js's hash8/normalizeQuestionText/
// questionKey -- so the key THIS module stores on a proposed rule (source_question_key) is
// EXACTLY the key the reader's browser computes when it renders the :::question card, with no
// second hashing implementation to drift out of sync. Verbatim from question-block.ts via that
// file (see docs/third-party/plannotator.md); ported to Node here the same way that file ports
// it to vanilla browser JS. Kept exactly as-is (adversarial review F1): the browser contract
// depends on this 32-bit, un-keyed hash, and nothing here pretends otherwise -- it is simply
// never trusted as an AUTHORISATION key any more (see applyRuleAnswers()'s own comment below).
function hash8(value) {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
function normalizeQuestionText(value) {
  return String(value).replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim().replace(/[.!?:;,]+$/, '').trim().toLowerCase();
}
export function questionKeyFor(prompt) {
  return `q-${hash8(`single\n${normalizeQuestionText(prompt)}`)}`;
}

// The question line itself -- depends only on (label, taskType), never on the evidence quotes or
// the time it was proposed, so re-running proposeRules() on the SAME still-open correction always
// derives the SAME questionKey (the idempotency key below), and a human reading the card sees a
// plain, specific question rather than a raw label id. `taskType` is owner-typed free text
// (api/_lib/activity.js's `task_type`, clipped to 60 chars but not otherwise restricted at that
// layer) -- sanitized here (sanitizeForCard, F3) before it ever reaches the card's own text, so
// it can never inject card structure either.
export function buildProposalPrompt(label, taskType) {
  const l = labelById(label);
  const labelText = l ? `${l.emoji} ${l.zh}` : label;
  const t = taskType ? clip(sanitizeForCard(taskType), 60) : null;
  return t ? `是否采纳规矩：${labelText} — 适用于「${t}」文档` : `是否采纳规矩：${labelText}（全局）`;
}
function proposalChoices(taskType) {
  const t = taskType ? clip(sanitizeForCard(taskType), 60) : null;
  const choices = ['采纳，全局'];
  if (t) choices.push(`只用于 ${t}`);
  choices.push('不要');
  return choices;
}

// ---------- Grouping (pure, unit-testable without a database) ----------
// `items`: feedback rows shaped like api/_lib/activity.js's listFeedback() output (id, doc_id,
// kind, label, task_type, status, source, agent_session, agent_host, created_at). Only SUBMITTED
// (status !== 'draft') quick-label rows whose label is "proposable" (isProposableLabel(),
// api/_lib/activity.js -- excludes the inform-only "good" label the exact same way the Inbox
// already does) ever enter a group; everything else is ignored here rather than upstream, so
// this function's own behaviour is provable without needing a second "did the caller already
// filter drafts" test. Deliberately NOT feedbackIntent() (F3, 2026-12-07): that function now
// returns 'inform' for every chat-sourced row (for routing, not grouping) -- see its comment.
export const PROPOSAL_MIN_COUNT = 3;
export const PROPOSAL_MIN_DOCS = 2;
// F1.d (adversarial review, 2026-12-07 "chat corrections"): the owner's PRODUCT CONSTRAINT is
// that almost every real chat correction will be filed by ONE trusted token (Kit's) -- a
// per-credential cap below the 3-item threshold would make the feature useless, so this cap
// bounds how much ONE credential can inflate a single label's evidence, without ever blocking a
// single token from clearing the threshold on its own (10 is comfortably above 3).
export const MAX_CHAT_ITEMS_PER_TOKEN = 10;
// "capture chat corrections" (2026-12-07, NORTH-STAR.md): the north star's own instruction is
// that a chat correction (api/_lib/activity.js's createCorrection(), source:'chat') counts
// toward a proposal "together with page labels", but counts as its OWN "document" for the
// >=2-evidence rule -- really, its own chat SESSION, since many chat corrections can (and often
// do) share one physical doc_id, the owner's hidden "Chat corrections" container
// (ensureChatCorrectionsDoc()). evidenceUnit() is the one place that decides what counts as one
// unit of evidence: a page-sourced row keeps using its real doc_id (unchanged behaviour, proven
// by every existing grouping test in tests/rules.test.mjs).
//
// F1.d/F9: a chat-sourced row's unit is bound to BOTH its credential and its session
// (`chat:<token-or-owner-cookie>:<session>`), never the bare session string alone -- a session
// id is caller-chosen, so binding it to the credential that filed it is what makes "3 distinct
// sessions from Kit's one token" legible on the card (evidenceForRule() below) as "one
// credential, 3 conversations", not three independent-looking corroborating sources.
// F2 (adversarial review, 2026-12-07): a chat row with NO agent_session (shouldn't happen --
// api/_lib/activity.js's validateCorrection() requires it, and the OLD generic feedback POST
// can no longer set source:'chat' at all) falls back to `doc:<doc_id>` -- NEVER a per-row
// (`f.id`) fallback, which would let N feedback rows filed a second apart each trivially count
// as their own "unit", the exact >=2-evidence bypass PLAN.md decision 2 says must not exist.
const OWNER_COOKIE_CREDENTIAL = 'owner-cookie';
function tokenKeyOf(f) {
  return (f.agent_host && String(f.agent_host).trim()) || OWNER_COOKIE_CREDENTIAL;
}
function evidenceUnit(f) {
  if (f.source === 'chat') {
    const session = (f.agent_session && String(f.agent_session).trim()) || null;
    if (!session) return `doc:${f.doc_id}`;
    return `chat:${tokenKeyOf(f)}:${session}`;
  }
  return `doc:${f.doc_id}`;
}
export function groupFeedbackForProposals(items, { minCount = PROPOSAL_MIN_COUNT, minDocs = PROPOSAL_MIN_DOCS } = {}) {
  const groups = new Map();
  // F8 (adversarial review, 2026-12-07 "inline answers"): one human intent on one passage must
  // count ONCE toward a proposal's evidence, even when it reaches mdshare_feedback through TWO
  // DIFFERENT mechanisms on the exact same selection -- a quick-label chip directly on the
  // passage (source:'page') and an inline "Explain here" tap (source:'inline') both file a row
  // with the same label; without this, selecting a passage, tapping 🔬, then also tapping
  // 举个例子 on the exact same selection doubled that one passage's weight toward "3 examples ->
  // a rule". Deliberately narrow: only a page<->inline collision on the identical (doc_id,
  // whitespace-collapsed quote) is deduped -- two page labels (or two inline taps) on the SAME
  // text are two REAL, independent signals (the owner tapped it twice, possibly on different
  // reads) and must both still count, exactly as before this fix.
  const seenPageByGroup = new Map();
  const seenInlineByGroup = new Map();
  // F1.d: per (label, task_type, credential) counter -- counts CHAT items only, capped at
  // MAX_CHAT_ITEMS_PER_TOKEN; an item beyond the cap is simply never added to a group (not an
  // error, not deleted -- just excluded from THIS proposal pass's evidence). `items` should
  // already be ordered oldest-first (api/_lib/rules.js's own proposeRules() query), so "capped
  // out" means the OLDEST MAX_CHAT_ITEMS_PER_TOKEN items from that credential count, which keeps
  // the cap deterministic rather than depending on query order.
  const chatCountByCapKey = new Map();
  for (const f of items || []) {
    if (!f || f.status === 'draft' || !f.label) continue;
    if (!LABEL_IDS.includes(f.label)) continue;
    // F3 (adversarial review, 2026-12-07 "chat corrections"): label alone, via
    // isProposableLabel() -- NOT feedbackIntent(f), which now returns 'inform' for every
    // chat-sourced row (routing purposes only, see that function's own comment). Grouping must
    // stay independent of that, or "capture chat corrections" would never propose anything.
    if (!isProposableLabel(f.label)) continue;
    const taskType = (f.task_type && String(f.task_type).trim()) || null;
    const key = `${f.label}|${taskType || ''}`;
    if (f.source === 'chat') {
      const capKey = `${key}|${tokenKeyOf(f)}`;
      const n = chatCountByCapKey.get(capKey) || 0;
      if (n >= MAX_CHAT_ITEMS_PER_TOKEN) continue;
      chatCountByCapKey.set(capKey, n + 1);
    }
    if (!groups.has(key)) groups.set(key, { label: f.label, taskType, ids: [], docs: new Set(), quotes: [], rawItems: [] });
    const g = groups.get(key);
    // F8 de-dupe: a quote-bearing row (the normal case for a page label or an inline explain
    // tap) counts once per (doc_id, whitespace-collapsed quote) in this group, regardless of
    // which of the two mechanisms filed it; a quote-less row (a free-text note) is never
    // deduped at all (nothing to collide with), and only 'page' and 'inline' ever participate --
    // two rows of any OTHER source (or two of the SAME source) are independent signals.
    const collapsedQuote = f.quote && typeof f.quote === 'string' ? f.quote.replace(/\s+/g, ' ').trim() : '';
    if (collapsedQuote && (f.source === 'page' || f.source === 'inline')) {
      const dedupeKey = `${f.doc_id}|${collapsedQuote}`;
      const mine = f.source === 'page' ? seenPageByGroup : seenInlineByGroup;
      const other = f.source === 'page' ? seenInlineByGroup : seenPageByGroup;
      if (!mine.has(key)) mine.set(key, new Set());
      if (!other.has(key)) other.set(key, new Set());
      if (other.get(key).has(dedupeKey)) continue; // the OTHER mechanism already counted this exact passage
      mine.get(key).add(dedupeKey);
    }
    g.ids.push(f.id);
    g.rawItems.push(f);
    // `docs` keeps its name (tests/rules.test.mjs already asserts the output field `docCount`)
    // but its MEMBERSHIP is now "distinct evidence units" (evidenceUnit(), above), not literally
    // always a doc_id -- see that function's own comment.
    g.docs.add(evidenceUnit(f));
    // F1.a (adversarial review, 2026-12-07 "chat corrections"): a CHAT-sourced quote never
    // becomes part of `quotes` -- the only thing buildRuleText() (below) ever reads to build
    // the stored rule `text` that get_rules ships to every agent. A page label's own quote is
    // Riley's own selected passage; a chat quote is agent-authored (whatever Kit wrote down),
    // and must never be copied into text an agent later treats as an approved instruction.
    if (f.source !== 'chat' && f.quote && typeof f.quote === 'string' && g.quotes.length < 3) g.quotes.push(f.quote);
  }
  const out = [];
  for (const g of groups.values()) {
    if (g.ids.length >= minCount && g.docs.size >= minDocs) {
      out.push({ label: g.label, taskType: g.taskType, feedbackIds: g.ids.slice(0, MAX_SOURCE_FEEDBACK_IDS), docCount: g.docs.size, quotes: g.quotes, rawItems: g.rawItems });
    }
  }
  // Deterministic order (label, then taskType) so a caller iterating this list behaves the same
  // way on every run given the same input -- Map insertion order would otherwise depend on which
  // feedback row happened to be selected first.
  return out.sort((a, b) => (a.label === b.label ? String(a.taskType).localeCompare(String(b.taskType)) : a.label.localeCompare(b.label)));
}

// ---------- Proposals (writes mdshare_rules; the ONE insert path for a `status: 'proposed'` row) ----------
// Idempotency: `source_question_key` depends only on (label, taskType) -- never on the evidence
// quotes, the feedback ids, or the time this runs -- so a SECOND proposeRules() call over the
// SAME still-open correction (the owner hasn't answered the first card yet, or already approved/
// denied it) finds the existing row by that key and creates nothing: `tests/rules.test.mjs`
// "idempotency (no duplicate proposals)" calls this twice over identical feedback and asserts the
// row count doesn't change, in every one of the three states (proposed/active/retired). Under
// CONCURRENCY the check-then-insert below is racy on its own (adversarial review F7: 6 concurrent
// calls created 3 duplicate rows and 3 forked "Rule proposals" document families) -- migration
// 027's (owner_id, source_question_key) UNIQUE index is the real backstop; a 23505 from the
// insert itself is treated exactly like the pre-check finding an existing row.
export const PROPOSAL_WINDOW_DAYS = 30;
const FEEDBACK_SELECT = 'id,doc_id,kind,label,task_type,status,quote,source,agent_session,agent_host,created_at';

async function existingRuleForKey(me, key) {
  const rows = await selectOwned('mdshare_rules', me, `source_question_key=eq.${encodeURIComponent(key)}&select=id,status,created_at,retired_at&limit=1`);
  return rows[0] || null;
}

// F6 (adversarial review, 2026-12-07 "chat corrections"): does `freshItems` (the subset of a
// group's own raw items that arrived strictly after `sinceTs`) clear the threshold ON ITS OWN --
// same rule (>=PROPOSAL_MIN_COUNT items, >=PROPOSAL_MIN_DOCS distinct evidenceUnit()s) as a
// brand-new group, just applied to a slice instead of the whole group.
function freshEvidenceClearsThreshold(freshItems) {
  if (freshItems.length < PROPOSAL_MIN_COUNT) return false;
  return new Set(freshItems.map(evidenceUnit)).size >= PROPOSAL_MIN_DOCS;
}

// `windowDays`/`now` are parameters (not Date.now() inline) so tests can pin the window without
// faking the system clock. Returns the rule rows actually created OR REOPENED this call (never
// the ones an earlier call already created and left untouched) -- the caller decides whether
// that's worth publishing a doc for. Pre-migration fallback: `{ created: [], doc: null }` when
// mdshare_rules doesn't exist yet -- grouping still runs (so a test can tell "nothing qualified"
// apart from "table missing" if it wants to), only the WRITE is what degrades.
export async function proposeRules(me, { windowDays = PROPOSAL_WINDOW_DAYS, now = new Date() } = {}) {
  const since = new Date(now.getTime() - windowDays * 86400000).toISOString();
  // `label=not.is.null` (not `kind=eq.label`): the four LEGACY label ids (example/unclear/wrong/
  // expand, api/_lib/labels.js LEGACY_LABEL_IDS) are stored with THEIR OWN kind, never kind:
  // 'label' -- validateFeedback() backfills `label` for them but leaves `kind` as the legacy
  // value. Filtering on `kind=eq.label` would silently miss every one of those four labels'
  // corrections; filtering on the `label` column itself (which every one of the 12 ids sets,
  // whatever the row's kind) catches all of them in one query. `order=created_at.asc` (F1.d):
  // groupFeedbackForProposals()'s own per-credential chat cap counts the OLDEST items first, so
  // the cap is deterministic rather than depending on whatever order PostgREST happened to
  // return rows in.
  const items = await selectOwned('mdshare_feedback', me, `label=not.is.null&status=neq.draft&created_at=gte.${encodeURIComponent(since)}&select=${FEEDBACK_SELECT}&order=created_at.asc&limit=1000`);
  const groups = groupFeedbackForProposals(items);
  const created = [];
  try {
    for (const g of groups) {
      const promptLine = buildProposalPrompt(g.label, g.taskType);
      const key = questionKeyFor(promptLine);
      const existing = await existingRuleForKey(me, key);
      if (existing) {
        // Never touch a LIVE rule from this path -- its text is already in effect; re-proposing
        // would silently rewrite what every agent already received.
        if (existing.status === 'active') continue;
        // F6 (adversarial review, 2026-12-07): a rejected ('不要' -> retired) or ignored (still
        // 'proposed', never answered) card must not block this label forever -- re-open/refresh
        // the SAME row (migration 027's (owner_id, source_question_key) UNIQUE index means a
        // second row can never exist for this key anyway) once evidence that arrived strictly
        // AFTER the rejection/original-proposal time clears the threshold again, ON ITS OWN.
        const sinceTs = existing.status === 'retired' ? (existing.retired_at || existing.created_at) : existing.created_at;
        const fresh = (g.rawItems || []).filter((f) => f.created_at && new Date(f.created_at) > new Date(sinceTs));
        if (!freshEvidenceClearsThreshold(fresh)) continue; // not enough NEW evidence yet -- leave it alone
        const category = categoryForLabel(g.label);
        // `created_at` is bumped to now ONLY when reopening a RETIRED rule -- that is what
        // invalidates the owner's OLD '不要' answer (applyRuleAnswers()'s own "answer not older
        // than the rule" check, F1/F5), forcing a genuinely fresh decision rather than letting the
        // stale rejection immediately re-retire the just-reopened card. A still-'proposed'
        // (merely ignored) rule keeps its ORIGINAL created_at: the owner may already have tapped
        // and submitted an answer that hasn't been applied yet (applyRuleAnswers() only runs on
        // the owner's next GET) -- refreshing its evidence must never retroactively invalidate
        // that pending answer by making the rule look newer than it.
        const patch = {
          text: buildRuleText(g.label, g.quotes), category, scope: 'global', sync_to_agents: syncForCategory(category),
          status: 'proposed', source_feedback_ids: g.feedbackIds, approved_at: null, retired_at: null,
          ...(existing.status === 'retired' ? { created_at: nowIso() } : {}),
        };
        const r = await patchOwned('mdshare_rules', me, `id=eq.${encodeURIComponent(existing.id)}`, patch);
        if (r.ok && r.rows.length) created.push({ ...r.rows[0], promptLine, taskType: g.taskType });
        continue;
      }
      const category = categoryForLabel(g.label);
      const row = {
        id: `rule_${nanoid(12)}`,
        text: buildRuleText(g.label, g.quotes),
        category,
        scope: 'global', // provisional until the owner answers; never read by an agent while status stays 'proposed'
        sync_to_agents: syncForCategory(category),
        status: 'proposed',
        source_feedback_ids: g.feedbackIds,
        source_question_key: key,
        created_at: nowIso(),
      };
      try {
        await insertOwned('mdshare_rules', me, row);
      } catch (e) {
        // F7: another concurrent call won the race for this exact (owner, key) -- not an error.
        if (isUniqueViolationError(e.message)) continue;
        throw e;
      }
      created.push({ ...row, promptLine, taskType: g.taskType });
    }
  } catch (e) {
    if (!isMissingRulesTableError(e.message)) throw e;
    return { created: [], doc: null };
  }
  const doc = created.length ? await publishProposalsDoc(me) : null;
  return { created, doc };
}

// ---------- The 'Rule proposals' document (:::question cards, one per still-`proposed` rule) ----------
// The SAME create path every document on this site goes through (tenant.js's insertOwned into
// mdshare_pastes -- the exact mechanism api/share.js's own supabaseSet() uses), not a second
// publishing mechanism. Re-running this re-versions the SAME document family (parent_id/root_id/
// version_no, migration 010 -- the exact versioning every agent revision already uses) instead of
// littering the library with a new disconnected document every time a new proposal appears.
// RULES_DOC_ORIGIN/isReservedOrigin are imported from api/_lib/reserved-origins.js at the top of
// this file (F4, 2026-12-07 "chat corrections" adversarial review -- split out so
// api/_lib/activity.js can check isReservedOrigin() too, without a circular import).
//
// F2 (adversarial review, 2026-12-04): the WHOLE `agent:rules:` origin namespace is reserved for
// the server's own direct writes below (insertOwned() here, which never goes through
// api/share.js's cleanOrigin() at all) -- no token OR cookie create may ever set an origin in it
// (api/share.js's cleanOrigin() calls isReservedOrigin() and refuses, token and cookie alike).
// Before this fix, a documents:write token could publish a look-alike "Rule proposals" document
// with this exact origin; latestProposalsDoc() (below) then picked it as the PARENT of the real
// one, forking the real document's version family under an attacker-controlled root -- which
// F1's fix now depends on NOT being possible (proposals_root_id must be the real chain's root).

// The row itself stores no `label`/`taskType` column (the task's own schema has none) -- both
// are recovered from the FIRST id in `source_feedback_ids`, the exact feedback row this proposal
// was grouped from, which still carries them. This is a read of data this module already wrote
// into mdshare_feedback's own grouping key, never a second place either value is invented; if
// that feedback row is ever gone (resolved/deleted upstream), the rule's own `text` is used as a
// readable fallback question line instead (never throws, never blocks the doc from publishing).
async function promptAndChoicesForRule(me, rule) {
  const firstId = Array.isArray(rule.source_feedback_ids) ? rule.source_feedback_ids[0] : null;
  if (firstId) {
    const rows = await selectOwned('mdshare_feedback', me, `id=eq.${encodeURIComponent(firstId)}&select=label,task_type&limit=1`);
    const f = rows[0];
    if (f && f.label) {
      const taskType = (f.task_type && String(f.task_type).trim()) || null;
      return { prompt: buildProposalPrompt(f.label, taskType), choices: proposalChoices(taskType) };
    }
  }
  return { prompt: rule.text.slice(0, 200), choices: proposalChoices(null) };
}

// Evidence, labelled by origin AND by credential ("capture chat corrections", 2026-12-07,
// NORTH-STAR.md decision 3; adversarial review F1/F8/F9): re-reads EVERY one of this rule's own
// source_feedback_ids (up to MAX_SOURCE_FEEDBACK_IDS, same cap the rule itself was created with --
// F8 fix: the ORIGINAL version of this function sampled only the first 3, which could misstate
// the mix in both directions) to show the owner WHERE each piece of evidence came from --
// "来自聊天" (said in chat, api/_lib/activity.js's createCorrection(), source:'chat') vs "来自文档
// <title>" (a page label on one of the owner's own documents) -- never decided by doc_id alone,
// since a chat correction's doc_id is usually the owner's own shared, hidden "Chat corrections"
// container, not a document with a title worth showing. Quotes go through the SAME
// sanitizeForCard() the F3 fix already requires for every quote embedded in a card (adversarial
// review, 2026-12-04).
//
// F1.c/F1.d: the chat count is broken down PER CREDENTIAL -- the token's own NAME (never a bare
// id), plus how many DISTINCT (credential, session) pairs it filed ("N 次对话"), so a card never
// hides that "3 条来自聊天" is really one token talking to itself 3 times. `chatOnly` (F1.b) is
// true only when there is NO page evidence at all among every one of the rule's own ids -- that
// is when buildProposalsMarkdown() below shows the warning and omits `Recommended:`.
const OWNER_COOKIE_DISPLAY_NAME = '你自己（网页登录）';
async function evidenceForRule(me, rule) {
  const ids = (Array.isArray(rule.source_feedback_ids) ? rule.source_feedback_ids : []).slice(0, MAX_SOURCE_FEEDBACK_IDS);
  if (!ids.length) return { items: [], chatOnly: false, countsLine: null };
  const rows = await selectOwned('mdshare_feedback', me, `id=in.${inList(ids)}&select=id,quote,source,doc_id,agent_host,agent_session&limit=${ids.length}`);
  const pageRows = rows.filter((r) => r.source !== 'chat');
  const chatRows = rows.filter((r) => r.source === 'chat');
  const pageDocIds = [...new Set(pageRows.filter((r) => r.doc_id).map((r) => r.doc_id))];
  const titleByDoc = new Map();
  if (pageDocIds.length) {
    const docs = await selectOwned('mdshare_pastes', me, `id=in.${inList(pageDocIds)}&select=id,title`);
    for (const d of docs) titleByDoc.set(d.id, d.title || 'Untitled');
  }
  // The quoted excerpts shown under the rule text stay a handful for readability (page items
  // first, so a mixed proposal always shows real document evidence before any chat line) --
  // this is cosmetic; the COUNTS below (and chatOnly) cover every one of `ids`, not just these.
  const withQuote = [...pageRows, ...chatRows].filter((r) => r.quote && String(r.quote).trim()).slice(0, 3);
  const items = withQuote.map((r) => ({
    quote: clip(sanitizeForCard(r.quote), 160),
    label: r.source === 'chat' ? '来自聊天' : `来自文档 ${titleByDoc.get(r.doc_id) || 'Untitled'}`,
  }));
  const chatByToken = new Map(); // credential key -> { count, sessions: Set }
  for (const r of chatRows) {
    const key = tokenKeyOf(r);
    if (!chatByToken.has(key)) chatByToken.set(key, { count: 0, sessions: new Set() });
    const e = chatByToken.get(key);
    e.count++;
    e.sessions.add((r.agent_session && String(r.agent_session).trim()) || r.id);
  }
  let countsLine = null;
  if (chatRows.length) {
    const parts = [];
    for (const [key, e] of chatByToken) {
      const name = key === OWNER_COOKIE_CREDENTIAL ? OWNER_COOKIE_DISPLAY_NAME : ((await tokenNameById(me, key).catch(() => null)) || '一个已撤销的令牌');
      parts.push(`${name} 记的，${e.sessions.size} 次对话`);
    }
    const chatLine = `来自聊天 ${chatRows.length} 条（${parts.join('；')}）`;
    const docLine = pageRows.length ? `来自文档 ${pageRows.length} 条` : null;
    countsLine = sanitizeForCard([docLine, chatLine].filter(Boolean).join(' · '));
  } else if (pageRows.length) {
    countsLine = sanitizeForCard(`来自文档 ${pageRows.length} 条`);
  }
  return { items, chatOnly: pageRows.length === 0 && chatRows.length > 0, countsLine };
}

// F1.b: the exact warning text the task requires for a proposal with NO page evidence at all.
const CHAT_ONLY_WARNING = '⚠️ 只有聊天记录，没有文档证据';

async function buildProposalsMarkdown(me, rules) {
  const lines = ['# Rule proposals', '', '你最近的几类纠正达到了可以定规矩的次数。逐条看一下：'];
  for (const r of rules) {
    const { prompt, choices } = await promptAndChoicesForRule(me, r);
    const evidence = await evidenceForRule(me, r);
    lines.push('', ':::question', prompt, '');
    // F1.b: a proposal backed ONLY by chat evidence (no document at all) gets a clear warning
    // AND loses its `Recommended:` line below -- the owner must make an explicit choice rather
    // than being nudged toward the default accept on text no document ever corroborated.
    if (evidence.chatOnly) lines.push(CHAT_ONLY_WARNING, '');
    // F1.c/F8: real counts per origin and per credential, computed over ALL of this rule's
    // evidence (evidenceForRule(), above) -- not just the 1-3 quoted excerpts shown next.
    if (evidence.countsLine) lines.push(evidence.countsLine, '');
    lines.push(r.text, '');
    for (const it of evidence.items) lines.push(`${it.label}：“${it.quote}”`);
    if (evidence.items.length) lines.push('');
    for (const c of choices) lines.push(`- [ ] ${c}`);
    if (!evidence.chatOnly) lines.push('', 'Recommended: 采纳，全局');
    lines.push(':::');
  }
  return lines.join('\n');
}

// F2: also requires `created_by_token=is.null` -- a server-written proposals doc is never
// created through an agent token's create path (publishProposalsDoc() below calls insertOwned()
// directly, which never sets created_by_token at all); without this, a token's look-alike
// `origin: 'agent:rules:system'` document (now refused at creation by isReservedOrigin(), but
// kept here too as a second, independent guard -- "identify it by a server-held id stored on the
// rule or owner, NOT by origin or title" is the standing requirement) could still have been
// picked up as "the latest proposals doc" to version against.
async function latestProposalsDoc(me) {
  const rows = await selectOwned('mdshare_pastes', me, `origin=eq.${encodeURIComponent(RULES_DOC_ORIGIN)}&created_by_token=is.null&select=id,root_id,version_no&order=created_at.desc&limit=1`);
  return rows[0] || null;
}

export async function publishProposalsDoc(me) {
  const proposed = await selectOwned('mdshare_rules', me, 'status=eq.proposed&select=id,text,category,scope,source_question_key,source_feedback_ids,created_at&order=created_at.asc&limit=50');
  if (!proposed.length) return null;
  const markdown = await buildProposalsMarkdown(me, proposed);
  const parent = await latestProposalsDoc(me);
  const version = parent ? versionFields(parent) : {};
  const id = `rpp_${nanoid(12)}`;
  // F1: the root of THIS document's own version family -- the very first proposals doc for this
  // owner is its own root (no parent yet, so `version.root_id` is undefined); every later
  // re-version inherits the SAME root (versionFields()/rootOf(), migration 010). Stamping this
  // one value on every rule a card was just published for (below) is the server-held id
  // applyRuleAnswers() now requires an answer's own document to belong to.
  const familyRoot = version.root_id || id;
  await insertOwned('mdshare_pastes', me, {
    id, content: markdown, title: 'Rule proposals', expires_at: null, pinned: true, is_public: false,
    created_by_token: null, parent_id: parent ? parent.id : null, root_id: version.root_id || null, version_no: version.version_no || null,
    origin: RULES_DOC_ORIGIN, lang: detectLang(markdown), translation_of: null, collection: null, doc_kind: null,
  });
  await patchOwned('mdshare_rules', me, `id=in.${inList(proposed.map((r) => r.id))}`, { proposals_root_id: familyRoot });
  return id;
}

// ---------- Applying the owner's answer (the ONLY path that ever flips 'proposed' -> 'active'/'retired') ----------
// '采纳，全局' -> active, scope 'global'. '只用于 <x>' -> active, scope `doc_type:<x>`. '不要' ->
// retired. Anything else (an unrecognised/garbled choice -- never happens through the real card,
// but a crafted feedback row could try) is left alone: `decideFromChoice` returns null and this
// rule is simply skipped, still 'proposed', until a real answer arrives.
function decideFromChoice(choice) {
  const c = String(choice || '').trim();
  if (c === '不要') return { status: 'retired' };
  if (c === '采纳，全局') return { status: 'active', scope: 'global' };
  const m = /^只用于\s*(.+)$/.exec(c);
  if (m) {
    const scope = `doc_type:${m[1].trim()}`;
    return isValidRuleScope(scope) ? { status: 'active', scope } : { status: 'active', scope: 'global' };
  }
  return null;
}

// Reads this owner's own SUBMITTED, non-draft answers (api/doc.js's `feedback` POST action is
// `auth: 'owner'` only -- an agent token has no path to ever create one of these rows) and
// applies the newest one per still-`proposed` rule that passes EVERY one of these checks
// (adversarial review F1/F5, 2026-12-04 -- before this fix, only `question_key` was checked,
// which is a 32-bit, un-keyed hash of (label, taskType) alone: a `documents:write` token could
// precompute it offline and, via a 7-character tag search (~0.8s), publish an ordinary document
// whose OWN unrelated-looking card happened to hash to the same key. The owner answering that
// innocent card then silently activated, retired or re-scoped the real proposal -- with an
// attacker-chosen scope, and even attacker-chosen rule TEXT when the colliding card's quote was
// itself the correction evidence):
//   (1) the answer's OWN document belongs to the proposals-doc family THIS rule was actually
//       published through (rule.proposals_root_id, stamped by publishProposalsDoc() above --
//       never decided by origin, a title string, or the hash alone, none of which a token can be
//       kept from faking or colliding);
//   (2) the answer is not older than the rule itself (so a pre-staged answer on some unrelated
//       document, answered before the rule even existed, can never retroactively bind to it --
//       closes the "pre" attack variant too);
//   (3) the answer's status is 'open' or 'resolved' -- never 'draft' (a tapped-but-unsubmitted
//       answer must never activate anything -- tests/rules.test.mjs mutant M4, and F5: an
//       activity:write token must not be able to force a draft open via resolveFeedback() either,
//       see api/_lib/activity.js);
//   (4) the chosen option is EXACTLY one of proposalChoices(taskType) for THIS rule's own
//       proposal (mutant M6: an unrecognised choice must stay inert, and "只用于 X" must equal the
//       one X this rule's own card actually offered -- never an attacker-chosen scope).
// Called only from listRulesForOwner() below (never from the agent read path), so a token's own
// GET can never trigger a status change as a side effect either.
const ANSWER_CANDIDATES_LIMIT = 20;
export async function applyRuleAnswers(me) {
  let proposed;
  try {
    proposed = await selectOwned('mdshare_rules', me, 'status=eq.proposed&select=id,source_question_key,source_feedback_ids,text,created_at,proposals_root_id&limit=200');
  } catch (e) {
    if (isMissingRulesTableError(e.message)) return [];
    throw e;
  }
  const applied = [];
  for (const rule of proposed) {
    // No question key, or never actually published in a proposals doc yet (the brief window
    // inside proposeRules(), between this row's own insert and publishProposalsDoc()'s stamp, in
    // the SAME request): nothing can bind to it safely yet -- skip, never guess.
    if (!rule.source_question_key || !rule.proposals_root_id) continue;
    const candidates = await selectOwned(
      'mdshare_feedback', me,
      `kind=eq.answer&status=in.(open,resolved)&question_key=eq.${encodeURIComponent(rule.source_question_key)}&created_at=gte.${encodeURIComponent(rule.created_at)}&select=id,doc_id,answer,created_at&order=created_at.desc&limit=${ANSWER_CANDIDATES_LIMIT}`,
    );
    if (!candidates.length) continue;
    // (1) the newest candidate whose OWN document is actually in this rule's proposals-doc
    // family -- never just the first row that happens to match the (colliding or legitimate) key.
    let bound = null;
    for (const cand of candidates) {
      const docs = await selectOwned('mdshare_pastes', me, `id=eq.${encodeURIComponent(cand.doc_id)}&select=id,root_id&limit=1`);
      const d = docs[0];
      const docFamilyRoot = d ? (d.root_id || d.id) : null;
      if (docFamilyRoot && docFamilyRoot === rule.proposals_root_id) { bound = cand; break; }
    }
    if (!bound) continue;
    const choice = bound.answer && (bound.answer.choice || (Array.isArray(bound.answer.choices) ? bound.answer.choices[0] : null));
    if (!choice) continue;
    // (4) exact match against what THIS rule's own proposal actually offered -- never a bare
    // regex that would accept any "只用于 <anything>".
    const { choices: offered } = await promptAndChoicesForRule(me, rule);
    if (!offered.includes(choice)) continue;
    const decision = decideFromChoice(choice);
    if (!decision) continue;
    const patch = decision.status === 'active' ? { status: 'active', scope: decision.scope, approved_at: nowIso() } : { status: 'retired', retired_at: nowIso() };
    const r = await patchOwned('mdshare_rules', me, `id=eq.${encodeURIComponent(rule.id)}&status=eq.proposed`, patch);
    if (r.ok && r.rows.length) applied.push(r.rows[0]);
  }
  return applied;
}

// ---------- Reads ----------
const OWNER_SELECT = 'id,text,category,scope,sync_to_agents,status,source_feedback_ids,source_question_key,created_at,approved_at,retired_at,last_read_at,read_count,violation_count';

// The owner's cookie session: every status, every field -- and the one place an owner's pending
// answer actually gets applied (see applyRuleAnswers() above), so opening the Rules view is
// itself what turns a tapped answer into an active/retired rule.
export async function listRulesForOwner(me, { status } = {}) {
  await applyRuleAnswers(me);
  const filters = [];
  if (status) filters.push(`status=eq.${encodeURIComponent(status)}`);
  filters.push(`select=${OWNER_SELECT}`, 'order=created_at.desc', 'limit=200');
  try {
    return await selectOwned('mdshare_rules', me, filters.join('&'));
  } catch (e) {
    if (isMissingRulesTableError(e.message)) return [];
    throw e;
  }
}

function ruleScopeMatches(scope, { docType, project }) {
  if (scope === 'global') return true;
  if (scope.startsWith('doc_type:')) return !!docType && scope === `doc_type:${docType}`;
  if (scope.startsWith('project:')) return !!project && scope === `project:${project}`;
  return false;
}

// Best-effort read-count/last_read_at bump -- bookkeeping, never correctness-critical (same
// posture as api/_lib/activity.js's recordRead: a lost increment under a race is acceptable, a
// read must never fail because this write failed). F6 (adversarial review, 2026-12-04): THROTTLED
// to at most one write per rule every READ_TOUCH_THROTTLE_MS. Before this, every single
// rules:read GET did one SELECT plus one PATCH PER MATCHED RULE -- with 200 active synced rules
// (the agent read's own cap), one GET cost 200 PATCHes; at the 60/min per-credential rate limit, a
// single token could drive about 12,000 row writes a minute (the MCP tool's own description asks
// agents to call get_rules before every publish). Skipping rules whose last_read_at is still
// fresh turns that into, at most, one write per rule per throttle window, however often a token
// actually reads.
const READ_TOUCH_THROTTLE_MS = 5 * 60 * 1000;
async function touchRulesRead(me, ids) {
  try {
    const rows = await selectOwned('mdshare_rules', me, `id=in.${inList(ids)}&select=id,read_count,last_read_at`);
    const now = Date.now();
    const stale = rows.filter((r) => !r.last_read_at || now - Date.parse(r.last_read_at) >= READ_TOUCH_THROTTLE_MS);
    if (!stale.length) return;
    const touchedAt = nowIso();
    await Promise.all(stale.map((r) => patchOwned('mdshare_rules', me, `id=eq.${encodeURIComponent(r.id)}`, { read_count: (r.read_count || 0) + 1, last_read_at: touchedAt })));
  } catch {
    /* best-effort */
  }
}

// An agent token (rules:read scope): ONLY `status: 'active'` AND `sync_to_agents: true` AND
// `category` in (writing, communication) rows -- process/work rules never leave the server for a
// token, regardless of doc_type/project, enforced here TWICE (adversarial review F8: the
// category filter is a second, independent guard behind sync_to_agents -- a mistaken backfill or
// console UPDATE that set sync_to_agents=true on a process row, bypassing this module entirely,
// would otherwise still ship it to every agent). Each result is tagged `source: 'owner-approved'`
// so a reader of the MCP tool's own output can tell at a glance that nothing here is unreviewed
// model/feedback text.
export async function listRulesForAgent(me, { docType, project, touch = true } = {}) {
  let rows;
  try {
    rows = await selectOwned('mdshare_rules', me, 'status=eq.active&sync_to_agents=eq.true&category=in.(writing,communication)&select=id,text,category,scope,created_at,approved_at&order=approved_at.desc&limit=200');
  } catch (e) {
    if (isMissingRulesTableError(e.message)) return [];
    throw e;
  }
  const matched = rows.filter((r) => ruleScopeMatches(r.scope, { docType, project }));
  // F9 (adversarial review, 2026-12-07): `touch: false` reads the SAME active+synced rules
  // without bumping their "read Nx" receipt -- the owner's own inline-explain tap
  // (api/_lib/inline-cards.js generateExplanation()/regenerateCard()) is never an agent reading
  // the rules before publishing, which is what that receipt is meant to show.
  if (touch && matched.length) await touchRulesRead(me, matched.map((r) => r.id));
  return matched.map((r) => ({ id: r.id, text: r.text, category: r.category, scope: r.scope, source: 'owner-approved', created_at: r.created_at, approved_at: r.approved_at }));
}

// ---------- Owner-only retire/restore (the Rules view's own buttons) ----------
// Deliberately refuses a `status: 'proposed'` row (`status=eq.active,status=eq.retired` via two
// separate filters below): a proposal is only ever decided through its own question card
// (applyRuleAnswers), never by a bare restore/retire click with no evidence trail.
export async function setRuleStatus(me, id, status) {
  if (!isValidRuleId(id)) return { error: 'Missing or invalid id' };
  if (!['active', 'retired'].includes(status)) return { error: 'status must be "active" or "retired"' };
  const notProposed = status === 'active' ? 'status=eq.retired' : 'status=eq.active';
  const patch = status === 'active' ? { status: 'active', approved_at: nowIso() } : { status: 'retired', retired_at: nowIso() };
  const r = await patchOwned('mdshare_rules', me, `id=eq.${encodeURIComponent(id)}&${notProposed}`, patch);
  if (!r.ok) return { error: isMissingRulesTableError(r.error) ? 'Not found' : 'Temporarily unavailable' };
  if (!r.rows.length) return { error: 'Not found, already in that state, or still proposed -- answer its question card first' };
  return { rule: r.rows[0] };
}
