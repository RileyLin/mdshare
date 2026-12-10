// api/_lib/topics.js — Bookshelf v0 topics (migration 019, 2026-12-01, owner-approved direction:
// "owner chose [simple LLM tagging] over cognee for v0"). The only module that reads or writes
// mdshare_topics / mdshare_doc_topics (same "one allowlisted writer" shape as api/_lib/skins.js /
// mdshare_skins — invariant "skins-single-writer" is that pattern's name; this file isn't listed
// there, but api/doc.js's new actions below call only these exports, never a table directly).
//
// Data flow to OpenAI, stated plainly (REPORT.md repeats this for the record): on publish, and in
// the backfill script, ONLY three things leave this server for a tagging call — the document's
// title, its Markdown headings (# through ######, each trimmed to 80 chars, at most 12), and the
// first ~800 characters of its PLAIN-TEXT body (Markdown stripped via api/_lib/search.js's
// plainText(), same function the search snippet uses) — never the full document, never any other
// field (author, origin, ids). See extractSignal() below for the exact slice. Tagging is
// best-effort: a model outage, timeout, or malformed reply leaves the document untagged (no
// mdshare_doc_topics rows) and never throws into the publish response (api/share.js awaits
// tagOnPublishBestEffort() wrapped in its own try/catch).
import { randomBytes } from 'crypto';
import { insertOwned, insertManyOwned, selectOwned, patchOwned, deleteOwned, deleteOwnedWhere, isValidId, Refused } from './tenant.js';
import { plainText } from './search.js';

const nanoid = (size) => randomBytes(size).toString('base64url').slice(0, size);

// ---------- Vocabulary (v0.1, 2026-12-01 fix round) ----------
// REBUILT from a fresh read-only sample of ~320 real titles + headings
// (bookshelf-2026-12-01-v01/sample-320.json), not copied from the v0 brief or the old vocabulary.
// v0's 7-topic vocabulary collapsed almost everything into ai-learning/work-intel/startup-ideas
// (85%/88%/48% of a 150-doc sample -- see tagging-sample/REPORT.md) because those three rules were
// "mentions AI", "mentions work", "mentions a company" -- true of nearly every document in a
// knowledge base about AI infra sales. The real sample shows the actual fault lines are sharper
// than that: (1) Riley's CURRENT job (AWS SA, named customers) vs (2) a possible NEXT job (Kimi/
// Zhipu GLM/Anthropic interview prep, a distinct "Day N" bootcamp series) vs (3) general AI/infra
// CONCEPT self-study with no company attached (the numbered "GLM 实战学习" lesson series) vs (4) a
// venture idea Riley might start himself (Covex/Consus/Arker-style brainstorms) vs (5) mdshare's
// own product vs (6) Riley's own agent/OpenClaw build log -- six subjects the old 3 broad topics
// smeared together. TOPIC_RULES below gives each one a rule that names what makes it NOT the
// others (the actual fix), not just a keyword. 8 real topics + "other" = 9, inside the 8-12 range.
export const SEED_TOPICS = [
  { slug: 'job-search', label: '求职' },
  { slug: 'ai-learning', label: 'AI 模型学习课' },
  { slug: 'aws-work', label: 'AWS 工作/客户' },
  { slug: 'startup-ideas', label: '创业想法' },
  { slug: 'mdshare-product', label: 'mdshare 产品' },
  { slug: 'agent-building', label: 'OpenClaw/agent 搭建' },
  { slug: 'investing', label: '投资' },
  { slug: 'life-finance', label: '生活/财务' },
  { slug: 'other', label: '其他' },
];
export const OTHER_SLUG = 'other';

