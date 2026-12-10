import React from 'react';
import { SkinProvider } from './skin.jsx';
import { Flow } from './templates/Flow.jsx';
import { Compare } from './templates/Compare.jsx';
import { Timeline } from './templates/Timeline.jsx';
import { Architecture } from './templates/Architecture.jsx';
import { Metaphor } from './templates/Metaphor.jsx';

const TEMPLATES = { flow: Flow, compare: Compare, timeline: Timeline, architecture: Architecture, metaphor: Metaphor };

export const Scene = ({ scene, skin, imageDataUrl }) => {
  const T = TEMPLATES[scene.template];
  if (!T) throw new Error(`unknown template ${scene.template}`);
  return (
    <SkinProvider skin={skin} sample={JSON.stringify(scene)}>
      <T scene={scene} imageDataUrl={imageDataUrl} />
    </SkinProvider>
  );
};
