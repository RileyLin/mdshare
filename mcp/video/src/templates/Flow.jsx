import React from 'react';
import { useCurrentFrame, interpolate } from 'remotion';
import { useSkin } from '../skin-context.jsx';
import { Frame, Title, Captions, StepChip, prog, pointAt } from '../ui.jsx';
import { LANDSCAPE } from '../lib/view.js';
import { NodeShape, bez, bezPoint, Arrow, endAngle, PageNode, PillLabel } from '../graph.jsx';

export const Flow = ({ scene }) => {
  const V = scene.view || LANDSCAPE;
  if (V.page) return <FlowPage scene={scene} V={V} />;
  return <FlowWide scene={scene} V={V} />;
};

// The in-page view: real pixels, hairline shapes, routed edges (see lib/layout-page.js).
const FlowPage = ({ scene, V }) => {
  const t = useSkin(); const frame = useCurrentFrame();
  const { layout, steps } = scene;
  const stepIdx = new Map(steps.map((s, i) => [s.node, i]));
  const litAt = (id) => { const s = steps[stepIdx.get(id)]; return s.start + s.travel; };
  const edgeStart = (e) => { const s = steps[stepIdx.get(e.to)]; const sb = steps[stepIdx.get(e.from)]; return e.back || stepIdx.get(e.from) > stepIdx.get(e.to) ? Math.max(s.start, sb.start) + 4 : s.start; };
  let cur = -1; steps.forEach((s, i) => { if (frame >= s.start) cur = i; });
  const inOutro = frame >= scene.outroFrom;
  const caps = steps.map((s) => ({ lines: s.caption, start: s.start }));
  if (scene.outroCaption.length) caps.push({ lines: scene.outroCaption, start: scene.outroFrom + 6 });
  return (
    <Frame view={V}>
      <Title lines={scene.titleLines} view={V} width={scene.titleW} />
      {cur >= 0 && <StepChip n={Math.min(cur + 1, steps.length)} total={steps.length} view={V} />}
      <svg width={scene.width} height={scene.height} style={{ position: 'absolute', left: 0, top: 0 }}>
        {layout.edges.map((e, k) => {
          const start = edgeStart(e); const travel = steps[stepIdx.get(e.to)].travel;
          const p = e.back ? prog(frame, start, 18) : prog(frame, start, Math.max(8, travel));
          return (
            <g key={k} data-edge={`${e.from}>${e.to}`}>
              <path d={e.d} fill="none" stroke={t['line-2']} strokeWidth={V.sw.edge} strokeDasharray={e.dotted ? '4 5' : undefined} strokeLinecap="round" />
              <path d={e.d} fill="none" stroke={t['ink-2'] || t.ink} strokeWidth={V.sw.edge + 0.25} pathLength={1} strokeDasharray="1" strokeDashoffset={1 - p} strokeLinecap="round" opacity={p > 0 ? 1 : 0} />
              <Arrow x={e.end[0]} y={e.end[1]} angle={e.angle} color={p >= 0.98 ? (t['ink-2'] || t.ink) : t['line-2']} size={V.sw.arrow} />
              {e.pill && <PillLabel pill={e.pill} text={e.label} v={V} opacity={0.98} />}
            </g>
          );
        })}
        {layout.nodes.map((n) => {
          const s = steps[stepIdx.get(n.id)]; const at = litAt(n.id);
          const lit = prog(frame, at, 10);
          const pulse = frame >= at ? 1 + 0.03 * Math.sin(prog(frame, at, 14) * Math.PI) : 1;
          const active = frame >= s.start && frame < s.start + scene.stepFrames && !inOutro ? 1 : 0;
          return <PageNode key={n.id} n={n} v={V} lit={lit} glow={active * lit} scale={pulse} fontSize={layout.fontSize} lineH={layout.lineH} dim={0.45 + 0.55 * lit} />;
        })}
        {layout.edges.map((e, k) => {
          const s = steps[stepIdx.get(e.to)];
          if (e.back || !s.edges.includes(k)) return null;
          const q = (frame - s.start) / Math.max(1, s.travel);
          if (q < 0 || q > 1) return null;
          const [x, y] = pointAt(e.pts, prog(frame, s.start, s.travel));
          return (
            <g key={'tok' + k}>
              <circle cx={x} cy={y} r={V.sw.token + 4} fill={t.accent} opacity={0.16} />
              <circle cx={x} cy={y} r={V.sw.token} fill={t.accent} stroke={t.paper} strokeWidth={2} />
            </g>
          );
        })}
      </svg>
      <Captions items={caps} view={V} />
    </Frame>
  );
};

