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

// Grids that are NOT reading-page content (the editor panes, the home page, the studio, the shelf's topic layout): a long token there is
// the author's own text in a fixed layout and is covered by their own e2e. Every other bare `fr` track must be `minmax(0, …)`.
const ALLOWED_BARE_FR = [
  /^body\.editing \.editor$/, // editor: two textareas
  /^\.home-hero$/, /^\.studio-card$/, /^\.agents$/, // home page (fixed copy)
  /^\.topic-layout$/, // shelf topic page (fixed layout)
];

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

test('no reading-page grid has a bare 1fr track: a long token would make the track, the card and the page that wide (iOS zooms out)', () => {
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

test('the synthetic fixture is synthetic: example hosts only, no real document text', () => {
  const md = read('e2e/fixtures/visual-fit.md');
  assert.match(md, /example\.test/);
  assert.doesNotMatch(md, /moonshot|kimi|anthropic|vercel\.app|mdshare-rileylins/i);
  for (const url of md.match(/https?:\/\/[^\s)`'"，]+/g) || []) assert.match(url, /\.example\.test\b|www\.w3\.org/, `a non-example URL in the fixture: ${url}`);
});
