// "Which block?" (choose-guide-2026-12-11). One table of situations -> the block that fits, used in three places so
// they cannot drift: the docs (public/agents.md, llms.txt, guide.md and public/choose.md embed chooseTable() verbatim;
// tests/choose-guide.test.mjs checks it), and `mdshare-cli doctor` (adviseBlocks() below), which reads a draft and says
// where plain prose, or the wrong block, is carrying something a block would show better.
// Zero dependencies: mcp/scripts/build-local-assets.mjs ships this file as-is into the offline CLI (like lint.js).
// Suggestions are advice, never errors: stored Markdown is never rewritten and nothing here blocks a publish.

// Cells avoid the pipe character (it would end a table cell); block names are written without their option lists.
export const CHOOSE_ROWS = [
  ['You have a conclusion or a recommendation', '`## TL;DR` section', 'It renders as a summary card at the top; a skimmer gets the answer in ten seconds.', 'The whole document is a few lines.'],
  ['You want the reader\'s call: pick one or several of 2+ options, approve something, answer a question only they can', '`:::question` (`:::question-multi` for any number, `:::question-text` for free text)', 'A tap is recorded and you read it back; "which do you prefer?" in prose is lost in chat. Add `Recommended:` and `Intent: decision`.', 'You can find the answer yourself, or it is rhetorical. A table may sit above as evidence; the choice itself is the card. One card per decision.'],
  ['Asked to compare 3+ options on named criteria (price, speed, support...)', 'One Markdown table: options by criteria', 'Rows scan, numbers align, a phone gets cards. Keep the first column a short label.', 'Two criteria (use a list), or cells that are paragraphs (use `:::compare` or `:::cards`). Do not split one comparison into a section per criterion.'],
  ['2-3 alternatives, each explained in a few lines', '`:::compare` (or `:::cards`)', 'Side-by-side columns; the last one is highlighted as the pick.', 'Many criteria must line up (use a table).'],
  ['Showing what changed: old vs new UI, code, config or image', '`:::before-after`', 'A draggable divider shows exactly what moved. Exactly two `###` sections.', 'More than two states (use `:::tabs`) or nothing to see side by side.'],
  ['A how-to the reader follows themselves, one step at a time', '`:::steps reveal`', 'Shows one step with "Next step"; printing shows all.', 'The steps explain how a system works rather than what to do (use a diagram).'],
  ['A status update or plan: some items done, some open', '`:::steps` with `[x]` and `[ ]` lines', 'A timeline with done marks. A table of statuses hides the order.', 'Dates and durations matter (use a mermaid `timeline` or `gantt`).'],
  ['Asked to explain how a process or system works: stages, branches, retries, how parts connect', 'Mermaid `flowchart` (a fenced mermaid block)', 'A picture says it faster and takes the page\'s skin. Put it next to the paragraph it explains.', 'Two or three linear steps (one sentence) or more than about 12 nodes (split it). A prose list of stages is not a substitute.'],
  ['Who calls whom, in what order (login flows, API handshakes)', 'Mermaid `sequenceDiagram`', 'Order and handoffs are the point.', 'One actor, or no order.'],
  ['The reader should WATCH it happen: a request moving through a system, data flowing', '`:::motion` (with a caption)', 'The reader\'s browser plays it; no file to install or host. The caption is real text.', 'The structure is static (use a diagram), it is decoration, or it is the 3rd one in the doc. For an MP4 file: `mdshare-cli video`.'],
  ['3-5 headline numbers; or one number that leads a section', '`:::stats` (row of cards); `:::stat` (big count-up number)', 'Numbers scan; `{up}`/`{down}` tint the change.', 'One number inside a sentence, or numbers that need context (use a table).'],
  ['A trend, a share of a whole, a 2x2', 'Mermaid `xychart-beta`, `pie` or `quadrantChart`', 'Drawn in the page colours and readable on a phone.', 'The reader needs the exact values (use a table).'],
  ['2+ screenshots or photos; a recording', '`:::gallery`; `:::video`', 'Grid with tap-to-enlarge (alt text is the caption); a player that plays muted in view. Upload first, use `media:ID`.', 'One image (a plain `![alt](media:ID)`), or something `:::motion` can draw.'],
  ['Walk through a picture or screen in stages as the reader scrolls', '`:::scrolly`', 'A sticky picture with steps that scroll past.', 'Fewer than two steps.'],
  ['One thing the reader must not miss', '`> [!WARNING]` or `> [!IMPORTANT]` callout', 'A callout stops the eye.', 'Ordinary asides, or more than about three per document.'],
  ['The same thing in several flavours (curl or JS, macOS or Linux)', '`:::tabs`', 'The reader sees only theirs.', 'The reader must compare them side by side.'],
  ['Commands or code', 'Fenced code with a language', 'Highlighting and a copy button.', 'The whole document in one fence, or prose inside a fence.'],
  ['Jargon; something to keep', '`## Glossary`; a last `## Key takeaways`', 'Definitions on first use; a recap card.', 'No new terms; fewer than two takeaways.'],
  ['A picture to set the tone (not data)', 'A cover image (`generate_image`)', 'One per document gives it a face.', 'It would carry a number or a structure (use a chart or a diagram).'],
  ['An argument, reasoning, a story, a short answer, a single fact', 'Plain prose under `##` headings', 'Reasoning needs sentences; blocks are for structure a scanner needs.', 'Anything that is really a list, comparison, sequence or number set. If removing the block loses nothing, do not add it.'],
];

