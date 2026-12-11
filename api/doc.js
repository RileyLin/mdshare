// /api/doc — the reading loop around a document (migration 009). Owner + agent surface:
//   POST ?action=read      owner only. Read receipt beacon {id, scroll 0-100, seconds, open}. 204.
//   GET  ?action=reads     owner | activity:read. ?ids=a,b,c  or  ?unread=1&days=7
//   POST ?action=feedback  owner only. {id, kind, quote, note, context} -> {ok, feedback}; R1
//                          (2026-12-03) widens the same action: {id, label, quote?, note?,
//                          context?} a quick label (api/_lib/labels.js catalog, server fills
//                          label_tip); {id, verdict, note?} the whole-document verdict bar
//                          (approved|approved-with-notes|denied); {id, kind:'answer',
//                          question_key, answer} a :::question-card answer (R2's contract). R3
//                          (2026-12-03, "submit flow"): any of the above with `draft: true` is
//                          saved as a DRAFT (status 'draft', migration 026) instead of 'open' --
//                          opt-in only, the interactive page UI always sends it, a CLI/MCP/agent
//                          caller that never sends it keeps today's immediate-'open' behavior.
//                          {submit: true, doc: <id>} flips every draft of this owner's, for that
//                          doc, to 'open' in one request. {deleteDraft: true, ids: [...]} and
//                          {editId: <id>, note?} touch only still-draft rows.
//   GET  ?action=feedback  owner | activity:read. ?id=<doc>  and/or  ?status=draft|open|resolved|
//                          dismissed -- a non-cookie caller (an agent token) never sees a draft,
//                          with or without an explicit status=draft (agents only ever see
//                          submitted feedback).
//   POST ?action=resolve   owner | activity:write. {ids, status, resolved_in, reply?} -- `reply`
//                          (migration 029, 2026-12-06, "live feedback loop" PRD) is optional,
//                          capped text shown inline under the passage on the owner's page
//                          ("Kit：<reply>"), stored with `replied_at`.
//   POST ?action=ack       owner | activity:write. {ids, note?} -- marks already-submitted (not
//                          draft) feedback picked up: ack_at/ack_note (migration 029). The
//                          owner's open page shows an inline "Kit 正在改…" chip for it, polling
//                          for the change without a reload.
//   POST ?action=correction  owner | corrections:write. {label, note, agent_session, quote?,
//                          task_type?, doc_id?} -- a correction said in CHAT (not on a page),
//                          2026-12-07 "capture chat corrections" (NORTH-STAR.md). Creates an
//                          ordinary kind:'label', source:'chat', status:'open' mdshare_feedback
//                          row through the SAME activityWrite() path a page label uses -- never
//                          a draft (there is nothing to submit; the owner already said it).
//                          `doc_id` is optional and, when given, must be one of the caller's own
//                          documents; omitted, it files under the owner's private, server-made
//                          "Chat corrections" document (api/_lib/activity.js
//                          createCorrection()/ensureChatCorrectionsDoc() -- no migration, no
//                          nullable doc_id; see PLAN.md decision 1). Counted by
//                          api/_lib/rules.js's proposeRules() exactly like a page label, except
//                          a chat correction counts as its own "document" (its agent_session) for
//                          the >=2-evidence rule. 30/hour per credential. corrections:write can
//                          only ever create this one shape of row -- it has no path to read
//                          feedback/rules back, trigger a proposal, or activate/retire anything.
//   GET  ?action=versions  owner | documents:read. ?id=<doc> -> oldest..newest chain
//   GET  ?action=search    owner | documents:read. ?q=<text>&limit&offset -> titles + snippets
//                          (api/_lib/search.js: one rpc call, the text never enters a filter string)
//   GET  ?action=collection   owner | documents:read. No slug: every collection with counts;
//                          ?slug=<slug>: its table of contents (api/_lib/collections.js, 3 queries)
//   POST ?action=collection   owner | documents:write or documents:publish (tokens: rows they created).
//                          {id, collection: <slug>|null} for the document's whole version family
//   POST ?action=translation  same auth. {id, translation_of: <id>|null, lang?: zh|en}; a token links
//                          only documents it created, target and group too (canLinkTranslation)
//   GET  ?action=stats     the owner (user #1) only: cookie, or a user-#1 token with activity:read. Includes `spend`: today's paid-AI spend by feature and user.
//                          Per user: label, created_at, disabled, documents this/last week and total,
//                          documents the user opened, last active; seats. Counts only, no titles.
//   GET  ?action=inbox     owner | activity:read. "What did my agents deliver, what needs me, what
//                          have I read": one head per version family, grouped waiting/revising/
//                          revised/archived, a per-agent digest (api/_lib/activity.js buildInbox()).
//   POST ?action=done      owner only. {id, done?: bool (default true)} -> {ok, id, done}; or a
//                          batch clean: {ids: [...up to 500], done?} -> {ok, done: n, ids, skipped}
//                          or {rule: 'older_than', days, agent?, job?, dryRun?} -> same shape (or
//                          {ok, count} when dryRun) over the current waiting group (migration 018,
//                          2026-12-01 "batch clean" api/_lib/activity.js markDoneBulk/archiveByRule).
//   GET  ?action=contract  owner | style:read. The customization contract (api/_lib/contract.js
//                          buildContract()): built-in skins, this owner's saved skins (empty, never
//                          an error, for any other caller), every variant axis + allowed values,
//                          the rules that never change. Same shape the client's generated asset
//                          (public/assets/contract.generated.js) serves statically; this is the
//                          live, per-owner version (C2a, contract/PLAN.md §1/§4).
//   GET  ?action=style     owner | style:read. ?id=<doc> -> {id, style}: this document's current
//                          style metadata (api/_lib/style.js getStyle()), already sanitized.
//   POST ?action=style     owner | style:write. {id, style: {axis: value, ...}} -> {ok, id, style}.
//                          Merges (not clobbers) over whatever is already stored; a key sent as
//                          `null` clears that axis. Same id, no new version, stored Markdown never
//                          touched (api/_lib/style.js patchStyle(); contract/PLAN.md §2).
//   GET  ?action=rules     owner | rules:read. The owner's cookie session sees every rule, every
//                          status (api/_lib/rules.js listRulesForOwner()), and this GET is itself
//                          what applies a just-tapped question-card answer (proposed -> active or
//                          retired). A rules:read TOKEN sees only `status: active` AND
//                          `sync_to_agents: true` rows (process/work rules never leave the
//                          server), filtered by ?doc_type/?project.
//   POST ?action=rules     {propose: true} -> owner | rules:propose. Groups this owner's own
//                          submitted quick-label feedback into new `status: 'proposed'` rows
//                          (never active -- a rules:propose token can only ever CREATE a
//                          proposal). {id, setStatus: "active"|"retired"} -> owner session ONLY,
//                          never a token of any scope: the Rules view's own retire/restore
//                          buttons, refused on a still-`proposed` row (answer its question card
//                          instead).
//   POST ?action=explain   owner ONLY (cookie; tokens are refused outright). {id, quote, heading?,
//                          kind: example|rephrase|expand|ask, question?} -> {ok, card}. Inline
//                          answer cards (migration 030, api/_lib/inline-cards.js): the page's own
//                          on-demand model answers in seconds, grounded in the section around the
//                          quote and the owner's own ACTIVE writing/communication rules; no
//                          tools. Also records an inform-intent feedback signal row (never a
//                          revise -- Kit is never asked to publish a new version for one of
//                          these).
//   GET  ?action=inlinecards   owner ONLY (cookie). ?id=<doc> -> {ok, active, old}: this owner's
//                          refresh path after a mutation (the public page gets its cards embedded
//                          server-side by api/render.js instead, visibility-filtered there).
//   POST ?action=inlinecard    owner ONLY (cookie). {id: <card id>, op: vote|visibility|verify|
//                          fold|regenerate|undo, value?, docId?} -- 有用/不对 (vote), 公开/仅自己
//                          (visibility), 让 Kit 核实 / 写进正文 (verify/fold -- both a revise-intent
//                          feedback row referencing the card), 再具体点 (regenerate -- same card,
//                          one level of undo), 撤销 (undo -- restores the previous answer/source/
//                          model, F14). `docId`: the version the owner's page is actually open to
//                          (F7) -- verify/fold/regenerate resolve it to the LIVE member of the
//                          card's OWN version family (api/_lib/inline-cards.js
//                          resolveLiveFamilyDoc()), falling back to the family's newest live
//                          member when missing/stale/invalid, so these never 404 just because the
//                          card's original creating version has since expired.
//   POST ?action=inlinecardupdate  owner | cards:write (NOT activity:write -- its own scope,
//                          api/_lib/agent-tokens.js). {id: <card id>, answer, model?} -- the
//                          writing agent's own update after "让 Kit 核实" (v1.1): always stamps
//                          source: 'agent' ("Kit 核实过"). Allowed ONLY while there is an OPEN
//                          "让 Kit 核实" request for this EXACT card (resolved in the same call);
//                          refused (403) for any other card or a closed request, and (404) when
//                          the card's whole version family has expired/been deleted (F3).
// Every action is declared in ACTIONS with its `auth`, and every GET action with its own `rate`
// limiter (READ_RATE_LIMIT a minute per token, or per IP for the owner session -> 429, checked in
// handler() after the auth check and before run()); scripts/check-invariants.mjs fails if one
// isn't. This file never writes directly: activity writes go through api/_lib/activity.js (activity
// tables only), metadata writes through api/_lib/collections.js patchMeta (lang, translation_of,
// collection only), and style writes through api/_lib/style.js patchStyle (style_meta only), so
// nothing here can change stored content, visibility or expiry.
// Multi-user (2026-11-27): "owner" in an auth rule means the signed-in user acting on their own
// documents; every action runs with `me` (tenant.js ownerOf: the token's user or the cookie's), and
// every query below is scoped to it, so another user's id answers exactly like a missing one.
import { isValidId, setPrivacyHeaders } from './_lib/access.js';
import { ownerOf, readOwned, userStats, spendReport, maxUsers, selectOwned } from './_lib/tenant.js';
import { spendSummary } from './_lib/spend.js';
import { resolveAgentToken, hasScope } from './_lib/agent-tokens.js';
import { parseJsonBody } from './_lib/body.js';
import { withErrors } from './_lib/events.js';
import { validateSearch, searchDocs } from './_lib/search.js';
import { refusalHint, authHint, HINTS } from './_lib/raw.js';
import { rateLimiter, clientIp } from './_lib/rate-limit.js';
import {
  allowed, recordRead, listReads, validateFeedback, createFeedback, listFeedback, resolveFeedback, ackFeedback, versionChain, FEEDBACK_STATUSES,
  submitFeedback, deleteDraftFeedback, editDraftFeedback,
  canLinkTranslation, translationFields, translationRoot, parseLang, buildInbox, markDone, markDoneBulk, archiveByRule, parseArchiveRule, DONE_BULK_LIMIT, parseOrigin,
  validateQuizResult, createQuizResult, validateCorrection, createCorrection,
} from './_lib/activity.js';
import { parseCollection, SLUG_HINT, canEditMeta, familyFilter, patchMeta, listCollections, collectionToc } from './_lib/collections.js';
import { validatePromptInput, validateSaveInput, generateSkin, listSkins, saveSkin, deleteSkin, BASES } from './_lib/skins.js';
import { buildContract } from './_lib/contract.js';
import { getStyle, patchStyle } from './_lib/style.js';
import { listTopicsWithCounts, topicDocs, shelfData, retagDocument, editTopic, normalizeSlug, docIdsForTopic } from './_lib/topics.js';
import { augmentWithSemantic } from './_lib/embeddings.js';
import { validateGenerateInput, generateStructure } from './_lib/structure.js';
import { listRulesForOwner, listRulesForAgent, proposeRules, setRuleStatus, RULE_STATUSES, isValidRuleId } from './_lib/rules.js';
import {
  validateExplainInput, generateExplanation, listForOwner, voteCard, setCardVisibility, regenerateCard, requestVerify, requestFold, agentUpdateCard,
  resolveLiveFamilyDoc, undoCard, deleteCard,
} from './_lib/inline-cards.js';

