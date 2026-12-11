#!/usr/bin/env node
// mcp/bin/local-render.mjs — `mdshare render` / `mdshare lint` / `mdshare init-skill`: local mode
// (local-mode-2026-12-09, Step 1 only -- local export, no `mdshare serve`, no encrypted sharing;
// see projects/mdshare/local-mode-2026-12-09/DECISIONS.md). Reads a Markdown file and writes ONE
// self-contained HTML file that looks like the live reading page and works fully offline -- zero
// network requests, verified by e2e/local-export-check.mjs (Playwright request interception).
//
// Reuse boundary (read before touching this file): render.js / app.js / skins.js / blocks.js /
// wow-signature.js / question-blocks.js / contract.generated.js / marked / DOMPurify / highlight
// / mermaid are embedded BYTE-IDENTICAL to what the hosted reading page serves (copied at build
// time by scripts/build-local-assets.mjs into dist/local-assets/ -- never hand-edited, never
// re-copied by hand). This file only writes NEW page chrome (a trimmed <head>/<body> shell, an
// Aa menu copied from api/_lib/ui.js's aaControl() with exactly one line removed -- the
// server-only "Restyle…" link -- and a small, genuinely new "copy my answers" helper for
// :::question cards, which does not exist in the hosted product at all). None of that is "the
// renderer" -- it is the same kind of page-chrome code api/render.js's docPage()/ownerControls()/
// readerControls() already is, just written fresh here because ui.js is a server-side Node
// module this npm package doesn't ship.
//
// Hard constraint discovered while building this (read this before touching :::video handling):
// render.js's own :::video directive renders `<div class="md-dir" data-dir="video"
// data-media="<id>">`, and blocks.js's upgradeVideo() ONLY ever sets `video.src =
// '/api/media/' + mediaId` when `data-media` is present -- any such id would be a dead relative
// request offline (Playwright's zero-network check would fail). So a *local* video is NEVER
// expressed as a `:::video` directive with a media:<id> line at all: this file replaces that
// whole block with hand-built, already-sanitized raw HTML (a plain <video src="data:...">,
// no data-media attribute) that blocks.js's own "no data-media -> leave the plain box alone"
// fallback (upgradeVideo(): `if (!mediaId) return;`) was already designed to do nothing to.
// Local images need none of this: `![alt](data:...)` is plain CommonMark marked already renders
// as <img src=...>, and DOMPurify 3.x's default DATA_URI_TAGS allow-list already includes img.
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, copyFileSync } from 'node:fs';
import { join, dirname, basename, extname, resolve as resolvePath, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = join(HERE, '..', 'dist', 'local-assets');

function readAsset(name) {
  return readFileSync(join(ASSETS_DIR, name), 'utf8');
}

function assetsReady() {
  return existsSync(join(ASSETS_DIR, 'manifest.json'));
}

// Same minimal `--key value` / `--key=value` parser mdshare-cli.mjs already has (kept as its own
// copy here, not imported: this package's convention, stated in that file's own header, is zero
// npm dependencies and no cross-file coupling between the CLI entrypoints).
function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    // `-o <path>` is the one single-dash short flag this CLI's own usage text documents
    // (`mdshare render doc.md [-o doc.html] ...`), normalized to the long form so the rest of
    // this parser -- and every `flags.xxx` read elsewhere in this file -- only knows one shape.
    if (a === '-o') a = '--o';
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; } else flags[key] = true;
    } else positional.push(a);
  }
  return { positional, flags };
}

function fail(message) { throw new LocalCliError(String(message)); }
class LocalCliError extends Error {}

// ---------------------------------------------------------------------------
// Frontmatter: --skin / --motion override. Same allow-lists render.js's own client-side
// FRONT_KEYS uses (public/assets/render.js) -- kept in sync BY HAND, same posture every other
// duplicated frontmatter validator in this codebase already has (mdshare-cli.mjs's
// applyAskFrontmatter() says so explicitly). A value outside these regexes is rejected here,
// loudly, rather than silently written into frontmatter render.js would then just drop (its own
// splitFrontmatter() discards the WHOLE block if any one line fails validation).
const SKIN_RE = /^(warm|studio|editorial|terminal|notion|digest|origin|linear|raft|research|press)$/;
const MOTION_RE = /^(calm|lively|off)$/;

