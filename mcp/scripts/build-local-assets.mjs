#!/usr/bin/env node
// mcp/scripts/build-local-assets.mjs — runs at `npm run build` / `npm run prepack` time (BEFORE
// `npm pack`/`npm publish`), never at install/run time. It copies the EXACT bytes of the files
// the live reading page (api/render.js's docPage()) already serves for a reader — the real
// renderer, skins, blocks, Signature A, contract, marked/DOMPurify/highlight/mermaid — out of
// this monorepo's public/ and api/_lib/ into mcp/dist/local-assets/, so `mdshare render` can ship
// them inside the published npm tarball (dist/ is already in package.json's "files").
//
// This script does NOT change a single byte of any renderer file: it reads them verbatim and
// writes them back out under a new path. The one file it photocopies with a derived name is
// api/_lib/lint.js, included verbatim too (it already has zero npm dependencies — see its own
// header) so `mdshare lint` prints EXACTLY the same `checks` shape api/share.js already returns
// in a publish receipt (tests/local-render-assets.test.mjs pins this byte-for-byte).
//
// Local mode deliberately leaves OUT (api/render.js's own reader script/CSS list, minus):
//   - cjk-fonts.css          -- multi-MB self-hosted CJK webfonts; local mode uses system fonts
//                                for CJK on purpose (the local.zh.md decision doc's own example:
//                                "中文字体用系统自带的，所以不用多带几 MB 的字体文件").
//   - reading-modes.css/.js  -- 概念图/考考我 (concept map / quiz me): AI-generated, server-only.
//   - inline-cards.css/.js   -- "Explain here" inline AI answers: server-only (calls a model).
//   - restyle.js             -- the Aa menu's "Restyle…" AI skin generator: server-only (fetch).
//   - labels.generated.js, loop.js, question-cards.js -- the owner's server-backed feedback/
//     quick-label/tap-to-answer loop (POSTs to /api/doc). Local export has no server to post to.
// Kept in (same reader list, identical bytes): marked, purify, contract.generated.js,
// question-blocks.js (the pure :::question*/:::question-multi parser — used for the read-only
// card + the new, local-only "copy my answers" feature), render.js, app.js, skins.js, blocks.js,
// wow-signature.js, mdshare.css, skins.css, skins2.css, variants.css, blocks.css, wow.css.
// highlight.js and mermaid.js are copied too, but `mdshare render` only INLINES them into a given
// document's HTML when that document actually uses a code block / a ```mermaid block (see
// local-render.mjs's needsHighlight()/needsMermaid()) — most text docs ship with neither.
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MCP_DIR = fileURLToPath(new URL('..', import.meta.url));
const APP_ROOT = join(MCP_DIR, '..'); // mcp/ is a subdirectory of the app repo root
const OUT_DIR = join(MCP_DIR, 'dist', 'local-assets');

function readApp(relPath) {
  return readFileSync(join(APP_ROOT, relPath), 'utf8');
}

// skins.css/skins2.css self-host several Latin webfonts (public/fonts/*.woff2, SIL OFL) for the
// Studio/Editorial/etc. skins -- the DEFAULT skin's own fonts ('DM Sans'/'Instrument Serif') have
// NO @font-face at all (they come from a Google Fonts <link> api/_lib/ui.js's head() adds for the
// hosted page, which local-render.mjs deliberately never emits), so they already fall through to
// the next name in the --sans/--serif stack with zero network attempt -- nothing to do for those.
// For fonts that DO self-host a real file: the task's rule ("inline the subset only if it is
// under about 60 KB, otherwise use a system serif stack") applied uniformly to every self-hosted
// Latin font here, serif or not, for one consistent, auditable rule instead of a per-family
// judgment call. Below ~60KB: base64-inline the exact bytes (byte-identical font, zero network).
// At or above it: delete the WHOLE @font-face block, so that font-family name can never resolve
// locally (no font on the system is really named 'Fraunces') and the browser moves on to the
// next stack entry -- which is always, eventually, a real system font (Georgia/system-ui/etc) --
// with zero network attempt either way. CJK webfonts never reach this function at all: cjk-fonts.
// css is excluded from CSS_FILES entirely (see this file's header comment).
const INLINE_FONT_BUDGET_BYTES = 60 * 1024;
function inlineOrDropSelfHostedFonts(css) {
  let inlined = 0, inlinedBytes = 0, dropped = 0, droppedBytes = 0;
  const out = css.replace(/@font-face\s*\{[^}]*\}/g, (block) => {
    const m = /url\(['"]?(\/fonts\/[^'")\s]+\.woff2)['"]?\)/.exec(block);
    if (!m) return block; // not a self-hosted woff2 @font-face (shouldn't happen for these files, but never touch anything this function doesn't recognise)
    const fontPath = m[1];
    let bytes;
    try { bytes = readFileSync(join(APP_ROOT, 'public', fontPath)); } catch { return block; } // file genuinely missing -- leave the rule as authored rather than guess
    if (bytes.length < INLINE_FONT_BUDGET_BYTES) {
      inlined++; inlinedBytes += bytes.length;
      const dataUri = `data:font/woff2;base64,${bytes.toString('base64')}`;
      return block.replace(m[0], `url(${dataUri})`);
    }
    dropped++; droppedBytes += bytes.length;
    return `/* dropped: ${fontPath} (${bytes.length} bytes, over the ${INLINE_FONT_BUDGET_BYTES}B local-export inline budget) -- this font-family name now falls through to the next entry in its --sans/--serif/--mono stack (a real system font), with zero network attempt. */`;
  });
  console.log(`[build-local-assets] fonts: inlined ${inlined} (${inlinedBytes} bytes) under ${INLINE_FONT_BUDGET_BYTES}B each, dropped ${dropped} (${droppedBytes} bytes total) over budget -- system-font fallback for those`);
  return out;
}

