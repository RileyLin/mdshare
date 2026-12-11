import React from 'react';
import { SkinProvider } from './skin.jsx';
import { TEMPLATE_COMPONENTS as TEMPLATES } from './Templates.jsx';

export const Scene = ({ scene, skin, imageDataUrl }) => {
  const T = TEMPLATES[scene.template];
  if (!T) throw new Error(`unknown template ${scene.template}`);
  return (
    <SkinProvider skin={skin} sample={JSON.stringify(scene)}>
      <T scene={scene} imageDataUrl={imageDataUrl} />
    </SkinProvider>
  );
};