function applyFrontmatterOverrides(markdown, { skin, motion }) {
  if (!skin && !motion) return markdown;
  if (skin && !SKIN_RE.test(skin)) fail(`--skin must be one of: ${SKIN_RE.source.slice(2, -2).split('|').join(', ')} (got ${JSON.stringify(skin)})`);
  if (motion && !MOTION_RE.test(motion)) fail(`--motion must be one of: calm, lively, off (got ${JSON.stringify(motion)})`);
  const m = /^---[ \t]*\r?\n([\s\S]{0,600}?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown);
  const KNOWN = /^\s*([a-zA-Z]+)\s*:\s*([\w-]+)\s*$/;
  let lines = [];
  let rest = markdown;
  if (m) {
    const inner = m[1].split(/\r?\n/).filter((l) => l.trim());
    // Only reuse an existing frontmatter block if every line already matches the plain
    // `key: value` shape render.js itself requires (same "all-or-nothing" rule it documents);
    // otherwise this is just the document's first paragraph starting with a literal `---` rule,
    // and a NEW frontmatter block is prepended instead of corrupting that text.
    if (inner.length && inner.every((l) => KNOWN.test(l))) {
      lines = inner.filter((l) => !/^\s*skin\s*:/.test(l) && !/^\s*motion\s*:/.test(l));
      rest = markdown.slice(m[0].length);
    }
  }
  if (skin) lines.push(`skin: ${skin}`);
  if (motion) lines.push(`motion: ${motion}`);
  return `---\n${lines.join('\n')}\n---\n${rest}`;
}

// ---------------------------------------------------------------------------
// Local media inlining: finds every LOCAL image/video reference and either inlines it as a
// data: URI (default) or copies it beside the output file and rewrites the path (--no-inline-media).
const MEDIA_EXT_MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
};
function mimeFor(p) { return MEDIA_EXT_MIME[extname(p).toLowerCase()] || null; }
function isVideo(p) { const m = mimeFor(p); return !!m && m.startsWith('video/'); }
function isAlreadyRemoteOrInline(p) { return /^(data:|https?:\/\/|media:)/.test(p); }

function escHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Returns { markdown, mediaBytes, mediaCount, copiedFiles }. `copiedFiles`: [{src, dest}] only
// populated in --no-inline-media mode (caller copies these next to the output HTML).
function inlineLocalMedia(markdown, { baseDir, noInline, outDir, outBaseName }) {
  let mediaBytes = 0;
  let mediaCount = 0;
  const copiedFiles = [];
  const resolved = new Map(); // localPath -> replacement (data: URI, or relative copied path)

  function handleLocalPath(rawPath) {
    if (isAlreadyRemoteOrInline(rawPath)) return null;
    const mime = mimeFor(rawPath);
    if (!mime) return null;
    const abs = resolvePath(baseDir, rawPath);
    if (resolved.has(abs)) return resolved.get(abs);
    let buf;
    try { buf = readFileSync(abs); } catch { return null; } // not a real local file -- leave untouched
    mediaBytes += buf.length;
    mediaCount++;
    let replacement;
    if (noInline) {
      const mediaDir = `${outBaseName}.media`;
      mkdirSync(join(outDir, mediaDir), { recursive: true });
      const destName = `${mediaCount}-${basename(abs)}`;
      copiedFiles.push({ src: abs, dest: join(outDir, mediaDir, destName) });
      replacement = `${mediaDir}/${destName}`;
    } else {
      replacement = `data:${mime};base64,${buf.toString('base64')}`;
    }
    resolved.set(abs, replacement);
    return replacement;
  }

  // Pass 1: ordinary `![alt](path)` images anywhere (including inside :::gallery -- it's plain
  // prose as far as this pass is concerned, same precedent as mdshare-cli.mjs's attachLocalMedia).
  // Pass 2 below handles :::video separately (its body line is a bare path, not this syntax, and
  // video additionally needs the raw-HTML rewrite described in this file's header comment).
  const MD_IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
  let out = markdown.replace(MD_IMAGE_RE, (whole, alt, rawPath) => {
    if (isVideo(rawPath)) return whole; // a video referenced as ![]() (not :::video) -- not our shape to rewrite; leave it
    const r = handleLocalPath(rawPath);
    return r ? `![${alt}](${r})` : whole;
  });

  // Pass 2: :::video blocks whose first body line is a bare LOCAL path (same authoring
  // convention as mdshare-cli.mjs's --attach: "a :::video block's own first content line is a
  // bare local path (or already a media:<id>, left alone)"). The WHOLE block is replaced with
  // raw, already-escaped HTML -- see this file's header comment for why.
  const lines = out.split('\n');
  const result = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^:::video\b/.test(lines[i])) { result.push(lines[i]); continue; }
    const flagArg = lines[i].slice(':::video'.length).trim();
    let j = i + 1;
    while (j < lines.length && lines[j].trim() === '') j++;
    const rawPath = j < lines.length ? lines[j].trim() : '';
    if (isAlreadyRemoteOrInline(rawPath) || !mimeFor(rawPath) || !isVideo(rawPath)) { result.push(lines[i]); continue; } // not our shape -- pass through untouched
    const replacement = handleLocalPath(rawPath);
    if (!replacement) { result.push(lines[i]); continue; } // file doesn't actually exist -- leave the directive as authored
    // Find the closing `:::` and collect caption lines in between.
    let k = j + 1;
    const captionLines = [];
    while (k < lines.length && !/^:::\s*$/.test(lines[k])) { captionLines.push(lines[k]); k++; }
    const caption = captionLines.join(' ').trim();
    const autoplay = /\bautoplay\b/.test(flagArg);
    result.push(
      '<div class="md-dir" data-dir="video">',
      // escHtml() on `replacement` too: it's either a data: URI we built ourselves (base64's
      // alphabet can't contain a quote, so this is a no-op there) or, in --no-inline-media mode,
      // a path built from the SOURCE FILE's own basename() -- a local file deliberately named to
      // contain `"`/`<` could otherwise break out of this attribute. Defence in depth: the
      // realistic trust boundary here is the same as `mdshare-cli create paste --attach`'s
      // existing "reads whatever local path the Markdown references" behaviour (the person
      // running this tool chose the input file), but escaping a filename before it reaches an
      // HTML attribute costs nothing and removes even this contrived case.
      `<video controls preload="metadata"${autoplay ? ' muted loop autoplay playsinline' : ''} src="${escHtml(replacement)}">Your browser does not support embedded video.</video>`,
      caption ? `<p class="md-video-caption-raw">${escHtml(caption)}</p>` : '',
      '</div>',
      '',
    );
    i = k; // skip past the closing `:::` line this loop's own `for` increment will also pass
  }
  out = result.join('\n');

  return { markdown: out, mediaBytes, mediaCount, copiedFiles };
}

