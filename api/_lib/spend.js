// api/_lib/spend.js: the ONE gate every paid provider call passes (launch P4, 2026-12-11).
//
// Goal: no outside user can make mdshare spend unbounded money. Three limits, all enforced
// atomically in SQL by migration 035's mdshare_reserve_spend (one global advisory lock, the same
// shape as migrations 016/017/030), BEFORE the provider is called:
//   1. a per-user daily count per feature (FEATURES below; user #1 is never limited);
//   2. one global daily budget across all users and providers, MDSHARE_DAILY_SPEND_CAP_USD (default
//      5). When the day's estimated spend reaches it, every paid feature is off for everyone except
//      user #1 until UTC midnight, and a spend_cap_reached event + an Inbox alert are written once;
//   3. the ledger: every call records its ESTIMATED cost (from the real request size and the model's
//      price, rounded up), so the total is always >= the provider's real bill for these calls.
// A refusal is a 429 that says when the limit resets (00:00 UTC). A database error refuses (503):
// a paid call never leaves the server unrecorded.
//
// The only way to call OpenAI from this app is openaiRequest() below, which reserves and then
// fetches in the same function (invariant "paid-calls-through-ledger"). Other modules never name
// the provider's host or key. Images (api/_lib/image-gen.js, Monid) reserve through reserveSpend() before
// each provider run (a fallback run is a second reservation).
import { randomBytes } from 'node:crypto';
import { Refused, reserveSpend as ledgerReserve, uidOf, writeOwnerAlertDoc, dbConfigured } from './tenant.js';
import { recordEvent } from './events.js';
import { SPEND_ALERT_ORIGIN } from './reserved-origins.js';

// Every paid feature and its per-user daily cap (calls per UTC day; each outbound provider call
// counts, a model fallback is a second call). Override one with MDSHARE_SPEND_USER_CAP_<NAME>.
export const FEATURES = {
  inline_answer: { label: 'inline answers', userDaily: 100 },
  restyle: { label: 'restyle', userDaily: 20 },
  reading_modes: { label: 'reading modes and concept maps', userDaily: 30 },
  topic_tag: { label: 'topic tagging', userDaily: 100 },
  embed_doc: { label: 'document embedding', userDaily: 100 },
  embed_search: { label: 'semantic search', userDaily: 100 },
  image: { label: 'AI images', userDaily: 30 },
};

export const DEFAULT_DAILY_SPEND_CAP_USD = 5;

function positiveNumber(v) {
  const n = Number.parseFloat(v ?? '');
  return Number.isFinite(n) && n > 0 ? n : null;
}
// The global daily budget in micro-dollars. A missing, zero, negative or unreadable value is the default, never "no cap".
export function dailyCapMicro() {
  return Math.max(1, Math.round((positiveNumber(process.env.MDSHARE_DAILY_SPEND_CAP_USD) ?? DEFAULT_DAILY_SPEND_CAP_USD) * 1e6));
}
export function userDailyCap(feature) {
  const f = FEATURES[feature];
  if (!f) throw new Error(`spend: unknown feature "${feature}"`);
  const n = Number.parseInt(process.env[`MDSHARE_SPEND_USER_CAP_${feature.toUpperCase()}`] ?? '', 10);
  return Number.isSafeInteger(n) && n > 0 ? n : f.userDaily;
}

// USD per 1M tokens. A price in USD per 1M tokens is exactly micro-dollars per token, so a call's
// estimate in micro-dollars is tokensIn * in + maxTokensOut * out. A model not listed is priced at
// the most expensive row (fail expensive, never free). gpt-5.5 is an assumption (no public list
// price was available at build time): it is priced like a frontier model, higher than any real
// gpt-4o price, so the ledger errs high.
export const PRICES_PER_M = {
  'gpt-4o-mini': { in: 0.15, out: 0.6 },
  'gpt-4o': { in: 2.5, out: 10 },
  'gpt-5.5': { in: 5, out: 30 },
  'text-embedding-3-small': { in: 0.02, out: 0 },
};
const UNKNOWN_PRICE = { in: 5, out: 30 };

// Upper estimate of one call: input tokens ~ request bytes / 3 (English is ~1 token per 4 bytes,
// Chinese ~1 per 3 bytes, so this errs high), output tokens = the request's own completion cap.
export function estimateMicro(model, requestBody, maxOutTokens = 0) {
  const p = PRICES_PER_M[model] || UNKNOWN_PRICE;
  const tokensIn = Math.ceil(Buffer.byteLength(String(requestBody || ''), 'utf8') / 3);
  return Math.max(1, Math.ceil(tokensIn * p.in + Math.max(0, maxOutTokens) * p.out));
}

export const usd = (micro) => Math.round((Number(micro) || 0) / 1e4) / 100; // micro-dollars -> dollars, 2 decimals
const usd4 = (micro) => Math.round((Number(micro) || 0) / 100) / 1e4;

