// api/_lib/signup-gate.js: the durable limit on POST /api/auth?action=signup (launch P5 review, 2026-12-12).
//
// Why: sign-up is one click on the home page and needs no email, so the only things between a script and the
// beta's 50 seats are limits. The old limit (5 an hour per address) was counted in memory per serverless
// instance: each instance counted alone, so a script that reached several of them took far more than 5. Now the
// count is in SQL (migration 037, mdshare_signup_gate: one advisory lock, the same shape as the other atomic
// quota rpcs), keyed by an HMAC of the address's network, and has two limits:
//   1. per network: 5 sign-ups in any sliding hour (an IPv6 address counts as its /64, so one machine cannot
//      rotate through addresses);
//   2. global: at most MDSHARE_SIGNUP_GLOBAL_PER_HOUR (default 20) sign-ups in any sliding hour, however many
//      networks they come from. The first refusal in an hour writes a signup_ceiling_reached event and one
//      private Inbox alert for the owner.
// The address itself is never stored or logged: only the keyed hash. A database error refuses (503), never
// "allowed" (invariant "signup-rate-limited-and-capped").
import { signupGate, writeOwnerAlertDoc, dbConfigured } from './tenant.js';
import { keyedHash } from './session.js';
import { clientIp, ipBucket } from './rate-limit.js';
import { recordEvent } from './events.js';
import { SIGNUP_ALERT_ORIGIN } from './reserved-origins.js';
import { randomBytes } from 'node:crypto';

export const DEFAULT_GLOBAL_SIGNUPS_PER_HOUR = 20;
// A missing, zero, negative or unreadable value is the default, never "no ceiling".
export function globalSignupsPerHour() {
  const n = Number.parseInt(process.env.MDSHARE_SIGNUP_GLOBAL_PER_HOUR ?? '', 10);
  return Number.isSafeInteger(n) && n > 0 ? n : DEFAULT_GLOBAL_SIGNUPS_PER_HOUR;
}

// The keyed hash of the requester's network: the only form of the address the database or a log ever sees.
export const networkHash = (req) => keyedHash('signup-network', ipBucket(clientIp(req)));

// { allowed: true } | { allowed: false, scope: 'network' | 'global', retryAfter }. Throws Refused(503) on a database error.
export async function gateSignup(req, perNetwork) {
  const ceiling = globalSignupsPerHour();
  const out = await signupGate(networkHash(req), perNetwork, ceiling);
  if (out.firstTrip) await announceCeiling(out);
  if (out.code === 0) return { allowed: true };
  return { allowed: false, scope: out.code === 1 ? 'network' : 'global', retryAfter: out.retryAfter };
}

// Best-effort: the refusal already happened; a failed alert write must never change the answer.
async function announceCeiling(out) {
  const hour = new Date().toISOString().slice(0, 13) + ':00 UTC';
  await recordEvent('signup_ceiling_reached', `Sign-up ceiling reached: ${out.used} new accounts in the last hour (limit ${out.ceiling}).`, { used: out.used, ceiling: out.ceiling }, null).catch(() => {});
  if (!dbConfigured()) return;
  const content = [
    `# Sign-up ceiling reached (${hour})`,
    '',
    `mdshare made **${out.used}** new accounts in the last hour, which is the ceiling (**${out.ceiling}** an hour, however many networks they come from). New sign-ups are refused (429) until the oldest of those leaves the hour. Everything else keeps working. This alert is written once per hour.`,
    '',
    'The beta has 50 seats. Real interest looks like a trickle; a burst like this is usually a script. What to check:',
    '',
    '- Who signed up: `GET /api/doc?action=stats` (owner only) lists accounts with their label and created time. The home page labels its sign-ups `web sign-up`; the OpenClaw skill labels its own.',
    '- To stop an account: the owner kill switch (`disable-user`). To stop everything: set `MDSHARE_MAX_USERS` in the Vercel project to the current number of accounts and redeploy.',
    '- To change the ceiling, set `MDSHARE_SIGNUP_GLOBAL_PER_HOUR` in the Vercel project and redeploy.',
  ].join('\n');
  try {
    await writeOwnerAlertDoc({
      id: `sgn_${randomBytes(9).toString('base64url').slice(0, 12)}`, content, title: `Sign-up ceiling reached (${hour})`,
      expires_at: new Date(Date.now() + 30 * 86400 * 1000).toISOString(), pinned: false, is_public: false,
      created_by_token: null, parent_id: null, root_id: null, version_no: null,
      origin: SIGNUP_ALERT_ORIGIN, lang: 'en', translation_of: null, collection: null, doc_kind: 'report',
    });
  } catch { /* the event above is the record; the Inbox card is a convenience */ }
}