// Reads cost real queries (search: a LIKE scan over every row; collection: a 5000-row index scan or
// a 3-query TOC) and documents:read / activity:read tokens go to third-party agents, so every GET
// action caps each credential (adversarial reviews 2026-11-26). Each action counts on its own.
export const READ_RATE_LIMIT = 60;
const readLimiter = (what) => ({ what, ...rateLimiter({ limit: READ_RATE_LIMIT, windowMs: 60 * 1000 }) });

// skinsave (C2a, contract/PLAN.md §3): until now this was an owner-click-only POST with no
// per-call limiter of its own (the 50-skins-per-user cap in skins.js is the only backstop, and it
// is cheap to hit once, slowly, by hand). A style:write TOKEN can now reach it without a human
// clicking, so it gets the same per-credential shape readLimiter()'s GET actions already use
// (handler() only auto-checks GET actions' own `rate`; this is checked explicitly inside
// skinsave's own run(), since it is a POST). 20/min mirrors the order of magnitude of
// reserveGeneration()'s daily caps (skins.js), scaled down to a per-minute write limiter.
//
// Adversarial review L1/L5 (2026-12-02): "the same reasoning that justifies limiting skinsave
// applies to the style action (and to skindelete)" -- one shared writeLimiter(what) helper for
// every token-reachable POST that costs a real write, so a future write action gets the same
// shape by construction instead of needing its own ad hoc check. L5: the GET readLimiter's
// owner:${clientIp(req)} key means two different signed-in users behind one IP (a shared office,
// a VPN) share one bucket and can 429 each other -- proven for skinsave (owner cookie, 25 saves
// from one IP; a second user's cookie from that same IP got 429s right after, with no saves of
// its own). writeRateLimited() below keys a cookie caller by `user:${me.uid}` (ownerOf() already
// resolved it for every run()), which only ever identifies ONE signed-in account, never an IP a
// stranger might share; a token keeps its own `token:<id>` key, unchanged.
const WRITE_RATE_LIMIT = 20;
// F5 (adversarial review, 2026-12-07 "chat corrections"): `per` says the limiter's ACTUAL window
// ("a minute" for every per-minute writeLimiter() below; an explicit, different string for the
// hourly correctionsLimiter/correctionsOwnerLimiter further down) -- writeRateLimited()'s 429
// message used to hard-code "a minute" regardless of the limiter's real windowMs, so a 30/hour
// limiter's 429 said "at most 30 a minute", which tells an agent to retry within a minute and
// keep hitting 429 for the next hour instead of actually backing off.
const writeLimiter = (what) => ({ what, per: 'a minute', ...rateLimiter({ limit: WRITE_RATE_LIMIT, windowMs: 60 * 1000 }) });
function writeRateLimited(limiter, req, res, agentAuth, me) {
  const rate = limiter.check(agentAuth.valid ? `token:${agentAuth.id}` : `user:${me.uid}`);
  if (rate.allowed) return null;
  res.setHeader('Retry-After', String(rate.retryAfter));
  return [429, { error: `Too many ${limiter.what}: at most ${limiter.limit} ${limiter.per}. Retry in ${rate.retryAfter}s.`, retry_after: rate.retryAfter }];
}
// F5: the SAME limiter object, but keyed by owner (`owner:<uid>`) instead of by credential --
// used alongside a per-credential limiter so one owner's MANY tokens (plus their own cookie) are
// bounded in total too, not just each one individually. Exported so a test can drive it directly.
function ownerRateLimited(limiter, res, me) {
  const rate = limiter.check(`owner:${me.uid}`);
  if (rate.allowed) return null;
  res.setHeader('Retry-After', String(rate.retryAfter));
  return [429, { error: `Too many ${limiter.what}: at most ${limiter.limit} ${limiter.per}. Retry in ${rate.retryAfter}s.`, retry_after: rate.retryAfter }];
}
const skinSaveLimiter = writeLimiter('skin saves');
const skinDeleteLimiter = writeLimiter('skin deletes');
const styleLimiter = writeLimiter('style updates');
// Inline answer cards (migration 030): `explain` costs a real model call so it gets its own,
// tighter-than-feedback limiter (interactive clicking, not a flood); `inlinecard` covers the
// cheaper vote/visibility/verify/fold/regenerate mutations with the SAME shape as skinsave/
// skindelete/style above.
const explainLimiter = writeLimiter('explain requests');
const inlineCardLimiter = writeLimiter('inline card actions');
// F7 (adversarial review, 2026-12-04): `POST ?action=rules {propose:true}` had NO rate limit at
// all -- api/doc.js only auto-checks handler()'s `rate` for GET actions, and each propose call
// reads up to 1,000 feedback rows; proven with 120 sequential rules:propose POSTs in one minute,
// all 200. Same writeRateLimited() shape as skinsave/skindelete/style/feedback.
const rulesProposeLimiter = writeLimiter('rule proposals');
// Chat corrections (corrections:write, mdshare NORTH-STAR.md "capture chat corrections",
// 2026-12-07): its own hourly window, not the per-minute writeLimiter() shape every other POST
// here uses -- a human (or Kit on their behalf) saying corrections in chat is naturally much
// less chatty than a UI click, but each one still costs a real write (createCorrection() may
// also create the owner's hidden "Chat corrections" document the first time), so it still gets
// a real cap rather than none at all. 30/hour per credential (writeRateLimited()'s own
// token:<id> / user:<uid> key, unchanged).
export const CORRECTIONS_RATE_LIMIT = 30;
const correctionsLimiter = { what: 'chat corrections', per: 'an hour', ...rateLimiter({ limit: CORRECTIONS_RATE_LIMIT, windowMs: 60 * 60 * 1000 }) };
// F5 (adversarial review, 2026-12-07): the per-credential cap above bounds any ONE token or the
// cookie, but an owner can hold many tokens (and their own cookie too) -- F1's whole point is
// that almost every real correction comes through Kit's ONE token, so capping a single
// credential well below the proposal threshold would break the feature; this second, per-OWNER
// cap bounds the owner's TOTAL across every credential instead, without touching the per-token
// ceiling at all.
export const CORRECTIONS_OWNER_RATE_LIMIT = 60;
const correctionsOwnerLimiter = { what: 'chat corrections (all your tokens combined)', per: 'an hour', ...rateLimiter({ limit: CORRECTIONS_OWNER_RATE_LIMIT, windowMs: 60 * 60 * 1000 }) };
// M3 (review fix, 2026-12-03): the feedback POST (quick labels, the verdict bar, question-card
// answers) had NO rate limit at all -- proven with a real flood (300 label POSTs from one cookie
// in 141ms, 0 refused). A POST only gets handler()'s automatic check for GET actions, so this
// needs its own call, the same writeRateLimited() shape skinsave/skindelete/style already use.
// A higher ceiling than those (ordinary quick-label/verdict/answer use is much chattier than a
// skin save -- a dozen chips, Other…/note typing (debounced), many questions per document, AND
// the verdict bar's buttons sit on every owner page with nothing gating them, so even incidental
// UI fuzzing (e2e's own ui-monkey) can tap them many times) but still firmly caps a flood: the
// review's 300-in-141ms case gets the first FEEDBACK_WRITE_RATE_LIMIT through and 429s the rest,
// instead of writing all 300.
export const FEEDBACK_WRITE_RATE_LIMIT = 200;
const feedbackLimiter = { what: 'feedback posts', ...rateLimiter({ limit: FEEDBACK_WRITE_RATE_LIMIT, windowMs: 60 * 1000 }) };

