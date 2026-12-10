import React from 'react';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { useSkin } from './skin.jsx';

export const ease = Easing.bezier(0.2, 0.8, 0.2, 1); // the house --ease
export const clamp01 = (v) => Math.max(0, Math.min(1, v));
export const prog = (frame, start, len, easing = ease) => interpolate(frame, [start, start + len], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing });

export const Frame = ({ children }) => {
  const t = useSkin(); const frame = useCurrentFrame(); const { durationInFrames } = useVideoConfig();
  return (
    <AbsoluteFill style={{ background: t.paper, color: t.ink, fontFamily: t.fontBody, overflow: 'hidden' }}>
      {children}
      <div style={{ position: 'absolute', left: 0, bottom: 0, height: 5, width: `${(frame / Math.max(1, durationInFrames - 1)) * 100}%`, background: t.accent, opacity: 0.85 }} />
    </AbsoluteFill>
  );
};

export const Title = ({ lines, color, shadow }) => {
  const t = useSkin(); const frame = useCurrentFrame();
  if (!lines || !lines.length) return null;
  const p = prog(frame, 0, 16);
  return (
    <div style={{ position: 'absolute', left: 64, right: 64, top: 40, opacity: p, transform: `translateY(${(1 - p) * 10}px)`, fontFamily: t.fontHead, fontSize: 44, fontWeight: 600, lineHeight: 1.2, letterSpacing: '-0.01em', color: color || undefined, textShadow: shadow || undefined }}>
      {lines.map((l, i) => <div key={i}>{l}</div>)}
    </div>
  );
};

// One caption line block at the bottom; `items` = [{lines, start}] — the latest started item shows.
export const Captions = ({ items, end }) => {
  const t = useSkin(); const frame = useCurrentFrame();
  let idx = -1; items.forEach((it, i) => { if (frame >= it.start) idx = i; });
  if (idx < 0) return null;
  const it = items[idx]; const p = prog(frame, it.start, 10); const out = end ? 1 - prog(frame, end, 12) : 1;
  return (
    <div style={{ position: 'absolute', left: 64, right: 64, bottom: 40, minHeight: 110, display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: p * out, transform: `translateY(${(1 - p) * 12}px)` }}>
      <div style={{ background: t.card || t.paper, border: `1px solid ${t.line}`, borderRadius: t.radiusPx, padding: '14px 28px', fontSize: 40, lineHeight: 1.35, fontWeight: 500, textAlign: 'center', boxShadow: '0 1px 2px rgba(0,0,0,.05)' }}>
        {it.lines.map((l, i) => <div key={i}>{l}</div>)}
      </div>
    </div>
  );
};

export const StepChip = ({ n, total }) => {
  const t = useSkin();
  return <div style={{ position: 'absolute', right: 64, top: 52, fontFamily: t.fontMono, fontSize: 22, color: t['ink-3'], letterSpacing: '.04em' }}>{String(n).padStart(2, '0')} / {String(total).padStart(2, '0')}</div>;
};
