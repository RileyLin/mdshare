// Shared list for the no-third-party-titles checks (tests/no-third-party-titles.test.mjs scans
// files; e2e/press-shell.mjs scans the rendered DOM). Matching ignores case and runs of spaces.
export const THIRD_PARTY = [
  'stripe press', 'stripe.press', 'press.stripe',
  'dream machine', "poor charlie", 'scaling people', 'art of doing science', 'working in public',
  'high growth handbook', 'stubborn attachments', 'revolt of the public', 'the big score',
  'where is my flying car', 'the making of prince of persia', 'an elegant puzzle', 'the visionary',
];
export function scanText(s) {
  const t = String(s || '').toLowerCase().replace(/[\s\u00a0]+/g, ' ').replace(/[’‘]/g, "'");
  return THIRD_PARTY.filter((x) => t.includes(x));
}