// One rule + 1-2 real example titles per seed topic, fed into the tagger's system prompt
// (systemPrompt() below) so the model has an actual disambiguator, not just a label. The rule's
// job is to say what this topic IS NOT (the boundary against its nearest neighbour), since that
// boundary -- not the topic's own description -- is what the old vocabulary was missing.
const TOPIC_RULES = {
  'job-search': {
    rule: 'Riley evaluating, interviewing for, or preparing to MOVE to a new company/role (Kimi, '
      + 'Zhipu GLM, Anthropic, StepFun, Nebius, etc.) -- interview prep, talk tracks, the "Day N" '
      + 'interview bootcamp series, visa/career moves tied to that one decision. NOT his current '
      + 'AWS job (that is aws-work), even when the target company is the same one aws-work covers.',
    examples: ['Kimi 面试完整指南：这场面试在考什么、适不适合你、怎么表达', 'Anthropic Technical Enablement Lead, Claude Platform'],
  },
  'ai-learning': {
    rule: "Structured self-study of AI/ML/infra CONCEPTS (inference, training, RAG, KV cache, GPUs) "
      + "written as a lesson or general explainer -- NOT framed around one company's interview "
      + "(that is job-search) and NOT about one named AWS customer (that is aws-work).",
    examples: ['GLM 实战学习｜第 1 轮 · 第 9/12 题｜强化学习：Rollout、奖励/验证器与策略更新', '大模型基础概念全清单：105 个概念，一个格式讲清楚'],
  },
  'aws-work': {
    rule: "Riley's CURRENT AWS Solutions Architect job: a named AWS customer/partner engagement, an "
      + 'AWS-internal how-to, or a sales/GTM playbook written for that job -- NOT interview prep '
      + 'for a different company (job-search) and NOT a venture Riley might start himself '
      + '(startup-ideas).',
    examples: ['ZeroTier 电话准备｜AWS SA 视角', '用 Textract 处理保险理赔单：代码不长，工程不小'],
  },
  'startup-ideas': {
    rule: 'Brainstorming or evaluating a venture Riley might start or invest founder-time in himself '
      + '(Covex/Consus/Arker-style company ideas, YC-style market sizing) -- NOT mdshare '
      + '(mdshare-product) and NOT an AWS customer engagement (aws-work).',
    examples: ['重新来：什么才是真正像 Consus、又不是已有平台换皮的产品？', 'Arker、Covex、VibeSys：放在一起看，协同在哪'],
  },
  'mdshare-product': {
    rule: "Building, researching, or deciding mdshare's own product (this document-sharing app).",
    examples: ['mdshare 第一档已上线：发布自检、阅读回执、段落反馈、版本链', 'mdshare 阅读页的"外观系统"：从换皮肤，到换零件，到换读法'],
  },
  'agent-building': {
    rule: "Building or operating Riley's own personal AI agent system (OpenClaw itself: its harness, "
      + 'skills, inbox, upgrades) -- NOT mdshare and NOT a general AI-concept lesson (ai-learning).',
    examples: ['OpenClaw v2026.5.4 Upgrade — What Happened & What to Fix', '收件箱（Agent Output Inbox）—— 讨论稿，非正式功能'],
  },
  investing: {
    rule: 'Macro/market/investment analysis or frameworks -- NOT a startup venture idea '
      + '(startup-ideas) and NOT personal day-to-day finance (life-finance).',
    examples: ['时寒冰框架 — 周度验证报告', '《反脆弱》详解：Taleb 到底想告诉我们什么？'],
  },
  'life-finance': {
    rule: 'Personal life admin, travel, reading notes, or everyday finance with no tie to work, a '
      + 'job search, or a startup idea.',
    examples: ['在美国换发中国护照：Riley 的材料与官方链接', '🌲 波特兰周末游 · 自然风光加料版'],
  },
  other: {
    rule: 'None of the above is a real fit -- never force a document into a topic it only loosely '
      + 'touches on.',
    examples: [],
  },
};
// A small vocabulary on purpose (task brief): the tagger may propose a new slug, but once an
// owner's vocabulary reaches this size every further proposal falls back to "other" instead of
// growing forever. The owner can always rename/merge from the UI to make room.
export const MAX_TOPICS_PER_OWNER = 24;
export const MAX_HEADINGS = 12;
export const BODY_PREFIX_CHARS = 800;

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export function normalizeSlug(v) {
  const s = String(v || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return SLUG_RE.test(s) ? s : null;
}
function normalizeLabel(v, fallback) {
  const s = Array.from(String(v ?? '')).filter((ch) => { const c = ch.codePointAt(0); return c >= 0x20 && ch !== '<' && ch !== '>'; }).join('').trim().slice(0, 24);
  return s || fallback;
}

// This owner's vocabulary, seeding it on first use (one read, and — only the very first time — one
// batch insert of SEED_TOPICS via insertManyOwned, the one other sanctioned bulk insert path;
// mdshare_topics is not a content table, so it carries no per-document quota to skip).
export async function ensureVocab(me) {
  const rows = await selectOwned('mdshare_topics', me, 'select=id,slug,label,is_seed,created_at&order=created_at.asc&limit=200');
  if (rows.length) return rows;
  const seeded = await insertManyOwned('mdshare_topics', me, SEED_TOPICS.map((t) => ({ id: `tpc_${nanoid(10)}`, slug: t.slug, label: t.label, is_seed: true })), { returning: true });
  return seeded.length ? seeded : selectOwned('mdshare_topics', me, 'select=id,slug,label,is_seed,created_at&order=created_at.asc&limit=200');
}

// doc counts per topic, one extra query however many topics or tagged documents there are (the
// doc_topics select returns only topic_id — no content, no doc ids — so it costs little even at
// ~1700 documents × up to 3 topics each).
export async function listTopicsWithCounts(me) {
  const [vocab, links] = await Promise.all([
    ensureVocab(me),
    selectOwned('mdshare_doc_topics', me, 'select=topic_id,doc_id&limit=10000'),
  ]);
  const counts = new Map();
  const taggedDocs = new Set();
  for (const l of links) { counts.set(l.topic_id, (counts.get(l.topic_id) || 0) + 1); taggedDocs.add(l.doc_id); }
  const topics = vocab
    .map((t) => ({ id: t.id, slug: t.slug, label: t.label, isSeed: t.is_seed === true, count: counts.get(t.id) || 0 }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  return { topics, taggedDocCount: taggedDocs.size };
}

// ---------- Fuzzy/plural-aware slug matching (v0.1 fix: tagging-sample/REPORT.md's own
// "startups-ideas" near-duplicate-slug bug -- a plural/typo variant of an existing slug used to
// silently create a second, separate topic because resolveTopicId() only ever did an EXACT
// string match). Checked BEFORE proposing a new topic, so "startups-ideas" now resolves to the
// real "startup-ideas" row instead of forking it.
//
// Deliberately narrow (plural-fold + hyphen-fold only, NOT a generic edit-distance match): an
// early version of this also matched any two slugs a single character apart, which is exactly
// wrong for a vocabulary where short, meaningfully-different proposed slugs can differ by one
// character (a version/day counter like "day-1" vs "day-2", or "v1-plan" vs "v2-plan") -- that
// generic check silently merged distinct topics in exactly the cases that matter most. Plural
// and hyphenation are the two variations the real tagger actually produces (confirmed from the
// 150-doc sample); anything else is treated as a genuinely different, new topic. ----------
export function levenshteinDistance(a, b) {
  const al = a.length;
  const bl = b.length;
  if (al === 0) return bl;
  if (bl === 0) return al;
  let prev = Array.from({ length: bl + 1 }, (_, j) => j);
  for (let i = 1; i <= al; i++) {
    const cur = [i];
    for (let j = 1; j <= bl; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] : 1 + Math.min(prev[j - 1], prev[j], cur[j - 1]);
    }
    prev = cur;
  }
  return prev[bl];
}
// Per-hyphen-token plural normalization: "startups-ideas" and "startup-ideas" both fold to
// "startup-idea" (each token >3 chars loses a trailing "s"), so a plural mismatch on EITHER word
// of a multi-word slug still matches -- the real bug was the second word ("ideas" vs "idea").
export function pluralFoldSlug(s) {
  return String(s).split('-').map((tok) => (tok.length > 3 && tok.endsWith('s') ? tok.slice(0, -1) : tok)).join('-');
}
const stripHyphens = (s) => String(s).replace(/-/g, '');
// Finds an existing vocabulary slug that `slug` is plausibly a plural or hyphenation variant of,
// or null. Exact matches are handled by the caller first; this is only the fuzzy fallback.
export function fuzzyFindSlug(vocabSlugs, slug) {
  const folded = pluralFoldSlug(slug);
  for (const v of vocabSlugs) if (pluralFoldSlug(v) === folded) return v;
  const flat = stripHyphens(slug);
  for (const v of vocabSlugs) if (stripHyphens(v) === flat) return v;
  return null;
}

// Resolve a tagger-proposed {slug, label} to one of this owner's topic ids, creating a new row
// only while under MAX_TOPICS_PER_OWNER; a proposal past the cap resolves to "other" instead of
// growing the vocabulary forever. `vocab` is mutated in place (new topics are appended) so a
// single tagDocument() call resolving 1-2 topics never creates the same new slug twice.
async function resolveTopicId(me, vocab, slug, label) {
  const norm = normalizeSlug(slug);
  if (!norm) return (vocab.find((t) => t.slug === OTHER_SLUG) || {}).id || null;
  const existing = vocab.find((t) => t.slug === norm);
  if (existing) return existing.id;
  const fuzzy = fuzzyFindSlug(vocab.map((t) => t.slug), norm);
  if (fuzzy) { const row = vocab.find((t) => t.slug === fuzzy); if (row) return row.id; }
  if (vocab.length >= MAX_TOPICS_PER_OWNER) return (vocab.find((t) => t.slug === OTHER_SLUG) || {}).id || null;
  const row = { id: `tpc_${nanoid(10)}`, slug: norm, label: normalizeLabel(label, norm), is_seed: false };
  try {
    const [created] = await insertOwned('mdshare_topics', me, row, { returning: true });
    vocab.push(created || row);
    return (created || row).id;
  } catch {
    // Concurrent create of the same new slug (two publishes racing): re-read and use whichever
    // row won, rather than erroring a best-effort tagging path.
    const again = await selectOwned('mdshare_topics', me, `slug=eq.${encodeURIComponent(norm)}&select=id,slug,label,is_seed&limit=1`);
    if (again[0]) { vocab.push(again[0]); return again[0].id; }
    return (vocab.find((t) => t.slug === OTHER_SLUG) || {}).id || null;
  }
}

// ---------- What leaves this server (see the file-top comment) ----------
export function extractSignal(markdown, titleHint) {
  const src = String(markdown || '');
  const h1 = src.match(/^#\s+(.+)$/m);
  const headingsAll = [...src.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => m[1].trim().slice(0, 80)).filter(Boolean);
  const headings = headingsAll.slice(0, MAX_HEADINGS);
  const bodyPrefix = plainText(src).slice(0, BODY_PREFIX_CHARS);
  // v0.1 fix: "Untitled" docs (no titleHint, no "# " line) used to send the tagger nothing but
  // the literal word "Untitled" as a title -- tagging-sample/REPORT.md's "tagged from nothing"
  // finding. Fall through title-hint -> H1 -> first heading of ANY level -> first line of the
  // plain-text body, so the tagger always sees real words before "Untitled" is the last resort.
  const firstLine = bodyPrefix.split(/\n|[。.]\s*/).map((s) => s.trim()).find(Boolean) || '';
  const title = ((titleHint && titleHint.trim()) || (h1 ? h1[1].trim() : '') || headingsAll[0] || firstLine || 'Untitled').slice(0, 200);
  return { title, headings, bodyPrefix };
}

// ---------- OpenAI client (fetch-based; unit tests stub global.fetch directly — "unit tests with
// fake fetch" per the task brief, no e2e/fake-openai.mjs route needed for this path) ----------
// gpt-4o-mini first, one fallback to gpt-4o only for a 'model'-kind failure (never after a
// timeout -- the time budget is already spent). Returns the RAW parsed JSON; the caller validates it.
// (gpt-5.5-mini, this task brief's other suggested cheap model, does not exist as a real OpenAI
// model id -- confirmed against the live API while building this -- so gpt-4o-mini is the actual
// cheap model used; gpt-4o is the fallback, not gpt-5.5, for the same reason.)
const MODELS = ['gpt-4o-mini', 'gpt-4o'];
const TIMEOUT_MS = 12000;
const MAX_COMPLETION_TOKENS = 300;
export const SCHEMA = {
  type: 'json_schema',
  json_schema: {
    name: 'topics', strict: true,
    schema: {
      type: 'object', additionalProperties: false, required: ['topics'],
      properties: {
        topics: {
          type: 'array', minItems: 1, maxItems: 2,
          items: { type: 'object', additionalProperties: false, required: ['slug', 'label'], properties: { slug: { type: 'string' }, label: { type: 'string' } } },
        },
      },
    },
  },
};
// v0.1 fix (tagging-sample/REPORT.md: 85%/88%/48% of a 150-doc sample all landed in the same 3
// broad topics, and almost every document got all 3 at once): the old prompt gave the model a
// bare slug/label list and let it return "1 to 3, ordered by confidence" -- with nothing telling
// it a document should usually have exactly one, it took "up to 3" as "default to 3". This prompt
// (1) asks for exactly ONE primary topic, (2) gives each seed topic a rule stated as what it is
// NOT (TOPIC_RULES above), since the fault lines between Riley's real topics are boundaries, not
// keywords, and (3) makes a second topic the exception, not the default.
// Exported (in addition to being used internally by callOnce()) so scripts/tooling that need to
// run a fair side-by-side model comparison -- e.g. bookshelf-2026-12-01-v01/run-sample.mjs's
// gpt-5.5 check -- send the IDENTICAL prompt the real tagger sends, instead of a hand-rolled
// approximation that would make any comparison meaningless.
export function systemPrompt(vocab) {
  const lines = vocab.map((t) => {
    const r = TOPIC_RULES[t.slug];
    const ex = r && r.examples.length ? ` Example: "${r.examples.join('"; "')}".` : '';
    return `- ${t.slug} (${t.label})${r ? `: ${r.rule}${ex}` : ''}`;
  }).join('\n');
  return `You are a librarian tagging ONE document in Riley's personal knowledge base.\n`
    + `Assign EXACTLY ONE primary topic: the single existing topic below whose rule is the best, `
    + `most specific fit for what this document is MAINLY about -- not every topic it merely `
    + `mentions in passing. Most documents in this library touch on AI and on work somehow; that `
    + `alone is never enough to pick a topic. List it first.\n`
    + `Add a SECOND topic only when the document is genuinely, substantially about two different `
    + `things in close to equal measure -- most documents should return exactly ONE topic. Do not `
    + `add a second topic just because the document mentions it in one sentence.\n`
    + `Existing vocabulary:\n${lines}\n`
    + `Only propose a brand-new slug (as the primary topic, never as a second topic alongside an `
    + `existing one) when NONE of the existing topics reasonably fit. A new slug is `
    + `lowercase-with-hyphens, 2-4 words; its label is short (<=12 characters), usually Chinese to `
    + `match the vocabulary's own style unless the document is clearly English.\n`
    + `If the title is "Untitled" or looks generic, judge the document from its headings and body `
    + `text instead of the title.`;
}

class TagError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

async function callOnce(model, vocab, signal) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new TagError('offline', 'OpenAI is not configured on this server.');
  const url = `${process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1'}/chat/completions`;
  const userMsg = `Title: ${signal.title}\nHeadings:\n${signal.headings.map((h) => `- ${h}`).join('\n') || '(none)'}\nBody (first ${BODY_PREFIX_CHARS} characters):\n${signal.bodyPrefix}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  timer.unref?.();
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, max_completion_tokens: MAX_COMPLETION_TOKENS, messages: [{ role: 'system', content: systemPrompt(vocab) }, { role: 'user', content: userMsg }], response_format: SCHEMA }),
      signal: controller.signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw new TagError('timeout', 'The tagging model timed out.');
    throw new TagError('offline', 'Could not reach the tagging model.');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const isModelIssue = res.status === 404 || res.status === 400 || res.status >= 500;
    throw new TagError(isModelIssue ? 'model' : 'offline', `Tagging model error (${res.status}).`);
  }
  const body = await res.json().catch(() => null);
  const content = body?.choices?.[0]?.message?.content;
  if (!content) throw new TagError('model', 'The tagging model returned nothing usable.');
  try {
    return JSON.parse(content);
  } catch {
    throw new TagError('model', 'The tagging model returned malformed JSON.');
  }
}

// gpt-4o-mini first, one fallback to gpt-4o only for a 'model'-kind failure (never after a
// timeout — the time budget is already spent). Returns the RAW parsed JSON; the caller validates it.
export async function callTagger(vocab, signal) {
  let lastErr;
  for (let i = 0; i < MODELS.length; i++) {
    try {
      const raw = await callOnce(MODELS[i], vocab, signal);
      return { raw, model: MODELS[i] };
    } catch (e) {
      lastErr = e;
      if (!(e instanceof TagError) || e.kind !== 'model' || i === MODELS.length - 1) throw e;
    }
  }
  throw lastErr;
}

// Never trust model output: EXACTLY one primary + at most one secondary {slug, label} pair
// (v0.1: was 1-3), slugs normalized, duplicates collapsed, anything unusable dropped. An empty
// result after validation is a valid (if unhelpful) answer -- the caller then stores zero topics
// rather than guessing.
export function validateTagResponse(raw) {
  const list = Array.isArray(raw?.topics) ? raw.topics : [];
  const out = [];
  const seen = new Set();
  for (const t of list) {
    const slug = normalizeSlug(t?.slug);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({ slug, label: normalizeLabel(t?.label, slug) });
    if (out.length === 2) break;
  }
  return out;
}

// ---------- Writing a document's topics ----------
// Replaces the document's whole topic set (owner-scoped: a doc not `me`'s silently touches
// nothing, same shape as every other write in this codebase). `entries` is already validated
// (validateTagResponse() for the tagger, or retagDocument()'s own parse for an owner override).
async function writeDocTopics(me, docId, entries, source) {
  await deleteOwnedWhere('mdshare_doc_topics', me, `doc_id=eq.${encodeURIComponent(docId)}`);
  if (!entries.length) return [];
  const vocab = await ensureVocab(me);
  const rows = [];
  for (let i = 0; i < entries.length; i++) {
    const topicId = await resolveTopicId(me, vocab, entries[i].slug, entries[i].label);
    if (topicId) rows.push({ doc_id: docId, topic_id: topicId, confidence: i + 1, source });
  }
  if (!rows.length) return [];
  return insertManyOwned('mdshare_doc_topics', me, rows, { returning: true });
}

// The publish-time hook (api/share.js). Best-effort by construction: any failure (no key, model
// outage, timeout, malformed reply) resolves to "tag nothing" rather than throwing, so a tagging
// problem can never fail or delay a publish past its own timeout budget. Documented gap
// (bookshelf-2026-12-01/REPORT.md): this still AWAITS the call (bounded by TIMEOUT_MS) before the
// publish response is sent — Vercel serverless functions stop running once a response is sent, so
// a true fire-and-forget would need the platform's waitUntil(); v0 instead accepts a bounded
// latency add-on (<=12s worst case, typically under 2s) rather than risk the tag never happening.
export async function tagOnPublishBestEffort(me, docId, { title, markdown }) {
  if (!process.env.OPENAI_API_KEY) return { tagged: false, reason: 'not configured' };
  try {
    const vocab = await ensureVocab(me);
    const signal = extractSignal(markdown, title);
    const { raw, model } = await callTagger(vocab, signal);
    const entries = validateTagResponse(raw);
    const rows = await writeDocTopics(me, docId, entries, 'llm');
    return { tagged: rows.length > 0, topics: entries, model };
  } catch (e) {
    return { tagged: false, reason: e?.message || 'unknown error' };
  }
}

// The backfill script's per-document call (scripts/backfill-topics.mjs) — same path, explicit so
// the script's dry-run can report what WOULD be written without calling writeDocTopics().
export async function tagDocumentForBackfill(me, docId, { title, markdown }, { dryRun } = {}) {
  const vocab = await ensureVocab(me);
  const signal = extractSignal(markdown, title);
  const { raw, model } = await callTagger(vocab, signal);
  const entries = validateTagResponse(raw);
  if (dryRun) return { docId, entries, model };
  const rows = await writeDocTopics(me, docId, entries, 'llm');
  return { docId, entries, model, written: rows.length };
}

// ---------- Owner actions (Bookshelf UI) ----------
// Manual fix for one document: owner-only (api/doc.js auth: 'owner'), replaces the whole set,
// source 'owner' so the tagger never silently overwrites a correction on the next re-tag (re-
// tagging only ever happens on a NEW version's own publish, never on an existing row).
export async function retagDocument(me, docId, slugs) {
  if (!isValidId(docId)) throw new Refused(400, 'Missing or invalid id');
  const list = (Array.isArray(slugs) ? slugs : []).map((s) => normalizeSlug(s)).filter(Boolean);
  if (!list.length || list.length > 3) throw new Refused(400, 'topics must be 1-3 slugs');
  const vocab = await ensureVocab(me);
  if (vocab.length + list.filter((s) => !vocab.some((t) => t.slug === s)).length > MAX_TOPICS_PER_OWNER) {
    throw new Refused(400, `Vocabulary is full (${MAX_TOPICS_PER_OWNER} topics). Merge or rename an existing topic first.`);
  }
  const entries = list.map((slug) => ({ slug, label: (vocab.find((t) => t.slug === slug) || {}).label || slug }));
  const rows = await writeDocTopics(me, docId, entries, 'owner');
  return { topics: entries, written: rows.length };
}

// Rename a topic's label (never its slug, so doc_topics is untouched) and/or merge it into
// another topic the owner already has. Merge: every document tagged with the source topic that
// does NOT already also carry the destination topic is reassigned in one PATCH; documents that
// carry both are left alone and resolved by the cascade delete below (ON DELETE CASCADE on
// mdshare_doc_topics.topic_id — migration 019), which removes the now-dangling duplicate without
// a second write. "other" can be renamed but never merged away (it is the tagger's own fallback).
export async function editTopic(me, { slug, label, mergeInto }) {
  const norm = normalizeSlug(slug);
  if (!norm) return { error: 'Invalid topic slug' };
  const rows = await selectOwned('mdshare_topics', me, `slug=eq.${encodeURIComponent(norm)}&select=id,slug,label&limit=1`);
  const topic = rows[0];
  if (!topic) return { error: 'Topic not found' };
  if (label !== undefined) {
    const r = await patchOwned('mdshare_topics', me, `id=eq.${encodeURIComponent(topic.id)}&select=id`, { label: normalizeLabel(label, topic.label) });
    if (!r.ok) return { dbError: true };
  }
  if (mergeInto !== undefined && mergeInto !== null) {
    const destNorm = normalizeSlug(mergeInto);
    if (!destNorm || destNorm === norm) return { error: 'mergeInto must be a different existing topic slug' };
    if (norm === OTHER_SLUG) return { error: `"${OTHER_SLUG}" is the fallback topic and can't be merged away` };
    const destRows = await selectOwned('mdshare_topics', me, `slug=eq.${encodeURIComponent(destNorm)}&select=id&limit=1`);
    const dest = destRows[0];
    if (!dest) return { error: 'mergeInto topic not found' };
    const [sourceLinks, destLinks] = await Promise.all([
      selectOwned('mdshare_doc_topics', me, `topic_id=eq.${encodeURIComponent(topic.id)}&select=doc_id&limit=10000`),
      selectOwned('mdshare_doc_topics', me, `topic_id=eq.${encodeURIComponent(dest.id)}&select=doc_id&limit=10000`),
    ]);
    const already = new Set(destLinks.map((l) => l.doc_id));
    const movable = sourceLinks.map((l) => l.doc_id).filter((id) => !already.has(id) && isValidId(id));
    if (movable.length) {
      const filter = `topic_id=eq.${encodeURIComponent(topic.id)}&doc_id=in.(${movable.map(encodeURIComponent).join(',')})&select=doc_id`;
      const r = await patchOwned('mdshare_doc_topics', me, filter, { topic_id: dest.id });
      if (!r.ok) return { dbError: true };
    }
    await deleteOwned('mdshare_topics', me, topic.id); // cascades any still-duplicate source rows
    return { ok: true, merged: { from: norm, into: destNorm }, movedDocs: movable.length };
  }
  return { ok: true, slug: norm, label: label !== undefined ? normalizeLabel(label, topic.label) : topic.label };
}

// doc IDs tagged with `slug` for this owner (search filter / shelf use; never the grouped
// family shape topicDocs() returns).
export async function docIdsForTopic(me, slugRaw) {
  const slug = normalizeSlug(slugRaw);
  if (!slug) return new Set();
  const vocab = await ensureVocab(me);
  const topic = vocab.find((t) => t.slug === slug);
  if (!topic) return new Set();
  const links = await selectOwned('mdshare_doc_topics', me, `topic_id=eq.${encodeURIComponent(topic.id)}&select=doc_id&limit=10000`);
  return new Set(links.map((l) => l.doc_id));
}

// ---------- Reads for the Bookshelf UI ----------
const alive = (r) => !!r && (r.pinned === true || !r.expires_at || new Date(r.expires_at) >= new Date());
const versionNoOf = (r) => (Number.isInteger(r.version_no) && r.version_no > 0 ? r.version_no : 1);
const idList = (ids) => [...new Set(ids)].filter(isValidId).map(encodeURIComponent).join(',');
const PASTE_COLS = 'id,title,created_at,expires_at,pinned,root_id,version_no,origin,lang,is_public';

// One topic's documents, grouped into version families, newest conclusion (the family's newest
// alive version) first. `agentMemory` is a deliberate, documented empty slot (task brief: "design
// the topic page so it can later also show 'what agents remember about this topic'... leave a
// clear slot, don't build memory") — always null in v0; the UI renders it as a disabled section
// so the slot is visible without pretending the feature exists.
export async function topicDocs(me, slugRaw, { limit = 200 } = {}) {
  const slug = normalizeSlug(slugRaw);
  if (!slug) return null;
  const vocab = await ensureVocab(me);
  const topic = vocab.find((t) => t.slug === slug);
  if (!topic) return null;
  const links = await selectOwned('mdshare_doc_topics', me, `topic_id=eq.${encodeURIComponent(topic.id)}&select=doc_id,confidence&order=created_at.desc&limit=${Math.min(limit, 2000)}`);
  const ids = idList(links.map((l) => l.doc_id));
  const docs = ids.length ? (await selectOwned('mdshare_pastes', me, `id=in.(${ids})&select=${PASTE_COLS}&limit=2000`)).filter(alive) : [];
  const byId = new Map(docs.map((d) => [d.id, d]));
  const families = new Map(); // root key -> rows[]
  for (const d of docs) {
    const key = d.root_id || d.id;
    if (!families.has(key)) families.set(key, []);
    families.get(key).push(d);
  }
  const out = [...families.entries()].map(([key, rows]) => {
    rows.sort((a, b) => versionNoOf(b) - versionNoOf(a) || String(b.created_at).localeCompare(String(a.created_at)));
    const head = rows[0];
    return { key, headId: head.id, title: head.title || 'Untitled', createdAt: head.created_at, versionCount: rows.length, lang: head.lang || null, isPublic: head.is_public === true, origin: head.origin || null };
  }).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return { slug: topic.slug, label: topic.label, total: out.length, families: out, agentMemory: null, _droppedMissing: links.length - docs.filter((d) => byId.has(d.id)).length };
}

// ---------- Press shell: the 3D book's cover data (press-full-2026-12-10) ----------
// docCoverInfo(markdown) -> {chars, cover, backdrop}: thickness ∝ length; cover priority
// frontmatter `cover:` media id -> the first Markdown image -> '' ("draw the procedural cover").
const COVER_FM = /^---[ \t]*\r?\n([\s\S]{0,600}?)\r?\n---[ \t]*(?:\r?\n|$)/;
const COVER_SLUG = /^[\w-]{1,64}$/;
function coverFrontmatter(md) {
  const m = COVER_FM.exec(String(md || ''));
  if (!m) return { meta: {}, body: String(md || '') };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^\s*([a-zA-Z]+)\s*:\s*([\w-]+)\s*$/.exec(line);
    if (kv) meta[kv[1]] = kv[2];
  }
  return { meta, body: String(md).slice(m[0].length) };
}
// First Markdown image: `![alt](media:ID)` (the media API's own embed form) or an http(s) URL.
// Anything else (data:, javascript:, relative paths) is ignored -- the procedural cover is used.
const IMG = /!\[[^\]\n]{0,300}\]\(\s*<?(media:[\w-]{1,64}|https?:\/\/[^\s)>]{1,500})>?(?:\s+"[^"\n]{0,200}")?\s*\)/;