// CSS actually loaded by api/_lib/ui.js's head() for a reader page, minus cjk-fonts.css,
// reading-modes.css and inline-cards.css (see header comment above for why).
const CSS_FILES = [
  'public/assets/mdshare.css',
  'public/assets/skins.css',
  'public/assets/skins2.css',
  'public/assets/variants.css',
  'public/assets/blocks.css',
  'public/assets/wow.css',
];

// JS loaded by api/render.js's docPage() scripts(['marked','purify','hljs','contract','qblocks',
// 'render','app','skins','restyle','modes','cards','blocks','wow']) for a READER (owner=false),
// minus 'hljs' (conditional, see above), 'restyle', 'modes' (reading-modes.js) and 'cards'
// (inline-cards.js). Order matters: render.js/skins.js/blocks.js/wow-signature.js all read
// window.MDShareContract / window.MDShareQuestionBlocks, so 'contract' and 'qblocks' must load
// first, exactly like production's own scripts() list order.
const ALWAYS_JS = [
  ['vendor-marked', 'public/vendor/marked-12.0.2.min.js'],
  ['vendor-purify', 'public/vendor/purify-3.4.18.min.js'],
  ['contract', 'public/assets/contract.generated.js'],
  ['qblocks', 'public/assets/question-blocks.js'],
  ['render', 'public/assets/render.js'],
  ['app', 'public/assets/app.js'],
  ['skins', 'public/assets/skins.js'],
  ['blocks', 'public/assets/blocks.js'],
  ['wow', 'public/assets/wow-signature.js'],
];
// Conditional: only inlined into a given document's HTML when that document needs them
// (local-render.mjs's needsHighlight()/needsMermaid()) — most text docs ship with neither, which
// is most of how this stays under the ~500KB target for a typical document.
const CONDITIONAL_JS = [
  ['vendor-hljs', 'public/vendor/highlight-11.9.0.min.js'],
  ['vendor-mermaid', 'public/vendor/mermaid-11.17.2.min.js'],
  // :::motion player island (motion-block-2026-12-10): inlined only into a document that has a :::motion block.
  ['vendor-motion', 'public/vendor/motion-island-1.js'],
];

function main() {
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });

  const manifest = { css: {}, js: {}, builtAt: new Date().toISOString() };

  let cssCombined = '';
  for (const rel of CSS_FILES) {
    const text = readApp(rel);
    cssCombined += `/* ---- ${rel} ---- */\n${text}\n`;
  }
  cssCombined = inlineOrDropSelfHostedFonts(cssCombined);
  writeFileSync(join(OUT_DIR, 'bundle.css'), cssCombined);
  manifest.css.bundle = { bytes: Buffer.byteLength(cssCombined, 'utf8'), sources: CSS_FILES };

  for (const [name, rel] of [...ALWAYS_JS, ...CONDITIONAL_JS]) {
    const text = readApp(rel);
    const fileName = `${name}.js`;
    writeFileSync(join(OUT_DIR, fileName), text);
    manifest.js[name] = { bytes: Buffer.byteLength(text, 'utf8'), source: rel, file: fileName };
  }

  // lint.js: zero-dependency, exported verbatim so `mdshare lint` and `mdshare render`'s own
  // warning summary are byte-identical in behaviour to api/share.js's publish-receipt `checks`.
  const lintSrc = readApp('api/_lib/lint.js');
  writeFileSync(join(OUT_DIR, 'lint.mjs'), lintSrc);
  manifest.lint = { bytes: Buffer.byteLength(lintSrc, 'utf8'), source: 'api/_lib/lint.js' };

  // choose.js (choose-guide-2026-12-11): the "which block?" advisor behind `mdshare doctor`; also zero-dependency.
  const chooseSrc = readApp('api/_lib/choose.js');
  writeFileSync(join(OUT_DIR, 'choose.mjs'), chooseSrc);
  manifest.choose = { bytes: Buffer.byteLength(chooseSrc, 'utf8'), source: 'api/_lib/choose.js' };

  // The writing-rules skill bundle for `mdshare init-skill` (generic, non-personal house
  // conventions only — see build-writing-skill.mjs for exactly which sources feed this and why
  // Riley's private rulebook is never one of them).
  mkdirSync(join(OUT_DIR, 'skill'), { recursive: true });
  const skillMd = buildWritingSkillMd();
  writeFileSync(join(OUT_DIR, 'skill', 'SKILL.md'), skillMd);
  manifest.skill = { bytes: Buffer.byteLength(skillMd, 'utf8') };

  writeFileSync(join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));

  const totalAlways = CSS_FILES.length + ALWAYS_JS.length;
  console.log(`[build-local-assets] wrote ${totalAlways} always-on files + ${CONDITIONAL_JS.length} conditional + lint.mjs + skill/SKILL.md to ${OUT_DIR}`);
}

