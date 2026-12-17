// Publish checks: a fast, deterministic read of the Markdown an agent just sent, returned with the
// create response so the agent learns about a broken page before the reader does. It never
// changes what is stored (stored Markdown is never rewritten) and never blocks a create.
// Severity "warn" = the page will look broken or lose content; "info" = worth knowing.
// tests/lint.test.mjs has a firing and a must-not-fire case for every rule; the directive list is
// checked against public/assets/render.js so the two can't drift.

export const DIRECTIVES = ['summary', 'stats', 'steps', 'compare', 'cards', 'tabs', 'note', 'tip', 'warning', 'important', 'caution', 'table', 'scrolly', 'stat', 'before-after', 'gallery', 'video', 'motion'];

// Dynamic document endings (2026-12-06): these two are recognised as known blocks too, but kept
// OUT of DIRECTIVES itself -- tests/lint.test.mjs pins DIRECTIVES byte-for-byte against
// render.js's own (separate) DIRECTIVES array, and render.js deliberately keeps `:::question*`
// out of that array as well (its own QUESTION_DIRECTIVES, a render-time concern: it needs the
// RAW body, not marked's HTML-rendered tokens -- see that file's comment). `:::verdict` is a
// bare single-line marker (no body, no closing fence -- render.js's extractVerdictMarker()
// strips it before marked ever sees it), so it is tracked differently below: `QUESTION_WORDS`
// blocks open/close like any DIRECTIVES entry (an unclosed one still warns); `VERDICT_WORD`
// never opens anything to close (a bare `:::verdict` line is already complete).
// Before this fix, lint.js had no idea either of these existed and reported BOTH as
// 'unknown-block' ('"will show as plain text"') even though :::question renders as a real card
// and :::verdict is silently and intentionally stripped -- the exact bug the task named.
// Blocks P1 (2026-12-08): lint.js's directive-name regex used to be `/^:::([a-z]+)\b/`, which
// stopped at the first hyphen -- so ":::question-multi"/":::question-text" were (by accident)
// ALWAYS truncated down to "question" and matched a single QUESTION_WORD. Fixing that regex to
// allow hyphens (needed for ":::before-after") stopped truncating these too, so they now need to
// be matched by their own full, real names -- the same 3 render.js's QUESTION_DIRECTIVES already
// recognises (public/assets/render.js).
const QUESTION_WORDS = ['question', 'question-multi', 'question-text'];
const VERDICT_WORD = 'verdict';
// F8 (adversarial review fix, 2026-12-06): the marker must be a BARE `:::verdict` line -- no
// trailing text, no trailing colon -- to match render.js's own VERDICT_MARKER_RE
// (`/^:::verdict[ \t]*$/`) exactly; keep the two in sync by hand (lint.js is a server module,
// render.js a browser IIFE with no shared import path between them -- the same posture
// DIRECTIVES itself already takes, checked byte-for-byte against render.js by
// tests/lint.test.mjs). Before this fix, `dm[1]` (`/^:::([a-z]+)\b/`) stopped at the first
// space or colon, so `:::verdict please` and `:::verdict:` both matched `dm[1] === 'verdict'`
// and were treated as the known, nothing-to-warn-about bare marker -- even though render.js's
// own stricter regex never recognises either as the marker, so the reader sees the literal line
// and gets no verdict bar: lint's own "will show as plain text" promise silently failing for
// exactly the one case F8 named.
const VERDICT_MARKER_FULL_RE = /^:::verdict[ \t]*$/;

