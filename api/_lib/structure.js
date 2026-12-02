// api/_lib/structure.js — Reading modes (layer 4, 2026-12-01: "reading modes INSIDE the reader,
// not share artifacts" — owner decision, see projects/mdshare/reading-modes-2026-12-01/REPORT.md).
// One cached "structure" extraction per document (migration 021, mdshare_doc_structure): key
// concepts for the 概念图 (concept map) reading mode, 5-8 quiz questions for 考考我 (quiz) — each
// anchored to a REAL heading id in the document (never a free-text id the model invents), so a
// click always scrolls somewhere real. Single writer of mdshare_doc_structure /
// mdshare_structure_generates (invariant "structure-single-writer", the same "one allowlisted
// writer" shape api/_lib/skins.js already proved for mdshare_skins/mdshare_skin_generates) —
// every call below goes through tenant.js's scoped helpers, never a PostgREST URL of its own.
//
// "Never trust model output" (same SPEC B as skins.js): validateStructure() is the one function
// that turns the model's raw JSON into the shape this module will ever write to the database or
// hand back to a browser. Every anchor is an INDEX into a heading list this module built from the
// document's own real Markdown, resolved to a real heading id only after the index survives
// range-checking — the model can never supply an anchor id string of its own.
// Owner-only generation (SPEC): generateStructure() is only ever called from api/doc.js's
// `structuregenerate` action, whose `auth: 'owner'` means a public viewer of the document has no
// path to trigger it — they only ever see whatever api/render.js embeds from getStructure().
import { randomBytes, createHash } from 'crypto';
import { insertOwned, selectOwned, patchOwned, uidOf, rowOwner, reserveStructureGenerate, Refused } from './tenant.js';

const nanoid = (size) => randomBytes(size).toString('base64url').slice(0, size);

