import React from 'react';
import { useCurrentFrame } from 'remotion';
import { useSkin } from '../skin-context.jsx';
import { Frame, Title, Captions, prog } from '../ui.jsx';
import { LANDSCAPE } from '../lib/view.js';
import { formatValue } from '../lib/format.js';

export const Compare = ({ scene }) => {
  const t = useSkin(); const frame = useCurrentFrame();
  const V = scene.view || LANDSCAPE;
  if (V.portrait) return <ComparePortrait scene={scene} V={V} />;
  const n = scene.items.length;
  const top = scene.titleLines.length ? 150 : 90; const base = scene.caption.length ? 470 : 540; const maxH = base - top - 56;
  const slot = Math.min(260, 860 / n); const barW = Math.min(150, slot * 0.62);
  const x0 = (scene.width - slot * n) / 2 - (scene.delta ? 70 : 0);
  return (
    <Frame>
      <Title lines={scene.titleLines} />
      <svg width={scene.width} height={scene.height} style={{ position: 'absolute', left: 0, top: 0 }}>
        <line x1={x0 - 20} x2={x0 + slot * n + 20} y1={base} y2={base} stroke={t['line-2']} strokeWidth={2} />
        {scene.items.map((it, i) => {
          const g = prog(frame, it.start, it.grow);
          const h = Math.max(it.value > 0 ? 3 : 0, (it.value / scene.max) * maxH * g);
          const cx = x0 + slot * i + slot / 2; const fill = it.highlight ? t.accent : t['ink-4'] || t.line;
          const shown = formatValue(it.value * g, scene.fmt);
          return (
            <g key={i} opacity={prog(frame, it.start, 8)}>
              <rect x={cx - barW / 2} y={base - h} width={barW} height={h} rx={Math.min(10, t.radiusPx)} fill={fill} opacity={it.highlight ? 1 : 0.85} />
              <text x={cx} y={base - h - 16} textAnchor="middle" fontFamily={t.fontHead} fontSize={52} fontWeight={700} fill={it.highlight ? t.accentText : t.ink}>{shown}</text>
              {it.labelLines.map((l, k) => <text key={k} x={cx} y={base + 38 + k * 32} textAnchor="middle" fontFamily={t.fontBody} fontSize={26} fontWeight={600} fill={t.ink}>{l}</text>)}
              {it.note && <text x={cx} y={base + 38 + it.labelLines.length * 32 + 4} textAnchor="middle" fontFamily={t.fontBody} fontSize={20} fill={t.muted}>{it.note}</text>}
            </g>
          );
        })}
        {scene.delta && (() => {
          const p = prog(frame, scene.delta.start, 16); const cx = x0 + slot * n + 110; const col = scene.delta.good ? t.okText : t.badText;
          return (
            <g opacity={p} transform={`translate(${cx} ${base - 180 - (1 - p) * -14})`}>
              <rect x={-92} y={-44} width={184} height={88} rx={44} fill={t['accent-soft'] || t.card} stroke={col} strokeWidth={3} />
              <text textAnchor="middle" y={18} fontFamily={t.fontHead} fontSize={50} fontWeight={700} fill={col}>{scene.delta.text}</text>
            </g>
          );
        })()}
      </svg>
      {scene.source && <div style={{ position: 'absolute', right: 64, top: 52, fontSize: 20, color: t.muted, fontFamily: t.fontMono }}>{scene.source}</div>}
      {scene.caption.length > 0 && <Captions items={[{ lines: scene.caption, start: scene.captionFrom }]} />}
    </Frame>
  );
};

// Narrow container: real-pixel text, bars in a short chart, the delta pill above them.
const ComparePortrait = ({ scene, V }) => {
  const t = useSkin(); const frame = useCurrentFrame();
  const { base, maxH, slot, barW, x0, deltaY, numSize, labelSize, noteSize } = scene.p;
  const n = scene.items.length;
  return (
    <Frame view={V}>
      <Title lines={scene.titleLines} view={V} />
      <svg width={scene.width} height={scene.height} style={{ position: 'absolute', left: 0, top: 0 }}>
        <line x1={x0 - 8} x2={x0 + slot * n + 8} y1={base} y2={base} stroke={t['line-2']} strokeWidth={2} />
        {scene.items.map((it, i) => {
          const g = prog(frame, it.start, it.grow);
          const h = Math.max(it.value > 0 ? 3 : 0, (it.value / scene.max) * maxH * g);
          const cx = x0 + slot * i + slot / 2; const fill = it.highlight ? t.accent : t['ink-4'] || t.line;
          const shown = formatValue(it.value * g, scene.fmt);
          return (
            <g key={i} opacity={prog(frame, it.start, 8)}>
              <rect x={cx - barW / 2} y={base - h} width={barW} height={h} rx={Math.min(6, t.radiusPx)} fill={fill} opacity={it.highlight ? 1 : 0.85} />
              <text x={cx} y={base - h - 8} textAnchor="middle" fontFamily={t.fontHead} fontSize={numSize} fontWeight={700} fill={it.highlight ? t.accentText : t.ink}>{shown}</text>
              {it.labelLines.map((l, k) => <text key={k} x={cx} y={base + 22 + k * 19} textAnchor="middle" fontFamily={t.fontBody} fontSize={labelSize} fontWeight={600} fill={t.ink}>{l}</text>)}
              {it.note && <text x={cx} y={base + 22 + it.labelLines.length * 19} textAnchor="middle" fontFamily={t.fontBody} fontSize={noteSize} fill={t.muted}>{it.note}</text>}
            </g>
          );
        })}
        {scene.delta && (() => {
          const p = prog(frame, scene.delta.start, 16); const col = scene.delta.good ? t.okText : t.badText;
          return (
            <g opacity={p} transform={`translate(${scene.width / 2} ${deltaY + (1 - p) * 8})`}>
              <rect x={-52} y={-22} width={104} height={44} rx={22} fill={t['accent-soft'] || t.card} stroke={col} strokeWidth={2} />
              <text textAnchor="middle" y={9} fontFamily={t.fontHead} fontSize={24} fontWeight={700} fill={col}>{scene.delta.text}</text>
            </g>
          );
        })()}
      </svg>
      {scene.caption.length > 0 && <Captions items={[{ lines: scene.caption, start: scene.captionFrom }]} view={V} />}
    </Frame>
  );
};
