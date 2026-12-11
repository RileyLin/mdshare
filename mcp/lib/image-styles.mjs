// mcp/lib/image-styles.mjs — shared config for `mdshare-cli image` (images-2026-12-09): style
// prompt + negative prompt + model lives together in ONE file per plan.zh.md's instruction, so
// changing a style's look (or its model, after a price/quality change) is a one-line edit here,
// not a hunt across files. Riley picked the default style via the question card on
// /v/VAfoXL3rFd (samples-receipt.json has the answer): 'ink'. All three styles stay fully
// selectable with an explicit --style; omitting the flag now gets `ink` (DEFAULT_STYLE below).
//
// Model choice per style (chosen 2026-12-09 by generating the same scene on both candidate
// models for every style and comparing output — see projects/mdshare/images-2026-12-09/REPORT.zh.md):
// SD3.5 Large composes the oil and paper scenes better and is ~40% faster; Stable Image Ultra's
// softer, more monochrome wash matches the "hand-drawn ink + one accent" brief better than
// SD3.5's fuller-color output for that one style. Overridable per call with --model.
//
// Default style (Riley's card answer, 2026-12-09, projects/mdshare/images-2026-12-09/DECISIONS.md
// "card on /v/VAfoXL3rFd"): 'ink' (the Anthropic-like hand-drawn line + one warm accent). `--style`
// on `mdshare-cli image` is now optional and falls back to this; oil and paper stay fully
// selectable with an explicit `--style oil|paper`, they are just no longer the thing you get by
// omitting the flag.
export const DEFAULT_STYLE = 'ink';

export const IMAGE_STYLES = {
  oil: {
    label: 'Every 风格：古典油画',
    model: 'stability.sd3-5-large-v1:0',
    promptSuffix: "Classical oil painting in the style of a 19th-century museum portrait: rich color glazing, visible brushstrokes, warm chiaroscuro lighting, painterly textures, canvas grain, dramatic but calm composition. Plain unadorned architecture with no carvings, no engravings, no plaques, no inscriptions anywhere.",
    negativePrompt: "text, letters, words, numbers, writing, typography, watermark, signature, logo, caption, label, carved inscriptions, engraved letters, stone plaques with text, pediment inscriptions, stenciled labels on boxes, printed labels, shipping labels, documents with visible text lines, open books with text, handwriting, printed paper with text lines, newspaper, signage, nameplates, photograph, photo, photorealistic, DSLR photo, realistic skin texture, 35mm lens, bokeh, lens flare, blurry, distorted faces, extra limbs, low quality",
  },
  ink: {
    label: 'Anthropic 风格：手绘线条 + 一种暖色',
    model: 'stability.stable-image-ultra-v1:1',
    promptSuffix: "Editorial hand-drawn ink line illustration on off-white paper: loose confident linework, flat minimal shapes, exactly one warm terracotta-orange accent color and otherwise black ink on cream paper, generous negative space, calm and witty, in the style of a quality research-lab blog illustration.",
    negativePrompt: "text, letters, words, numbers, writing, typography, watermark, signature, logo, caption, label, carved inscriptions, engraved letters, stone plaques with text, pediment inscriptions, stenciled labels on boxes, printed labels, shipping labels, documents with visible text lines, open books with text, handwriting, printed paper with text lines, newspaper, signage, nameplates, photograph, photo, photorealistic, DSLR photo, realistic skin texture, 35mm lens, bokeh, lens flare, blurry, distorted faces, extra limbs, low quality, multiple colors, saturated colors",
  },
  paper: {
    label: 'The Pudding 风格：纸艺拼贴',
    model: 'stability.sd3-5-large-v1:0',
    promptSuffix: "Flat paper-cutout collage illustration in the style of an editorial data-journalism site: layered colored paper shapes with visible torn/cut edges and soft drop shadows, geometric simplified forms, muted editorial color palette, textured paper grain. Surfaces are plain solid colored paper with no printing, no stencils, no marks on them.",
    negativePrompt: "text, letters, words, numbers, writing, typography, watermark, signature, logo, caption, label, carved inscriptions, engraved letters, stone plaques with text, pediment inscriptions, stenciled labels on boxes, printed labels, shipping labels, documents with visible text lines, open books with text, handwriting, printed paper with text lines, newspaper, signage, nameplates, photograph, photo, photorealistic, DSLR photo, realistic skin texture, 35mm lens, bokeh, lens flare, blurry, distorted faces, extra limbs, low quality, photorealistic",
  },
};