// Builds the generic, non-personal "how to write a good mdshare document" skill bundle from
// THIS REPO's own public docs (guide.md: the formatting/syntax reference; agents.md: trimmed to
// the generic "write for a reader, not a wall of chat text" + question-card conventions) --
// never from projects/mdshare/rulebook/RULEBOOK.md (Riley's own, private, correction-derived
// rulebook), which this script never reads. See AGENTS.md task note: "Use the generic,
// non-personal rules ... NOT Riley's private rulebook."
function buildWritingSkillMd() {
  const guide = readApp('public/guide.md');
  // Pull just the "Automatic formatting" bullets + the block-name list out of guide.md, instead
  // of inlining the whole 650-line syntax reference (most of it is before/after examples a human
  // reads in a browser, not something an agent needs duplicated into its own skill file).
  const autoSection = (guide.match(/## Automatic formatting\n([\s\S]*?)\n## /) || [, ''])[1].trim();
  return `---
name: mdshare-writing
description: "Generic, non-personal mdshare writing + formatting conventions, bundled with the mdshare npm package's local export (\`mdshare init-skill\`). Polish Markdown with these rules BEFORE running \`npx mdshare render\`, so the exported HTML looks right without a server."
---

# mdshare writing conventions (local export)

This is the mdshare package's own house style for Markdown it renders — generic rules every
document benefits from, not any one person's private corrections. Apply these BEFORE calling
\`npx mdshare render <file>\`.

## Writing quality

- Lead with the concrete example or the conclusion, not a wind-up. Put the one-line answer first;
  explain why after.
- Explain every acronym and uncommon abbreviation on first use.
- Short paragraphs, plain words. Prefer a list or a table over a paragraph of enumerated clauses.
- No AI voice: no "In today's fast-paced world...", no hedge-everything, no restating the question
  before answering it. Write like a specific person telling a specific other person something
  they need.
- One idea per heading section; a reader should be able to read just the headings and the bold
  lead-ins and get the gist.

## Formatting mdshare understands automatically (no special syntax needed)

${autoSection}

## Blocks worth knowing (write the Markdown; \`mdshare render\` shows them exactly as the
hosted reading page would)

- \`:::summary\`, \`:::stats\`, \`:::steps\`, \`:::compare\`, \`:::cards\`, \`:::tabs\`,
  \`:::note\`/\`:::tip\`/\`:::warning\`/\`:::important\`/\`:::caution\`, \`:::table\`
- \`:::scrolly\`, \`:::stat\`, \`:::before-after\`, \`:::gallery\`, \`:::video\` — see \`mdshare
  render --help\` and the hosted \`/guide\` page for exact syntax.
- \`:::question\` / \`:::question-multi\` / \`:::question-text\` — ask the reader something and
  let them tap through it later (read-only once rendered locally; \`mdshare render\`'s exported
  HTML adds a "copy my answers" button so a reader can paste their picks back to you).
- A \`\`\`mermaid fenced code block draws a real diagram (flowchart, sequence, etc.) — only
  included in the exported HTML's size when a document actually uses one.

## Before you publish or export

1. Run \`npx mdshare lint <file>\` — same checks a hosted publish receipt shows (empty tables,
   unclosed blocks, a redacted-looking placeholder, a localhost/file: link a reader can't open).
2. Fix every \`warn\`-severity item; \`info\` ones are optional polish.
3. Then \`npx mdshare render <file> -o <file>.html\`.

## Never

- Never leave a secret, token, or \`[REDACTED]\`-looking placeholder in the document — \`mdshare
  lint\` flags this, but fix the cause, not the lint warning.
- Never assume the reader has network access reading the exported HTML: local images/video must
  be real files on disk at render time (inlined automatically) or already \`http(s)://\`/\`data:\`.
`;
}

main();