// Bookshelf v0 (2026-12-01): narrows the search action's already-ranked results to the optional
// topic/agent/date_from/date_to filters api/_lib/search.js's validateSearch() validated the shape
// of -- never a second rpc call, never a filter string built from the search text itself (that
// stays exactly searchDocs()'s one call, per "search-no-filter-injection"). Known v0 limitation
// (see validateSearch()'s own comment and REPORT.md): this narrows the current page of substring
// matches; it does not re-run the database query, so a filtered call can return fewer than
// `limit` rows even when more unfiltered matches exist further out -- action=topic is the
// exhaustive "everything tagged X" path.
async function narrowSearchResults(me, r, { topic, agent, dateFrom, dateTo }) {
  if (!topic && !agent && !dateFrom && !dateTo) return r;
  let results = r.results;
  if (topic) {
    const ids = await docIdsForTopic(me, topic);
    results = results.filter((x) => ids.has(x.id));
  }
  if (results.length && (agent || dateFrom || dateTo)) {
    const rows = await selectOwned('mdshare_pastes', me, `id=in.(${results.map((x) => encodeURIComponent(x.id)).join(',')})&select=id,origin,created_at`);
    const byId = new Map(rows.map((x) => [x.id, x]));
    results = results.filter((x) => {
      const row = byId.get(x.id);
      if (!row) return false;
      if (agent) { const job = parseOrigin(row.origin).job || 'other'; if (job !== agent) return false; }
      const day = String(row.created_at || '').slice(0, 10);
      if (dateFrom && day < dateFrom) return false;
      if (dateTo && day > dateTo) return false;
      return true;
    });
  }
  return { ...r, results, shown: results.length, filtered: true };
}