// ---------- Headings: mirrors public/assets/render.js's slug()/headings() exactly, so an anchor
// resolved here is the SAME DOM id the browser gives that heading when it renders the document.
// Only h2/h3 (render.js's TOC only ever shows h2/h3 as sections; h1 is the title, h4 is a sub-head
// inside a section, not a navigable "part" of the concept map). ----------
function slug(s, used) {
  const base = s.toLowerCase().replace(/[^\w\u3400-\u9fff\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'section';
  let id = base;
  let i = 2;
  while (used.has(id)) { id = `${base}-${i}`; i += 1; }
  used.add(id);
  return id;
}

export function extractHeadings(markdown) {
  const used = new Set();
  const out = [];
  const lines = String(markdown || '').split(/\r?\n/);
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = /^(#{2,3})\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const text = m[1].length && m[2] ? m[2].replace(/[*_`]/g, '').trim() : '';
    if (!text) continue;
    out.push({ level: m[1].length, text, id: slug(text, used) });
  }
  return out;
}

// Plain-ish text for grounding: frontmatter and code fences stripped, length capped so one call's
// input cost is bounded regardless of document length (a 2000-word brief and a 20,000-word one
// cost the same to extract from).
const BODY_CHAR_CAP = 9000;
export function plainBody(markdown) {
  let body = String(markdown || '').replace(/^---[ \t]*\r?\n[\s\S]{0,600}?\r?\n---[ \t]*(?:\r?\n|$)/, '');
  body = body.replace(/```[\s\S]*?```/g, ' ');
  return body.slice(0, BODY_CHAR_CAP);
}

// ---------- Validation (never throws; always returns a safe, fully-resolved shape) ----------
// Strips control characters and angle brackets — same technique as api/_lib/skins.js's clampStr:
// this is never rendered as HTML and the client only ever reaches it via textContent/createElement
// (invariant "reading-modes-no-raw-html"), but a stray `<`/`>` has no reason to be in a label,
// summary, question or explanation either way.
// F5 (adversarial review 2026-12-02): only strings/numbers are text; anything else (an object
// whose toString throws, an array) becomes '' instead of crashing validation after quota is spent.
const clampStr = (v, n) => Array.from(typeof v === 'string' || typeof v === 'number' ? String(v) : '').filter((ch) => { const c = ch.codePointAt(0); return c >= 0x20 && ch !== '<' && ch !== '>'; }).join('').trim().slice(0, n);
const clampInt = (v, lo, hi, dflt) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; };

const MAX_CONCEPTS = 10;
const MAX_QUIZ = 8;
const MAX_EVENTS = 12;
export const SCHEMA_VERSION = 2;

// anchorIndex: -1 (no anchor / document-level) or a valid index into `headings`; anything else
// clamps to -1 rather than being rejected outright (SPEC: "nudge, don't reject", same as
// validateTokens() does for a malformed colour).
function resolveAnchor(anchorIndex, headings) {
  const n = Math.round(Number(anchorIndex));
  if (!Number.isInteger(n) || n < 0 || n >= headings.length) return null;
  return headings[n].id;
}

// F6 (adversarial review 2026-12-02): resolveAnchor() above turns the model's index into a STRING
// id by slugging this module's own extracted heading text. That string does not reliably match
// the id the browser gives the same heading: public/assets/render.js's headings() slugs h1-h4
// TOGETHER (one shared `used` set for dedup numbering) over the RENDERED DOM text, while this
// module slugs only h2/h3 over the RAW Markdown text (so a heading with a link or bold markup
// slugs differently here than in the DOM, and a document mixing h1/h4 with h2/h3 can dedup-number
// its h2/h3 ids differently here than the browser does). The fix: ship the plain, already
// range-checked INDEX too, so the client can resolve the real DOM id itself by counting its own
// h2/h3 headings (public/assets/reading-modes.js's resolveAnchors()/docHeadings() -- the exact
// same ordered list this module built `headings` from: h2/h3, document order), instead of
// trusting a slug computed here to ever match one computed there. `null` (not -1) when there is
// no anchor or the index is out of range -- same contract as resolveAnchor, so the client can
// tell "no index" (a pre-fix cached row, or no key at all) from "index 0".
function resolveAnchorIndex(anchorIndex, headings) {
  const n = Math.round(Number(anchorIndex));
  if (!Number.isInteger(n) || n < 0 || n >= headings.length) return null;
  return n;
}

// concepts form a tree at most 2 levels deep (document -> driver -> child), matching the concept
// map's layout (root + drivers + their children): a concept whose own parent already has a
// parent is flattened to top-level, and a parentIndex that isn't a strictly earlier index in the
// (already-validated) array is dropped to top-level too, so a cycle or a forward reference can
// never reach the client.
// `relation` (schema v2): a short verb/phrase describing how a CHILD concept relates to its
// parent (e.g. "压缩", "causes"), shown as a label on the graph's curved connector line in the
// 概念图 reading mode (public/assets/reading-modes.js drawLinks()). Empty for a top-level concept
// (there is no parent edge to label). `quote` (schema v2): one short sentence copied from the
// document's own text — never invented — shown as a hover/tap preview on the concept's graph
// node; empty when the model has nothing concise to quote. Both are optional on old (schema v1)
// cached rows and simply render as "nothing to show" (no fallback placeholder text is invented
// client-side either) — see structureForPage()'s backward-compat defaults below.
function validateConcepts(raw, headings) {
  const list = Array.isArray(raw) ? raw.slice(0, MAX_CONCEPTS) : [];
  const out = [];
  list.forEach((c, i) => {
    const label = clampStr(c && c.label, 40) || `概念 ${i + 1}`;
    const summary = clampStr(c && c.summary, 220);
    const relation = clampStr(c && c.relation, 24);
    const quote = clampStr(c && c.quote, 200);
    const anchorIndex = c && Number.isFinite(Number(c.anchorIndex)) ? Math.round(Number(c.anchorIndex)) : -1;
    let parentIndex = c && Number.isFinite(Number(c.parentIndex)) ? Math.round(Number(c.parentIndex)) : -1;
    if (!(parentIndex >= 0 && parentIndex < i)) parentIndex = -1;
    else if (out[parentIndex] && out[parentIndex].parent !== null) parentIndex = -1; // flatten depth > 2
    out.push({ id: `c${i}`, label, summary, relation: parentIndex >= 0 ? relation : '', quote, anchor: resolveAnchor(anchorIndex, headings), anchorIndex: resolveAnchorIndex(anchorIndex, headings), parent: parentIndex >= 0 ? `c${parentIndex}` : null });
  });
  return out;
}

// `events` (schema v2, 时间线 reading mode): 0-12 chronological/phase events, each anchored only
// to a REAL heading (resolveAnchor — same index-into-the-real-heading-list contract as
// concepts/quiz; never a free-text id the model invents). An event with no resolvable anchor is
// kept (anchor: null) rather than dropped — the timeline can still show its date/title/gist, a
// click on it just can't scroll anywhere — but a document with no date/phase structure at all is
// expected to come back with an empty array, which the client reads as "no timeline for this
// document" (menu hides 时间线; entering it some other way shows the graceful empty state).
function validateEvents(raw, headings) {
  const list = Array.isArray(raw) ? raw.slice(0, MAX_EVENTS) : [];
  const out = [];
  for (const e of list) {
    const title = clampStr(e && e.title, 60);
    if (!title) continue;
    const date = clampStr(e && e.date, 40);
    const gist = clampStr(e && e.gist, 160);
    const anchorIndex = e && Number.isFinite(Number(e.anchorIndex)) ? Math.round(Number(e.anchorIndex)) : -1;
    out.push({ date, title, gist, anchor: resolveAnchor(anchorIndex, headings), anchorIndex: resolveAnchorIndex(anchorIndex, headings) });
    if (out.length >= MAX_EVENTS) break;
  }
  return out;
}

function validateQuiz(raw, headings) {
  const list = Array.isArray(raw) ? raw.slice(0, MAX_QUIZ) : [];
  const out = [];
  for (const q of list) {
    const text = clampStr(q && q.q, 160);
    if (!text) continue;
    let options = Array.isArray(q.options) ? q.options.slice(0, 4).map((o) => clampStr(o, 80)).filter(Boolean) : [];
    if (options.length < 4) continue; // a question the model answered with < 4 real options is dropped, not padded with filler
    options = options.slice(0, 4);
    const correct = clampInt(q.correct, 0, 3, 0);
    const explanation = clampStr(q.explanation, 220);
    const anchorIndex = q && Number.isFinite(Number(q.anchorIndex)) ? Math.round(Number(q.anchorIndex)) : -1;
    out.push({ q: text, options, correct, explanation, anchor: resolveAnchor(anchorIndex, headings), anchorIndex: resolveAnchorIndex(anchorIndex, headings) });
    if (out.length >= MAX_QUIZ) break;
  }
  return out;
}

// The one entry point every caller of the model's raw JSON must go through (generateStructure()
// below always does). Exported for unit tests. `schemaVersion` is always SCHEMA_VERSION (2) for
// anything this function produces — a v1 shape only ever exists in already-cached rows read back
// by getStructure()/structureForPage(), never written fresh by this function again.
export function validateStructure(raw, headings) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const hs = Array.isArray(headings) ? headings : [];
  return { concepts: validateConcepts(r.concepts, hs), quiz: validateQuiz(r.quiz, hs), events: validateEvents(r.events, hs), schemaVersion: SCHEMA_VERSION };
}

