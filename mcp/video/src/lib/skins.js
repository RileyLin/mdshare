// Built-in skin bases the video templates can read tokens for. Mirrors api/_lib/skins.js BASES
// (tests/video-scene.test.mjs fails if the two drift). Saved custom skins (sk_...) are not
// supported by `mdshare-cli video` yet: they fall back to the default look with a note.
//
// DEFAULT LOOK (Riley, 2026-12-10 12:57 PST): the press SHELL is the default look of mdshare. With no
// --skin (and no `skin:` in the doc) videos read the shell's tokens: <html data-shell="press"> +
// public/assets/skins-press-shell.css (the shell wins over any skin via !important, which is why an
// explicit --skin means the classic look of that skin, shell off: Classic stays selectable).
export const SKIN_BASES = ['warm', 'studio', 'editorial', 'terminal', 'notion', 'digest', 'origin', 'linear', 'raft', 'research', 'press'];
export const THEMES = ['light', 'dark', 'paper'];
export const SHELL_SKIN = 'press-shell'; // label used in the cache key / log for the default look
const PRESS_SHELL = { base: 'warm', shell: 'press', label: SHELL_SKIN, note: '' };
// value: --skin flag or the doc's `skin:`; docShell: the doc's `shell:` frontmatter ('press' | 'default' | '').
export function resolveSkin(value, docShell = '') {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!v) return String(docShell).toLowerCase() === 'default' ? { base: 'warm', shell: '', label: 'warm', note: '' } : PRESS_SHELL;
  if (v === SHELL_SKIN || v === 'press-shell') return PRESS_SHELL;
  if (v === 'classic') return { base: 'warm', shell: '', label: 'warm', note: '' };
  if (SKIN_BASES.includes(v)) return { base: v, shell: '', label: v, note: '' };
  const fallback = { base: 'warm', shell: '', label: 'warm' };
  if (/^sk_/.test(v)) return { ...fallback, note: `saved skin "${value}" is not supported by the video renderer yet; using the classic default (warm) look. Pass --skin <${SKIN_BASES.join('|')}> to pick a built-in base.` };
  return { ...fallback, note: `unknown skin "${value}"; using the classic default (warm) look. Built-in bases: ${SKIN_BASES.join(', ')}; omit --skin for the press-shell default.` };
}
