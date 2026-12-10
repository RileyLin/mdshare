// Built-in skin bases the video templates can read tokens for. Mirrors api/_lib/skins.js BASES
// (tests/video-scene.test.mjs fails if the two drift). Saved custom skins (sk_...) are not
// supported by `mdshare-cli video` yet: they fall back to `warm` with a warning.
export const SKIN_BASES = ['warm', 'studio', 'editorial', 'terminal', 'notion', 'digest', 'origin', 'linear', 'raft', 'research', 'press'];
export const THEMES = ['light', 'dark', 'paper'];
export function resolveSkin(value) {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!v) return { base: 'warm', note: '' };
  if (SKIN_BASES.includes(v)) return { base: v, note: '' };
  if (/^sk_/.test(v)) return { base: 'warm', note: `saved skin "${value}" is not supported by the video renderer yet; using the default (warm) look. Pass --skin <${SKIN_BASES.join('|')}> to pick a built-in base.` };
  return { base: 'warm', note: `unknown skin "${value}"; using the default (warm) look. Built-in bases: ${SKIN_BASES.join(', ')}.` };
}