// ---------- OpenAI client (fetch-based, same shape as api/_lib/skins.js callOpenAI; e2e points
// OPENAI_BASE_URL at e2e/fake-openai.mjs, which recognises this module's own system-prompt marker
// so it never collides with Restyle's skin-shaped canned replies). ----------
const SCHEMA = {
  type: 'json_schema',
  json_schema: {
    name: 'doc_structure', strict: true,
    schema: {
      type: 'object', additionalProperties: false,
      required: ['concepts', 'quiz', 'events'],
      properties: {
        concepts: {
          type: 'array', minItems: 3, maxItems: 10,
          items: {
            type: 'object', additionalProperties: false,
            required: ['label', 'summary', 'relation', 'quote', 'anchorIndex', 'parentIndex'],
            properties: {
              label: { type: 'string', maxLength: 40 },
              summary: { type: 'string', maxLength: 220 },
              relation: { type: 'string', maxLength: 24 },
              quote: { type: 'string', maxLength: 200 },
              anchorIndex: { type: 'integer' },
              parentIndex: { type: 'integer' },
            },
          },
        },
        quiz: {
          type: 'array', minItems: 5, maxItems: 8,
          items: {
            type: 'object', additionalProperties: false,
            required: ['q', 'options', 'correct', 'explanation', 'anchorIndex'],
            properties: {
              q: { type: 'string', maxLength: 160 },
              options: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'string', maxLength: 80 } },
              correct: { type: 'integer' },
              explanation: { type: 'string', maxLength: 220 },
              anchorIndex: { type: 'integer' },
            },
          },
        },
        events: {
          type: 'array', minItems: 0, maxItems: 12,
          items: {
            type: 'object', additionalProperties: false,
            required: ['date', 'title', 'gist', 'anchorIndex'],
            properties: {
              date: { type: 'string', maxLength: 40 },
              title: { type: 'string', maxLength: 60 },
              gist: { type: 'string', maxLength: 160 },
              anchorIndex: { type: 'integer' },
            },
          },
        },
      },
    },
  },
};
// The stable marker e2e/fake-openai.mjs matches on (never sent to the real model as anything but
// plain instruction text — it is just an ordinary English sentence in the system prompt).
export const STRUCTURE_MARKER = 'mdshare reading-mode structure extractor';
const SYSTEM_PROMPT = `You are the ${STRUCTURE_MARKER}. Given a document's plain text and a numbered list of its real section headings, extract three things, schema v2: (1) 3-10 "concepts" — the key ideas, each as a short label, a one-sentence summary, a short verb/phrase describing how it relates to its PARENT concept if it has one (relation, e.g. "causes", "is part of"; empty string for a top-level concept with no parent), a short sentence QUOTED from the document's own text that best represents this concept (quote; empty string if nothing concise fits — never invent a quote), the index of the heading it comes from (anchorIndex, or -1 if it is about the document as a whole), and optionally the index of ANOTHER concept in this same array that it is a sub-point of (parentIndex, or -1 for a top-level concept; this makes a tree at most 2 levels deep: top-level concepts and their children, never deeper); (2) 5-8 multiple-choice quiz questions that test real understanding of the document (not trivia about formatting), each with exactly 4 options, the index (0-3) of the correct one, a one-sentence explanation citing the document's own facts, and the index of the heading its answer comes from (anchorIndex); (3) "events" — 0 to 12 timeline entries, ONLY if the document actually has a chronological or phased structure (a dated history, a job-search or project log, a roadmap, a news or research chronology); otherwise return an EMPTY array, never invent dates or phases for a document that has none. Each event: a short date or phase label (date, e.g. "2024-03" or an explicit relative phase like "\u7b2c\u4e8c\u8f6e\u9762\u8bd5"), a short title, a one-line gist, and the index of the heading it comes from (anchorIndex, or -1). Only use facts that are actually in the document; never invent numbers, claims, dates or quotes. Reply in the same language as the document. Output strictly the given JSON shape, nothing else.`;
const MODELS = [{ model: 'gpt-4o-mini' }, { model: 'gpt-4o' }];
const TIMEOUT_MS = 20000;
const MAX_COMPLETION_TOKENS = 2200;