export function docCoverInfo(md) {
  const { meta, body } = coverFrontmatter(md);
  let cover = '';
  if (meta.cover && COVER_SLUG.test(meta.cover)) cover = `/api/media/${meta.cover}`;
  else {
    const m = IMG.exec(body);
    if (m) cover = m[1].startsWith('media:') ? `/api/media/${m[1].slice(6)}` : m[1];
  }
  const backdrop = meta.backdrop && COVER_SLUG.test(meta.backdrop) ? meta.backdrop : '';
  return { chars: body.length, cover, backdrop };
}


// ---------- Shelf (Bookshelf home) ----------
const RECENT_LIMIT = 16;
const CONTINUE_LIMIT = 8;
const SHELF_SAMPLE = 4; // v0.1 fix round 2 (design-critic: page is "too vertically long" with repetitive rows) -- was 6
const MAX_SHELVES = 12;

export async function shelfData(me, { covers = false } = {}) {
  const [recentRaw, readsRaw, { topics }] = await Promise.all([
    selectOwned('mdshare_pastes', me, `select=${PASTE_COLS}&order=created_at.desc&limit=${RECENT_LIMIT * 2}`),
    selectOwned('mdshare_reads', me, 'select=doc_id,max_scroll,open_count,last_opened_at&order=last_opened_at.desc&limit=60'),
    listTopicsWithCounts(me),
  ]);
  const recent = recentRaw.filter(alive).slice(0, RECENT_LIMIT);

  const continuing = readsRaw.filter((r) => (r.open_count || 0) > 0 && r.max_scroll > 2 && r.max_scroll < 95).slice(0, CONTINUE_LIMIT * 2);
  const contIds = idList(continuing.map((r) => r.doc_id));
  const contDocs = contIds.length ? (await selectOwned('mdshare_pastes', me, `id=in.(${contIds})&select=${PASTE_COLS}&limit=50`)).filter(alive) : [];
  const contById = new Map(contDocs.map((d) => [d.id, d]));
  const continueReading = continuing.map((r) => ({ ...(contById.get(r.doc_id) || {}), id: r.doc_id, maxScroll: r.max_scroll, lastOpenedAt: r.last_opened_at })).filter((d) => d.title !== undefined).slice(0, CONTINUE_LIMIT);

  const populated = topics.filter((t) => t.count > 0).slice(0, MAX_SHELVES);
  const shelves = await Promise.all(populated.map(async (t) => {
    const links = await selectOwned('mdshare_doc_topics', me, `topic_id=eq.${encodeURIComponent(t.id)}&select=doc_id&order=created_at.desc&limit=${SHELF_SAMPLE * 2}`);
    const ids = idList(links.map((l) => l.doc_id));
    const docs = ids.length ? (await selectOwned('mdshare_pastes', me, `id=in.(${ids})&select=${PASTE_COLS}&limit=${SHELF_SAMPLE * 2}`)).filter(alive).slice(0, SHELF_SAMPLE) : [];
    return { slug: t.slug, label: t.label, count: t.count, docs };
  }));

  const allIds = await selectOwned('mdshare_pastes', me, 'select=id&limit=5000');
  const taggedIds = new Set((await selectOwned('mdshare_doc_topics', me, 'select=doc_id&limit=10000')).map((l) => l.doc_id));
  const untaggedCount = allIds.filter((d) => !taggedIds.has(d.id)).length;

  const out = { recent, continueReading, shelves, untaggedCount, totalDocs: allIds.length };
  if (covers) out.covers = await shelfCovers(me, [...recent, ...continueReading, ...shelves.flatMap((x) => x.docs)].map((d) => d.id));
  return out;
}

// Press shell: {id: {chars, cover, backdrop}} for the docs already on the shelf -- ONE query,
// capped (RECENT_LIMIT + CONTINUE_LIMIT + MAX_SHELVES * SHELF_SAMPLE = 72 ids at most), same
// owner scope as every other read here. Only the derived fields leave the server, never content.
const COVERS_MAX = RECENT_LIMIT + CONTINUE_LIMIT + MAX_SHELVES * SHELF_SAMPLE;
async function shelfCovers(me, idsIn) {
  const ids = idList([...new Set(idsIn)].slice(0, COVERS_MAX));
  if (!ids.length) return {};
  const rows = await selectOwned('mdshare_pastes', me, `id=in.(${ids})&select=id,content&limit=${COVERS_MAX}`);
  const out = {};
  for (const r of rows) out[r.id] = docCoverInfo(r.content);
  return out;
}
