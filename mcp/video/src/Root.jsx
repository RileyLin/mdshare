import React from 'react';
import { Composition } from 'remotion';
import { Scene } from './Scene.jsx';

// One composition for every template: the scene (built in Node, see lib/scene.js) says which
// template to draw and how long it lasts. render.mjs passes {scene, skin, imageDataUrl}.
const placeholder = { template: 'flow', fps: 30, width: 1280, height: 720, durationInFrames: 30, steps: [], layout: { nodes: [], edges: [] } };

export const Root = () => (
  <Composition
    id="mdshare"
    component={Scene}
    durationInFrames={30}
    fps={30}
    width={1280}
    height={720}
    defaultProps={{ scene: placeholder, skin: { site: '', base: 'warm', theme: 'light' }, imageDataUrl: '' }}
    calculateMetadata={({ props }) => ({
      durationInFrames: props.scene.durationInFrames,
      fps: props.scene.fps,
      width: props.scene.width,
      height: props.scene.height,
    })}
  />
);