class GenerateError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

async function callOnce({ body, headingList, prompt, existingConcepts }, { model }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new GenerateError('offline', 'OpenAI is not configured on this server.');
  const url = `${process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1'}/chat/completions`;
  let userMsg = `Headings (index. text):\n${headingList || '(no section headings)'}\n\nDocument text:\n${body}`;
  if (prompt) userMsg += `\n\nThe reader asked, in one sentence, for the quiz to be shaped like this: "${prompt}". Follow it for the quiz questions (count/style/difficulty), but still ground every answer in the document.`;
  if (existingConcepts) userMsg += `\n\nFor continuity, the concepts extracted last time were: ${existingConcepts}. Keep them thematically similar unless the document text above has clearly changed.`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  timer.unref?.();
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        max_completion_tokens: MAX_COMPLETION_TOKENS,
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: userMsg }],
        response_format: SCHEMA,
      }),
      signal: controller.signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw new GenerateError('timeout', 'The extraction model timed out.');
    throw new GenerateError('offline', 'Could not reach the extraction model.');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const isModelIssue = res.status === 404 || res.status === 400 || res.status >= 500;
    throw new GenerateError(isModelIssue ? 'model' : 'offline', `Extraction model error (${res.status}).`);
  }
  const resBody = await res.json().catch(() => null);
  const content = resBody?.choices?.[0]?.message?.content;
  if (!content) throw new GenerateError('model', 'The extraction model returned nothing usable.');
  try {
    return JSON.parse(content);
  } catch {
    throw new GenerateError('model', 'The extraction model returned malformed JSON.');
  }
}

