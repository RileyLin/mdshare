// The canvas a scene is drawn on. `mdshare-cli video` always uses LANDSCAPE (1280x720, the numbers
// every template was designed on). The in-page player (:::motion) uses LANDSCAPE for a wide
// container (the 1280x720 frame is scaled down by the Player) and a PORTRAIT view for a narrow one
// (a phone): the scene is laid out for the container's real width, in real pixels, so a 16 px
// caption is a 16 px caption, not a 40 px caption scaled to 0.27. Pure data: no DOM, no React.
export const PORTRAIT_BELOW = 720; // container px width under which the real-pixel narrow layout is used (a 577 px press column is narrow: scaling 1280 px down to it would make node text ~12 px)

export const LANDSCAPE = Object.freeze({
  portrait: false, width: 1280, height: 720,
  pad: 64, titleSize: 44, titleTop: 40, titleW: 1120, titleLines: 2,
  capSize: 40, capW: 1060, capLines: 2, capBottom: 40, capMin: 110, capPadX: 28, capPadY: 14,
  chipSize: 22, chipTop: 52, bar: 5, labelMin: 18, small: 20,
});

export function portraitView(containerWidth) {
  const w = Math.max(280, Math.min(PORTRAIT_BELOW - 1, Math.round(containerWidth) || 360));
  return {
    portrait: true, width: w, height: 0, // height is decided by the scene builder
    pad: 16, titleSize: 20, titleTop: 14, titleW: w - 32 - 60, titleLines: 2,
    capSize: 16, capW: w - 32 - 24, capLines: 3, capBottom: 12, capMin: 0, capPadX: 12, capPadY: 8,
    chipSize: 12, chipTop: 18, bar: 3, labelMin: 12, small: 13,
  };
}

// Real container width -> the view to build the scene for.
export const viewFor = (containerWidth) => (containerWidth >= PORTRAIT_BELOW ? LANDSCAPE : portraitView(containerWidth));

// Vertical space a title block / caption block needs (portrait only; landscape uses fixed zones).
export const titleZone = (v, lines) => (lines.length ? v.titleTop + Math.round(lines.length * v.titleSize * 1.2) + 12 : 10);
export const captionZone = (v, maxLines) => Math.round(maxLines * v.capSize * 1.35 + v.capPadY * 2) + 2 + v.capBottom;