// ---------------------------------------------------------------------------
// Conditional vendor inclusion.
function needsMermaid(markdown) { return /^ {0,3}(`{3,}|~{3,})\s*mermaid\b/im.test(markdown); }
function needsHighlight(markdown) {
  // Proper open/close fence tracking (mirrors api/_lib/lint.js's own state machine) -- a naive
  // "does any line look like a fence" scan double-counts: a CLOSING ``` line also matches the
  // fence-start pattern with an empty trailing language token, which a stateless scan would read
  // as its own unlabeled fence and wrongly conclude the document needs highlight.js even when
  // its only fence is a labeled ```mermaid block (caught by this file's own test suite).
  const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
  const lines = markdown.split('\n');
  let open = null; // { marker, lang }
  for (const raw of lines) {
    const f = FENCE.exec(raw);
    if (open) {
      if (f && f[1][0] === open.marker[0] && f[1].length >= open.marker.length && f[2].trim() === '') {
        if (open.lang !== 'mermaid') return true;
        open = null;
      }
      continue;
    }
    if (f) open = { marker: f[1], lang: f[2].trim().split(/\s+/)[0].toLowerCase() };
  }
  return false;
}
// :::motion needs the player island (public/vendor/motion-island-N.js); a document without the block ships none of it.
function needsMotion(markdown) { return /^:::motion\b/m.test(markdown); }
function hasQuestionCards(markdown) { return /^:::question(-multi|-text)?\b/m.test(markdown); }
function looksZh(markdown) { return (markdown.match(/[\u3400-\u9fff]/g) || []).length > 30; }

// ---------------------------------------------------------------------------
// Page chrome. aaControl() copied from api/_lib/ui.js (2026-12-08 production text) with exactly
// one change: the "Restyle…" link removed (server-only AI skin generator; restyle.js is not
// bundled, so left in place it would be an inert dead link -- "no broken buttons" means not
// shipping it at all, not leaving a decoration that does nothing). Every id/class below is
// unchanged from ui.js because app.js (bundled byte-identical) binds to these exact ids.
function aaControlHtml() {
  return `<div class="pop-anchor"><button class="btn icon" id="btn-aa" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="aa-pop" title="Reading settings">Aa</button>
<div class="popover wide" id="aa-pop" role="dialog" aria-label="Reading settings">
  <div class="aa-group"><div class="aa-label">Text size</div><div class="aa-row"><div class="aa-size"><button type="button" id="zoom-out" aria-label="Smaller text">A−</button><output id="zoom-val">100%</output><button type="button" id="zoom-in" aria-label="Larger text">A+</button></div><button class="btn sm ghost" type="button" id="zoom-reset">Reset</button></div></div>
  <div class="aa-group"><div class="aa-label">Theme</div><div class="seg" id="theme-seg"><button type="button" data-v="light">Light</button><button type="button" data-v="paper">Paper</button><button type="button" data-v="dark">Dark</button><button type="button" data-v="system">System</button></div></div>
  <div class="aa-group"><div class="aa-label">Skin</div><div class="seg wrap" id="skin-seg"><button type="button" data-v="auto">Auto</button><button type="button" data-v="warm">Warm</button><button type="button" data-v="studio">Studio</button><button type="button" data-v="editorial">Editorial</button><button type="button" data-v="terminal">Terminal</button><button type="button" data-v="notion">Notion</button><button type="button" data-v="digest">Digest</button><button type="button" data-v="origin">Origin</button><button type="button" data-v="linear">Linear</button><button type="button" data-v="raft">Raft</button><button type="button" data-v="research">Research</button><button type="button" data-v="press">Press</button></div></div>
  <div class="aa-group"><div class="aa-label">Line spacing</div><div class="seg" id="leading-seg"><button type="button" data-v="compact">Compact</button><button type="button" data-v="comfortable">Comfortable</button><button type="button" data-v="loose">Loose</button></div></div>
  <div class="aa-group"><div class="aa-row"><div class="seg" id="width-seg"><button type="button" data-v="standard">Standard</button><button type="button" data-v="wide">Wide</button></div><div class="seg" id="font-seg"><button type="button" data-v="sans">Sans</button><button type="button" data-v="serif">Serif</button></div></div></div>
  <div class="aa-group"><div class="aa-label">Tables</div><div class="seg" id="tables-seg"><button type="button" data-v="auto">Auto</button><button type="button" data-v="table">Table</button><button type="button" data-v="cards">Cards</button></div></div>
  <div class="aa-group"><div class="aa-row"><label class="lbl" for="motion-toggle">Motion<small id="motion-note">Gentle fade-ins and count-ups</small></label><label class="switch"><input type="checkbox" id="motion-toggle" checked><span></span></label></div>
  <div class="aa-row" id="motion-level-row"><span class="lbl sm">Motion style<small>How lively scrolly/stat/before-after blocks are</small></span><div class="seg" id="motion-level-seg"><button type="button" data-v="auto">Auto</button><button type="button" data-v="calm">Calm</button><button type="button" data-v="lively">Lively</button></div></div></div>
  <div class="aa-group"><div class="aa-row"><label class="lbl" for="gloss-toggle">Term hints<small>Show 术语（解释） as hover hints</small></label><label class="switch"><input type="checkbox" id="gloss-toggle"><span></span></label></div></div>
</div></div>`;
}

// New, local-only: "copy my answers" for :::question/:::question-multi/:::question-text cards.
// Not a fork of question-blocks.js/render.js's card markup -- it only ADDS click handling on top
// of the exact same read-only DOM those files already produce (each choice row is `label.mq-choice`
// with a plain, non-interactive `.mq-dot` span when the embedded data says `authed:false`, which
// local export always sets -- i.e. this is still the production "read-only" reader card; this
// script layers a LOCAL, in-memory pick/compose step on top, never submitted anywhere).
function copyAnswersScript(zh) {
  const T = zh
    ? { btn: '📋 复制我的回答', copied: '已复制 ✓', picked: '我选了：', other: '其他：', free: '我的回答：', q: '问题' }
    : { btn: '📋 Copy my answers', copied: 'Copied ✓', picked: 'Picked: ', other: 'Other: ', free: 'My answer: ', q: 'Question' };
  return `(function () {
  'use strict';
  var T = ${JSON.stringify(T)};
  function boot() {
    var cards = Array.prototype.slice.call(document.querySelectorAll('.md-question'));
    if (!cards.length) return;
    var state = {}; // key -> { prompt, kind, picked: Set<string>, text: string }
    cards.forEach(function (card) {
      var key = card.getAttribute('data-question-key') || '';
      var kind = card.getAttribute('data-question-kind') || 'single';
      var promptEl = card.querySelector('.mq-prompt');
      state[key] = { prompt: promptEl ? promptEl.textContent.trim() : '', kind: kind, picked: new Set(), text: '' };
      var rows = Array.prototype.slice.call(card.querySelectorAll('.mq-choices > .mq-choice'));
      rows.forEach(function (row) {
        row.addEventListener('click', function (e) {
          e.preventDefault();
          var label = row.querySelector('.mq-choice-label'); var text = label ? label.textContent.trim() : '';
          if (kind === 'question-multi') {
            if (row.classList.toggle('lx-picked')) state[key].picked.add(text); else state[key].picked.delete(text);
          } else {
            rows.forEach(function (r) { r.classList.remove('lx-picked'); });
            row.classList.add('lx-picked'); state[key].picked = new Set([text]);
          }
        });
      });
      if (kind === 'question-text') {
        var hint = card.querySelector('.mq-freetext-hint');
        if (hint && !card.querySelector('.lx-freetext')) {
          var ta = document.createElement('textarea');
          ta.className = 'lx-freetext'; ta.rows = 2;
          ta.style.cssText = 'width:100%;margin-top:8px;padding:8px;border-radius:8px;border:1px solid var(--line,#ccc);font:inherit;background:var(--card,#fff);color:inherit';
          ta.addEventListener('input', function () { state[key].text = ta.value; });
          hint.after(ta);
        }
      }
    });
    var btn = document.createElement('button');
    btn.type = 'button'; btn.textContent = T.btn;
    btn.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:40;padding:10px 16px;border-radius:999px;border:1px solid var(--line,#ccc);background:var(--accent,#e08a5a);color:#fff;font:inherit;font-weight:600;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.18)';
    btn.addEventListener('click', function () {
      var n = 0;
      var out = Object.keys(state).map(function (key) {
        var s = state[key]; n++;
        var head = T.q + ' ' + n + ': ' + s.prompt;
        if (s.kind === 'question-text') return head + '\\n' + T.free + (s.text || '(未填写/blank)');
        var picks = Array.prototype.slice.call(s.picked);
        return head + '\\n' + T.picked + (picks.length ? picks.join('、') : '(未选/none)');
      }).join('\\n\\n');
      var done = function () { var old = btn.textContent; btn.textContent = T.copied; setTimeout(function () { btn.textContent = old; }, 1500); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(out).then(done, done);
      else { var ta2 = document.createElement('textarea'); ta2.value = out; document.body.appendChild(ta2); ta2.select(); try { document.execCommand('copy'); } catch (e) {} ta2.remove(); done(); }
    });
    document.body.appendChild(btn);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
}());`;
}

function jsonForScript(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function buildHtml({ title, markdown, zh, mermaid, highlight, questions, motion }) {
  const css = readAsset('bundle.css');
  const scriptNames = ['vendor-marked', 'vendor-purify', 'contract', 'qblocks', 'render', 'app', 'skins', 'blocks', 'wow'];
  let headScripts = '';
  if (highlight) headScripts += `<script>/* highlight.js (vendored, conditional: this document has a code block) */\n${readAsset('vendor-hljs.js')}</script>\n`;
  if (mermaid) headScripts += `<script>/* mermaid.js (vendored, conditional: this document uses a \`\`\`mermaid block). Inlined BEFORE render.js runs so render.js's own lazy-loader (mermaidRun(): "if (window.mermaid) return go();") never attempts a network fetch for it. */\n${readAsset('vendor-mermaid.js')}</script>\n`;
  if (motion) headScripts += `<script>/* :::motion player (Remotion Player + templates, vendored, conditional: this document has a :::motion block). Inlined BEFORE blocks.js so its lazy-loader (loadMotionIsland(): "if (window.MDShareMotionIsland) ...") never fetches it. */\n${readAsset('vendor-motion.js')}</script>\n`;
  const bodyScripts = scriptNames.map((n) => `<script>${readAsset(`${n}.js`)}</script>`).join('\n');

  const data = {
    view: 'doc', kind: 'paste', id: 'local', title, authed: false,
    isPublic: true, kept: true, expiresAt: null, createdAt: new Date().toISOString(),
    content: markdown,
    parentId: null, versionNo: null, newerId: null, newerTitle: null,
    lang: null, translationId: null,
    structure: null, canGenerateModes: false,
    cards: { active: [], old: [] }, canExplain: false,
    style: {}, styleSkin: null,
    agentLabel: null, agentTokenOrigin: false,
  };

  return `<!DOCTYPE html>
<html lang="${zh ? 'zh' : 'en'}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escHtml(title)}</title>
<meta name="generator" content="mdshare render (local export, offline)">
<style>
/* ---- local export page chrome (new, not part of the renderer) ---- */
body { margin: 0; }
.app-header { display: flex; align-items: center; gap: 8px; padding: 10px 16px; }
.hdr-spacer { flex: 1; }
.wordmark { font-weight: 700; opacity: .85; text-decoration: none; color: inherit; cursor: default; }
.wordmark i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; background: #e08a5a; margin-right: 6px; vertical-align: -1px; }
/* Hand-built local-only video block (see this file's header comment: a :::video directive with a
   local file is rewritten to a raw <video> with no surrounding mdshare-video custom element --
   blocks.js's own upgradeVideo() requires a data-media attribute this div never carries, which is
   the point, but it also means it never gets the custom element's own sizing rule (mdshare-video
   video selector, max-width: 100%). Without this, a video keeps its native pixel width and
   overflows a phone-width page (measured: 390px viewport, 960px-wide source video -> 590px of
   horizontal page overflow) -- this one rule is the fix, scoped to exactly this hand-built shape. */
.md-dir[data-dir="video"] video { max-width: 100%; height: auto; display: block; }
</style>
${css ? `<style>\n${css}\n</style>` : ''}
${headScripts}
</head>
<body>
<div class="progress" aria-hidden="true"><i id="progress"></i></div>
<header class="app-header"><span class="wordmark"><i></i>mdshare (local)</span><span class="hdr-spacer"></span><div class="hdr-actions">${aaControlHtml()}</div></header>
<div class="doc-layout">
  <aside class="toc" id="toc" hidden aria-label="Contents"></aside>
  <article>
    <details class="toc-mobile" id="toc-mobile" hidden><summary>Contents</summary><nav></nav></details>
    <div class="doc-meta" id="doc-meta"></div>
    <div class="prose" id="content"><noscript><pre style="white-space:pre-wrap">${escHtml(markdown)}</pre></noscript></div>
    <footer class="doc-footer"><span>Rendered locally with mdshare — npx mdshare render</span></footer>
  </article>
</div>
<button class="btn icon to-top" id="to-top" type="button" aria-label="Back to top">↑</button>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script type="application/json" id="mdshare-data">${jsonForScript(data)}</script>
${bodyScripts}
${questions ? `<script>/* local-only: "copy my answers" for :::question cards (not in the hosted product) */\n${copyAnswersScript(zh)}</script>` : ''}
</body></html>`;
}

// ---------------------------------------------------------------------------
async function cmdLint(positional, flags) {
  const file = positional[0];
  if (!file) fail('usage: mdshare lint <file.md>');
  if (!assetsReady()) fail('local assets missing (dist/local-assets) -- this package was not built correctly; reinstall mdshare');
  const { lintMarkdown } = await importLint();
  const text = readFileSync(file, 'utf8');
  const result = lintMarkdown(text);
  if (flags.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    const warns = result.warnings.filter((w) => w.severity === 'warn');
    const infos = result.warnings.filter((w) => w.severity === 'info');
    process.stdout.write(`${file}: ${result.ok ? 'ok' : `${warns.length} problem(s)`}${infos.length ? `, ${infos.length} note(s)` : ''}\n`);
    for (const w of result.warnings) process.stdout.write(`  [${w.severity}] line ${w.line} ${w.rule}: ${w.message}\n`);
    process.stdout.write(`stats: ${JSON.stringify(result.stats)}\n`);
  }
  if (!result.ok && flags.strict) process.exitCode = 1;
}

// `mdshare doctor` (choose-guide-2026-12-11): the publish checks `lint` prints, then block suggestions
// (api/_lib/choose.js adviseBlocks): where plain prose, or the wrong block, carries something another block
// shows better. Advice only; --strict fails on any publish warning or any suggestion.
async function cmdDoctor(positional, flags) {
  const file = positional[0];
  if (!file) fail('usage: mdshare doctor <file.md> [--json] [--strict]');
  if (!assetsReady()) fail('local assets missing (dist/local-assets) -- this package was not built correctly; reinstall mdshare');
  const { lintMarkdown } = await importLint();
  const { adviseBlocks } = await import(new URL('../dist/local-assets/choose.mjs', import.meta.url).href);
  const text = readFileSync(file, 'utf8');
  const checks = lintMarkdown(text);
  const suggestions = adviseBlocks(text);
  if (flags.json) {
    process.stdout.write(JSON.stringify({ ok: checks.ok, checks, suggestions }, null, 2) + '\n');
  } else {
    const warns = checks.warnings.filter((w) => w.severity === 'warn');
    process.stdout.write(`${file}: ${checks.ok ? 'publish checks ok' : `${warns.length} publish problem(s)`}, ${suggestions.length} block suggestion(s)\n`);
    for (const w of warns) process.stdout.write(`  [${w.severity}] line ${w.line} ${w.rule}: ${w.message}\n`);
    for (const s of suggestions) process.stdout.write(`  [suggest] line ${s.line} ${s.rule}: ${s.found}\n      use: ${s.use}\n      why: ${s.why}\n`);
    if (!suggestions.length) process.stdout.write('  no block suggestions: the blocks (or prose) already fit. Table: /choose.md\n');
    else process.stdout.write('Which block for which situation: /choose.md\n');
  }
  if (flags.strict && (!checks.ok || suggestions.length)) process.exitCode = 1;
}

async function importLint() {
  return import(new URL('../dist/local-assets/lint.mjs', import.meta.url).href);
}

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

const TWENTY_MB = 20 * 1024 * 1024;
function overMediaBudget(bytes) { return bytes > TWENTY_MB; }

async function cmdRender(positional, flags) {
  const file = positional[0];
  if (!file) fail('usage: mdshare render <file.md> [-o out.html] [--skin <name>] [--motion calm|lively|off] [--no-inline-media]');
  if (!assetsReady()) fail('local assets missing (dist/local-assets) -- this package was not built correctly; reinstall mdshare');
  if (!existsSync(file)) fail(`file not found: ${file}`);

  const baseDir = dirname(resolvePath(file));
  let markdown = readFileSync(file, 'utf8');

  const { lintMarkdown } = await importLint();

  markdown = applyFrontmatterOverrides(markdown, { skin: typeof flags.skin === 'string' ? flags.skin : null, motion: typeof flags.motion === 'string' ? flags.motion : null });

  const outPath = resolvePath(String(flags.o || flags.out || `${file.replace(/\.md$/i, '')}.html`));
  const outDir = dirname(outPath);
  const outBaseName = basename(outPath).replace(/\.html?$/i, '');
  mkdirSync(outDir, { recursive: true });

  const { markdown: inlinedMarkdown, mediaBytes, mediaCount, copiedFiles } = inlineLocalMedia(markdown, {
    baseDir, noInline: !!flags['no-inline-media'], outDir, outBaseName,
  });
  for (const { src, dest } of copiedFiles) copyFileSync(src, dest);

  // Lint the EXPORTED content, not the source file as written: a `:::video`/local-image
  // reference that `inlineLocalMedia()` already resolved into a working data: URI (or a
  // rewritten raw <video>) is no longer a problem in the thing actually being shipped, even
  // though `mdshare lint <file>` (checking hosted-publish readiness) correctly still flags the
  // SOURCE file for it -- those are two different questions (see that command's own doc comment).
  const checks = lintMarkdown(inlinedMarkdown);

  if (overMediaBudget(mediaBytes)) {
    process.stderr.write(`⚠ local media totals ${fmtBytes(mediaBytes)} across ${mediaCount} file(s) — over the 20 MB guideline for a single HTML file.${flags['no-inline-media'] ? '' : ' Consider --no-inline-media to copy files beside the output instead of inlining them.'}\n`);
  }

  const titleMatch = inlinedMarkdown.match(/^#\s+(.+)$/m);
  const title = titleMatch ? titleMatch[1].trim() : (basename(file).replace(/\.md$/i, '') || 'Untitled');
  const zh = looksZh(inlinedMarkdown);
  const mermaid = needsMermaid(inlinedMarkdown);
  const highlight = needsHighlight(inlinedMarkdown);
  const questions = hasQuestionCards(inlinedMarkdown);
  const motion = needsMotion(inlinedMarkdown);

  const html = buildHtml({ title, markdown: inlinedMarkdown, zh, mermaid, highlight, questions, motion });
  writeFileSync(outPath, html);

  const manifest = JSON.parse(readFileSync(join(ASSETS_DIR, 'manifest.json'), 'utf8'));
  const cssBytes = manifest.css.bundle.bytes;
  const alwaysJsBytes = ['vendor-marked', 'vendor-purify', 'contract', 'qblocks', 'render', 'app', 'skins', 'blocks', 'wow'].reduce((s, n) => s + manifest.js[n].bytes, 0);
  const hlBytes = highlight ? manifest.js['vendor-hljs'].bytes : 0;
  const mmBytes = mermaid ? manifest.js['vendor-mermaid'].bytes : 0;
  const moBytes = motion ? manifest.js['vendor-motion'].bytes : 0;
  const total = Buffer.byteLength(html, 'utf8');

  const warns = checks.warnings.filter((w) => w.severity === 'warn');
  if (warns.length) process.stderr.write(`lint: ${warns.length} problem(s) in the source Markdown — run \`npx mdshare lint ${file}\` for details.\n`);

  process.stderr.write([
    `wrote ${outPath}`,
    `  total: ${fmtBytes(total)} (css ${fmtBytes(cssBytes)}, js ${fmtBytes(alwaysJsBytes)}${highlight ? `, highlight.js ${fmtBytes(hlBytes)}` : ''}${mermaid ? `, mermaid.js ${fmtBytes(mmBytes)}` : ''}${motion ? `, motion player ${fmtBytes(moBytes)}` : ''}, media ${fmtBytes(mediaBytes)}, markdown ${fmtBytes(Buffer.byteLength(inlinedMarkdown, 'utf8'))})`,
    `  mermaid: ${mermaid ? 'included (document uses ```mermaid)' : 'not included (document has no mermaid block)'}`,
    `  motion player: ${motion ? 'included (document uses :::motion; plays offline, a metaphor block needs its uploaded image online)' : 'not included (document has no :::motion block)'}`,
    `  highlight.js: ${highlight ? 'included (document has a code block)' : 'not included'}`,
    `  local media: ${mediaCount} file(s), ${fmtBytes(mediaBytes)}${flags['no-inline-media'] ? ' (copied beside the output, not inlined)' : ' (inlined as data: URIs)'}`,
    '',
  ].join('\n'));
}

// ---------------------------------------------------------------------------
function cmdInitSkill(positional, flags) {
  if (!assetsReady()) fail('local assets missing (dist/local-assets) -- this package was not built correctly; reinstall mdshare');
  const skillMd = readAsset(join('skill', 'SKILL.md'));
  const target = flags.target === 'agents-md' ? 'agents-md' : (flags.target === 'claude-skill' ? 'claude-skill' : 'claude-skill');
  const cwd = process.cwd();
  if (target === 'claude-skill') {
    const dir = join(cwd, '.claude', 'skills', 'mdshare-writing');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), skillMd);
    process.stdout.write(`wrote ${join(dir, 'SKILL.md')}\n`);
  } else {
    const path = join(cwd, 'AGENTS.md');
    const marker = '<!-- mdshare-writing-skill:start -->';
    const endMarker = '<!-- mdshare-writing-skill:end -->';
    const block = `${marker}\n${skillMd}\n${endMarker}\n`;
    let existing = '';
    try { existing = readFileSync(path, 'utf8'); } catch { /* no AGENTS.md yet */ }
    const out = existing.includes(marker)
      ? existing.replace(new RegExp(`${marker}[\\s\\S]*?${endMarker}\\n?`), block)
      : `${existing}${existing && !existing.endsWith('\n') ? '\n' : ''}\n${block}`;
    writeFileSync(path, out);
    process.stdout.write(`wrote ${path} (mdshare-writing-skill section)\n`);
  }
}