// Seconds until the next UTC midnight, and a plain-words version for error messages.
export function secondsToReset(now = Date.now()) {
  const d = new Date(now);
  return Math.max(1, Math.ceil((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now) / 1000));
}
export function resetsIn(now = Date.now()) {
  const m = Math.ceil(secondsToReset(now) / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}

// ---------- the gate ----------
// Reserve one paid call. Throws Refused(429) when the user's daily cap for this feature, or the
// global daily budget, is used up (user #1 is never refused), Refused(503) when the ledger cannot
// be reached. `me` is the request's principal (never user input). Resolves to the ledger's answer.
export async function reserveSpend(me, feature, estMicro) {
  const f = FEATURES[feature];
  if (!f) throw new Error(`spend: unknown feature "${feature}"`);
  const out = await ledgerReserve(uidOf(me), feature, estMicro, userDailyCap(feature), dailyCapMicro());
  if (out.firstTrip) await announceCapReached(out);
  if (out.code === 1) {
    throw new Refused(429, `Daily limit reached for ${f.label}: at most ${out.max} per day. It resets at 00:00 UTC (in ${resetsIn()}).`, { retryAfter: secondsToReset(), extra: { limit: 'user_daily', feature, resets_at: 'next 00:00 UTC' } });
  }
  if (out.code === 2) {
    throw new Refused(429, `AI features are paused for today: mdshare's daily AI budget is used up. They switch back on at 00:00 UTC (in ${resetsIn()}). Reading, publishing and everything else keep working.`, { retryAfter: secondsToReset(), extra: { limit: 'global_daily', feature, resets_at: 'next 00:00 UTC' } });
  }
  return out;
}

// Best-effort: the budget is already spent; a failed alert write must never fail the caller.
async function announceCapReached(out) {
  const day = new Date().toISOString().slice(0, 10);
  const message = `Daily AI budget reached: $${usd(out.totalMicro)} of $${usd(out.capMicro)} on ${day} (UTC). Paid features are off for everyone but the owner until 00:00 UTC.`;
  await recordEvent('spend_cap_reached', message, { day, total_usd: usd4(out.totalMicro), cap_usd: usd4(out.capMicro) }, null).catch(() => {});
  if (!dbConfigured()) return;
  const content = [
    `# Daily AI budget reached (${day} UTC)`,
    '',
    `mdshare's paid AI features (inline answers, restyle, reading modes, topic tagging, embeddings, semantic search) spent an estimated **$${usd(out.totalMicro)}** today, against a daily budget of **$${usd(out.capMicro)}**.`,
    '',
    `They are now **off for everyone except you** until 00:00 UTC (in ${resetsIn()}). Reading, publishing and everything else keep working. This alert is written once per day.`,
    '',
    '- Spend by feature and by user: `GET /api/doc?action=stats` (the `spend` section; owner only).',
    '- To change the budget, set `MDSHARE_DAILY_SPEND_CAP_USD` in the Vercel project and redeploy.',
    '- A burst like this is usually either real use or someone farming the free tier: check the top users in the stats before raising the budget.',
  ].join('\n');
  try {
    await writeOwnerAlertDoc({
      id: `spd_${randomBytes(9).toString('base64url').slice(0, 12)}`, content, title: `Daily AI budget reached (${day})`,
      expires_at: new Date(Date.now() + 30 * 86400 * 1000).toISOString(), pinned: false, is_public: false,
      created_by_token: null, parent_id: null, root_id: null, version_no: null,
      origin: SPEND_ALERT_ORIGIN, lang: 'en', translation_of: null, collection: null, doc_kind: 'report',
    });
  } catch { /* the event above is the record; the Inbox card is a convenience */ }
}

// ---------- OpenAI: the only place the app calls it ----------
export const openaiConfigured = () => !!process.env.OPENAI_API_KEY;

// Reserve one paid call, then POST it. `path` is 'chat/completions' or 'embeddings'; `payload` is the
// request object (its `model` and `max_completion_tokens` size the estimate). Resolves to the fetch
// Response; a refusal throws Refused BEFORE any network call; a network error or abort propagates
// to the caller (each caller maps it to its own error kind). No key set: throws before reserving
// anything (nothing is spent, nothing is recorded).
export async function openaiRequest(me, feature, { path, payload, timeoutMs }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OpenAI is not configured on this server.');
  const body = JSON.stringify(payload);
  await reserveSpend(me, feature, estimateMicro(payload.model, body, payload.max_completion_tokens || 0));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    return await fetch(`${process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1'}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

// ---------- the owner's view ----------
// Shapes mdshare_spend_report's answer (micro-dollars) for GET /api/doc?action=stats: today's total
// against the budget, per feature (calls, estimated $, refusals), the biggest users, the last week.
export function spendSummary(report) {
  const r = report && typeof report === 'object' ? report : {};
  const cap = dailyCapMicro();
  const total = Number(r.total_micro) || 0;
  const features = (Array.isArray(r.features) ? r.features : []).map((f) => ({
    feature: f.feature, calls: Number(f.calls) || 0, est_usd: usd4(f.est_micro),
    refused_user_cap: Number(f.denied_user) || 0, refused_global_cap: Number(f.denied_global) || 0,
    per_user_daily_cap: FEATURES[f.feature] ? userDailyCap(f.feature) : null,
  }));
  return {
    day_utc: r.day || new Date().toISOString().slice(0, 10),
    total_usd: usd4(total), cap_usd: usd4(cap), remaining_usd: usd4(Math.max(0, cap - total)),
    cap_reached: !!r.tripped_at, cap_reached_at: r.tripped_at || null,
    resets_in_seconds: secondsToReset(),
    by_feature: features,
    top_users: (Array.isArray(r.top_users) ? r.top_users : []).map((u) => ({ user_id: u.user_id, calls: Number(u.calls) || 0, est_usd: usd4(u.est_micro) })),
    recent_days: (Array.isArray(r.recent_days) ? r.recent_days : []).map((d) => ({ day: d.day, est_usd: usd4(d.est_micro) })),
    note: 'Estimates, rounded up from request size and list prices; the ledger errs high. User #1 is never refused but is counted.',
  };
}
