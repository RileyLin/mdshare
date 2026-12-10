import React from 'react';
import { useCurrentFrame } from 'remotion';
import { useSkin } from '../skin.jsx';
import { Frame, Title, Captions, StepChip, prog } from '../ui.jsx';

export const Timeline = ({ scene }) => {
  const t = useSkin(); const frame = useCurrentFrame();
  const { events, baselineY: y0, cardW } = scene;
  let cur = -1; events.forEach((e, i) => { if (frame >= e.start) cur = i; });
  const lineEnd = cur < 0 ? 90 : 90 + (events[cur].x - 90 + 60) * prog(frame, events[cur].start - 14, 24);
  const reached = cur < 0 ? 90 : Math.max(90, Math.min(events[cur].x, lineEnd));
  return (
    <Frame>
      <Title lines={scene.titleLines} />
      {cur >= 0 && <StepChip n={cur + 1} total={events.length} />}
      <svg width={scene.width} height={scene.height} style={{ position: 'absolute', left: 0, top: 0 }}>
        <line x1={90} x2={1190} y1={y0} y2={y0} stroke={t['line-2']} strokeWidth={3} strokeLinecap="round" />
        <line x1={90} x2={reached} y1={y0} y2={y0} stroke={t.accent} strokeWidth={4} strokeLinecap="round" />
        {events.map((e, i) => {
          const p = prog(frame, e.start, 14); const isCur = i === cur;
          const up = e.side === 'up'; const h = 18 + 33 * e.titleLines.length + 40;
          const cardY = up ? y0 - 52 - h : y0 + 52;
          const cardX = Math.max(24, Math.min(scene.width - 24 - cardW, e.x - cardW / 2)); const cardC = cardX + cardW / 2;
          return (
            <g key={i} opacity={p * (isCur ? 1 : 0.78)}>
              <line x1={e.x} x2={e.x} y1={y0} y2={up ? y0 - 52 : y0 + 52} stroke={t.accent} strokeWidth={2} />
              <circle cx={e.x} cy={y0} r={isCur ? 13 : 10} fill={isCur ? t.accent : t.paper} stroke={t.accent} strokeWidth={4} />
              <g transform={`translate(0 ${(1 - p) * (up ? 14 : -14)})`}>
                <rect x={cardX} y={cardY} width={cardW} height={h} rx={Math.min(14, t.radiusPx)} fill={t.card || t.paper} stroke={isCur ? t.accent : t.line} strokeWidth={isCur ? 2.5 : 1.5} />
                <text x={cardC} y={cardY + 34} textAnchor="middle" fontFamily={t.fontMono} fontSize={22} fontWeight={600} fill={t['accent-ink'] || t.accent}>{e.when}</text>
                {e.titleLines.map((l, k) => <text key={k} x={cardC} y={cardY + 70 + k * 33} textAnchor="middle" fontFamily={t.fontBody} fontSize={26} fontWeight={600} fill={t.ink}>{l}</text>)}
              </g>
            </g>
          );
        })}
      </svg>
      <Captions items={events.map((e) => ({ lines: e.caption, start: e.start }))} />
    </Frame>
  );
};