// ---------------------------------------------------------------------------
const USAGE = `mdshare render <file.md> [-o out.html] [--skin warm|studio|editorial|terminal|notion|digest|origin|linear|raft|research|press] [--motion calm|lively|off] [--no-inline-media]
    Render a single Markdown file to one self-contained, offline HTML file.
mdshare lint <file.md> [--json] [--strict]
    Print the same publish checks a hosted \`mdshare create\` receipt shows.
mdshare doctor <file.md> [--json] [--strict]
    The publish checks plus block suggestions: where plain prose, or the wrong block, carries something
    another block shows better (a decision -> :::question, a sequence -> :::steps, ...). Advice only.
mdshare init-skill [--target claude-skill|agents-md]
    Write the bundled, generic mdshare writing/formatting conventions into this project
    (.claude/skills/mdshare-writing/SKILL.md by default), so your own agent can polish Markdown
    locally before \`mdshare render\` -- never Riley's private rulebook, only the generic rules.`;

const LOCAL_COMMANDS = ['render', 'lint', 'doctor', 'init-skill'];

async function runLocalCli(argv) {
  const [command, ...rest] = argv;
  const { positional, flags } = parseArgs(rest);
  try {
    if (command === 'render') { await cmdRender(positional, flags); return 0; }
    if (command === 'lint') { await cmdLint(positional, flags); return process.exitCode || 0; }
    if (command === 'doctor') { await cmdDoctor(positional, flags); return process.exitCode || 0; }
    if (command === 'init-skill') { cmdInitSkill(positional, flags); return 0; }
    process.stderr.write(USAGE + '\n');
    return command ? 1 : 0;
  } catch (err) {
    process.stderr.write((err && err.message ? err.message : String(err)) + '\n');
    return 1;
  }
}

export { runLocalCli, cmdRender, cmdLint, cmdDoctor, cmdInitSkill, LOCAL_COMMANDS, parseArgs, applyFrontmatterOverrides, inlineLocalMedia, needsMermaid, needsHighlight, needsMotion, hasQuestionCards, looksZh, overMediaBudget, fmtBytes, USAGE };