const ACTIONS = {
  stats: {
    auth: 'admin|activity:read', httpMethod: 'GET', rate: readLimiter('stats lookups'),
    async run({ me }) {
      const r = await userStats(me);
      const spend = await spendReport(me);
      if (r.dbError) return [503, { error: 'Temporarily unavailable' }];
      const users = r.rows.map((u) => ({
        user_id: u.user_id, label: u.label ?? null, created_at: u.created_at, disabled: u.disabled === true,
        docs_this_week: Number(u.docs_this_week) || 0, docs_last_week: Number(u.docs_last_week) || 0, docs_total: Number(u.docs_total) || 0,
        opened_by_owner: Number(u.opened_by_owner) || 0, opened_this_week: Number(u.opened_this_week) || 0, last_active: u.last_active ?? null,
      }));
      const others = users.filter((u) => u.user_id !== 1);
      return [200, {
        seats: { used: others.length, max: maxUsers() },
        totals: {
          users: others.length,
          publishing_this_week: others.filter((u) => u.docs_this_week > 0).length,
          publishing_both_weeks: others.filter((u) => u.docs_this_week > 0 && u.docs_last_week > 0).length,
          opening_their_pages_this_week: others.filter((u) => u.opened_this_week > 0).length,
        },
        users,
        // Launch P4: today's paid-AI spend (UTC day), by feature and by user, against the daily budget. null when the ledger can't be read.
        spend: spend.dbError ? null : spendSummary(spend.report),
      }];
    },
  },
  read: {
    auth: 'owner', httpMethod: 'POST', silent: true,
    async run({ body, me }) {
      if (!isValidId(body.id)) return [400, { error: 'Missing or invalid id' }];
      const { row, dbError } = await readOwned('mdshare_pastes', me, body.id, 'id,expires_at');
      if (dbError) return [503, { error: 'Temporarily unavailable' }];
      if (!row) return [404, { error: 'Not found or expired' }];
      await recordRead(me, body.id, { scroll: body.scroll, seconds: body.seconds, open: body.open === true });
      return [204, null];
    },
  },
  reads: {
    auth: 'owner|activity:read', httpMethod: 'GET', rate: readLimiter('read-receipt lookups'),
    async run({ query, me }) {
      if (query.unread === '1' || query.unread === 'true') return [200, { items: await listReads(me, { unread: true, days: Number(query.days) || 7 }) }];
      const ids = String(query.ids || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (!ids.length) return [400, { error: 'Pass ids=a,b,c or unread=1' }];
      return [200, { items: await listReads(me, { ids }) }];
    },
  },
  feedback: {
    auth: { POST: 'owner', GET: 'owner|activity:read' }, httpMethod: ['POST', 'GET'], rate: readLimiter('feedback lookups'),
    async run({ method, body, query, req, res, agentAuth, me }) {
      if (method === 'GET') {
        const docId = query.id ? String(query.id) : null;
        if (docId && !isValidId(docId)) return [400, { error: 'Invalid id' }];
        const status = query.status ? String(query.status) : null;
        if (status && !FEEDBACK_STATUSES.includes(status)) return [400, { error: `status must be one of ${FEEDBACK_STATUSES.join(', ')}` }];
        // R3 (2026-12-03): "agents only ever see submitted feedback" -- any caller that isn't the
        // owner's own browser cookie session (an agent token, via MCP list_feedback or a direct
        // Bearer GET) never sees a draft, and can't even ask for one by name.
        const viaCookie = me.via === 'cookie';
        if (!viaCookie && status === 'draft') return [403, { error: 'Drafts are not available to agent tokens -- only submitted feedback is' }];
        return [200, { items: await listFeedback(me, { docId, status, excludeDrafts: !viaCookie, isCookieViewer: viaCookie, viewerTokenId: agentAuth.valid ? agentAuth.id : null }) }];
      }
      const limited = writeRateLimited(feedbackLimiter, req, res, agentAuth, me);
      if (limited) return limited;
      // R3 (2026-12-03): the submit bar's own request -- flips every DRAFT row of this owner's,
      // for this one document, to 'open' in a single call. Owner-only (the `auth` rule above
      // already refuses any token for POST, 'owner' never matches a scope), so this can never be
      // triggered by an agent on the owner's behalf.
      if (body.submit === true) {
        const r = await submitFeedback(me, body.doc ?? body.id);
        return r.error ? [400, { error: r.error }] : [200, { ok: true, ...r }];
      }
      // The Annotations panel's per-item delete/edit -- both scoped server-side to status
      // 'draft', so neither can touch anything the owner already submitted.
      if (body.deleteDraft === true) {
        const r = await deleteDraftFeedback(me, body.ids ?? body.id);
        return r.error ? [400, { error: r.error }] : [200, { ok: true, ...r }];
      }
      if (body.editId !== undefined) {
        const r = await editDraftFeedback(me, body.editId, body.note);
        return r.error ? [400, { error: r.error }] : [200, { ok: true, ...r }];
      }
      const v = validateFeedback(body);
      if (v.error) return [400, { error: v.error }];
      const { row, dbError } = await readOwned('mdshare_pastes', me, v.value.doc_id, 'id,expires_at,origin');
      if (dbError) return [503, { error: 'Temporarily unavailable' }];
      if (!row) return [404, { error: 'Not found or expired' }];
      return [200, { ok: true, feedback: await createFeedback(me, v.value, row) }];
    },
  },
  resolve: {
    auth: 'owner|activity:write', httpMethod: 'POST',
    async run({ body, me }) {
      const r = await resolveFeedback(me, { ids: body.ids || body.id, status: body.status || 'resolved', resolvedIn: body.resolved_in ?? null, reply: body.reply });
      return r.error ? [400, { error: r.error }] : [200, { ok: true, ...r }];
    },
  },
  // Live feedback loop (migration 029, 2026-12-06, "live feedback loop" PRD): an agent (or the
  // owner) marking a submitted item picked up, so the owner's open page can show "Kit 正在改…"
  // without a reload (loop.js polls GET ?action=feedback while any item is open). Same scope
  // family as resolve (activity:write) -- acking is the same actor's "I'm on it" before resolve's
  // "done".
  ack: {
    auth: 'owner|activity:write', httpMethod: 'POST',
    async run({ body, me }) {
      const r = await ackFeedback(me, { ids: body.ids || body.id, note: body.note });
      return r.error ? [400, { error: r.error }] : [200, { ok: true, ...r }];
    },
  },
  // Chat corrections (corrections:write, mdshare NORTH-STAR.md "capture chat corrections",
  // 2026-12-07): a deliberately SEPARATE scope family from documents:*/activity:*/rules:* --
  // corrections:write never implies reading feedback/rules/inbox back (no other action's `auth`
  // string names this scope), and it never reaches proposeRules()/setRuleStatus() (neither is
  // reachable from here; `rules:propose`/the owner's own cookie session are the only paths to
  // either, both unchanged by this action). {label, note, agent_session, quote?, task_type?,
  // doc_id?} -> {ok, feedback} -- the EXACT createFeedback()/activityWrite() row shape a page
  // quick label already produces (kind:'label', status:'open' immediately -- a spoken
  // correction has no draft/submit step), just with source:'chat' and no parent document read
  // (api/_lib/activity.js's createCorrection() files it under the owner's own hidden "Chat
  // corrections" document when doc_id is omitted; PLAN.md decision 1).
  correction: {
    auth: 'owner|corrections:write', httpMethod: 'POST',
    async run({ body, req, res, agentAuth, me }) {
      const limited = writeRateLimited(correctionsLimiter, req, res, agentAuth, me) || ownerRateLimited(correctionsOwnerLimiter, res, me);
      if (limited) return limited;
      const v = validateCorrection(body);
      if (v.error) return [400, { error: v.error }];
      const r = await createCorrection(me, v.value, agentAuth.valid ? agentAuth.id : null);
      return r.error ? [400, { error: r.error }] : [200, { ok: true, feedback: r }];
    },
  },
  inbox: {
    auth: 'owner|activity:read', httpMethod: 'GET', rate: readLimiter('inbox lookups'),
    async run({ me }) {
      return [200, await buildInbox(me)];
    },
  },
  done: {
    auth: 'owner', httpMethod: 'POST',
    async run({ body, me }) {
      if (Array.isArray(body.ids)) {
        if (!body.ids.length || body.ids.length > DONE_BULK_LIMIT) return [400, { error: `ids must be a non-empty array of at most ${DONE_BULK_LIMIT}` }];
        const done = body.done !== false;
        return [200, { ok: true, ...(await markDoneBulk(me, body.ids, done)) }];
      }
      if (body.rule !== undefined) {
        const v = parseArchiveRule(body);
        if (v.error) return [400, { error: v.error }];
        const r = await archiveByRule(me, v.value);
        return [200, v.value.dryRun ? { ok: true, count: r.count } : { ok: true, ...r }];
      }
      if (!isValidId(body.id)) return [400, { error: 'Missing or invalid id (or send ids: [...] / rule: "older_than")' }];
      const { row, dbError } = await readOwned('mdshare_pastes', me, body.id, 'id');
      if (dbError) return [503, { error: 'Temporarily unavailable' }];
      if (!row) return [404, { error: 'Not found or expired' }];
      const done = body.done !== false;
      await markDone(me, body.id, done);
      return [200, { ok: true, id: body.id, done }];
    },
  },
  versions: {
    auth: 'owner|documents:read', httpMethod: 'GET', rate: readLimiter('version lookups'),
    async run({ query, me }) {
      if (!isValidId(query.id)) return [400, { error: 'Missing or invalid id' }];
      const chain = await versionChain(me, String(query.id));
      return chain ? [200, { id: query.id, versions: chain }] : [404, { error: 'Not found' }];
    },
  },
  search: {
    auth: 'owner|documents:read', httpMethod: 'GET', rate: readLimiter('searches'),
    async run({ query, me }) {
      const v = validateSearch(query);
      if (v.error) return [400, { error: v.error }];
      const r = await searchDocs(me, v.value);
      if (r.dbError) return [503, { error: 'Temporarily unavailable' }];
      const narrowed = await narrowSearchResults(me, r, v.value);
      // v0.1 fix round: fill remaining room with semantically-similar documents when a topic/
      // agent/date filter isn't already narrowing the page (semantic fallback is for the plain
      // "found nothing/not enough" case; a filtered browse stays exact-only in v0.1 -- documented
      // scope limit, same style as this file's existing topic/agent/date filter comment above).
      const hasFilter = !!(v.value.topic || v.value.agent || v.value.dateFrom || v.value.dateTo);
      return [200, hasFilter ? narrowed : await augmentWithSemantic(me, v.value, narrowed)];
    },
  },
  collection: {
    auth: { GET: 'owner|documents:read', POST: 'owner|documents:write,documents:publish' }, httpMethod: ['GET', 'POST'], rate: readLimiter('collection lookups'),
    async run({ method, body, query, req, res, agentAuth, me }) {
      if (method === 'GET') {
        if (query.slug === undefined || query.slug === '') {
          const all = await listCollections(me);
          return all.dbError ? [503, { error: 'Temporarily unavailable' }] : [200, { collections: all.items }];
        }
        const slug = parseCollection(query.slug);
        if (!slug) return [400, { error: SLUG_HINT }];
        const toc = await collectionToc(me, slug);
        return toc.dbError ? [503, { error: 'Temporarily unavailable' }] : [200, { slug, items: toc.items, truncated: toc.truncated, url: `/c/${slug}` }];
      }
      const coll = parseCollection(body.collection);
      if (coll === undefined || body.collection === undefined) return [400, { error: `${SLUG_HINT}; send "collection": null to remove it` }];
      const e = await canEditMeta(body.id, req, res, agentAuth);
      if (!e.ok) return [e.status, { error: e.error }];
      const w = await patchMeta(me, familyFilter(e.row, e.owner ? null : agentAuth.id), { collection: coll });
      return w.dbError ? [503, { error: 'Temporarily unavailable' }] : [200, { ok: true, id: e.row.id, collection: coll, updated: w.ids }];
    },
  },
  translation: {
    auth: 'owner|documents:write,documents:publish', httpMethod: 'POST',
    async run({ body, req, res, agentAuth, me }) {
      const lang = parseLang(body.lang);
      if (lang === undefined) return [400, { error: 'lang must be "zh" or "en"' }];
      const e = await canEditMeta(body.id, req, res, agentAuth);
      if (!e.ok) return [e.status, { error: e.error }];
      const patch = lang ? { lang } : {};
      if (body.translation_of === null) patch.translation_of = null;
      else if (body.translation_of !== undefined) {
        const t = await canLinkTranslation(body.translation_of, req, res, agentAuth);
        if (t.dbError) return [503, { error: 'Temporarily unavailable' }];
        if (!t.ok) return [404, { error: 'translation_of not found, expired, or not linkable with this credential' }];
        const own = e.row.root_id || e.row.id;
        const link = translationFields(t.row).translation_of;
        if ((t.row.root_id || t.row.id) === own || link === own) return [400, { error: 'translation_of is this document or already its translation; link the translation to the original instead' }];
        const myLang = lang || e.row.lang;
        if (!myLang) return [400, { error: 'This document has no lang yet: send "lang": "zh" or "en" with the link' }];
        if (t.row.lang && t.row.lang === myLang) return [400, { error: `translation_of is already a ${myLang} document; set lang to the other language` }];
        patch.translation_of = link;
      }
      if (!Object.keys(patch).length) return [400, { error: 'Send translation_of (an id, or null to unlink) and/or lang' }];
      const w = await patchMeta(me, familyFilter(e.row, e.owner ? null : agentAuth.id), patch);
      return w.dbError ? [503, { error: 'Temporarily unavailable' }] : [200, { ok: true, id: e.row.id, ...patch, group: patch.translation_of === undefined ? translationRoot(e.row) : (patch.translation_of || null), updated: w.ids }];
    },
  },
  // Bookshelf v0 (migration 019, 2026-12-01): topics are owner-scoped LLM tags (api/_lib/topics.js
  // is the only module that touches mdshare_topics/mdshare_doc_topics). `topics`/`topic`/`shelf`
  // are read-only, so documents:read may use them like search/collection; `topicedit`/`retag`
  // change the owner's vocabulary or a document's tags, so they stay owner-session-only (no
  // scope: the token scopes are about a token's OWN documents, not the reader's own taxonomy).
  topics: {
    auth: 'owner|documents:read', httpMethod: 'GET', rate: readLimiter('topic lookups'),
    async run({ me }) {
      const { topics, taggedDocCount } = await listTopicsWithCounts(me);
      return [200, { topics, tagged_doc_count: taggedDocCount }];
    },
  },
  topic: {
    auth: 'owner|documents:read', httpMethod: 'GET', rate: readLimiter('topic-page lookups'),
    async run({ query, me }) {
      if (!query.slug) return [400, { error: 'Pass slug=<topic slug>' }];
      const r = await topicDocs(me, query.slug);
      return r ? [200, r] : [404, { error: 'Topic not found' }];
    },
  },
  shelf: {
    auth: 'owner|documents:read', httpMethod: 'GET', rate: readLimiter('shelf lookups'),
    // `covers=1` (press shell, press-full-2026-12-10): also return each listed doc's
    // {chars, cover, backdrop} for the 3D shelf; one extra bounded query, same owner scope.
    async run({ query, me }) {
      return [200, await shelfData(me, { covers: query.covers === '1' })];
    },
  },
  retag: {
    auth: 'owner', httpMethod: 'POST',
    async run({ body, me }) {
      if (!isValidId(body.id)) return [400, { error: 'Missing or invalid id' }];
      if (!Array.isArray(body.topics) || !body.topics.length) return [400, { error: 'topics must be a non-empty array of 1-3 slugs (or new topic names)' }];
      const { row, dbError } = await readOwned('mdshare_pastes', me, body.id, 'id');
      if (dbError) return [503, { error: 'Temporarily unavailable' }];
      if (!row) return [404, { error: 'Not found or expired' }];
      return [200, { ok: true, id: body.id, ...(await retagDocument(me, body.id, body.topics)) }];
    },
  },
  topicedit: {
    auth: 'owner', httpMethod: 'POST',
    async run({ body, me }) {
      if (!normalizeSlug(body.slug)) return [400, { error: 'Pass slug=<existing topic slug>' }];
      if (body.label === undefined && body.mergeInto === undefined) return [400, { error: 'Send label (rename) and/or mergeInto (merge into another topic\'s slug)' }];
      const r = await editTopic(me, { slug: body.slug, label: body.label, mergeInto: body.mergeInto });
      if (r.error) return [400, { error: r.error }];
      return r.dbError ? [503, { error: 'Temporarily unavailable' }] : [200, r];
    },
  },
  // Restyle (migration 017, api/_lib/skins.js): owner-session-only by default, widened 2026-12-02
  // (C2a) to also accept a token holding style:read (list) or style:write (generate/save/delete)
  // — a deliberately SEPARATE scope family from documents:*/activity:* (contract/PLAN.md §4): an
  // owner may let an agent restyle its own documents without letting it rewrite content, or vice
  // versa. Every action below still calls the exact same skins.js function it always has — only
  // the `auth` string changed; the owner's cookie session is unaffected. skingenerate never
  // writes mdshare_skins itself — only skinsave does — and never returns anything but
  // validateTokens()'s output (skins.js).
  skingenerate: {
    auth: 'owner|style:write', httpMethod: 'POST',
    async run({ body, me }) {
      const v = validatePromptInput(body);
      if (v.error) return [400, { error: v.error }];
      try {
        const skin = await generateSkin(me, v.value);
        return [200, skin];
      } catch (e) {
        if (e && e.kind) return [e.kind === 'timeout' ? 504 : e.kind === 'offline' ? 503 : 502, { error: e.message, kind: e.kind }];
        throw e;
      }
    },
  },
  skinlist: {
    auth: 'owner|style:read', httpMethod: 'GET', rate: readLimiter('skin lookups'),
    async run({ me }) {
      return [200, { skins: await listSkins(me) }];
    },
  },
  // A style:write token reaches this without a human clicking (C2a, contract/PLAN.md §3), so it
  // gets its own per-credential rate limit (skinSaveLimiter, module scope above) — checked here,
  // explicitly, since handler()'s automatic rate check only runs for GET actions.
  skinsave: {
    auth: 'owner|style:write', httpMethod: 'POST',
    async run({ body, me, req, res, agentAuth }) {
      const limited = writeRateLimited(skinSaveLimiter, req, res, agentAuth, me);
      if (limited) return limited;
      const v = validateSaveInput(body);
      if (v.error) return [400, { error: v.error }];
      const skin = await saveSkin(me, v.value);
      return [200, { ok: true, skin }];
    },
  },
  skindelete: {
    auth: 'owner|style:write', httpMethod: 'POST',
    async run({ body, me, req, res, agentAuth }) {
      const limited = writeRateLimited(skinDeleteLimiter, req, res, agentAuth, me);
      if (limited) return limited;
      if (!isValidId(body.id)) return [400, { error: 'Missing or invalid id' }];
      const ok = await deleteSkin(me, body.id);
      return ok ? [200, { ok: true }] : [404, { error: 'Not found' }];
    },
  },
  // The customization contract (C2a, contract/PLAN.md §1/§4): one source three other readers
  // already use (api/_lib/contract.js direct import; the client's generated asset, C1b) or will
  // (MCP, C2c). `savedSkins` is this owner's own rows — never baked into anything static, always
  // fetched live, and only for a caller who can actually use style:read; anyone else (the auth
  // gate above already requires owner|style:read to reach here, but this stays defensive, the
  // same "never an error, so it cannot leak" posture skins.js's own sanitizers have) gets an empty
  // list, never an error.
  contract: {
    auth: 'owner|style:read', httpMethod: 'GET', rate: readLimiter('contract lookups'),
    async run({ me, agentAuth }) {
      const canReadSaved = !!me && (me.via === 'cookie' || (agentAuth.valid && hasScope(agentAuth, 'style:read')));
      const savedSkins = canReadSaved ? await listSkins(me) : [];
      return [200, buildContract({ savedSkins })];
    },
  },
  // Per-document style metadata (C2a, contract/PLAN.md §2): same id, no new version, stored
  // Markdown never touched. Both methods go through api/_lib/style.js, which gates ownership with
  // collections.js's canEditMeta() (the SAME check collection/translation use) and validates ONLY
  // through contract.js's validateStyleMeta(). The POST gets its own per-credential rate limit
  // (styleLimiter) for the same reason skinsave does (adversarial review L1, 2026-12-02): a
  // style:write token can now PATCH this without a human clicking.
  style: {
    auth: { GET: 'owner|style:read', POST: 'owner|style:write' }, httpMethod: ['GET', 'POST'], rate: readLimiter('style lookups'),
    async run({ method, body, query, req, res, agentAuth, me }) {
      if (method === 'GET') {
        if (!isValidId(query.id)) return [400, { error: 'Missing or invalid id' }];
        const r = await getStyle(String(query.id), req, res, agentAuth);
        return r.ok ? [200, { id: r.id, style: r.style }] : [r.status, { error: r.error }];
      }
      const limited = writeRateLimited(styleLimiter, req, res, agentAuth, me);
      if (limited) return limited;
      if (!isValidId(body.id)) return [400, { error: 'Missing or invalid id' }];
      if (!body.style || typeof body.style !== 'object' || Array.isArray(body.style)) return [400, { error: 'style must be an object of axis:value pairs (null clears an axis)' }];
      const r = await patchStyle(body.id, req, res, agentAuth, body.style, { builtInBases: BASES });
      return r.ok ? [200, { ok: true, id: r.id, style: r.style }] : [r.status, { error: r.error }];
    },
  },
  // Rules (step 5 of "corrections become rules", migration 027, api/_lib/rules.js): a separate
  // scope family from documents:*/activity:*/style:* -- rules:read never implies seeing a
  // document's content, and rules:propose never implies writing a rule's status (see this
  // action's own run() below: the ONLY thing a POST with `propose: true` can ever do is CREATE a
  // `status: 'proposed'` row; everything else requires the owner's own cookie session).
  rules: {
    auth: { GET: 'owner|rules:read', POST: 'owner|rules:propose' }, httpMethod: ['GET', 'POST'], rate: readLimiter('rule lookups'),
    async run({ method, body, query, req, res, agentAuth, me }) {
      if (method === 'GET') {
        if (me.via === 'cookie') {
          const status = query.status ? String(query.status) : null;
          if (status && !RULE_STATUSES.includes(status)) return [400, { error: `status must be one of ${RULE_STATUSES.join(', ')}` }];
          return [200, { rules: await listRulesForOwner(me, { status }) }];
        }
        const docType = query.doc_type ? String(query.doc_type) : null;
        const project = query.project ? String(query.project) : null;
        return [200, { rules: await listRulesForAgent(me, { docType, project }) }];
      }
      // A rules:propose token (or the owner) may trigger a proposal pass -- this can only ever
      // CREATE `status: 'proposed'` rows (api/_lib/rules.js proposeRules() never writes
      // 'active'/'retired'); it never reaches setRuleStatus below. F7: rate-limited (its own
      // limiter, not the GET-only `rate` above) -- each call reads up to 1,000 feedback rows.
      if (body.propose === true) {
        const limited = writeRateLimited(rulesProposeLimiter, req, res, agentAuth, me);
        if (limited) return limited;
        return [200, { ok: true, ...(await proposeRules(me)) }];
      }
      // Everything else (retire/restore) is the owner's OWN cookie session only. The `auth` rule
      // above lets a rules:propose token reach this POST at all (for the propose branch above);
      // this explicit re-check is what actually refuses it here -- a token can never set a
      // rule's status, no matter which scope it holds (invariant "rules-single-writer" also
      // pins this shape in scripts/check-invariants.mjs).
      if (me.via !== 'cookie') return [403, { error: "Only the owner can change a rule's status" }];
      if (!isValidRuleId(body.id) || !['active', 'retired'].includes(body.setStatus)) return [400, { error: 'Send { id, setStatus: "active"|"retired" }' }];
      const r = await setRuleStatus(me, body.id, body.setStatus);
      return r.error ? [400, { error: r.error }] : [200, { ok: true, rule: r.rule }];
    },
  },
  // Inline answer cards ("select a passage, get an answer right there", migration 030,
  // api/_lib/inline-cards.js): owner ONLY (cookie) for every mutation -- tokens are refused
  // outright per the approved design (flow.zh.md: "只有文档主人能点"), matching structuregenerate's
  // own "no agent-token scope" posture just below. A public viewer's cards are embedded
  // server-side by api/render.js instead of fetched through this file at all.
  explain: {
    auth: 'owner', httpMethod: 'POST',
    async run({ body, me, req, res, agentAuth }) {
      const limited = writeRateLimited(explainLimiter, req, res, agentAuth, me);
      if (limited) return limited;
      const v = validateExplainInput(body);
      if (v.error) return [400, { error: v.error }];
      const { row, dbError } = await readOwned('mdshare_pastes', me, v.value.id, 'id,content,root_id,origin,expires_at');
      if (dbError) return [503, { error: 'Temporarily unavailable' }];
      if (!row) return [404, { error: 'Not found or expired' }];
      try {
        const card = await generateExplanation(me, row, v.value);
        return [200, { ok: true, card }];
      } catch (e) {
        if (e && e.kind) return [e.kind === 'timeout' ? 504 : e.kind === 'offline' ? 503 : 502, { error: e.message, kind: e.kind }];
        if (e && e.status) {
          if (e.retryAfter) res.setHeader('Retry-After', String(e.retryAfter)); // a spend cap or quota says when to come back
          return [e.status, { error: e.message, ...(e.retryAfter ? { retry_after: e.retryAfter } : {}) }];
        }
        throw e;
      }
    },
  },
  inlinecards: {
    auth: 'owner', httpMethod: 'GET', rate: readLimiter('inline card lookups'),
    async run({ query, me }) {
      if (!isValidId(query.id)) return [400, { error: 'Missing or invalid id' }];
      const r = await listForOwner(me, String(query.id));
      if (r.error === 'db') return [503, { error: 'Temporarily unavailable' }];
      if (r.error === 'not_found') return [404, { error: 'Not found or expired' }];
      return [200, { ok: true, active: r.active, old: r.old }];
    },
  },
  inlinecard: {
    auth: 'owner', httpMethod: 'POST',
    async run({ body, me, req, res, agentAuth }) {
      const limited = writeRateLimited(inlineCardLimiter, req, res, agentAuth, me);
      if (limited) return limited;
      if (!isValidId(body.id)) return [400, { error: 'Missing or invalid id' }];
      const ops = ['vote', 'visibility', 'verify', 'fold', 'regenerate', 'undo', 'delete'];
      // F1 (adversarial review, 2026-12-07): 'delete' is the 旧卡片 panel's only way to remove a
      // card outright -- visibility only ever controlled whether PUBLIC readers see it; the
      // owner could always see every card, forever, until this.
      if (!ops.includes(body.op)) return [400, { error: `op must be one of ${ops.join(', ')}` }];
      if (body.op === 'vote') {
        const r = await voteCard(me, body.id, body.value === 'up' || body.value === 'down' ? body.value : null);
        return r.error ? [400, { error: r.error }] : [200, { ok: true, card: r.card }];
      }
      if (body.op === 'visibility') {
        const r = await setCardVisibility(me, body.id, body.value === true);
        return r.error ? [400, { error: r.error }] : [200, { ok: true, card: r.card }];
      }
      // F14: undo (swap answer/previous_answer back) needs no document content either.
      if (body.op === 'undo') {
        const r = await undoCard(me, body.id);
        return r.error ? [400, { error: r.error }] : [200, { ok: true, card: r.card }];
      }
      if (body.op === 'delete') {
        const r = await deleteCard(me, body.id);
        return r.error ? [400, { error: r.error }] : [200, { ok: true }];
      }
      // verify/fold/regenerate all need the owning document's content -- F7 (adversarial review,
      // 2026-12-07): resolved to the LIVE member of the card's OWN version family (root_id),
      // never blindly the card's original creating doc_id, which may since have been revised
      // (regenerate would ground in stale text) or expired/deleted entirely (every action would
      // 404 while the card is still shown, live, under a newer version). `body.docId` -- the
      // version the owner's page is actually open to -- is validated as a live family member
      // before it's ever trusted; resolveLiveFamilyDoc() falls back to the family's newest live
      // member when it's missing, stale, or names a document outside this family.
      const cardRows = await selectOwned('mdshare_inline_cards', me, `id=eq.${encodeURIComponent(body.id)}&select=root_id&limit=1`).catch(() => []);
      if (!cardRows.length) return [404, { error: 'Not found' }];
      const row = await resolveLiveFamilyDoc(me, cardRows[0].root_id, isValidId(body.docId) ? body.docId : null);
      if (!row) return [404, { error: 'Not found or expired' }];
      if (body.op === 'verify') {
        const r = await requestVerify(me, body.id, row);
        return r.error ? [400, { error: r.error }] : [200, { ok: true, feedback: r.feedback }];
      }
      if (body.op === 'fold') {
        const r = await requestFold(me, body.id, row);
        return r.error ? [400, { error: r.error }] : [200, { ok: true, feedback: r.feedback }];
      }
      try {
        const r = await regenerateCard(me, body.id, row);
        return r.error ? [400, { error: r.error }] : [200, { ok: true, card: r.card }];
      } catch (e) {
        if (e && e.kind) return [e.kind === 'timeout' ? 504 : e.kind === 'offline' ? 503 : 502, { error: e.message, kind: e.kind }];
        if (e && e.status) {
          if (e.retryAfter) res.setHeader('Retry-After', String(e.retryAfter)); // a spend cap or quota says when to come back
          return [e.status, { error: e.message, ...(e.retryAfter ? { retry_after: e.retryAfter } : {}) }];
        }
        throw e;
      }
    },
  },
  // v1.1: the writing agent's own update to a card after "让 Kit 核实" -- F3 (adversarial review,
  // 2026-12-07, HIGH): activity:write ("resolve feedback") let ANY such token rewrite ANY of
  // this owner's cards, including public ones, with no binding to an actual request. Gated now
  // behind its OWN scope, cards:write (api/_lib/agent-tokens.js), AND an open "让 Kit 核实"
  // request for this exact card (agentUpdateCard() itself enforces and resolves it, throwing
  // Refused(403) when there isn't one, or Refused(404) when the card's whole family is gone).
  inlinecardupdate: {
    auth: 'owner|cards:write', httpMethod: 'POST',
    async run({ body, me, req, res, agentAuth }) {
      const limited = writeRateLimited(inlineCardLimiter, req, res, agentAuth, me);
      if (limited) return limited;
      if (!isValidId(body.id)) return [400, { error: 'Missing or invalid id' }];
      try {
        const r = await agentUpdateCard(me, body.id, { answer: body.answer, model: body.model });
        return r.error ? [400, { error: r.error }] : [200, { ok: true, card: r.card }];
      } catch (e) {
        if (e && e.status) return [e.status, { error: e.message }];
        throw e;
      }
    },
  },
  // Reading modes (migration 021, api/_lib/structure.js): 概念图 (concept map) and 考考我 (quiz) as
  // reading modes inside the reader (owner decision, 2026-12-01 — not a share artifact; see
  // reading-modes-2026-12-01/REPORT.md). Owner-session-only, same shape as Restyle's 4 actions
  // above: no agent-token scope (a reading mode is the reader's own experience of THEIR document,
  // not something a third-party agent token has a reason to trigger), and generation is gated
  // behind the same ownership check every other per-document action uses (readOwned() finds
  // nothing for a missing id OR someone else's document — the same 404 either way).
  structuregenerate: {
    auth: 'owner', httpMethod: 'POST',
    async run({ body, me }) {
      const v = validateGenerateInput(body);
      if (v.error) return [400, { error: v.error }];
      if (!isValidId(v.value.id)) return [400, { error: 'Missing or invalid id' }];
      const { row, dbError } = await readOwned('mdshare_pastes', me, v.value.id, 'id,content');
      if (dbError) return [503, { error: 'Temporarily unavailable' }];
      if (!row) return [404, { error: 'Not found or expired' }];
      try {
        const structure = await generateStructure(me, row, { prompt: v.value.prompt });
        return [200, structure];
      } catch (e) {
        if (e && e.kind) return [e.kind === 'timeout' ? 504 : e.kind === 'offline' ? 503 : 502, { error: e.message, kind: e.kind }];
        throw e;
      }
    },
  },
  // The owner's own "考考我" attempt (never a public reader's — SPEC: "Results saved per owner").
  quizresult: {
    auth: 'owner', httpMethod: 'POST',
    async run({ body, me }) {
      const v = validateQuizResult(body);
      if (v.error) return [400, { error: v.error }];
      const { row, dbError } = await readOwned('mdshare_pastes', me, v.value.doc_id, 'id');
      if (dbError) return [503, { error: 'Temporarily unavailable' }];
      if (!row) return [404, { error: 'Not found or expired' }];
      return [200, { ok: true, result: await createQuizResult(me, v.value) }];
    },
  },
};

async function handler(req, res) {
  setPrivacyHeaders(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  const body = req.method === 'POST' ? (parseJsonBody(req.body) || {}) : {};
  const name = String((req.query && req.query.action) || body.action || '');
  const action = Object.prototype.hasOwnProperty.call(ACTIONS, name) ? ACTIONS[name] : null;
  if (!action) return res.status(400).json({ error: `Unknown action. Use one of: ${Object.keys(ACTIONS).join(', ')}`, guide: '/llms.txt' });
  const methods = Array.isArray(action.httpMethod) ? action.httpMethod : [action.httpMethod];
  if (!methods.includes(req.method)) return res.status(405).json({ error: `${name} takes ${methods.join(' or ')}` });

  const auth = typeof action.auth === 'string' ? action.auth : action.auth[req.method];
  const scope = auth.includes('|') ? auth.split('|')[1].split(',').join(' ') : null;
  const agentAuth = await resolveAgentToken(req);
  if (agentAuth.present && !agentAuth.valid) return authHint(req, res, { error: 'Invalid or expired token', hint: HINTS.invalid, scope });
  if (!allowed(auth, req, res, agentAuth)) {
    // The read beacon answers 204 either way, so a page can't tell who is signed in from it.
    if (action.silent) return res.status(204).end();
    if (agentAuth.valid) return res.status(403).json({ error: `This token needs the ${String(scope).split(' ').join(' or ')} scope`, guide: '/llms.txt' });
    // Refused anyway: a token sent as x-api-key / ?key= only changes the hint (api/_lib/raw.js refusalHint).
    return authHint(req, res, { error: scope ? `Sign in as the owner, or send Authorization: Bearer <token> with the ${scope} scope` : 'Owner only', hint: refusalHint(req, HINTS.missing), scope });
  }

  // Every GET is a read with its own limiter (a GET action without `rate` throws here, and the
  // "doc-reads-rate-limited" invariant fails): after the auth check so refused calls cost nobody's
  // allowance, before run() so a limited call costs no query.
  if (req.method === 'GET') {
    const rate = action.rate.check(agentAuth.valid ? `token:${agentAuth.id}` : `owner:${clientIp(req)}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfter));
      return res.status(429).json({ error: `Too many ${action.rate.what}: at most ${READ_RATE_LIMIT} a minute. Retry in ${rate.retryAfter}s.`, retry_after: rate.retryAfter });
    }
  }

  // allowed() passed, so `me` is the signed-in user or the token's user; every query is scoped to it.
  const me = ownerOf(req, res, agentAuth);
  const [status, payload] = await action.run({ method: req.method, body, query: req.query || {}, req, res, agentAuth, me });
  if (payload === null) return res.status(status).end();
  return res.status(status).json(payload);
}

export const _ACTIONS = ACTIONS;
export default withErrors('doc', handler);