const FlowWide = ({ scene, V }) => {
  const t = useSkin(); const frame = useCurrentFrame();
  const { layout, steps } = scene;
  const nodeById = new Map(layout.nodes.map((n) => [n.id, n]));
  const stepIdx = new Map(steps.map((s, i) => [s.node, i]));
  // when each node is lit / edge drawn
  const litAt = (id) => { const s = steps[stepIdx.get(id)]; return s.start + s.travel; };
  const edgeStart = (e) => { const s = steps[stepIdx.get(e.to)]; const sb = steps[stepIdx.get(e.from)]; return e.back || stepIdx.get(e.from) > stepIdx.get(e.to) ? Math.max(s.start, sb.start) + 4 : s.start; };
  let cur = -1; steps.forEach((s, i) => { if (frame >= s.start) cur = i; });
  const inOutro = frame >= scene.outroFrom;
  const caps = steps.map((s) => ({ lines: s.caption, start: s.start }));
  if (scene.outroCaption.length) caps.push({ lines: scene.outroCaption, start: scene.outroFrom + 6 });
  return (
    <Frame view={V}>
      <Title lines={scene.titleLines} view={V} width={scene.titleW} />
      {cur >= 0 && <StepChip n={Math.min(cur + 1, steps.length)} total={steps.length} view={V} />}
      <svg width={scene.width} height={scene.height} style={{ position: 'absolute', left: 0, top: 0 }}>
        {layout.edges.map((e, k) => {
          const start = edgeStart(e); const travel = steps[stepIdx.get(e.to)].travel;
          const p = e.back ? prog(frame, start, 18) : prog(frame, start, Math.max(8, travel));
          const [mx, my] = e.mid;
          return (
            <g key={k}>
              <path d={bez(e.bez)} fill="none" stroke={t['line-2']} strokeWidth={2.5} strokeDasharray={e.dotted ? '6 6' : undefined} />
              <path d={bez(e.bez)} fill="none" stroke={t.accent} strokeWidth={3.5} pathLength={1} strokeDasharray="1" strokeDashoffset={1 - p} strokeLinecap="round" opacity={p > 0 ? 1 : 0} />
              <Arrow x={e.bez[6]} y={e.bez[7]} angle={endAngle(e.bez)} color={p >= 0.98 ? t.accent : t['line-2']} />
              {e.label && (() => { const fs = Math.max(V.labelMin, layout.fontSize * 0.8); const q = V.portrait ? fs / 18 : 1; return <g opacity={0.95}><rect x={mx - (e.label.length * 8 + 16) * q} y={my - 17 * q} width={(e.label.length * 16 + 32) * q} height={32 * q} rx={14 * q} fill={t.paper} stroke={t.line} /><text x={mx} y={my + 7 * q} textAnchor="middle" fontFamily={t.fontBody} fontSize={fs} fill={t['ink-2']}>{e.label}</text></g>; })()}
            </g>
          );
        })}
        {layout.nodes.map((n) => {
          const s = steps[stepIdx.get(n.id)]; const at = litAt(n.id);
          const lit = prog(frame, at, 10);
          const pulse = frame >= at ? 1 + 0.07 * Math.sin(prog(frame, at, 14) * Math.PI) : 1;
          const active = frame >= s.start && frame < s.start + scene.stepFrames && !inOutro ? 1 : 0;
          const dim = interpolate(lit, [0, 1], [0.5, 1]);
          return <NodeShape key={n.id} n={n} lit={lit} glow={active * lit} scale={pulse} fontSize={layout.fontSize} dim={dim} />;
        })}
        {layout.edges.map((e, k) => {
          const s = steps[stepIdx.get(e.to)];
          if (e.back || !s.edges.includes(k)) return null;
          const q = (frame - s.start) / Math.max(1, s.travel);
          if (q < 0 || q > 1) return null;
          const [x, y] = bezPoint(e.bez, prog(frame, s.start, s.travel));
          return (
            <g key={'tok' + k}>
              <circle cx={x} cy={y} r={17} fill={t.accent} opacity={0.18} />
              <circle cx={x} cy={y} r={9} fill={t.accent} stroke={t.paper} strokeWidth={2.5} />
            </g>
          );
        })}
      </svg>
      <Captions items={caps} view={V} />
    </Frame>
  );
};
