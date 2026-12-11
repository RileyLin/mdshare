// Text measuring/wrapping without a DOM (the scene is built in Node, before any browser exists).
// CJK glyphs are ~1em wide, Latin ~0.55em on average; good enough to size boxes and wrap captions.
// In the browser the island installs a real measurer (canvas measureText on the live font stack), so
// boxes fit the text the reader's fonts actually draw; Node (CLI, tests, publish check) uses the heuristic.
const CJK = '\\u2e80-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef\\u3000-\\u303f';
const CJK_RE = new RegExp(`[${CJK}]`);
export function isCjk(ch) { return CJK_RE.test(ch); }

let measurer = null; // (text, fontSize, weight, role) -> px (role: 'body' | 'head' | 'mono'), or null for the heuristic
export function setMeasurer(fn) { measurer = typeof fn === 'function' ? fn : null; }
export const hasMeasurer = () => !!measurer;

export function textWidth(text, fontSize, weight = 500, role = 'body') {
  const s = String(text);
  if (measurer) { const w = measurer(s, fontSize, weight, role); if (Number.isFinite(w) && w >= 0) return w; }
  if (role === 'mono') return s.length * fontSize * 0.6;
  let w = 0;
  for (const ch of s) w += (isCjk(ch) ? 1 : (/[A-Z0-9]/.test(ch) ? 0.64 : ch === ' ' ? 0.3 : 0.54)) * fontSize;
  return w;
}

// Punctuation that must not start a line (closing marks, full stops, commas) or end one (opening marks).
const NO_START = /^[，。、；：？！）】」』》〉”’,.;:?!)\]}%…·—]/;
const NO_END = /[（【「『《〈“‘(\[{$¥]$/;

// Greedy wrap to maxWidth. Breaks at spaces for Latin, anywhere for CJK except before closing
// punctuation / after opening punctuation. Never drops text: a single unbreakable word wider than
// maxWidth gets a line of its own. Returns lines (never empty).
export function wrapText(text, fontSize, maxWidth, weight = 500, role = 'body') {
  const first = wrapGreedy(text, fontSize, maxWidth, weight, role);
  const last = first[first.length - 1];
  if (first.length < 2 || textWidth(last, fontSize, weight, role) >= maxWidth * 0.28) return first;
  // a short orphan on the last line (e.g. "览器。"): narrow the measure a little so the lines come out even, never adding a line
  for (let k = 1; k <= 12; k++) {
    const tryW = maxWidth * (1 - k * 0.03); const lines = wrapGreedy(text, fontSize, tryW, weight, role);
    if (lines.length > first.length) break;
    if (textWidth(lines[lines.length - 1], fontSize, weight, role) >= maxWidth * 0.28) return lines;
  }
  return first;
}
function wrapGreedy(text, fontSize, maxWidth, weight, role) {
  const out = []; let cur = '';
  const tokens = String(text).match(new RegExp(`[${CJK}]|[^\\s${CJK}]+|\\s+`, 'g')) || [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const next = cur + t;
    if (textWidth(next.trimEnd(), fontSize, weight, role) <= maxWidth || !cur.trim()) { cur = next; continue; }
    if (NO_START.test(t) && !/\s/.test(t)) { cur = next; continue; } // closing punctuation hangs on the line above
    let carry = '';
    if (NO_END.test(cur.trimEnd()) && cur.trim().length > 1) { const m = cur.trimEnd(); carry = m.slice(-1); cur = m.slice(0, -1); }
    out.push(cur.trim()); cur = carry + t.trimStart();
  }
  if (cur.trim()) out.push(cur.trim());
  return out.length ? out : [''];
}
export const widest = (lines, fontSize, weight = 500, role = 'body') => Math.max(0, ...lines.map((l) => textWidth(l, fontSize, weight, role)));