// Blocks P1 (2026-12-08): the 3 showcase blocks each have a "shape" an agent can get wrong in a
// way that still parses (no unclosed-block/unknown-block warning), but renders badly -- an empty
// :::stat row, a :::stat line with no "|" at all, a :::before-after with the wrong number of
// ###-level sections. checkBlockShape() below runs once per closed block of these 3 names,
// reading the body lines the main loop accumulated for it (BLOCK_SHAPE_NAMES).
const BLOCK_SHAPE_NAMES = ['scrolly', 'stat', 'before-after', 'gallery', 'video', 'motion'];
const MOTION_TEMPLATE_NAMES = ['flow', 'compare', 'timeline', 'architecture', 'metaphor'];
// Bounded and unambiguous on purpose: `[^)\s]+[^)]*` is cubic on `![](x![](x...` (6 KB took 15 s; the create cap is 100 KB).
const MD_IMAGE_RE = /!\[([^\]]{0,500})\]\((?!\s)(?:data:[^)\s\][(]*|[^)\s][^)]{0,2000})\)/g; // a data: URI (an inline SVG diagram) may be far longer than 2000 chars; its scan stops at the next ( [ ] or space, so it stays linear
// P5 N2: render.js turns a :::question block into a card only when parseQuestionBlock() finds a prompt line
// (public/assets/question-blocks.js). Without one the block falls back to a plain list and nothing says why.
// Same line classes as the parser: options (`- [ ] x`, or plain bullets in question/question-multi), `Intent:`,
// `Recommended:` / arrow lines, and indented lines under an option are not the prompt; anything else is.
const Q_CHOICE = /^\s*(?:[-*+]|\d{1,3}[.)])\s+\[([ xX])\]\s+(.*)$/;
const Q_BULLET = /^\s*[-*+]\s+(.*)$/;
const Q_META = /^\s*intent\s*:|^\s*(?:[*_]{1,2})?(?:recommended|recommendation)(?:[*_]{1,2})?\s*:|^\s*(?:\u27a1\ufe0f|\u27a1|->|=>|\u2192)/i;
function questionHasPrompt(kind, body) {
  let afterChoice = false;
  for (const line of body) {
    if (line.trim() === '') { afterChoice = false; continue; }
    if (kind !== 'question-text' && Q_CHOICE.test(line)) { afterChoice = true; continue; }
    if (Q_META.test(line)) { afterChoice = false; continue; }
    if (afterChoice && /^\s+\S/.test(line)) continue;
    afterChoice = false;
    if (kind !== 'question-text' && Q_BULLET.test(line) && Q_BULLET.exec(line)[1].trim()) continue;
    return true;
  }
  return false;
}
function checkBlockShape(directive, add) {
  const body = directive.body || [];
  if (QUESTION_WORDS.includes(directive.name)) {
    if (!questionHasPrompt(directive.name, body)) {
      const options = body.some((l) => Q_CHOICE.test(l) || Q_BULLET.test(l));
      add('question-no-prompt', 'warn', directive.line, `:::${directive.name} has ${options ? 'options but ' : ''}no prompt line, so it will show as a plain ${options ? 'list' : 'block'}, not an answer card. Put the question itself on the first line inside the block, before the options.`);
    }
    return;
  }
  if (directive.name === 'stat') {
    const dataLines = body.map((l) => l.trim()).filter((l) => l && !FENCE.test(l));
    if (!dataLines.length) { add('stat-empty', 'warn', directive.line, ':::stat has no value | label lines; it will render as an empty row.'); return; }
    dataLines.forEach((l) => {
      const stripped = l.replace(/\s*\{(up|down|accent)\}\s*$/, '');
      if (!stripped.includes('|')) add('stat-shape', 'info', directive.line, `:::stat line "${l.slice(0, 40)}" has no "|"; it needs at least "VALUE | LABEL" (the whole line will show as the value, with no label).`);
    });
    return;
  }
  // Media blocks (media-2026-12-09): ":::gallery" needs at least one image, and warns (info) on
  // any image with empty alt text -- a screen-reader user, and the lightbox's own caption, both
  // get nothing for it. ":::video" needs a real "media:<id>" line (warn if missing/malformed --
  // the video silently won't play) and warns (info) when there is no caption line.
  // :::motion (motion-block-2026-12-10): the shape an agent can get wrong while it still parses. The
  // data itself is validated strictly by api/_lib/motion-check.js on publish (the same builders the
  // reader's browser runs); here only the cheap, import-free structure: a known template, some data,
  // a caption that states the point (it is the real text under the player and the aria label).
  if (directive.name === 'motion') {
    const arg = directive.arg || '';
    const capM = /(?:^|\s)caption=/.exec(arg);
    const head = (capM ? arg.slice(0, capM.index) : arg).trim().split(/\s+/).filter(Boolean);
    if (!MOTION_TEMPLATE_NAMES.includes(head[0])) { add('motion-template', 'warn', directive.line, `:::motion needs a template: ${MOTION_TEMPLATE_NAMES.join(', ')} (got "${(head[0] || '').slice(0, 20)}"); it will show as plain text.`); return; }
    const dataLines = body.map((l) => l.trim()).filter((l) => l && l !== '---' && !l.startsWith('#') && !FENCE.test(l));
    if (!dataLines.length && !/^from=mermaid/.test(head[1] || '')) { add('motion-empty', 'warn', directive.line, `:::motion ${head[0]} has no data; the reader will see the "could not be drawn" note instead of an animation.`); return; }
    const trailer = /(^|\n)---[ \t]*\n\s*\S/.test(body.join('\n'));
    if (!capM && !trailer) add('motion-caption', 'info', directive.line, ':::motion has no caption; add caption="the point in one sentence" (it is the real text under the player and its accessible name).');
    return;
  }
  if (directive.name === 'gallery') {
    const images = [];
    for (const l of body) { let m; const re = new RegExp(MD_IMAGE_RE); while ((m = re.exec(l))) images.push({ alt: m[1] }); }
    if (!images.length) { add('gallery-empty', 'warn', directive.line, ':::gallery has no images (![alt](media:ID) lines); it will render as an empty box.'); return; }
    if (images.some((img) => !img.alt.trim())) add('gallery-alt', 'info', directive.line, ':::gallery has an image with no alt text; a screen reader announces nothing for it, and its lightbox caption is blank. Write ![a short caption](media:ID).');
    return;
  }
  if (directive.name === 'video') {
    const lines = body.map((l) => l.trim()).filter((l) => l && !FENCE.test(l));
    const first = lines[0] || '';
    if (!/^media:[A-Za-z0-9_-]{1,64}$/.test(first)) { add('video-media', 'warn', directive.line, `:::video's first line must be "media:<id>" (got "${first.slice(0, 40)}"); the video will not play.`); return; }
    if (lines.length < 2) add('video-caption', 'info', directive.line, ':::video has no caption line after media:<id>; consider adding one for context (it also becomes the player\'s aria-describedby text).');
    return;
  }
  const headingCount = body.filter((l) => /^#{2,4}\s+\S/.test(l)).length;
  if (directive.name === 'scrolly' && headingCount < 2) add('scrolly-steps', 'info', directive.line, `:::scrolly has ${headingCount} step heading(s) (###); it needs at least 2 to scroll through.`);
  if (directive.name === 'before-after' && headingCount !== 2) add('before-after-sections', 'warn', directive.line, `:::before-after has ${headingCount} section heading(s) (###); it needs exactly 2 ("Before"/"After") to show a draggable comparison.`);
}

const MERMAID_TYPES = /^(graph|flowchart|sequenceDiagram|classDiagram|stateDiagram(-v2)?|erDiagram|journey|gantt|pie|quadrantChart|requirementDiagram|gitGraph|mindmap|timeline|sankey(-beta)?|xychart(-beta)?|block(-beta)?|packet(-beta)?|kanban|architecture(-beta)?|radar(-beta)?|treemap(-beta)?|C4(Context|Container|Component|Dynamic|Deployment)|zenuml|%%)/;
const REDACTED = /__OPENCLAW_REDACTED__|\[REDACTED\]|Bearer \*\*\*|<redacted>/i;
const STRIPPED_HTML = /<\s*(script|iframe|style|object|embed|form|input|button|link|meta)\b|\son[a-z]+\s*=\s*["']/i;
const LOCAL_LINK = /\]\(\s*<?(file:|https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)\b|\/home\/|\/tmp\/|\/Users\/|[A-Za-z]:\\)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

// Cells in one Markdown table row: split on pipes that are not escaped and not inside `code`.
export function tableCells(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) { cur += c + s[i + 1]; i++; continue; }
    if (c === '`') inCode = !inCode;
    if (c === '|' && !inCode) { cells.push(cur); cur = ''; continue; }
    cur += c;
  }
  cells.push(cur);
  return cells;
}

