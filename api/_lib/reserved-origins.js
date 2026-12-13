// Shared reserved `origin` prefixes for the server's own hidden/system documents -- split out of
// api/_lib/rules.js / api/_lib/activity.js into their own tiny module (adversarial review F4,
// 2026-12-07 "chat corrections" fixes) so EACH of those two files can check the OTHER's reserved
// prefix without a circular import: api/_lib/rules.js already imports feedbackIntent/
// versionFields/detectLang from api/_lib/activity.js, so activity.js importing rules.js directly
// would create a cycle (and vice versa). This file imports nothing from either, so both -- and
// api/_lib/access.js, api/share.js -- can import straight from here.
//
// No token OR cookie create may ever set an origin inside either namespace (api/share.js's
// cleanOrigin() calls isReservedOrigin()/isReservedCorrectionsOrigin() and refuses both, for a
// token and for the owner's own cookie session alike) -- see api/_lib/rules.js's
// publishProposalsDoc() and api/_lib/activity.js's ensureChatCorrectionsDoc(), the only two
// writers that ever use these origins, both calling insertOwned() directly (never through
// api/share.js's own create path).
export const RULES_DOC_ORIGIN = 'agent:rules:system';
export const RESERVED_ORIGIN_PREFIX = 'agent:rules:';
export function isReservedOrigin(origin) {
  return typeof origin === 'string' && origin.startsWith(RESERVED_ORIGIN_PREFIX);
}

export const CORRECTIONS_DOC_ORIGIN = 'agent:corrections:chat';
export const RESERVED_CORRECTIONS_ORIGIN_PREFIX = 'agent:corrections:';
export function isReservedCorrectionsOrigin(origin) {
  return typeof origin === 'string' && origin.startsWith(RESERVED_CORRECTIONS_ORIGIN_PREFIX);
}

// The owner's spend-cap alert (api/_lib/spend.js, launch P4): one private Inbox document the server
// writes the one time a day the global AI budget runs out. Reserved like the two above, so no token
// or cookie create can plant a look-alike alert.
export const SPEND_ALERT_ORIGIN = 'agent:spend:system';
export const RESERVED_SPEND_ORIGIN_PREFIX = 'agent:spend:';
export function isReservedSpendOrigin(origin) {
  return typeof origin === 'string' && origin.startsWith(RESERVED_SPEND_ORIGIN_PREFIX);
}

// The owner's sign-up-ceiling alert (api/_lib/signup-gate.js, launch P5 review): one private Inbox document the server
// writes the one time an hour the global sign-up ceiling refuses someone. Reserved like the others above.
export const SIGNUP_ALERT_ORIGIN = 'agent:signup:system';
export const RESERVED_SIGNUP_ORIGIN_PREFIX = 'agent:signup:';
export function isReservedSignupOrigin(origin) {
  return typeof origin === 'string' && origin.startsWith(RESERVED_SIGNUP_ORIGIN_PREFIX);
}
