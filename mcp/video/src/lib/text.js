// Text measuring/wrapping without a DOM (the scene is built in Node, before any browser exists).
// CJK glyphs are ~1em wide, Latin ~0.55em on average; good enough to size boxes and wrap captions.
const CJK = '\\u2e80-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef\\u3000-\\u303f';
export function isCjk(ch) { return new RegExp(`[${CJK}]`).test(ch); }
export function textWidth(text, fontSize) {
  let w = 0;
  for (const ch of String(text)) w += (isCjk(ch) ? 1 : (/[A-Z0-9]/.test(ch) ? 0.64 : ch === ' ' ? 0.3 : 0.54)) * fontSize;
  return w;
}
// Greedy wrap to maxWidth. Breaks at spaces for Latin, anywhere for CJK. Returns lines (never empty).
export function wrapText(text, fontSize, maxWidth) {
  const out = []; let cur = '';
  const tokens = String(text).match(new RegExp(`[${CJK}]|[^\\s${CJK}]+|\\s+`, 'g')) || [];
  for (const t of tokens) {
    const next = cur + t;
    if (textWidth(next.trimEnd(), fontSize) <= maxWidth || !cur.trim()) { cur = next; continue; }
    out.push(cur.trim()); cur = t.trimStart();
  }
  if (cur.trim()) out.push(cur.trim());
  return out.length ? out : [''];
}