// Bedrock's own per-image list price (AWS price list `bedrockfoundationmodels`, published
// 2026-12-08, us-west-2 / us-east-1; projects/mdshare/image-providers-2026-12-10/pricing.md
// section 5): Ultra $0.14, SD3.5 Large $0.08, Core $0.04. The 2026-12-09 constants here (0.08 /
// 0.065 / 0.03) were Stability's OWN page, which is not what Bedrock bills; used only by the
// optional `mdshare-cli image --local-bedrock` path's cost log. Re-check against a real AWS bill.
export const PRICE_PER_IMAGE_USD = {
  'stability.sd3-5-large-v1:0': 0.08,
  'stability.stable-image-ultra-v1:1': 0.14,
  'stability.stable-image-core-v1:1': 0.04,
};

// ---- Server-side generation (server-image-2026-12-11) -----------------------------------------
// The default path is no longer Bedrock from the agent's machine: api/_lib/image-gen.js calls
// OpenAI gpt-image-2 (quality low, 1280x720) through Monid, falling back to Qwen-Image 3.0.
// This file stays the ONE home of the style wording, so the server and the optional local path
// can't drift. gpt-image-2 has no negative-prompt field, so for it the "avoid" list is written
// into the prompt itself (the bake-off winner, image-providers-2026-12-10/scores-v2.md); Qwen
// gets the real `negativePrompt` in its own field AND the same inline wording.
const AVOID_COMMON = 'any text, letters, numbers, words, captions, signs, labels, watermarks, photographic or 3D-render look, gradients';
const SERVER_AVOID = {
  ink: `${AVOID_COMMON}, and any colour other than black ink, cream paper and ONE terracotta-orange accent`,
  oil: `${AVOID_COMMON.replace(', gradients', '')}, a flat vector or cartoon look, and neon or oversaturated colours`,
  paper: `${AVOID_COMMON.replace(', gradients', '')}, printed or stencilled marks on any paper surface, and painted or photographic textures`,
};
const SERVER_TAIL = {
  ink: 'Not a photograph; this must look hand-made / illustrated.',
  oil: 'Not a photograph; this must look hand-painted.',
  paper: 'Not a photograph; this must look hand-cut from paper.',
};

// 16:9 is the default; every size is a multiple of 16 with 655,360-8,294,400 pixels (gpt-image-2's
// rule) and inside Qwen's 512*512-2048*2048 / 1:8-8:1 window, so both providers accept it.
export const ASPECT_SIZES = {
  '16:9': [1280, 720],
  '1:1': [1024, 1024],
  '4:3': [1152, 864],
  '3:4': [864, 1152],
  '9:16': [720, 1280],
};
export const DEFAULT_ASPECT = '16:9';

// The full text prompt the server sends: style suffix + the caller's scene + the avoid clause.
// `scene` must already be validated/trimmed by the caller (api/_lib/image-gen.js cleanScene()).
export function buildImagePrompt(styleName, scene) {
  const style = IMAGE_STYLES[styleName];
  if (!style) throw new Error(`unknown style ${styleName}`);
  const body = String(scene).trim().replace(/[.!?。]+$/, '');
  return `${style.promptSuffix} Scene: ${body}. Strictly avoid: ${SERVER_AVOID[styleName]}. No text, no letters, no numbers, no words anywhere in the image. ${SERVER_TAIL[styleName]}`;
}

// Refuses prompts that ask for actual words/letters DRAWN INSIDE the generated image -- image
// models (this one included) routinely render such text as garbled nonsense, worst of all in
// Chinese, so the one reliable fix is to never ask for it: write the sentence on the mdshare page
// itself (alt text / caption / the surrounding prose) and describe only the VISUAL SCENE here.
// This is a heuristic, not a hard guarantee: it matches common ways of asking for text IN an
// image ("a sign that says ...", "a label reading '...'", "写着/写上/字样是 ..."), and is written to
// NOT match our own style prompts' own "no text, no letters" instructions (those tell the model
// to leave text OUT, which is the opposite request). A prompt that slips through some other
// phrasing may still render garbled text -- `mdshare-cli image` always inspects nothing by itself,
// so an agent calling it must still look at the result before publishing (see public/agents.md).
const TEXT_REQUEST_PATTERNS = [
  /\bthat says\b/i,
  /\breading\s*["“']/i,
  /\bwith the (word|words|text)\s*["“']/i,
  /\bcaption(ed)?\s*["“']/i,
  /\bsign\b[^.]{0,20}\b(says|reads)\b/i,
  /\blabel(ed|led)?\s*["“']/i,
  /\btitle\b[^.]{0,20}\bsays\b/i,
  /\bwrite[s]?\s+the\s+(word|words|text|letters)\b/i,
  /写着["“]/,
  /写上["“]/,
  /字样(是|为)?["“]/,
  /标题(写|是)["“]/,
  /上面写/,
  /题字/,
];

export function requestsTextInImage(prompt) {
  return TEXT_REQUEST_PATTERNS.some((re) => re.test(prompt));
}
