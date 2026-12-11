// :::motion body -> the same spec object `mdshare-cli video --data` takes. Pure ESM, no DOM: used by the
// in-page player island, by the publish-time check (api/_lib/motion-check.js) and by the tests.
import { parseYamlLite, YAMLError } from './yaml-lite.js';
import { buildScene, SpecError, TEMPLATES } from './scene.js';
import { viewFor } from './view.js';

export const MOTION_MAX_BODY = 8000;
export { SpecError, YAMLError, TEMPLATES };
const MEDIA_RE = /^media:([A-Za-z0-9_-]{1,64})$/;

// Does the body look like a Mermaid flowchart (skipping blank lines and %% comments)?
export function looksLikeFlowchart(body) {
  for (const l of String(body).split('\n')) {
    const t = l.trim();
    if (!t || t.startsWith('%%')) continue;
    return /^(flowchart|graph)\b/i.test(t);
  }
  return false;
}

// -> spec object. Throws SpecError / YAMLError (both code 'SPEC') with a readable message.
export function parseMotionSpec(template, body) {
  if (!TEMPLATES.includes(template)) throw new SpecError(`unknown template "${template}"; use one of: ${TEMPLATES.join(', ')}`);
  const text = String(body ?? '');
  if (text.length > MOTION_MAX_BODY) throw new SpecError(`the data is too long (${text.length} characters; the limit is ${MOTION_MAX_BODY})`);
  if (!text.trim()) throw new SpecError(`:::motion ${template} needs data in its body`);
  let spec;
  if (looksLikeFlowchart(text)) {
    if (template !== 'flow') throw new SpecError(`a Mermaid flowchart body only works with ":::motion flow" (this block is "${template}")`);
    spec = { mermaid: text.trim() };
  } else if (/^\s*[{[]/.test(text)) {
    try { spec = JSON.parse(text); } catch (e) { throw new SpecError(`the data is not valid JSON (${String(e.message).slice(0, 80)})`); }
  } else spec = parseYamlLite(text);
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new SpecError('the data must be a map of keys (title, items, nodes ...), not a list or a single value');
  if (template === 'metaphor') {
    if (typeof spec.image !== 'string' || !MEDIA_RE.test(spec.image.trim())) throw new SpecError('metaphor needs "image: media:<id>" (an uploaded image id; `mdshare-cli image` prints one)');
  }
  return spec;
}

// Build the scene for a container width (px). Landscape for wide containers, a real-pixel portrait
// layout for narrow ones. Returns { scene, imageId }. Throws on bad data.
export function buildMotionScene(template, body, containerWidth) {
  const spec = parseMotionSpec(template, body);
  const imageId = template === 'metaphor' ? MEDIA_RE.exec(spec.image.trim())[1] : '';
  let seed = 0; for (const ch of imageId) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const scene = buildScene(template, spec, { view: viewFor(containerWidth), imageSha256: seed.toString(16).padStart(2, '0') });
  return { scene, imageId };
}

// Plain-text rendition of a scene (screen readers + the fallback list): one string per step.
export function transcript(scene) {
  const j = (l) => (l || []).join(' ');
  switch (scene.template) {
    case 'flow': return [...scene.steps.map((s) => s.sr || j(s.caption)), j(scene.outroCaption)].filter(Boolean);
    case 'timeline': return scene.events.map((e) => [e.when, e.title].filter(Boolean).join(': '));
    case 'architecture': return scene.steps.map((s) => s.sr || j(s.caption));
    case 'compare': return scene.items.map((i) => `${i.label}: ${i.display}${i.note ? ` (${i.note})` : ''}`).concat(scene.delta ? [scene.delta.text] : []);
    default: return scene.captions.map((c) => j(c.lines));
  }
}
