import React from 'react';
import { useCurrentFrame } from 'remotion';
import { useSkin } from '../skin-context.jsx';
import { Frame, Title, Captions, StepChip, prog, pointAt, baselineOf } from '../ui.jsx';
import { LANDSCAPE } from '../lib/view.js';
import { NodeShape, Arrow, PageNode } from '../graph.jsx';

export const Architecture = ({ scene }) => {
  const V = scene.view || LANDSCAPE;
  return V.page ? <ArchPage scene={scene} V={V} /> : <ArchWide scene={scene} V={V} />;
};

const ArchPage = ({ scene, V }) => {
  const t = useSkin(); const frame = useCurrentFrame();
  const { layout, lines, steps } = scene;
  let cur = -1; steps.forEach((s, i) => { if (frame >= s.start) cur = i; });
  const travelF = Math.round(scene.stepFrames * 0.6);
  const arrived = (id) => steps.reduce((best, s) => (s.to === id && frame >= s.start + travelF ? Math.max(best, s.start + travelF) : best), -1);
  return (
    <Frame view={V}>
      <Title lines={scene.titleLines} view={V} width={scene.titleW} />
      {cur >= 0 && <StepChip n={cur + 1} total={steps.length} view={V} />}
      <svg width={scene.width} height={scene.height} style={{ position: 'absolute', left: 0, top: 0 }}>
        {lines.map((l, i) => {
          const used = steps.filter((s) => s.line === i); const first = used[0] ? used[0].start : 1e9;
          const p = prog(frame, first, 12); const dash = l.reply ? '4 4' : undefined;
          return (
            <g key={i} data-edge={`${l.from}>${l.to}`}>
              <path d={l.d} fill="none" stroke={t['line-2']} strokeWidth={V.sw.edge} strokeDasharray={dash} strokeLinecap="round" />
              <path d={l.d} fill="none" stroke={t['ink-2'] || t.ink} strokeWidth={V.sw.edge + 0.25} opacity={p} strokeDasharray={dash} strokeLinecap="round" />
              <Arrow x={l.end[0]} y={l.end[1]} angle={l.angle} color={p > 0.9 ? (t['ink-2'] || t.ink) : t['line-2']} size={V.sw.arrow} />
            </g>
          );
        })}
        {layout.nodes.map((n) => {
          const at = arrived(n.id); const pulse = at >= 0 ? Math.max(0, 1 - (frame - at) / 18) : 0;
          return <PageNode key={n.id} n={n} v={V} lit={at >= 0 ? 1 : 0} glow={pulse} scale={1 + 0.03 * pulse} fontSize={layout.fontSize} lineH={layout.lineH} />;
        })}
        {steps.map((s, i) => {
          const q = (frame - s.start) / travelF; if (q < 0 || q > 1.15) return null;
          const l = lines[s.line]; const [x, y] = pointAt(l.pts, prog(frame, s.start, travelF));
          const fade = q > 1 ? 1 - (q - 1) / 0.15 : 1; const w = s.pill ? s.pill.w : 20; const h = 22;
          return (
            <g key={i} opacity={fade}>
              <rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={h / 2} fill={s.reply ? t.ok || t.accent : t.accent} stroke={t.paper} strokeWidth={2} />
              {s.label && <text x={x} y={baselineOf(y, 12)} textAnchor="middle" fontFamily={t.fontMono} fontSize={12} fontWeight={600} fill={s.reply ? t.onOk : t.onAccent}>{s.label}</text>}
            </g>
          );
        })}
      </svg>
      <Captions items={steps.map((s) => ({ lines: s.caption, start: s.start }))} view={V} />
    </Frame>
  );
};

const ArchWide = ({ scene, V }) => {
  const t = useSkin(); const frame = useCurrentFrame();
  const { layout, lines, steps } = scene;
  let cur = -1; steps.forEach((s, i) => { if (frame >= s.start) cur = i; });
  const travelF = Math.round(scene.stepFrames * 0.6);
  const arrived = (id) => steps.reduce((best, s) => (s.to === id && frame >= s.start + travelF ? Math.max(best, s.start + travelF) : best), -1);
  return (
    <Frame view={V}>
      <Title lines={scene.titleLines} view={V} width={scene.titleW} />
      {cur >= 0 && <StepChip n={cur + 1} total={steps.length} view={V} />}
      <svg width={scene.width} height={scene.height} style={{ position: 'absolute', left: 0, top: 0 }}>
        {lines.map((l, i) => {
          const used = steps.filter((s) => s.line === i); const first = used[0] ? used[0].start : 1e9;
          const p = prog(frame, first, 12);
          const ang = (Math.atan2(l.p[3] - l.p[1], l.p[2] - l.p[0]) * 180) / Math.PI;
          return (
            <g key={i}>
              <line x1={l.p[0]} y1={l.p[1]} x2={l.p[2]} y2={l.p[3]} stroke={t['line-2']} strokeWidth={2.5} strokeDasharray={l.reply ? '7 7' : undefined} />
              <line x1={l.p[0]} y1={l.p[1]} x2={l.p[2]} y2={l.p[3]} stroke={t.accent} strokeWidth={3.5} opacity={p} strokeDasharray={l.reply ? '7 7' : undefined} />
              <Arrow x={l.p[2]} y={l.p[3]} angle={ang} color={p > 0.9 ? t.accent : t['line-2']} />
            </g>
          );
        })}
        {layout.nodes.map((n) => {
          const at = arrived(n.id); const pulse = at >= 0 ? Math.max(0, 1 - (frame - at) / 18) : 0;
          return <NodeShape key={n.id} n={n} lit={at >= 0 ? 1 : 0} glow={pulse} scale={1 + 0.06 * pulse} fontSize={layout.fontSize} dim={1} />;
        })}
        {steps.map((s, i) => {
          const q = (frame - s.start) / travelF; if (q < 0 || q > 1.15) return null;
          const l = lines[s.line]; const e = prog(frame, s.start, travelF);
          const x = l.p[0] + (l.p[2] - l.p[0]) * e; const y = l.p[1] + (l.p[3] - l.p[1]) * e;
          const fade = q > 1 ? 1 - (q - 1) / 0.15 : 1;
          const pk = V.portrait ? 0.66 : 1; const w = Math.max(30 * pk, ((s.label || '').length * 12 + 26) * pk);
          return (
            <g key={i} opacity={fade}>
              <rect x={x - w / 2} y={y - 18 * pk} width={w} height={36 * pk} rx={18 * pk} fill={s.reply ? t['ok'] || t.accent : t.accent} stroke={t.paper} strokeWidth={3} />
              {s.label && <text x={x} y={y + 6 * pk} textAnchor="middle" fontFamily={t.fontMono} fontSize={19 * pk} fontWeight={600} fill={s.reply ? t.onOk : t.onAccent}>{s.label}</text>}
            </g>
          );
        })}
      </svg>
      <Captions items={steps.map((s) => ({ lines: s.caption, start: s.start }))} view={V} />
    </Frame>
  );
};