// One fallback (gpt-4o-mini -> gpt-4o) only for a 'model'-kind failure, same policy as skins.js's
// callOpenAI. Returns the RAW parsed JSON — the caller must validate it.
export async function callOpenAI(args) {
  let lastErr;
  for (let i = 0; i < MODELS.length; i++) {
    try {
      const raw = await callOnce(args, MODELS[i]);
      return { raw, model: MODELS[i].model };
    } catch (e) {
      lastErr = e;
      if (!(e instanceof GenerateError) || e.kind !== 'model' || i === MODELS.length - 1) throw e;
    }
  }
  throw lastErr;
}

// ---------- Input validation for the doc.js request body: { id, prompt? } ----------
const PROMPT_MAX = 160;
export function validateGenerateInput(body) {
  const b = body || {};
  const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
  if (prompt.length > PROMPT_MAX) return { error: `prompt must be at most ${PROMPT_MAX} characters` };
  return { value: { id: b.id, prompt: prompt || undefined } };
}

// ---------- Quota (cost ceiling; owner-only feature, so always the same cap regardless of uid —
// unlike Restyle there is no "other users" tier to distinguish here). ----------
const DAILY_LIMIT = 50;
export async function reserveGeneration(me) {
  const id = `stg_${nanoid(10)}`;
  const allowed = await reserveStructureGenerate(uidOf(me), DAILY_LIMIT, id);
  if (!allowed) {
    throw new Refused(429, `Daily reading-mode generation limit reached: at most ${DAILY_LIMIT} in 24 hours. Try again later.`, { retryAfter: 3600 });
  }
  return { commit: () => Promise.resolve() };
}

// ---------- Content hash (staleness: a document edited after its structure was cached) ----------
export function contentHash(markdown) {
  return createHash('sha256').update(String(markdown ?? ''), 'utf8').digest('hex').slice(0, 16);
}

// ---------- CRUD (mdshare_doc_structure) ----------
const SELECT = 'id,content_hash,model,prompt,concepts,quiz,events,schema_version,updated_at';

// `docRow` must already be the caller's own readOwned()/readForView() result for this document
// (isValidId + visibility already checked by the caller); this only reads the CACHED structure,
// scoped to the DOCUMENT's owner (rowOwner(docRow)), never the viewer — so a public viewer who is
// not the owner still sees the cached structure the owner generated, exactly the "viewers can use
// a cached structure but not trigger generation" rule.
export async function getStructure(docRow, docId) {
  const owner = rowOwner(docRow);
  if (!owner) return null;
  const rows = await selectOwned('mdshare_doc_structure', owner, `id=eq.${encodeURIComponent(docId)}&select=${SELECT}&limit=1`);
  return rows[0] || null;
}

