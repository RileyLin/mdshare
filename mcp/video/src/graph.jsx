import React from 'react';
import { useSkin } from './skin-context.jsx';
import { baselineOf } from './ui.jsx';

// Shared node drawing for flow + architecture. `lit` is 0..1 (how much of the "active" look to blend in).
export const NodeShape = ({ n, lit = 1, glow = 0, scale = 1, fontSize, dim = 1 }) => {
  const t = useSkin();
  const cx = n.x + n.w / 2; const cy = n.y + n.h / 2;
  const sw = 2;
  const shape = (fill, stroke, strokeW, op = 1, extra = {}) => {
    const common = { fill, stroke, strokeWidth: strokeW, opacity: op, ...extra };
    if (n.shape === 'circle') return <ellipse cx={cx} cy={cy} rx={n.w / 2} ry={n.h / 2} {...common} />;
    if (n.shape === 'diamond') return <polygon points={`${cx},${n.y} ${n.x + n.w},${cy} ${cx},${n.y + n.h} ${n.x},${cy}`} {...common} />;
    if (n.shape === 'hex') { const k = Math.min(26, n.w * 0.18); return <polygon points={`${n.x + k},${n.y} ${n.x + n.w - k},${n.y} ${n.x + n.w},${cy} ${n.x + n.w - k},${n.y + n.h} ${n.x + k},${n.y + n.h} ${n.x},${cy}`} {...common} />; }
    return <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={n.shape === 'pill' ? n.h / 2 : Math.min(t.radiusPx, 14)} {...common} />;
  };
  const lh = fontSize * 1.22; const top = cy - (n.lines.length * lh) / 2 + lh * 0.82;
  return (
    <g transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-cx} ${-cy})`} opacity={dim}>
      {glow > 0 && shape('none', t.accent, 6, glow * 0.35)}
      {shape(t.card || t.paper, t['line-2'] || t.line, sw)}
      {shape(t['accent-soft'] || t.card, t.accent, sw + 0.5, lit)}
      <text textAnchor="middle" fontFamily={t.fontBody} fontSize={fontSize} fontWeight={500} fill={t.ink}>
        {n.lines.map((l, i) => <tspan key={i} x={cx} y={top + i * lh}>{l}</tspan>)}
      </text>
    </g>
  );
};

export const bez = (b) => `M ${b[0]} ${b[1]} C ${b[2]} ${b[3]}, ${b[4]} ${b[5]}, ${b[6]} ${b[7]}`;
export const bezPoint = (b, t) => { const u = 1 - t; return [u * u * u * b[0] + 3 * u * u * t * b[2] + 3 * u * t * t * b[4] + t * t * t * b[6], u * u * u * b[1] + 3 * u * u * t * b[3] + 3 * u * t * t * b[5] + t * t * t * b[7]]; };

export const Arrow = ({ x, y, angle, color, opacity = 1, size = 11 }) => (
  <polygon points={`0,0 ${-size},${-size * 0.5} ${-size},${size * 0.5}`} fill={color} opacity={opacity} transform={`translate(${x} ${y}) rotate(${angle})`} />
);
export const endAngle = (b) => (Math.atan2(b[7] - b[5], b[6] - b[4]) * 180) / Math.PI;

// ---- page view (in-page player): hairline nodes with generous padding, thin edges, tiny arrowheads
export const PageNode = ({ n, v, lit = 1, glow = 0, scale = 1, fontSize, lineH, dim = 1 }) => {
  const t = useSkin();
  const cx = n.x + n.w / 2; const cy = n.y + n.h / 2; const rr = Math.min(v.r, t.radiusPx);
  const shape = (fill, stroke, sw, op = 1) => {
    const c = { fill, stroke, strokeWidth: sw, opacity: op };
    if (n.shape === 'circle') return <ellipse cx={cx} cy={cy} rx={n.w / 2} ry={n.h / 2} {...c} />;
    if (n.shape === 'diamond') return <polygon points={`${cx},${n.y} ${n.x + n.w},${cy} ${cx},${n.y + n.h} ${n.x},${cy}`} strokeLinejoin="round" {...c} />;
    if (n.shape === 'hex') { const k = Math.min(18, n.w * 0.14); return <polygon points={`${n.x + k},${n.y} ${n.x + n.w - k},${n.y} ${n.x + n.w},${cy} ${n.x + n.w - k},${n.y + n.h} ${n.x + k},${n.y + n.h} ${n.x},${cy}`} strokeLinejoin="round" {...c} />; }
    return <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={n.shape === 'pill' ? n.h / 2 : rr} {...c} />;
  };
  const top = cy - (n.lines.length * lineH) / 2 + lineH / 2;
  return (
    <g data-node={n.id} transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-cx} ${-cy})`} opacity={dim}>
      {glow > 0 && shape('none', t.accent, 5, glow * 0.14)}
      {shape(t.card || t.paper, t['line-2'] || t.line, v.sw.node)}
      {shape(t['accent-soft'] || t.card, t['ink-2'] || t.ink, v.sw.lit, lit * 0.85)}
      {glow > 0 && shape('none', t.accent, v.sw.lit, glow * 0.9)}
      <text textAnchor="middle" fontFamily={t.fontBody} fontSize={fontSize} fontWeight={500} fill={t.ink}>
        {n.lines.map((l, i) => <tspan key={i} x={cx} y={baselineOf(top + i * lineH, fontSize)}>{l}</tspan>)}
      </text>
    </g>
  );
};

export const PillLabel = ({ pill, text, v, opacity = 1 }) => {
  const t = useSkin();
  return (
    <g opacity={opacity}>
      <rect x={pill.x} y={pill.y} width={pill.w} height={pill.h} rx={pill.h / 2} fill={t.paper} stroke={t.line} strokeWidth={1} />
      <text x={pill.x + pill.w / 2} y={baselineOf(pill.y + pill.h / 2, 12.5)} textAnchor="middle" fontFamily={t.fontBody} fontSize={12.5} fontWeight={500} fill={t['ink-2'] || t.muted}>{text}</text>
    </g>
  );
};