// GFM (and marked) accept a single hyphen per delimiter cell (`| - | - |`); a pipe is required so a
// plain `---` rule or a lone `-` bullet under a line that happens to contain `|` is not a table.
const isSeparator = (line) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line) && line.includes('-') && line.includes('|');
const looksLikeRow = (line) => line.includes('|') && line.trim() !== '';

function stripInlineCode(line) {
  return line.replace(/`[^`]*`/g, '');
}

export function lintMarkdown(markdown) {
  const text = typeof markdown === 'string' ? markdown : '';
  const lines = text.split('\n');
  const warnings = [];
  const add = (rule, severity, line, message) => {
    if (warnings.length < 50) warnings.push({ rule, severity, line, message });
  };
  const stats = { chars: text.length, cjk: 0, words: 0, minutes: 1, headings: 0, tables: 0, maxColumns: 0, codeBlocks: 0, mermaid: 0, links: 0 };

  // Frontmatter (--- ... ---) at the very top is not body text.
  let start = 0;
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) start = end + 1;
  }

  let fence = null; // { marker, line, lang, body: [] }
  let directive = null; // { name, line, body: [] }
  let hasH1 = false;
  const prose = [];

  for (let i = start; i < lines.length; i++) {
    const raw = lines[i];
    const n = i + 1;
    // Accumulate body lines for a currently-open shape-checked block (above), before any of the
    // fence/table/directive-close handling below `continue`s past this point -- a :::before-after
    // whose panes are fenced code blocks must still have those lines counted.
    if (directive && (BLOCK_SHAPE_NAMES.includes(directive.name) || QUESTION_WORDS.includes(directive.name)) && !/^:::\s*$/.test(raw)) directive.body.push(raw);
    const f = FENCE.exec(raw);
    if (fence) {
      if (f && f[1][0] === fence.marker[0] && f[1].length >= fence.marker.length && f[2].trim() === '') {
        if (fence.lang === 'mermaid') {
          stats.mermaid++;
          const first = fence.body.find((l) => l.trim() !== '');
          if (!first) add('mermaid-empty', 'warn', fence.line, 'This mermaid block is empty; the reader will show a blank diagram.');
          else if (!MERMAID_TYPES.test(first.trim())) add('mermaid-type', 'warn', fence.line, `This mermaid block starts with "${first.trim().slice(0, 40)}", which is not a diagram type (flowchart, sequenceDiagram, …); it will fail to draw.`);
        }
        fence = null;
      } else {
        fence.body.push(raw);
      }
      continue;
    }
    if (f) {
      stats.codeBlocks++;
      fence = { marker: f[1], line: n, lang: f[2].trim().split(/\s+/)[0].toLowerCase(), body: [] };
      continue;
    }

    // Blocks P1 (2026-12-08): `[a-z][a-z-]*` (not `[a-z]+`) to match render.js's own tokenizer
    // regex exactly -- "before-after" has a hyphen, and the old `[a-z]+\b` stopped at it
    // (`\b` matches between "e" and "-" just fine), capturing only "before" and then wrongly
    // flagging a well-formed `:::before-after` as an unknown block.
    const dm = /^:::([a-z][a-z-]*)\b/.exec(raw);
    if (dm) {
      if (dm[1] === VERDICT_WORD) {
        // F8: a bare `:::verdict` line (render.js's extractVerdictMarker(): no body, no closing
        // fence to track) is known, recognised, nothing to warn about. Anything else that still
        // starts with the word `verdict` (`:::verdict please`, `:::verdict:`) is NOT the marker
        // render.js actually recognises -- it renders as literal text with no verdict bar, so
        // warn the same way an unknown block would, instead of silently saying nothing.
        if (!VERDICT_MARKER_FULL_RE.test(raw)) add('verdict-marker', 'warn', n, 'This line starts with ":::verdict" but is not exactly that on its own line; the renderer only recognises a bare ":::verdict" marker (nothing after it), so this will show as plain text with no verdict bar.');
      } else if (DIRECTIVES.includes(dm[1]) || QUESTION_WORDS.includes(dm[1])) {
        if (directive) {
          add('unclosed-block', 'warn', directive.line, `:::${directive.name} (line ${directive.line}) is not closed before :::${dm[1]} opens; add a line with just ::: after it.`);
          if (QUESTION_WORDS.includes(directive.name)) checkBlockShape(directive, add);
          if (BLOCK_SHAPE_NAMES.includes(directive.name)) checkBlockShape(directive, add);
        }
        directive = { name: dm[1], line: n, body: [], arg: raw.slice(dm[0].length).trim() };
      } else {
        add('unknown-block', 'info', n, `:::${dm[1]} is not a block mdshare knows (${DIRECTIVES.join(', ')}, question, question-multi, question-text, verdict); it will show as plain text.`);
      }
      continue;
    }
    if (/^:::\s*$/.test(raw)) {
      if (directive && QUESTION_WORDS.includes(directive.name)) checkBlockShape(directive, add);
      if (directive && BLOCK_SHAPE_NAMES.includes(directive.name)) checkBlockShape(directive, add);
      directive = null; continue;
    }

    if (/^#\s+\S/.test(raw)) hasH1 = true;
    if (/^#{1,6}\s+\S/.test(raw)) stats.headings++;
    if (/^MEDIA:/.test(raw)) add('media-line', 'warn', n, 'A "MEDIA:" line is a chat directive, not Markdown; it will show as text.');

    const code = stripInlineCode(raw);
    if (REDACTED.test(raw)) add('redacted', 'warn', n, 'This line contains a redaction placeholder (a masked token after "Bearer", __OPENCLAW_REDACTED__ or [REDACTED]); a real value was probably lost when the text was copied.');
    if (STRIPPED_HTML.test(code)) add('stripped-html', 'warn', n, 'Raw HTML here (script/iframe/style/form/event handler) is removed by the sanitizer; use Markdown instead.');
    if (LOCAL_LINK.test(code)) add('local-link', 'warn', n, 'This link points at a local file or localhost; readers can\'t open it.');
    stats.links += (code.match(/\]\(/g) || []).length;

    // Table: header row, separator row, body rows until a blank / non-row line.
    if (looksLikeRow(raw) && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      const cols = tableCells(raw).length;
      const sepCols = tableCells(lines[i + 1]).length;
      stats.tables++;
      stats.maxColumns = Math.max(stats.maxColumns, cols);
      if (sepCols !== cols) add('table-columns', 'warn', n + 1, `Table header has ${cols} columns but the separator row has ${sepCols}; the table won't render as a table.`);
      if (cols > 8) add('wide-table', 'info', n, `Table has ${cols} columns; readers on a phone will see cards or a scrolling table.`);
      let j = i + 2;
      for (; j < lines.length && looksLikeRow(lines[j]) && !FENCE.test(lines[j]); j++) {
        const rc = tableCells(lines[j]).length;
        if (rc > cols) add('table-columns', 'warn', j + 1, `This table row has ${rc} cells but the header has ${cols}; the extra cells are dropped (an unescaped | inside a cell? write \\|).`);
        else if (rc < cols) add('table-columns', 'info', j + 1, `This table row has ${rc} cells; the header has ${cols}, so the rest are blank.`);
        prose.push(lines[j]);
      }
      prose.push(raw);
      i = j - 1;
      continue;
    }
    prose.push(raw);
  }

  if (fence) add('unclosed-fence', 'warn', fence.line, `The code block opened on line ${fence.line} is never closed; everything after it shows as code.`);
  if (directive) {
    add('unclosed-block', 'warn', directive.line, `:::${directive.name} (line ${directive.line}) is never closed; add a line with just ::: after it.`);
    if (QUESTION_WORDS.includes(directive.name)) checkBlockShape(directive, add);
  }
  if (!hasH1 && text.trim()) add('no-title', 'info', 1, 'No "# Title" line, so the page and the library show "Untitled".');
  // Explanatory images (images-2026-12-09): every mdshare doc should carry at least one image --
  // a cover/metaphor illustration or a diagram -- per public/agents.md's image guidance. This is
  // a soft nudge (info, same tier as no-title/wide-table), never a block: a status update or a
  // one-line answer legitimately has none. Matches ANY image markdown anywhere in the raw text
  // (![alt](media:ID), a data: URI diagram, a real http(s) URL, or one inside a :::gallery --
  // galleries are just plain ![]() lines as far as this regex is concerned), so it only fires
  // when there is truly zero visual content in the whole document.
  if (!new RegExp(MD_IMAGE_RE.source).test(text) && text.trim()) add('no-image', 'info', 1, 'This document has no images (no "![alt](...)" anywhere). A cover/metaphor illustration or a diagram helps. Use whichever your connection offers: an inline SVG data: URI always works; mdshare-cli image/diagram or the MCP upload_media tool only if you have that CLI or MCP server. An agent that only has the OpenClaw skill (publish/link/read/search) can ignore this note.');
  if (!text.trim()) add('empty', 'warn', 1, 'The document is empty.');

  const body = prose.join('\n');
  stats.cjk = (body.match(/[\u3400-\u9fff]/g) || []).length;
  stats.words = (body.replace(/[\u3400-\u9fff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  stats.minutes = Math.max(1, Math.round(stats.cjk / 400 + stats.words / 220));

  return { ok: !warnings.some((w) => w.severity === 'warn'), warnings, stats };
}