// The shape api/render.js embeds into the page for ANY visible viewer (owner or public reader
// alike): never includes content_hash/model (internal bookkeeping), only what the reading modes
// need to render. `stale: true` means the document's Markdown changed since this was generated —
// still served (better than nothing for a public viewer who can't regenerate it), just flagged so
// the UI can show a quiet "可能已过期" note instead of claiming it's fresh. Schema v2 back-compat
// (migration 022): a row cached before this pass has no `events`/`schema_version` at all (a plain
// JS object missing the keys, in a unit test standing in for a pre-migration row, or a real
// column that is simply absent before 021 runs) — `|| []` / `|| 1` below mean that reads exactly
// like a v2 row with zero events, never `undefined`, never a thrown error; the 概念图/考考我 modes
// this pass did not touch are completely unaffected by a document never having a timeline.
export async function structureForPage(docRow, docId, { owner = false } = {}) {
  const row = await getStructure(docRow, docId);
  if (!row) return null;
  const stale = row.content_hash !== contentHash(docRow.content);
  // Adversarial review 2026-12-02 (F1): a stale cache can quote text the owner has since removed
  // (e.g. a private draft line deleted before publishing). Only the owner -- who wrote that text
  // and can regenerate -- ever sees a stale cache; every other viewer gets no reading modes until
  // the owner regenerates against the current content.
  if (stale && !owner) return null;
  return {
    concepts: row.concepts || [],
    quiz: row.quiz || [],
    events: row.events || [],
    schemaVersion: row.schema_version || 1,
    stale,
    hasPrompt: !!row.prompt,
    updatedAt: row.updated_at,
  };
}

// Owner-only (api/doc.js `structuregenerate` action, auth: 'owner'; the caller has already proven
// `me` owns `docRow` via readOwned('mdshare_pastes', me, ...) before calling this). Regenerates
// BOTH concepts and quiz in one call — a known simplification (see REPORT.md "gaps"): a one-
// sentence quiz-reshape prompt also re-derives the concept list, so very minor concept wording can
// drift between regenerations even though the document didn't change; existing concepts are passed
// back to the model for continuity (see callOnce's `existingConcepts`), which keeps this rare in
// practice, but it is not a hard guarantee.
export async function generateStructure(me, docRow, { prompt } = {}) {
  const docId = docRow.id;
  const headings = extractHeadings(docRow.content);
  const headingList = headings.map((h, i) => `${i}. (H${h.level}) ${h.text}`).join('\n');
  const existing = prompt ? await getStructure(docRow, docId) : null;
  const existingConcepts = existing && Array.isArray(existing.concepts) && existing.concepts.length
    ? existing.concepts.map((c) => c.label).join(', ')
    : null;

  const reservation = await reserveGeneration(me);
  let result;
  try {
    result = await callOpenAI({ body: plainBody(docRow.content), headingList, prompt, existingConcepts });
  } finally {
    await reservation.commit().catch(() => {});
  }
  const { concepts, quiz, events, schemaVersion } = validateStructure(result.raw, headings);
  const hash = contentHash(docRow.content);
  const now = new Date().toISOString();
  const filter = `id=eq.${encodeURIComponent(docId)}`;
  const already = await selectOwned('mdshare_doc_structure', me, `${filter}&select=id&limit=1`);
  const payload = { content_hash: hash, model: result.model, prompt: prompt || null, concepts, quiz, events, schema_version: schemaVersion, updated_at: now };
  // F3/F4 (adversarial review 2026-12-02): a concurrent first generation loses the insert race
  // (duplicate primary key) -> fall back to updating the row the other request just wrote; and a
  // failed write is an error, never a 200 carrying content that was not saved.
  const patch = async () => {
    const r = await patchOwned('mdshare_doc_structure', me, filter, payload);
    if (!r.ok || !r.rows.length) throw new Refused(503, 'Could not save the reading modes. Try again.');
  };
  if (already.length) {
    await patch();
  } else {
    try {
      await insertOwned('mdshare_doc_structure', me, { id: docId, created_at: now, ...payload });
    } catch {
      await patch();
    }
  }
  return { concepts, quiz, events, schemaVersion, stale: false, hasPrompt: !!prompt, updatedAt: now, model: result.model };
}
