import React from 'react';
import { AbsoluteFill, Img, useCurrentFrame } from 'remotion';
import { useSkin } from '../skin-context.jsx';
import { Frame, Title, prog } from '../ui.jsx';
import { LANDSCAPE } from '../lib/view.js';

export const Metaphor = ({ scene, imageDataUrl }) => {
  const t = useSkin(); const frame = useCurrentFrame();
  const V = scene.view || LANDSCAPE;
  const kb = scene.kenBurns; const p = frame / Math.max(1, scene.durationInFrames - 1);
  const s = kb.scaleFrom + (kb.scaleTo - kb.scaleFrom) * p;
  let idx = 0; scene.captions.forEach((c, i) => { if (frame >= c.start) idx = i; });
  const c = scene.captions[idx]; const a = prog(frame, c.start, 14) * (1 - prog(frame, c.end - 10, 10) * (idx < scene.captions.length - 1 ? 1 : 0));
  return (
    <Frame view={V}>
      <AbsoluteFill style={{ overflow: 'hidden' }}>
        <Img src={imageDataUrl} style={{ width: '100%', height: '100%', objectFit: 'cover', transform: `scale(${s}) translate(${kb.panX * p}px, ${kb.panY * p}px)` }} />
      </AbsoluteFill>
      <AbsoluteFill style={{ background: `linear-gradient(to top, color-mix(in oklab, ${t.ink} 94%, transparent) 0%, color-mix(in oklab, ${t.ink} 55%, transparent) 26%, transparent 52%)` }} />
      {scene.titleLines.length > 0 && <AbsoluteFill style={{ background: `linear-gradient(to bottom, color-mix(in oklab, ${t.ink} 78%, transparent) 0%, transparent 24%)` }} />}
      <Title lines={scene.titleLines} view={V} width={scene.titleW} color={t.paper} shadow="0 1px 14px rgba(0,0,0,.45)" />
      <div style={{ position: 'absolute', left: V.page ? V.pad : 80, right: V.page ? V.pad : 80, bottom: V.page ? V.pad - 2 : 56, textAlign: 'center', color: t.paper, fontFamily: t.fontBody, fontSize: V.page ? V.capSize + 2 : 38, fontWeight: 500, lineHeight: 1.35, opacity: a, transform: `translateY(${(1 - a) * 12}px)`, textShadow: '0 1px 12px rgba(0,0,0,.35)' }}>
        {c.lines.map((l, i) => <div key={i}>{l}</div>)}
      </div>
    </Frame>
  );
};