// The text above the table, shared by every doc that embeds it. Plain Markdown, no pipes.
export const CHOOSE_INTRO = [
  'Pick the block from the situation, not from what looks nice. Ask in this order; the first yes wins, and one document may use several:',
  '',
  '1. Do you need the reader\'s call or answer? Use `:::question`. A table can sit above it as evidence; the choice itself is the card.',
  '2. Are you explaining how something works or flows (stages, branches, retries, who calls whom)? Draw a mermaid diagram. Use `:::motion` only when watching it happen is the point.',
  '3. Is it the same few attributes across 3+ items? One table.',
  '4. Is it numbers, a change, images, a how-to or a status list? The matching row below.',
  '5. Otherwise it is an argument or a story: plain prose under headings. If removing a block would lose nothing, leave it out.',
  '',
  'Syntax: close every `:::block` with a bare `:::` line; a diagram is a fenced mermaid code block (there is no `:::mermaid`). `mdshare-cli doctor draft.md` reads a draft and names the spots where prose or a wrong block carries one of these. The same table lives at [/choose.md](/choose.md).',
].join('\n');

export const CHOOSE_HEADER = ['Situation', 'Use', 'Why', 'Not when'];

export function chooseTable() {
  const row = (c) => `| ${c.join(' | ')} |`;
  return [row(CHOOSE_HEADER), row(CHOOSE_HEADER.map(() => '---')), ...CHOOSE_ROWS.map(row)].join('\n');
}

// What the docs embed under "## Which block?": the intro, then the table. scripts/sync-choose-docs.mjs rewrites it; tests check it.
export function chooseSection() {
  return `## Which block?\n\n${CHOOSE_INTRO}\n\n${chooseTable()}\n`;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const IMG_LINE = /^\s*!\[[^\]]{0,500}\]\([^)\s][^)]{0,2000}\)\s*$/; // `[^)\s][^)]*` matches what `[^)\s]+[^)]*` did, without the ambiguous split (quadratic on a long unclosed url)
