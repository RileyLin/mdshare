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

// Verified live 2026-12-09 against https://docs.stability.ai/pricing (1 credit = $0.01; SD3.5
// Large = 6.5 credits; Stable Image Ultra = 8 credits; Stable Image Core = 3 credits). AWS
// Bedrock's own public pricing page (aws.amazon.com/bedrock/pricing) does not list a per-image
// price for these specific models at all even though Bedrock can still invoke them (checked live
// the same day) -- Stability's own page is the best available source for what Bedrock actually
// bills, since Bedrock has never been observed charging a markup over the provider's own price
// for a third-party model. Re-verify both pages if a bill ever looks off.
export const PRICE_PER_IMAGE_USD = {
  'stability.sd3-5-large-v1:0': 0.065,
  'stability.stable-image-ultra-v1:1': 0.08,
  'stability.stable-image-core-v1:1': 0.03,
};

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
