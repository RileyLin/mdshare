// Reads the live design tokens (CSS custom properties) from an element and derives the font stacks
// the templates draw with. Shared by the Remotion CLI skin (skin.jsx, which first loads the site's
// stylesheets into a headless page) and the in-page Player island (player-skin.jsx, which reads the
// reader's own page). Nothing here knows which skin or shell is active: it only reads tokens.
export const TOKENS = ['paper', 'paper-2', 'card', 'ink', 'ink-2', 'ink-3', 'ink-4', 'line', 'line-2', 'accent', 'accent-ink', 'accent-soft', 'accent-line', 'ok', 'ok-soft', 'bad', 'bad-soft', 'warn', 'radius', 'sans', 'serif', 'head', 'mono', 'cjk-head'];

export const firstFamily = (stack) => (/^\s*('[^']+'|"[^"]+"|[^,]+)/.exec(stack || '') || [, ''])[1].trim();
export const familyNames = (stack) => (stack || '').split(',').map((f) => f.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);

// cs: a CSSStyleDeclaration (getComputedStyle(el)). Returns the token map the templates use.
export function readTokens(cs) {
  const t = {};
  for (const k of TOKENS) t[k] = cs.getPropertyValue(`--${k}`).trim();
  const cjk = t['cjk-head'] || "'LXGW WenKai', 'Noto Serif SC Display', 'Noto Sans SC'";
  t.fontBody = [firstFamily(t.sans), cjk, t.sans].filter(Boolean).join(', ');
  t.fontHead = [firstFamily(t.head || t.sans), cjk, t.head || t.sans].filter(Boolean).join(', ');
  t.fontMono = t.mono || 'monospace';
  t.radiusPx = parseFloat(t.radius) || 12;
  return withReadableText(t);
}

// ---- readable text colours, derived from the page's own tokens (browser only: needs a canvas to parse any CSS colour)
// A skin may pair an accent text colour with a card at 4.4:1; the explainer's small text must stay >= 4.5:1 on
// every skin, so each text role takes the first token that is readable on the surfaces it sits on.
let _cx = null;
function ctx2d() {
  if (_cx || typeof document === 'undefined') return _cx;
  const c = document.createElement('canvas'); c.width = c.height = 1;
  _cx = c.getContext('2d', { willReadFrequently: true });
  return _cx;
}
function rgba(css) {
  const cx = ctx2d(); if (!cx || !css) return null;
  cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = css; cx.fillRect(0, 0, 1, 1);
  const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255];
}
// a (possibly translucent) CSS colour as opaque [r,g,b], laid over `under` (default white)
function solid(css, under) {
  const c = rgba(css); if (!c) return null;
  const u = under ? solid(under) : [255, 255, 255];
  return [c[0] * c[3] + u[0] * (1 - c[3]), c[1] * c[3] + u[1] * (1 - c[3]), c[2] * c[3] + u[2] * (1 - c[3])];
}
const lum = ([r, g, b]) => { const f = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
export function contrastOf(a, b, under) { const x = solid(a, under); const y = solid(b, under); if (!x || !y) return 21; const l1 = lum(x) + 0.05; const l2 = lum(y) + 0.05; return l1 > l2 ? l1 / l2 : l2 / l1; }
// first candidate readable (>= 4.5:1) on every background; else the candidate with the best worst-case ratio
export function readableOn(backgrounds, candidates, under) {
  const cands = candidates.filter(Boolean); const bgs = backgrounds.filter(Boolean);
  if (!bgs.length || !ctx2d()) return cands[0] || '';
  let best = cands[0]; let bestScore = -1;
  for (const c of cands) { const score = Math.min(...bgs.map((bg) => contrastOf(c, bg, under))); if (score >= 4.5) return c; if (score > bestScore) { best = c; bestScore = score; } }
  return best;
}
export function withReadableText(t) {
  const surface = [t.card || t.paper, t.paper]; const u = t.paper; // translucent tokens (the press shell's --accent-soft) are read over the paper
  t.accentText = readableOn(surface, [t['accent-ink'], t.accent, t.ink], u);
  t.muted = readableOn(surface, [t['ink-3'], t['ink-2'], t.ink], u);
  t.okText = readableOn([t['accent-soft'] || t.card || t.paper, t.paper], [t.ok, t.ink], u);
  t.badText = readableOn([t['accent-soft'] || t.card || t.paper, t.paper], [t.bad, t.ink], u);
  t.onAccent = readableOn([t.accent], [t.paper, t.ink, '#fff', '#000'], u);
  t.onOk = readableOn([t.ok || t.accent], [t.paper, t.ink, '#fff', '#000'], u);
  return t;
}
