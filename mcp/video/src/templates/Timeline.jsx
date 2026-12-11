import React from 'react';
import { useCurrentFrame } from 'remotion';
import { useSkin } from '../skin-context.jsx';
import { Frame, Title, Captions, StepChip, prog } from '../ui.jsx';
import { LANDSCAPE } from '../lib/view.js';

export const Timeline = ({ scene }) => {
  const t = useSkin(); const frame = useCurrentFrame();
  const { events, baselineY: y0, cardW } = scene;
  const V = scene.view || LANDSCAPE;
  let cur = -1; events.forEach((e, i) => { if (frame >= e.start) cur = i; });
  if (V.page) return <TimelinePage scene={scene} V={V} cur={cur} />;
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
            <g key={i} opacity={p}>
              <line x1={e.x} x2={e.x} y1={y0} y2={up ? y0 - 52 : y0 + 52} stroke={t.accent} strokeWidth={2} />
              <circle cx={e.x} cy={y0} r={isCur ? 13 : 10} fill={isCur ? t.accent : t.paper} stroke={t.accent} strokeWidth={4} />
              <g transform={`translate(0 ${(1 - p) * (up ? 14 : -14)})`}>
                <rect x={cardX} y={cardY} width={cardW} height={h} rx={Math.min(14, t.radiusPx)} fill={t.card || t.paper} stroke={isCur ? t.accent : t.line} strokeWidth={isCur ? 2.5 : 1.5} />
                <text x={cardC} y={cardY + 34} textAnchor="middle" fontFamily={t.fontMono} fontSize={22} fontWeight={600} fill={t.accentText}>{e.when}</text>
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

// The in-page view. Wide: the MP4's horizontal timeline (alternating cards, thin connectors, accent dates, the last card emphasised).
// Narrow: a vertical rail with one card per event. Real pixels; titles wrap, nothing is cut.
const TimelinePage = ({ scene, V, cur }) => {
  const t = useSkin(); const frame = useCurrentFrame();
  const { events, p } = scene; const rr = Math.min(V.r, t.radiusPx);
  const h = scene.mode === 'h';
  const reachedX = cur < 0 ? p.x0 : Math.min(p.x1, events[cur].x);
  const reachedY = cur < 0 ? p.top : events[cur].cardY + events[cur].cardH / 2;
  const card = (e, i, isCur, a, cx0) => {
    const emph = e.last; const stroke = emph || isCur ? t.accent : t.line; const sw = emph ? V.sw.lit : 1;
    const tx = h ? e.cardX + e.cardW / 2 : e.cardX + p.padX; const anchor = h ? 'middle' : 'start';
    return (
      <g transform={`translate(${h ? 0 : (1 - a) * 8} ${h ? (1 - a) * (e.side === 'up' ? 10 : -10) : 0})`}>
        <rect x={e.cardX} y={e.cardY} width={e.cardW} height={e.cardH} rx={rr} fill={emph ? (t['accent-soft'] || t.card) : (t.card || t.paper)} stroke={stroke} strokeWidth={sw} />
        <text x={tx} y={e.cardY + (h ? 12 : 10) + 12} textAnchor={anchor} fontFamily={t.fontBody} fontSize={p.dateSize} fontWeight={600} fill={t.accentText} style={{ fontVariantNumeric: 'tabular-nums', letterSpacing: 0 }}>{e.when}</text>
        {e.pageLines.map((l, k) => <text key={k} x={tx} y={e.cardY + (h ? 12 : 10) + 16 + (h ? 6 : 4) + (k + 0.5) * p.titleSize * 1.3 + p.titleSize * 0.35} textAnchor={anchor} fontFamily={t.fontBody} fontSize={p.titleSize} fontWeight={600} fill={t.ink}>{l}</text>)}
        {(e.detailLines || []).map((l, k) => <text key={'d' + k} x={tx} y={e.cardY + (h ? 12 : 10) + 16 + (h ? 6 : 4) + e.pageLines.length * p.titleSize * 1.3 + 4 + (k + 0.5) * p.dateSize * 1.35 + p.dateSize * 0.35} textAnchor={anchor} fontFamily={t.fontBody} fontSize={p.dateSize} fontWeight={500} fill={t['ink-2'] || t.ink}>{l}</text>)}
      </g>
    );
  };
  return (
    <Frame view={V}>
      <Title lines={scene.titleLines} view={V} width={scene.titleW} />
      {cur >= 0 && <StepChip n={cur + 1} total={events.length} view={V} />}
      <svg width={scene.width} height={scene.height} style={{ position: 'absolute', left: 0, top: 0 }}>
        {h ? (
          <>
            <line x1={p.x0} x2={p.x1} y1={p.baseline} y2={p.baseline} stroke={t['line-2']} strokeWidth={V.sw.edge} strokeLinecap="round" />
            <line x1={p.x0} x2={reachedX} y1={p.baseline} y2={p.baseline} stroke={t.accent} strokeWidth={V.sw.lit} strokeLinecap="round" />
          </>
        ) : (
          <>
            <line x1={p.railX} x2={p.railX} y1={p.top} y2={p.bottom} stroke={t['line-2']} strokeWidth={V.sw.edge} strokeLinecap="round" />
            <line x1={p.railX} x2={p.railX} y1={p.top} y2={reachedY} stroke={t.accent} strokeWidth={V.sw.lit} strokeLinecap="round" />
          </>
        )}
        {events.map((e, i) => {
          const a = prog(frame, e.start, 14); const isCur = i === cur;
          const dotX = h ? e.x : p.railX; const dotY = h ? p.baseline : e.cardY + e.cardH / 2;
          return (
            <g key={i} data-event={i} opacity={a}>
              {h ? <line x1={e.x} x2={e.x} y1={p.baseline} y2={e.side === 'up' ? e.cardY + e.cardH : e.cardY} stroke={t.accent} strokeWidth={1} opacity={0.7} /> : <line x1={p.railX + 6} x2={e.cardX} y1={dotY} y2={dotY} stroke={t.accent} strokeWidth={1} opacity={0.7} />}
              <circle cx={dotX} cy={dotY} r={isCur || e.last ? 6 : 5} fill={isCur || (e.last && frame >= e.start) ? t.accent : t.paper} stroke={t.accent} strokeWidth={1.5} />
              {card(e, i, isCur, a)}
            </g>
          );
        })}
      </svg>
    </Frame>
  );
};
