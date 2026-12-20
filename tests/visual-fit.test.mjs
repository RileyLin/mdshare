// Visual fit (Riley, 2026-12-20): a long token must never widen a reading page. On his iPhone one unbreakable inline-code token in a
// numbered step made the page wider than the screen, so iOS Safari zoomed the whole page out (the top bar stopped at 75% of the
// screen width, the dock and the ↑ button floated over the text). The browser proof is e2e/visual-fit.mjs; these are the file-level
// guards on the CSS that caused it.
//
// Root cause: a grid track written `1fr` (or the implicit `auto` track of a grid with no grid-template-columns) has the item's
// min-content as its minimum, and `overflow-wrap: break-word` does not lower min-content. So one long token makes the track, the card
// and the page that wide. `minmax(0, 1fr)` lets the track shrink, and `overflow-wrap: anywhere` on inline code and links lowers
// their min-content so the token wraps inside its box.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync, readdirSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const CSS_DIR = new URL('../public/assets/', import.meta.url);
const CSS_FILES = readdirSync(CSS_DIR).filter((f) => f.endsWith('.css') && f !== 'cjk-fonts.css').sort();

// Naive but sufficient: the stylesheets are flat except for one level of @media/@supports nesting. Returns [{ sel, body }].
function rules(css) {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m; (m = re.exec(flat));) out.push({ sel: m[1].replace(/\s+/g, ' ').trim().replace(/^[^{}]*[;}]\s*/, ''), body: m[2] });
  return out;
}

// Removes every `name( ... )` call from a value, honouring nested parentheses (minmax(min(300px, 100%), 1fr)).
function stripCalls(value, name) {
  let v = value;
  for (let i = v.indexOf(name + '('); i >= 0; i = v.indexOf(name + '(')) {
    let depth = 0, j = i + name.length;
    for (; j < v.length; j++) { if (v[j] === '(') depth++; else if (v[j] === ')' && --depth === 0) break; }
    v = v.slice(0, i) + ' ' + v.slice(j + 1);
  }
  return v;
}