const ARROW = /(-{1,2}>|={1,2}>|→|⇒)/g;
const STAT_LEAD = /^\s*[-*+]\s+\**\s*(?:[~≈+-]?[$€£¥]\s?\d[\d,.]*\s?(?:[KMBkmb]\b|万|亿)?|[~≈+-]?\d[\d,.]*\s?%|[~≈+-]?\d[\d,.]*\s?(?:[KMBkmb]\b|x\b|ms\b|万|亿)|\d{1,3}(?:,\d{3})+)\**\s/;
const DECISION_RE = /\b(which (?:one|option|approach|of these)\b[^?\n]*\?|should (?:we|i)\b[^?\n]*\bor\b[^?\n]*\?|let me know (?:which|if you (?:prefer|want))|please (?:choose|decide|pick)\b|need(?:s)? (?:your|a) decision|(?:do you|would you) prefer|your call\b)|请选择|请决定|你(?:更)?倾向|需要你(?:来)?(?:决定|选择)|选哪个|你觉得哪/i;
const OPTION_LEAD = /^\s*(?:[-*+]\s+|#{2,4}\s+)?\**(?:option|choice|方案|选项)\s*[A-C1-3]\b/i;
const STEP_LEAD = /^\s*(?:[-*+]\s+)?\**(?:step\s*\d+|first|second|third|then|next|after that|finally|lastly|第[一二三四五六七八九十]步|首先|然后|接着|最后)\**\s*[,:：，.]/i;
const DATE_LEAD = /^\s*(?:[-*+]\s+)?\**(?:\d{4}-\d{2}-\d{2}|\d{4}\/\d{1,2}(?:\/\d{1,2})?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}|q[1-4](?: \d{4})?|\d{1,2}月\d{1,2}[日号]?)\**\s*[:：—–-]/i;
const CALLOUT_LEAD = /^\s*\**(?:warning|important|caution|danger|警告|注意)\**\s*[:：]/i;
const SUMMARY_HEAD = /^#{2,3}\s*(?:tl;?dr|summary|bottom line|key takeaways|conclusion|结论|一句话结论|总结|摘要)\b/i;
// a heading, a bold-only line or "Label:" where the label is Before/Old/Original/... (optionally plus one word: "Old code")
const BEFORE_LEAD = /^\s*(?:#{2,4}\s*|\*\*)(?:before|old|original|previous|legacy)(?:\s+\w+)?\**\s*(?:[:：—-]|$)|^\s*(?:before|old)(?:\s+\w+)?\s*[:：—]/i;
const AFTER_LEAD = /^\s*(?:#{2,4}\s*|\*\*)(?:after|new|updated|revised)(?:\s+\w+)?\**\s*(?:[:：—-]|$)|^\s*(?:after|new)(?:\s+\w+)?\s*[:：—]/i;
const STAGE_HEAD = /^#{2,4}\s*(?:\d+[.)]|step\s*\d+|stage\s*\d+|phase\s*\d+)/i;
const DIRECTIVE_OPEN = /^:::([a-z][a-z-]*)\b(.*)$/;

const stripCode = (s) => s.replace(/`[^`]*`/g, '');

function scan(markdown) {
  const lines = (typeof markdown === 'string' ? markdown : '').split('\n');
  let start = 0;
  if (lines[0] === '---') { const end = lines.indexOf('---', 1); if (end > 0) start = end + 1; }
  const prose = []; // { n, text, quote } lines outside fences, blocks and tables
  const directives = []; // { name, arg, line, body: [] }
  const mermaid = []; // { line, body: [] }
  let fence = null;
  let dir = null;
  for (let i = start; i < lines.length; i++) {
    const raw = lines[i];
    const n = i + 1;
    const f = FENCE.exec(raw);
    if (fence) {
      if (f && f[1][0] === fence.marker[0] && f[1].length >= fence.marker.length && f[2].trim() === '') fence = null;
      else fence.body.push(raw);
      continue;
    }
    if (f) {
      fence = { marker: f[1], line: n, lang: f[2].trim().split(/\s+/)[0].toLowerCase(), body: [] };
      if (fence.lang === 'mermaid') mermaid.push(fence);
      if (dir) dir.body.push(raw);
      continue;
    }
    const dm = DIRECTIVE_OPEN.exec(raw);
    if (dm && dm[1] !== 'verdict') { dir = { name: dm[1], arg: dm[2].trim(), line: n, body: [] }; directives.push(dir); continue; }
    if (/^:::\s*$/.test(raw)) { dir = null; continue; }
    if (dir) { dir.body.push(raw); continue; }
    const trimmed = raw.trim();
    if (!trimmed) { prose.push({ n, text: '', quote: false, blank: true }); continue; }
    if (trimmed.startsWith('|')) continue; // table row
    const quote = trimmed.startsWith('>');
    prose.push({ n, text: quote ? trimmed.replace(/^>\s?/, '') : raw, quote });
  }
  return { lines, prose, directives, mermaid };
}

function mermaidEdges(body) {
  return body.filter((l) => /(--+>|-\.->|==+>|---)/.test(l) && !/^\s*%%/.test(l)).length;
}

// Returns [{ rule, line, found, use, why }] in document order (at most 30). `use` is the block to reach for.
export function adviseBlocks(markdown) {
  const { prose, directives, mermaid } = scan(markdown);
  const out = [];
  const add = (rule, line, found, use, why) => { if (out.length < 30) out.push({ rule, line, found, use, why }); };
  const used = new Set(directives.map((d) => d.name));
  const hasQuestion = [...used].some((n) => n.startsWith('question'));
  const text = prose.filter((p) => !p.blank && !p.quote);
  const callouts = prose.filter((p) => p.quote && /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.test(p.text)).length + directives.filter((d) => ['note', 'tip', 'warning', 'important', 'caution'].includes(d.name)).length;

  // --- plain prose where a block would show it better ---
  if (!hasQuestion) {
    const q = text.find((p) => DECISION_RE.test(stripCode(p.text)));
    const opts = text.filter((p) => OPTION_LEAD.test(p.text));
    if (q) add('decision-prose', q.n, `"${q.text.trim().slice(0, 60)}" asks the reader to decide in prose`, ':::question (with Recommended: and Intent: decision)', 'a tap is recorded and read back; a prose question is lost in chat');
    else if (opts.length >= 2) add('decision-prose', opts[0].n, `${opts.length} "Option X" lines presented in prose`, ':::question (one choice per option, Recommended:)', 'the reader can answer by tapping, and you read the answer back');
  }
  if (!used.has('steps')) {
    const steps = text.filter((p) => STEP_LEAD.test(p.text));
    if (steps.length >= 3) add('steps-prose', steps[0].n, `${steps.length} lines that start "Step N" / "First" / "Then" / "Finally"`, ':::steps reveal (a procedure) or a mermaid flowchart (4+ stages or branches)', 'one step at a time, or a picture, scans faster than a paragraph of sequence words');
  }
  if (!mermaid.length) {
    for (const p of text) {
      const arrows = (stripCode(p.text).match(ARROW) || []).length;
      if (arrows >= 3) { add('arrow-chain', p.n, `an arrow chain of ${arrows + 1} stages in one line`, 'a mermaid flowchart (or :::motion flow if the point is how it changes over time)', 'a picture takes the page skin and the reader sees the shape'); break; }
    }
  }
  if (!used.has('stats') && !used.has('stat')) {
    for (let i = 0; i < prose.length; i++) {
      let j = i;
      while (j < prose.length && STAT_LEAD.test(prose[j].text) && !prose[j].quote) j++;
      if (j - i >= 3) { add('stats-list', prose[i].n, `${j - i} bullets that each start with a figure`, ':::stats (value | label per line)', 'headline numbers show as cards instead of a list'); break; }
    }
  }
  if (!mermaid.length && !used.has('motion') && !used.has('steps')) {
    const stages = prose.filter((p) => !p.blank && !p.quote && STAGE_HEAD.test(p.text));
    if (stages.length >= 4) add('numbered-stages', stages[0].n, `${stages.length} numbered stage headings and no diagram`, 'a mermaid flowchart (how it works), or :::steps reveal (a how-to the reader follows)', 'the shape of a process is quicker to see than to read');
  }
  if (!used.has('before-after') && !used.has('compare')) {
    const b = text.find((p) => BEFORE_LEAD.test(p.text));
    const a = b && text.find((p) => p.n > b.n && AFTER_LEAD.test(p.text));
    if (b && a) add('before-after-prose', b.n, '"Before"/"After" (or Old/New) written as plain lines or headings', ':::before-after (UI, code, image) or :::compare (text)', 'the reader sees both and the divider shows what moved');
  }
  if (!used.has('steps')) {
    const dated = text.filter((p) => DATE_LEAD.test(p.text));
    if (dated.length >= 3) add('timeline-prose', dated[0].n, `${dated.length} dated lines`, ':::steps with [x] / [ ] (progress) or a mermaid timeline or gantt', 'a timeline shows what is done and what is next');
  }
  const shell = text.filter((p) => /^\s*\$ \S/.test(p.text));
  if (shell.length >= 2) add('shell-prose', shell[0].n, `${shell.length} "$ command" lines outside a code fence`, 'a fenced code block with a language (bash)', 'highlighting, a copy button, and no stray formatting inside commands');
  if (!used.has('gallery')) {
    const imgs = prose.filter((p) => !p.blank);
    for (let i = 0; i < imgs.length; i++) {
      let j = i;
      while (j < imgs.length && IMG_LINE.test(imgs[j].text)) j++;
      if (j - i >= 3) { add('image-run', imgs[i].n, `${j - i} images in a row`, ':::gallery', 'a grid with tap-to-enlarge instead of a tall stack'); break; }
      if (j > i) i = j - 1;
    }
  }
  const warn = prose.find((p) => !p.quote && !p.blank && CALLOUT_LEAD.test(p.text));
  if (warn) add('callout-prose', warn.n, `"${warn.text.trim().slice(0, 40)}" is a plain paragraph`, '> [!WARNING] or > [!IMPORTANT]', 'a callout stops the eye; a paragraph does not');
  const bodyText = text.map((p) => p.text).join('\n');
  const cjk = (bodyText.match(/[\u3400-\u9fff]/g) || []).length;
  const words = (bodyText.replace(/[\u3400-\u9fff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  if ((words >= 400 || cjk >= 800) && !used.has('summary') && !prose.some((p) => SUMMARY_HEAD.test(p.text))) add('no-summary', 1, `a long document (${words + cjk} ${cjk > words ? 'characters' : 'words'}) with no TL;DR`, 'a "## TL;DR" section first', 'it becomes the summary card; skimmers get the answer first');
  // A paragraph is a run of plain lines; headings, list items and quotes end it (a long list is not a wall).
  let runStart = 0; let runLen = 0;
  for (const p of [...prose, { blank: true, n: 0, text: '' }]) {
    const breaks = p.blank || p.quote || /^\s*(?:[-*+]|\d+[.)]|#{1,6})\s/.test(p.text);
    if (breaks) { if (runLen >= (cjk > words ? 700 : 1400)) add('wall-of-text', runStart, `one paragraph of ${runLen} characters`, 'headings, a list or a table', 'a wall of text is skipped'); runLen = 0; continue; }
    if (!runLen) runStart = p.n;
    runLen += p.text.length;
  }

  // --- a block used where another fits better ---
  for (const d of directives) {
    const body = d.body;
    if (d.name === 'gallery') {
      const imgs = body.filter((l) => /!\[[^\]]{0,500}\]\(/.test(l)).length;
      if (imgs === 1) add('gallery-single', d.line, ':::gallery with one image', 'a plain ![alt](media:ID) image', 'a grid of one is just an image');
    }
    if (d.name === 'stats') {
      const rows = body.filter((l) => l.trim()).length;
      if (rows === 1) add('stats-single', d.line, ':::stats with one number', ':::stat (one big number) or put it in a sentence', 'a row of one card is a sentence');
    }
    if (d.name === 'tabs' && body.filter((l) => /^#{2,4}\s+\S/.test(l)).length < 2) add('tabs-single', d.line, ':::tabs with fewer than two tabs', 'plain content under a heading', 'tabs hide content for no reason');
    if (d.name === 'compare') {
      const heads = body.filter((l) => /^#{2,4}\s+\S/.test(l)).map((l) => l.replace(/^#+\s+/, '').trim().toLowerCase());
      const media = body.some((l) => /!\[[^\]]{0,500}\]\(/.test(l) || FENCE.test(l));
      if (heads.length === 2 && heads[0] === 'before' && heads[1] === 'after' && media) add('compare-before-after', d.line, ':::compare with Before/After panes holding images or code', ':::before-after', 'a draggable divider shows exactly what changed');
    }
  }
  for (const d of directives) {
    if (d.name === 'mermaid') add('mermaid-as-block', d.line, ':::mermaid is not a block', 'a fenced code block that starts with three backticks and the word mermaid', 'a diagram is a fenced mermaid block; a ::: line shows as plain text');
  }
  if (callouts >= 4) add('callout-overuse', 1, `${callouts} callouts`, 'keep one to three; fold the rest into the text', 'when everything is flagged, nothing is');
  for (const m of mermaid) {
    const first = (m.body.find((l) => l.trim() && !/^\s*%%/.test(l)) || '').trim();
    if (!/^(flowchart|graph)\b/.test(first)) continue;
    const edges = mermaidEdges(m.body);
    if (edges <= 2) add('mermaid-trivial', m.line, `a flowchart with ${edges} edge${edges === 1 ? '' : 's'}`, 'one sentence', 'a diagram of two or three steps adds nothing a sentence does not');
    else if (edges >= 18) add('mermaid-huge', m.line, `a flowchart with ${edges} edges`, 'two diagrams, one idea each (about 12 nodes at most)', 'big diagrams get tiny on a phone');
  }
  out.sort((a, b) => a.line - b.line);
  return out;
}
