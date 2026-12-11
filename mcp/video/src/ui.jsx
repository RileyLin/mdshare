import React from 'react';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { useSkin } from './skin-context.jsx';
import { LANDSCAPE } from './lib/view.js';

export const ease = Easing.bezier(0.2, 0.8, 0.2, 1); // the house --ease
export const clamp01 = (v) => Math.max(0, Math.min(1, v));
export const prog = (frame, start, len, easing = ease) => interpolate(frame, [start, start + len], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing });

// `view` (lib/view.js) carries the sizes. Omitted = the 1280x720 video every template was designed on.
export const Frame = ({ children, view = LANDSCAPE, bare = false }) => {
  const t = useSkin(); const frame = useCurrentFrame(); const { durationInFrames } = useVideoConfig();
  // page view: a hairline progress rule that fades out at the end, so the finished frame is clean (the MP4 keeps its full-length bar)
  const bar = view.page ? 0.5 * (1 - prog(frame, durationInFrames - 44, 12)) : 0.85;
  return (
    <AbsoluteFill style={{ background: bare ? 'transparent' : t.paper, color: t.ink, fontFamily: t.fontBody, overflow: 'hidden' }}>
      {children}
      <div style={{ position: 'absolute', left: 0, bottom: 0, height: view.bar, width: `${(frame / Math.max(1, durationInFrames - 1)) * 100}%`, background: t.accent, opacity: bar }} />
    </AbsoluteFill>
  );
};

export const Title = ({ lines, color, shadow, view = LANDSCAPE, width }) => {
  const t = useSkin(); const frame = useCurrentFrame();
  if (!lines || !lines.length) return null;
  const p = prog(frame, 0, 16);
  return (
    <div style={{ position: 'absolute', left: view.pad, ...(view.page ? { width: width || view.titleW } : { right: view.pad }), top: view.titleTop, opacity: p, transform: `translateY(${(1 - p) * 10}px)`, fontFamily: t.fontHead, fontSize: view.titleSize, fontWeight: 600, lineHeight: view.page ? 1.25 : 1.2, letterSpacing: '-0.01em', color: color || undefined, textShadow: shadow || undefined }}>
      {lines.map((l, i) => <div key={i}>{l}</div>)}
    </div>
  );
};

// One caption line block at the bottom; `items` = [{lines, start}] — the latest started item shows.
export const Captions = ({ items, end, view = LANDSCAPE }) => {
  const t = useSkin(); const frame = useCurrentFrame(); const { durationInFrames } = useVideoConfig();
  let idx = -1; items.forEach((it, i) => { if (frame >= it.start) idx = i; });
  if (idx < 0) return null;
  const it = items[idx]; const p = prog(frame, it.start, 10); const out = view.page ? 1 - prog(frame, durationInFrames - 46, 14) : (end ? 1 - prog(frame, end, 12) : 1); // page: narration clears at the end, so the finished frame is the clean diagram
  if (!it.lines || !it.lines.length) return null; // the page view only draws captions the author wrote
  if (view.page && out <= 0.01) return null; // cleared at the end: gone from the finished frame, not just transparent
  if (view.page) {
    return (
      <div style={{ position: 'absolute', left: view.pad, right: view.pad, bottom: view.capBottom, display: 'flex', justifyContent: 'center', opacity: p * out, transform: `translateY(${(1 - p) * 8}px)` }}>
        <div style={{ background: t.card || t.paper, border: `1px solid ${t.line}`, borderRadius: Math.min(view.r, t.radiusPx), padding: `${view.capPadY}px ${view.capPadX}px`, fontSize: view.capSize, lineHeight: 1.4, fontWeight: 500, textAlign: 'center', color: t.ink }}>
          {it.lines.map((l, i) => <div key={i}>{l}</div>)}
        </div>
      </div>
    );
  }
  return (
    <div style={{ position: 'absolute', left: view.pad, right: view.pad, bottom: view.capBottom, minHeight: view.capMin || undefined, display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: p * out, transform: `translateY(${(1 - p) * 12}px)` }}>
      <div style={{ background: t.card || t.paper, border: `1px solid ${t.line}`, borderRadius: t.radiusPx, padding: `${view.capPadY}px ${view.capPadX}px`, fontSize: view.capSize, lineHeight: 1.35, fontWeight: 500, textAlign: 'center', boxShadow: '0 1px 2px rgba(0,0,0,.05)' }}>
        {it.lines.map((l, i) => <div key={i}>{l}</div>)}
      </div>
    </div>
  );
};

export const StepChip = ({ n, total, view = LANDSCAPE }) => {
  const t = useSkin();
  if (view.page) return null; // the page view has no step counter: the title and the figure caption say what it is
  return <div style={{ position: 'absolute', right: view.pad, top: view.chipTop, fontFamily: t.fontMono, fontSize: view.chipSize, lineHeight: 1, color: t.muted || t['ink-3'], letterSpacing: '.04em' }}>{String(n).padStart(2, '0')} / {String(total).padStart(2, '0')}</div>;
};

// point at fraction q (0..1) along a sampled path ([[x,y], ...] evenly spaced by arc length)
export const pointAt = (pts, q) => {
  const f = Math.max(0, Math.min(1, q)) * (pts.length - 1); const i = Math.min(pts.length - 2, Math.floor(f)); const r = f - i;
  return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * r, pts[i + 1] ? pts[i][1] + (pts[i + 1][1] - pts[i][1]) * r : pts[i][1]];
};
// SVG text baseline for a line whose visual centre is cy
export const baselineOf = (cy, size) => cy + size * 0.35;