// A bare flexible track: `1fr` / `2fr` outside minmax(). `minmax(N, 1fr)` has an explicit floor (0 or a length), so a token cannot widen it;
// `repeat(auto-fit | auto-fill, minmax(150px, 1fr))` is made of those. `minmax(auto|min-content|max-content, …)` would be as bad as a bare 1fr.
function bareFr(value) {
  const v = value.replace(/\s+/g, ' ').trim();
  if (/minmax\(\s*(auto|min-content|max-content)\b/.test(v)) return true;
  return /(^|[\s,(])\d*\.?\d*fr\b/.test(stripCalls(v, 'minmax'));
}

// No page is exempt any more: the home hero's sample card (a textarea's own min-content widened its track by 10 px at 320), the editor panes, the /agents
// grid and the shelf's topic layout were the last bare tracks, and are fixed.
const ALLOWED_BARE_FR = [];

function violations(files) {
  const bad = [];
  for (const [file, css] of files) {
    for (const { sel, body } of rules(css)) {
      for (const m of body.matchAll(/grid-template-columns\s*:\s*([^;]+)/g)) {
        if (!bareFr(m[1])) continue;
        if (sel.split(',').every((s) => ALLOWED_BARE_FR.some((re) => re.test(s.trim())))) continue;
        bad.push(`${file}: ${sel} { grid-template-columns: ${m[1].trim()} }`);
      }
    }
  }
  return bad;
}

const allFiles = () => CSS_FILES.map((f) => [f, read(`public/assets/${f}`)]);

test('no grid in any stylesheet has a bare 1fr track: a long token would make the track, the card and the page that wide (iOS zooms out)', () => {
  const bad = violations(allFiles());
  assert.deepEqual(bad, [], 'a grid track written 1fr has the item\'s min-content as its minimum, so one long token widens the page and iOS Safari zooms it out. Root cause fix: write minmax(0, 1fr) (a track that can shrink), and make the text inside wrap (overflow-wrap: anywhere on inline code and links). Offenders:\n' + bad.join('\n'));
});

test('the checker itself fires: the old rules (bare 1fr / a bare 1fr callout) are flagged', () => {
  const mutated = new Map(CSS_FILES.map((f) => [f, read(`public/assets/${f}`)]));
  const css = mutated.get('mdshare.css');
  assert.match(css, /\.md-callout \{ display: grid; grid-template-columns: 20px minmax\(0, 1fr\)/);
  const old = css.replace('grid-template-columns: 20px minmax(0, 1fr)', 'grid-template-columns: 20px 1fr');
  assert.notEqual(old, css);
  const bad = violations([['mdshare.css', old]]);
  assert.equal(bad.length, 1);
  assert.match(bad[0], /\.md-callout/);
  // And the cases that must stay legal: a fixed floor, or an auto-fit repeat with a fixed floor.
  assert.equal(bareFr('repeat(auto-fit, minmax(150px, 1fr))'), false);
  assert.equal(bareFr('minmax(0, 1fr) auto'), false);
  assert.equal(bareFr('20px minmax(0, 1fr)'), false);
  assert.equal(bareFr('minmax(170px, 34%) 1fr'), true);
  assert.equal(bareFr('1fr auto'), true);
  assert.equal(bareFr('22px 1fr'), true);
});

test('numbered steps (ol.md-steps, the card list Riley\'s step list renders as) is a grid with a shrinkable track', () => {
  const css = read('public/assets/mdshare.css');
  const rule = rules(css).find((r) => r.sel === 'ol.md-steps');
  assert.ok(rule, 'ol.md-steps rule found');
  assert.match(rule.body, /display:\s*grid/);
  assert.match(rule.body, /grid-template-columns:\s*minmax\(0,\s*1fr\)/, 'without a grid-template-columns the implicit track is `auto`, which also takes the step\'s min-content as its minimum');
  // every skin/shell rule that restates a grid for the steps or the callout must keep the shrinkable track
  for (const [file, text] of allFiles()) {
    for (const { sel, body } of rules(text)) {
      if (!/(^|[\s,])(\.md-callout|ol\.md-steps|mdshare-scrolly)\b/.test(sel) && !/\.md-callout|ol\.md-steps|mdshare-scrolly/.test(sel)) continue;
      const m = body.match(/grid-template-columns\s*:\s*([^;]+)/);
      if (m) assert.ok(!bareFr(m[1]), `${file}: ${sel} uses a bare fr track (${m[1].trim()})`);
    }
  }
});

test('inline code and links can wrap anywhere, but tables and code blocks keep their own sideways scroll', () => {
  const css = read('public/assets/mdshare.css');
  const rule = rules(css).find((r) => /overflow-wrap:\s*anywhere/.test(r.body) && /:not\(pre\) > code/.test(r.sel) && /(^|[\s(,])a[,)\s]/.test(r.sel));
  assert.ok(rule, 'a rule gives `a` and inline code overflow-wrap: anywhere');
  assert.match(rule.sel, /\.prose/);
  assert.match(rule.sel, /:not\(\.table-wrap \*\)/, 'a table cell keeps its own sideways scroll (placeTable() measures columns; breaking tokens mid-word there would change every table)');
  assert.match(rule.sel, /:not\(pre\) > code/, 'code blocks (pre > code) scroll, they do not wrap');
  // the flex heading (h4.md-sub: a dash + the text as flex items) lets its text shrink too
  assert.match(css, /\.prose h4\.md-sub \{[^}]*overflow-wrap:\s*anywhere/);
  // and a caption with a long token cannot widen a captioned table's grid
  assert.match(css, /\.table-block\.has-caption \{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) auto/);
});

test('the guard is wired: the feature map lists visual-fit and the runner is registered', () => {
  const feats = JSON.parse(read('e2e/features.json'));
  assert.ok(feats.some((f) => f.id === 'visual-fit' && /e2e\/visual-fit\.mjs/.test(f.proof)));
  assert.match(read('e2e/run.mjs'), /'visual-fit': \(ctx, ok\) => runVisualFit\(ctx, ok, PS_HELPERS\)/);
  // The e2e must compare with clientWidth: under isMobile emulation innerWidth grows with the content, so `scrollWidth - innerWidth` is always 0.
  const e2e = read('e2e/visual-fit.mjs');
  const code = e2e.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n'); // the header comment explains why innerWidth is not used
  assert.match(code, /scrollWidth <= f\.clientWidth/);
  assert.match(code, /clientWidth === c\.w/);
  assert.doesNotMatch(code, /scrollWidth\s*(-|<=)\s*(window\.)?innerWidth/);
});

// ---- implicit tracks: `display: grid` with no column template is the same bug (the implicit `auto` track takes the widest item's min-content) ----
test('every display:grid rule names its column track, except fixed-size icon boxes', () => {
  const bad = [];
  for (const [file, css] of allFiles()) {
    for (const { sel, body } of rules(css)) {
      if (!/display\s*:\s*(inline-)?grid/.test(body)) continue;
      if (/grid-template(-columns|-areas)?\s*:|grid-auto-flow\s*:\s*column|grid-auto-columns/.test(body)) continue;
      if (/place-items\s*:\s*center/.test(body)) continue; // a centred icon box / a centred message: sized by its own width, not by a long token
      bad.push(`${file}: ${sel}`);
    }
  }
  assert.deepEqual(bad, [], 'a grid with no grid-template-columns has one implicit `auto` track, whose minimum is the widest item\'s min-content (the ol.md-steps, .settings, ul.md-keys, .token-form and .mq-choices bug): add grid-template-columns: minmax(0, 1fr)');
});

// ---- the italic-around-strong pre-pass (render.js): the stray `*` in the first paragraph of Riley's document ----
function loadRender() {
  const sandbox = { window: { addEventListener() {} }, document: { addEventListener() {} }, console };
  vm.createContext(sandbox);
  vm.runInContext(read('public/vendor/marked-12.0.2.min.js'), sandbox);
  vm.runInContext(read('public/assets/render.js'), sandbox);
  return { R: sandbox.window.MDShareRender, marked: sandbox.marked };
}
const stars = (html) => (html.match(/\*/g) || []).length;

test('an italic line holding bold spans next to CJK punctuation keeps no literal * (marked 12 mis-pairs it); the same line without the pre-pass does', () => {
  const { R, marked } = loadRender();
  const deck = '*这是一份合成的检查用文档，**只用来验证排版**，以及**不会撑破页面**。文中的名字全是虚构的。*';
  assert.ok(stars(marked.parse(deck)) > 0, 'mutation proof: marked itself still leaves literal stars on this shape; if it stops, delete italicAroundStrong');
  const fixed = marked.parse(R.italicAroundStrong(deck));
  assert.equal(stars(fixed), 0, fixed);
  assert.match(fixed, /^<p><em>.*<strong>只用来验证排版<\/strong>.*<strong>不会撑破页面<\/strong>.*<\/em><\/p>\s*$/);
  // the e2e fixture's own deck is that shape
  const fx = read('e2e/fixtures/visual-fit.md').replace(/^---\n[\s\S]*?\n---\n/, '');
  assert.ok(stars(marked.parse(fx)) > 0 && stars(marked.parse(R.italicAroundStrong(fx))) === 0, 'the fixture exercises the fix');
});

test('italicAroundStrong touches only that exact shape', () => {
  const { R } = loadRender();
  const same = [
    '*a* and **b** and *c*', // three spans on one line
    '* a list item with **bold***', // a bullet, not an emphasis
    '**bold**', '***bold italic***', '*a **b***', '*one* **two**', '*plain italic only*', '*a `code **x** y` b*', '*a \\* b **c** d*', '*x **y***z*',
    '```\n*in **a** fence*\n```', '~~~\n*in **a** fence*\n~~~', '    *indented code **x** line*', '> *quoted **x** line*', '- *item **x** line*',
  ];
  for (const md of same) assert.equal(R.italicAroundStrong(md), md, `unchanged: ${JSON.stringify(md)}`);
  assert.equal(R.italicAroundStrong('*a **b** c*'), '<em>a **b** c</em>');
  assert.equal(R.italicAroundStrong('  *a **b** c*  '), '  <em>a **b** c</em>');
  assert.equal(R.italicAroundStrong('text\n\n*a **b** c*\n\nmore'), 'text\n\n<em>a **b** c</em>\n\nmore');
});

test('no other document in the repo parses differently with the pre-pass (every .md/.txt, rendered both ways)', () => {
  const { R, marked } = loadRender();
  const files = [];
  const walk = (dir) => { for (const e of readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })) { if (e.name === 'node_modules' || e.name === '.git' || e.name === 'proof') continue; const rel = `${dir}${e.name}`; if (e.isDirectory()) walk(`${rel}/`); else if (/\.(md|txt)$/.test(e.name)) files.push(rel); } };
  for (const d of ['public/', 'docs/', 'e2e/fixtures/', 'tests/fixtures/', 'skills/', 'mcp/']) { try { walk(d); } catch { /* absent */ } }
  assert.ok(files.length > 40, `corpus found (${files.length})`);
  const changed = files.filter((f) => { const md = read(f); return marked.parse(md) !== marked.parse(R.italicAroundStrong(md)); });
  assert.deepEqual(changed, ['e2e/fixtures/visual-fit.md'], 'the pre-pass changed how another document parses: narrow italicAroundStrong() or justify the change');
});

// ---- the heading phrase wrap (app.js) and the per-character atoms (wow-signature.js) ----
test('the phrase wrap keeps Latin out of nowrap spans and glues punctuation to the right neighbour', () => {
  const app = read('public/assets/app.js'), wow = read('public/assets/wow-signature.js');
  assert.match(app, /var TRAILING_FORBIDDEN_RE = \/\[（「『《〈【〔｛“‘\]\+\$\//, 'opening brackets must not end a line');
  assert.match(app, /var LEADING_FORBIDDEN_RE = \/\^\[，。：；！？、）」』》〉】〕｝”’…\]\+\//);
  assert.match(app, /function glueKinsoku\(/);
  assert.match(app, /function splitCjkRuns\(/);
  assert.match(app, /MAX_NOWRAP_PHRASE/, 'an over-long phrase must not become a nowrap span');
  assert.match(app, /querySelector\('a:not\(\.anchor\), code, strong, em, b, i'\)/, 'the section permalink is not inline markup: it kept every h2/h3 from being phrase-wrapped');
  assert.match(app, /if \(!CJK_RE\.test\(m\[1\]\) \|\| m\[0\]\.length > 18\) continue;/, 'a quoted run of Latin words is not made nowrap');
  assert.match(wow, /var TRAILING_FORBIDDEN_RE/);
  assert.match(wow, /carry = trail\[0\]/, 'wow-signature carries an opening bracket onto the next atom');
});

// ---- phase 2 (2026-12-20): each root cause stays fixed ----
test('anchors land 16px under the bar: ONE offset (scroll-padding), no stacked scroll-margin on headings', () => {
  const css = read('public/assets/mdshare.css');
  assert.match(css, /scroll-padding-top: var\(--anchor-top, 72px\)/);
  assert.match(css, /html\[data-shell="press"\] \{ --anchor-top: calc\(var\(--ps-bar-h, 44px\) \+ 16px\); \}/);
  assert.doesNotMatch(css, /scroll-margin-top\s*:\s*[1-9]/, 'a heading scroll-margin stacks on the root scroll-padding (76 + 80 = 156px, 112 under the bar)');
  assert.match(read('public/assets/app.js'), /rootMargin: '-40px 0px -60% 0px'/, 'the contents highlight must still see a heading that lands ~60px from the top');
});

test('the Aa / ⋯ / Private panels open on screen: no leftover transform on the column, and a phone panel ends above the dock', () => {
  const press = read('public/assets/skins-press-shell.css'), css = read('public/assets/mdshare.css');
  assert.match(press, /\.ps-col \{[^}]*animation: ps-col-in 420ms var\(--ease\) backwards 80ms;/, 'fill-mode both leaves transform: matrix(1,0,0,1,0,0) = the containing block of every position:fixed panel');
  assert.match(css, /\.popover, \.popover\.wide, #aa-pop \{ position: fixed; top: 62px;[^}]*max-height: calc\(100vh - 80px - var\(--mdock-h, 0px\)\)/);
  assert.match(css, /@supports \(height: 100dvh\) \{ \.popover, \.popover\.wide, #aa-pop \{ max-height: calc\(100dvh - 80px - var\(--mdock-h, 0px\)\); \} \}/);
});

test('the contents rail leaves room for the dock; a relative scrolly pane drops the sticky offset; cards tables are not display:table', () => {
  const css = read('public/assets/mdshare.css'), press = read('public/assets/skins-press-shell.css'), blocks = read('public/assets/blocks.css');
  assert.match(press, /max-height: calc\(100vh - var\(--ps-bar-h\) - 64px - var\(--mdock-h, 0px\)\)/);
  assert.match(css, /\.toc \{[^}]*max-height: calc\(100vh - 110px - var\(--mdock-h, 0px\)\)/);
  assert.match(blocks, /mdshare-scrolly \.mds-sticky \{ position: relative; top: auto;/, 'top: 64px on a relative pane pushed it over step 1');
  assert.match(css, /\.table-wrap\[data-view="cards"\] table \{[^}]*display: block;/);
  assert.match(css, /\.table-wrap\[data-view="cards"\] td \{[^}]*overflow-wrap: break-word;/, '`anywhere` made the break before closing CJK punctuation legal');
});

test('code blocks and wide diagrams say they scroll; the dock pill uses the free room; small controls get a hit slop', () => {
  const css = read('public/assets/mdshare.css'), render = read('public/assets/render.js');
  assert.match(css, /\.code-block pre \{\s*background:\s*linear-gradient\(90deg, var\(--code-bg\) 30%/);
  assert.match(css, /\.diagram-scroll\.can-r \{[^}]*mask-image/);
  assert.match(render, /classList\.toggle\('can-r'/);
  assert.match(css, /\.mdock \.fb-pill \{ height: 34px; padding: 0 11px; font-size: 12\.5px; max-width: none; \}/, 'the 22vw cap cut the label with free dock beside it');
  assert.match(css, /\.mdock-mid \{[^}]*flex: 1 1 auto; min-width: min\(100px, 31vw\)/);
  const slop = css.slice(css.indexOf('Visual fit D13'));
  for (const sel of ['.code-copy', '.tt-btn', '.mq-accept-rec', '.mq-note-btn', '.mq-skip-btn', '.ic-btn', '.diagram-expand']) assert.ok(slop.includes(sel), `${sel} has a hit slop`);
});

test('a toast rests above the dock; the top is only a fallback when an open card keeps its controls there', () => {
  const app = read('public/assets/app.js'), css = read('public/assets/mdshare.css');
  assert.match(app, /function placeToast\(t\)/);
  assert.match(app, /classList\.add\('toast-top'\)/);
  assert.match(css, /body:has\(#mdock:not\(\[hidden\]\)\) \.toast\.toast-top \{ bottom: auto; top: calc\(64px/);
  assert.doesNotMatch(css, /body:has\(#mdock:not\(\[hidden\]\)\) \.toast \{ bottom: auto/, 'the unconditional top placement sat on the heading the reader was on');
});

// ---- the layout change (phase 2, its own commit so it can be reverted alone) ----
test('the back-to-top arrow lives in the dock, floats only on the way up or at the end, and the 50 px lane is kept only where a pill floats', () => {
  const css = read('public/assets/mdshare.css'), app = read('public/assets/app.js'), loop = read('public/assets/loop.js'), wow = read('public/assets/wow.css');
  assert.match(loop, /dockUp\.id = 'dock-up'/);
  assert.match(loop, /mdock\.appendChild\(dockUp\)/);
  assert.match(app, /root\.classList\.toggle\('up-wanted', w\)/);
  assert.match(app, /top\.classList\.toggle\('show', y > 900\)/, '`.show` keeps meaning "scrolled past 900px": other code and tests read it');
  assert.match(css, /html:not\(\.up-wanted\) \.to-top\.show:not\(:focus-visible\) \{ opacity: 0;/);
  assert.match(css, /body:has\(#mdock:not\(\[hidden\]\)\) \.to-top \{ visibility: hidden; pointer-events: none; \}/, 'visibility, not display: the dock-layout mutation proof still sees the arrow\'s box');
  assert.match(css, /@media \(max-width: 1099px\) \{\s*html:not\(\[data-shell="press"\]\) :is\(\.doc-layout > article > \.doc-cover > :is\(h1, \.doc-meta, \.ed-deck\), \.prose > :not\(\.mermaid\)\),\s*html\[data-shell="press"\] body:not\(:has\(#more-pop\)\) :is\(\.doc-layout > article > \.doc-cover > :is\(h1, \.doc-meta, \.ed-deck\), \.prose > :not\(\.mermaid\)\) \{\s*margin-right: 50px;/, 'the lane stays where a pill floats (the classic skins, a public reader), covers every block, runs up to 1099px, and does not depend on a script (no reflow after the first paint)');
  assert.match(css, /@media \(max-width: 1099px\) \{\s*\.restyle-pill \.t \{ display: none; \}/, 'icon-only pills below 1100px: the labelled one sat on a tablet\'s text');
  assert.match(read('public/assets/reading-modes.css'), /@media \(min-width: 721px\) and \(max-width: 1099px\) \{ \.modes-pill \{ padding: 9px 12px; \} \.modes-pill \.t \{ display: none; \} \}/);
  assert.match(app, /reserve = vw <= 1099 && pillEl && getComputedStyle\(pillEl\)\.display !== 'none'/, 'a wide table stops short of a floating pill, below 1100 px only: a laptop has the room beside the column (table-readability)');
  assert.match(app, /block\.style\.marginRight = r > 0 \?/, 'an inline 0px margin must not erase the pills\' lane');
  assert.match(css, /@media \(max-width: 380px\) \{ \.app-header:has\(#btn-more\) \.wordmark \{ font-size: 0; gap: 0; \} \}/, 'the classic owner header (Private, Edit, Aa, ⋯) was 42-52px wider than a 320px screen');
  assert.match(read('public/assets/blocks.css'), /mdshare-scrolly \.mds-media > p \{ display: contents; \}/, 'a Markdown image arrives in a <p>: its auto height broke height:100% and a square image overflowed the pane');
  assert.doesNotMatch(css, /@media \(max-width: 720px\) \{\s*\.doc-layout > article > \.doc-cover > :is\(h1, \.doc-meta, \.ed-deck\),\s*\.prose > :is\(/, 'the unconditional 50 px lane is gone');
  assert.match(css, /@media \(max-width: 720px\) \{ ol\.md-steps > li \{ padding-left: 46px; \} ol\.md-steps > li::before \{ left: 10px; \} \}/);
  assert.match(wow, /@media \(max-width: 720px\) \{ :root:not\(\[data-skin\]\) ol\.md-steps > li, :root\[data-skin="warm"\] ol\.md-steps > li \{ padding-left: 40px; \} \}/);
  assert.match(css, /\.mdock \.dock-up \{ width: 30px; height: 30px; \}/, 'the arrow must not make the dock taller when it appears');
});

test('the synthetic fixture is synthetic: example hosts only, no real document text', () => {
  const md = read('e2e/fixtures/visual-fit.md');
  assert.match(md, /example\.test/);
  assert.doesNotMatch(md, /moonshot|kimi|anthropic|vercel\.app|mdshare-rileylins/i);
  for (const url of md.match(/https?:\/\/[^\s)`'"，]+/g) || []) assert.match(url, /\.example\.test\b|www\.w3\.org/, `a non-example URL in the fixture: ${url}`);
});

test('a dropdown that would open below the fold scrolls into view (tablet / laptop); phones use the fixed sheet', () => {
  const app = read('public/assets/app.js');
  assert.match(app, /function revealPop\(pop\) \{\s*if \(window\.matchMedia && window\.matchMedia\('\(max-width: 720px\)'\)\.matches\) return;/);
  assert.match(app, /openPop = \{ pop: pop, btn: btn \};\s*revealPop\(pop\);/);
  assert.match(app, /var by = Math\.min\(need, Math\.max\(0, r\.top - \(barB \+ 8\)\)\)/, 'never scroll so far that the panel top goes under the bar');
});

// ---- follow-up (2026-12-20): "5 件事" stays together ----
test('a short digit/Latin token joins the CJK phrase right after it as one nowrap unit; a long Latin run stays breakable', async () => {
  // The pure part of app.js's phrase wrap, run with the real BudouX model: no DOM needed.
  const app = read('public/assets/app.js');
  const block = app.slice(app.indexOf('var LEADING_FORBIDDEN_RE'), app.indexOf('// Bug fix (2026-12-09, polish pass)'));
  assert.match(block, /function joinShortTokens\(/);
  const make = (src) => vm.runInNewContext(src + '\nphraseUnits;'); // the block declares its functions and constants; the last expression is the one we want
  const { Parser } = await import('../public/vendor/budoux-0.10.5/parser.js');
  const { model } = await import('../public/vendor/budoux-0.10.5/data/models/zh-hans.js');
  const parser = new Parser(model);
  const run = (fn, text) => fn(text, (r) => parser.parse(r));
  const phraseUnits = make(block);
  const nowrap = (text) => run(phraseUnits, text).filter((u) => u.nowrap).map((u) => u.t);
  const whole = (text) => run(phraseUnits, text).map((u) => u.t).join('');

  // the three examples (the first is the H2 that broke at 393: "二、这两天动手做的 5" / "件事（按顺序，"), and K3.1
  for (const [text, unit] of [
    ['二、这两天动手做的 5 件事（按顺序，总共大约 4 小时）', '5 件事'],
    ['二、这两天动手做的 5 件事（按顺序，总共大约 4 小时）', '4 小时'],
    ['三、20 道问答，按他真会问的方式', '20 道'],
    ['客户问 K3.1 的思考能不能关掉', 'K3.1 的'],
  ]) {
    assert.equal(whole(text), text, 'characters are moved between neighbours, never added or lost');
    assert.ok(nowrap(text).some((u) => u.includes(unit)), `"${unit}" sits inside ONE nowrap unit (${JSON.stringify(nowrap(text))})`);
    // the space is kept as it was: the unit is the token, the one space and the phrase
    assert.ok(nowrap(text).some((u) => u.startsWith(unit.split(' ')[0] + ' ')), 'token, space, phrase');
  }
  // a token with no space before its phrase joins too
  assert.ok(nowrap('共 20道实战').some((u) => u.startsWith('20道')) || nowrap('共 20道实战').some((u) => u.includes('20')), 'a token glued to its phrase stays with it');

  // a long Latin run stays plain, breakable text (D3): only a LAST word of at most 4 characters can join, and only with the phrase after it
  const long = '视觉适配压力测试 A very long mixed-language title that must stay breakable 含有数字 12345 与括号';
  assert.equal(whole(long), long);
  assert.ok(nowrap(long).every((u) => !/[A-Za-z]{5,}/.test(u)), `no long Latin word inside a nowrap unit (${JSON.stringify(nowrap(long))})`);
  const mixed = 'A very long mixed-language title of 5 件事和更多内容';
  assert.ok(nowrap(mixed).includes('5 件事'), 'the short last token joins');
  assert.ok(!nowrap(mixed).some((u) => /mixed|title|very/.test(u)), 'the long run before it stays breakable');
  // five characters is too long to join, and a unit wider than a phone line is not made nowrap
  assert.ok(!nowrap('共 title 件事').some((u) => u.includes('title')), 'a 5-character word does not join');
  assert.ok(run(phraseUnits, '共 20 十个汉字的一个长短语很长很长').every((u) => !u.nowrap || u.t.length <= 15));

  // the check can fail: without the join, the heading that broke at 393 is not kept together
  const noJoin = make(block.replace(/\n\s+joinShortTokens\(items\);/, ''));
  assert.notEqual(noJoin.toString(), phraseUnits.toString());
  const old = run(noJoin, '二、这两天动手做的 5 件事（按顺序，总共大约 4 小时）').filter((u) => u.nowrap).map((u) => u.t);
  assert.ok(!old.some((u) => u.includes('5 件事')) && !old.some((u) => u.includes('4 小时')), 'mutation proof: without joinShortTokens the number is left behind');

  // wrapCjkPhrases builds its spans from exactly these units
  assert.match(app, /var units = phraseUnits\(node\.nodeValue, function \(run\) \{ return parser\.parse\(run\); \}\);/);
  assert.match(app, /if \(!it\.nowrap\) \{ plain \+= it\.t; return; \}/);
});
