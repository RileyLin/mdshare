// The canvas a scene is drawn on. `mdshare-cli video` always uses LANDSCAPE (1280x720, the numbers
// every template was designed on). The in-page player (:::motion) uses pageView(containerWidth): the
// scene is laid out for the container's REAL width, in real pixels, at every width (a 16 px label is a
// 16 px label, never a 40 px label scaled down to 0.4). Pure data: no DOM, no React.
export const WIDE_FROM = 720; // container px width from which the page view uses its wide (16:9-ish, horizontal) composition

export const LANDSCAPE = Object.freeze({
  portrait: false, width: 1280, height: 720,
  pad: 64, titleSize: 44, titleTop: 40, titleW: 1120, titleLines: 2,
  capSize: 40, capW: 1060, capLines: 2, capBottom: 40, capMin: 110, capPadX: 28, capPadY: 14,
  chipSize: 22, chipTop: 52, bar: 5, labelMin: 18, small: 20,
});

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// One type/stroke system for every template (the MP4s drew these at 0.75x of the 1280 design).
export function pageView(containerWidth) {
  const W = clamp(Math.round(containerWidth) || 360, 280, 1280);
  const wide = W >= WIDE_FROM; const mid = W >= 480;
  const pad = wide ? 32 : mid ? 24 : 18;
  const font = wide ? 17 : mid ? 16 : 15; // node / label text
  const titleSize = wide ? 24 : mid ? 21 : 19;
  const capSize = wide ? 15 : 14;
  return {
    page: true, portrait: !wide, wide, width: W, height: 0, W,
    pad, font, minFont: 13.5, titleSize, titleTop: pad - 2, titleW: W - 2 * pad - 64, titleLines: 6,
    capSize, capW: W - 2 * pad - 28, capLines: 8, capBottom: pad - 4, capMin: 0, capPadX: 14, capPadY: 8,
    chipSize: 11, chipTop: pad + 2, bar: 2, labelMin: 12, small: 12.5,
    // line weights: hairline nodes, thin edges, a slightly firmer lit state; arrow + token scaled to match
    sw: { node: 1.25, edge: 1.25, lit: 1.75, rule: 1, arrow: 7, token: 5 },
    r: 10, // max corner radius (the page's --radius caps it lower when it is smaller)
  };
}
export const viewFor = (containerWidth) => pageView(containerWidth);
export const PORTRAIT_BELOW = WIDE_FROM; // kept for callers that name the old breakpoint; see WIDE_FROM

// Vertical space a title block / caption block needs (page view; landscape uses fixed zones).
export const titleZone = (v, lines) => (lines.length ? v.titleTop + Math.round(lines.length * v.titleSize * 1.25) + 14 : v.pad + 20);
export const captionZone = (v, lines) => (lines > 0 ? Math.round(lines * v.capSize * 1.4 + v.capPadY * 2) + 2 + v.capBottom + 10 : v.pad);
