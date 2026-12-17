// Shared page chrome for every server-rendered mdshare page: <head>, header, popovers, the login
// card, and message pages. Visual styles live in /assets/mdshare.css; behaviour in /assets/app.js.
// Underscore directory: not a Vercel function.

export const ASSET_V = '20261216dl1po1';

export function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// JSON for a <script type="application/json"> block: escape <, >, & and the JS line separators
// so stored content can never close the script element or break parsing (a document containing
// "</script>" broke the old inline `const raw = ...` pages).
export function jsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function dataBlock(value) {
  return `<script type="application/json" id="mdshare-data">${jsonForScript(value)}</script>`;
}

// ---------- Press shell (press-full-2026-12-10, docs/ARCHITECTURE.md) ----------
// shellBootFn: the inline <head> boot that resolves which shell a page shows. Order (press-default
// 2026-12-10, TASK-default.md): the document's own frontmatter (`shell:`, or a `skin:` / stored
// skin, which keeps that skin on the classic shell) > `?shell=press|classic` (persisted) >
// localStorage.mds_shell (the reader's saved choice: 'press' | 'classic') > the site default
// (`data-default` on the meta, from DEFAULT_SHELL below). Every page that renders head() carries
// `<meta name="mds-shell" content="doc[:hint]|shelf|page">`; 'page' pages (settings, inbox, login,
// 404 ...) take the press tokens + chrome only, shell.js builds frames only on doc + shelf.
// docShellHint(markdown): 'press' | 'classic' | '' from the frontmatter (`shell: default` is an
// alias of classic; any `skin:` means classic so a styled document keeps its look).
// The same leading-frontmatter shape public/assets/render.js's splitFrontmatter() accepts (a
// `---` block of at most 600 chars of `key: value` lines). We only read three keys from it; an
// invalid block simply yields nothing, exactly like the renderer ignoring it.
const FM = /^---[ \t]*\r?\n([\s\S]{0,600}?)\r?\n---[ \t]*(?:\r?\n|$)/;

function frontmatter(md) {
  const m = FM.exec(String(md || ''));
  if (!m) return { meta: {}, body: String(md || '') };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^\s*([a-zA-Z]+)\s*:\s*([\w-]+)\s*$/.exec(line);
    if (kv) meta[kv[1]] = kv[2];
  }
  return { meta, body: String(md).slice(m[0].length) };
}

export function docShellHint(md, storedSkin = '') {
  const meta = frontmatter(md).meta, v = meta.shell;
  if (v === 'press') return 'press';
  if (v === 'classic' || v === 'default') return 'classic';
  if ((meta.skin && meta.skin !== 'auto') || storedSkin) return 'classic';
  return '';
}

// The site default when a page has no document hint and the reader saved no choice.
// MDSHARE_DEFAULT_SHELL=classic reverts every server-rendered page without a code change.
export const DEFAULT_SHELL = 'press'; // Riley approved press as the default, 2026-12-10 12:57 PST
export function defaultShell() { return process.env.MDSHARE_DEFAULT_SHELL === 'classic' ? 'classic' : (process.env.MDSHARE_DEFAULT_SHELL === 'press' ? 'press' : DEFAULT_SHELL); }

// Browser code: stringified into an inline <script> by api/_lib/ui.js head() (and copied verbatim
// into the static public/*.html pages; tests/press-default.test.mjs keeps the copies identical).
/* eslint-disable no-undef */
export function shellBootFn() {
  try {
    var d = document.documentElement, m = document.querySelector('meta[name="mds-shell"]');
    if (!m) return;
    var parts = String(m.getAttribute('content') || '').split(':'), page = parts[0], doc = parts[1] || '';
    if (page !== 'doc' && page !== 'shelf' && page !== 'page') return;
    var s = window.localStorage, v = '', norm = function (x) { return x === 'press' ? 'press' : (x === 'classic' || x === 'default') ? 'classic' : ''; };
    var u = new URL(location.href), q = norm(u.searchParams.get('shell'));
    if (q) {
      try { s.setItem('mds_shell', q); } catch (e) { /* private mode */ }
      u.searchParams.delete('shell');
      history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    }
    if (page === 'doc' && norm(doc)) v = norm(doc);
    else if (q) v = q;
    else { try { v = norm(s.getItem('mds_shell')); } catch (e) { /* private mode */ } }
    if (!v) v = m.getAttribute('data-default') === 'press' ? 'press' : 'classic';
    window.MDS_SHELL = v;
    if (v === 'press') {
      d.setAttribute('data-shell', 'press');
      d.setAttribute('data-shell-page', page);
      // Cross-document view transitions between press pages only (both sides must opt in), so the
      // classic shell's navigation is untouched.
      var vt = document.createElement('style'); vt.textContent = '@view-transition { navigation: auto; }'; document.head.appendChild(vt);
      // A cross-document transition can be skipped by the browser (e.g. the viewport changed);
      // that rejects its promises, which is expected, not an error.
      var quiet = function (e) { var t = e && e.viewTransition; if (t) [t.ready, t.finished, t.updateCallbackDone].forEach(function (p) { if (p && p.catch) p.catch(function () {}); }); };
      window.addEventListener('pageswap', quiet); window.addEventListener('pagereveal', quiet);
    }
  } catch (e) { /* never block first paint on the shell flag; the classic shell just shows */ }
}
/* eslint-enable no-undef */

const FONTS = 'https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,400;0,9..40,500;0,9..40,600;1,9..40,400&family=Instrument+Serif:ital@0;1&family=JetBrains+Mono:wght@400;500&family=Noto+Serif+SC:wght@600&display=swap';

// Studio and Editorial skins (public/assets/skins.css) self-host their own fonts under
// /fonts (SIL OFL, Latin-only — CJK always falls back to system fonts); no third-party request
// for them, so they aren't listed here.

// Applies saved reader preferences before first paint (no light/dark flash). Keys and values are
// the ones app.js reads and writes (Aa menu, Settings → Reading); public/guide.html and
// public/index.html carry a copy. `motion-ok` on <html> means "animate": the reader's Motion switch
// is on, the OS doesn't ask for reduced motion and IntersectionObserver exists. Without it nothing
// is ever hidden for a reveal.
// style-v2 (2026-12-01): written as a real function and minified via .toString() instead of by
// hand — the five new base names and the three new composable-part allowlists (cjk-head/motif/
// color-field/card-shape) made the old hand-minified one-liner too error-prone to keep editing
// as a string literal. Behaviour is unchanged for every pre-existing key. This function's BODY
// only ever runs in the reader's browser (via `${prefsBootFn.toString()}` below, inlined into a
// <script> tag) — it is never called from this Node file — so it freely uses browser globals
// eslint doesn't know about here.
/* eslint-disable no-undef */
function prefsBootFn() {
  try {
    var d = document.documentElement, s = localStorage, m = function (q) { return matchMedia(q).matches; };
    var t = s.getItem('mdshare-theme');
    if (t !== 'light' && t !== 'dark' && t !== 'paper') t = m('(prefers-color-scheme: dark)') ? 'dark' : 'light';
    d.setAttribute('data-theme', t);
    var z = parseFloat(s.getItem('mdshare-zoom'));
    if (z >= 0.85 && z <= 1.6) d.style.setProperty('--zoom', z);
    var w = s.getItem('mdshare-width');
    if (w === 'wide') d.setAttribute('data-width', 'wide');
    var f = s.getItem('mdshare-font');
    if (f === 'serif') d.setAttribute('data-font', 'serif');
    var l = s.getItem('mdshare-leading');
    if (l === 'compact' || l === 'loose') d.setAttribute('data-leading', l);
    if (s.getItem('mdshare-motion') === 'off') d.setAttribute('data-motion', 'off');
    else if (!m('(prefers-reduced-motion: reduce)') && 'IntersectionObserver' in window) d.classList.add('motion-ok');
    // Kept in lockstep with api/_lib/skins.js's BASES (style-v2 adds notion/digest/origin/linear/raft; research-skin-2026-12-09 adds research; press-2026-12-09 adds press).
    var BASES = ['warm', 'studio', 'editorial', 'terminal', 'notion', 'digest', 'origin', 'linear', 'raft', 'research', 'press'];
    var sk = s.getItem('mdshare-skin');
    if (BASES.indexOf(sk) > -1) d.setAttribute('data-skin', sk);
    else if (sk === 'custom') {
      try {
        var cs = JSON.parse(s.getItem('mdshare-skin-custom') || 'null');
        var HEX = /^#[0-9a-f]{6}$/i, RAD = /^(?:[0-9]|1[0-9]|2[0-4])px$/;
        // Kept in lockstep with api/_lib/skins.js's FONT_STACKS / CJK_HEAD_STACKS and
        // public/assets/skins.js's SAFE_FONT_STACKS / SAFE_CJK_HEAD_STACKS.
        var FONTS = ["'Inter', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif", "'DM Sans', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif", "'Fraunces', 'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', Georgia, serif", "'Instrument Serif', 'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', Georgia, serif", "'JetBrains Mono', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', ui-monospace, monospace", "'Space Grotesk', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif", "'Archivo', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif", "'Space Mono', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', ui-monospace, monospace", "'Newsreader', 'Noto Serif SC Display', 'Noto Serif SC', 'Songti SC', Georgia, serif"];
        var CJK_FONTS = ["'Smiley Sans', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', system-ui, sans-serif", "'LXGW WenKai', 'Noto Serif SC', 'Songti SC', Georgia, serif", "'Noto Serif SC Display', 'Noto Serif SC', 'Songti SC', Georgia, serif", "'ZCOOL QingKe HuangYou', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', system-ui, sans-serif"];
        var MOTIFS = ['numerals', 'prompt', 'seal', 'rule-marks', 'corner-mark', 'bubble'];
        var COLOR_FIELDS = ['full-bleed', 'band', 'duotone'];
        var CARD_SHAPES = ['sharp', 'pill', 'bracket'];
        if (cs && cs.css && typeof cs.css === 'object') {
          if (BASES.indexOf(cs.base) > -1) d.setAttribute('data-skin', cs.base);
          ['paper', 'paper-2', 'card', 'card-2', 'ink', 'ink-2', 'ink-3', 'ink-4', 'line', 'line-2', 'accent', 'accent-ink', 'accent-soft', 'accent-line', 'accent-2', 'chrome-ink', 'chrome-ink-2', 'chrome-line'].forEach(function (k) { var v = cs.css[k]; if (typeof v === 'string' && HEX.test(v)) d.style.setProperty('--' + k, v); });
          if (FONTS.indexOf(cs.css.sans) > -1) d.style.setProperty('--sans', cs.css.sans);
          if (FONTS.indexOf(cs.css.serif) > -1) d.style.setProperty('--serif', cs.css.serif);
          if (typeof cs.css.radius === 'string' && RAD.test(cs.css.radius)) d.style.setProperty('--radius', cs.css.radius);
          if (CJK_FONTS.indexOf(cs.css['cjk-head']) > -1) d.style.setProperty('--cjk-head', cs.css['cjk-head']);
          if (MOTIFS.indexOf(cs.css.motif) > -1) d.setAttribute('data-motif', cs.css.motif);
          if (COLOR_FIELDS.indexOf(cs.css['color-field']) > -1) d.setAttribute('data-color-field', cs.css['color-field']);
          if (CARD_SHAPES.indexOf(cs.css['card-shape']) > -1) d.setAttribute('data-card-shape', cs.css['card-shape']);
          if (cs.backdrop && ['glow', 'sunset', 'grid', 'paper-grain', 'scanlines'].indexOf(cs.backdrop) > -1) d.setAttribute('data-skin-backdrop', cs.backdrop);
        }
      } catch (e) { /* ignore a malformed cache; the page just boots unskinned */ }
    }
  } catch (e) { /* ignore — never block first paint on a preference read */ }
}
/* eslint-enable no-undef */
const PREFS_BOOT = `(${prefsBootFn.toString()})();`;
const SHELL_BOOT = `(${shellBootFn.toString()})();`;

// `alternate`: the raw Markdown URL, only for a page the viewer is allowed to read (api/render.js).
// `extraHead`: additional markup appended just before `</head>` (e.g. a page-specific stylesheet
// link); never raw user content.
// `shell` (press-full-2026-12-10, docs/ARCHITECTURE.md): '' / 'page' (any page: press tokens +
// chrome when the press shell is on), 'shelf', or 'doc' / 'doc:press' / 'doc:classic' (a document
// page, plus its own hint from docShellHint). shell.js builds frames only for doc + shelf.
export function head({ title, description = '', alternate = '', extraHead = '', shell = '' }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
${description ? `<meta name="description" content="${esc(description)}">` : ''}
${alternate ? `<link rel="alternate" type="text/markdown" href="${esc(alternate)}">` : ''}
<meta name="theme-color" content="#f8f5ef" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#17140f" media="(prefers-color-scheme: dark)">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%231f1b16'/%3E%3Ccircle cx='16' cy='16' r='5' fill='%23e08a5a'/%3E%3C/svg%3E">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${FONTS}">
<link rel="stylesheet" href="/assets/mdshare.css?v=${ASSET_V}">
<link rel="stylesheet" href="/assets/skins.css?v=${ASSET_V}">
<link rel="stylesheet" href="/assets/cjk-fonts.css?v=${ASSET_V}">
<link rel="stylesheet" href="/assets/skins2.css?v=${ASSET_V}">
<link rel="stylesheet" href="/assets/skins-press.css?v=${ASSET_V}">
<link rel="stylesheet" href="/assets/reading-modes.css?v=${ASSET_V}">
<link rel="stylesheet" href="/assets/inline-cards.css?v=${ASSET_V}">
<link rel="stylesheet" href="/assets/variants.css?v=${ASSET_V}">
<link rel="stylesheet" href="/assets/blocks.css?v=${ASSET_V}">
<link rel="stylesheet" href="/assets/wow.css?v=${ASSET_V}">
<link rel="stylesheet" href="/assets/skins-press-shell.css?v=${ASSET_V}">
<meta name="mds-shell" content="${esc(shell || 'page')}" data-default="${defaultShell()}">
<script>${SHELL_BOOT}</script>
${extraHead}
<script>${PREFS_BOOT}</script>
<script src="/assets/errors.js?v=${ASSET_V}"></script>
</head>`;
}

export function scripts(list) {
  const map = {
    marked: '/vendor/marked-12.0.2.min.js',
    purify: '/vendor/purify-3.4.18.min.js',
    hljs: '/vendor/highlight-11.9.0.min.js',
    // The customization contract's generated+committed client asset (contract/PLAN.md §1.3): sets
    // window.MDShareContract before render.js/skins.js's own <script> tags, which read it (and
    // fall back to their own literal copy if this one is ever missing or fails to load). Every
    // page/view below that loads 'render' or 'skins' lists 'contract' first.
    contract: `/assets/contract.generated.js?v=${ASSET_V}`,
    render: `/assets/render.js?v=${ASSET_V}`,
    // Pure parser for :::question/:::question-multi/:::question-text (Plannotator-compatible
    // subset; docs/third-party/plannotator.md). Loaded before 'render' for every viewer (owner
    // and reader alike): render.js's enhance() builds the static read-only card from it.
    qblocks: `/assets/question-blocks.js?v=${ASSET_V}`,
    app: `/assets/app.js?v=${ASSET_V}`,
    skins: `/assets/skins.js?v=${ASSET_V}`,
    // press (press-2026-12-09): the 'press' skin's own cover/colour/motion behaviour -- a no-op
    // for every other skin (public/assets/press.js). Loaded for every doc viewer, same list
    // position as 'skins' (which it calls alongside, from app.js's applySkinResolved()).
    press: `/assets/press.js?v=${ASSET_V}`,
    restyle: `/assets/restyle.js?v=${ASSET_V}`,
    library: `/assets/library.js?v=${ASSET_V}`,
    shelf: `/assets/shelf.js?v=${ASSET_V}`,
    // The quick-label catalog's generated+committed client asset (R1, 2026-12-03): sets
    // window.MDShareLabels before loop.js's own <script> tag reads it, same precedent as
    // 'contract' above. Owner-only, loaded right before 'loop' (loop-owner-only below).
    labels: `/assets/labels.generated.js?v=${ASSET_V}`,
    loop: `/assets/loop.js?v=${ASSET_V}`,
    // Owner-only tap-to-answer behaviour (same load gate as 'loop': api/render.js only lists it
    // for the owner).
    qcards: `/assets/question-cards.js?v=${ASSET_V}`,
    inbox: `/assets/inbox.js?v=${ASSET_V}`,
    modes: `/assets/reading-modes.js?v=${ASSET_V}`,
    // Inline answer cards (migration 030, 2026-12-07): renders every viewer's embedded `cards`
    // data (owner: active + 旧卡片; reader: public-only active), and -- owner pages only, gated the
    // same way loop.js already gates itself (window.MDShareState.authed) -- the "Explain here"
    // selection-toolbar row. Loaded for every doc viewer, same list position as 'modes'.
    cards: `/assets/inline-cards.js?v=${ASSET_V}`,
    // Blocks P1 (2026-12-08, projects/mdshare/blocks-2026-12-08): the showcase blocks
    // (:::scrolly/:::stat/:::before-after), an optional-global hook render.js's enhance() calls
    // (`window.MDShareBlocks`) -- loaded AFTER 'render' (it upgrades render.js's output) and
    // after 'app' (it reads app.js's motion-level attributes), same relative order 'skins' has.
    blocks: `/assets/blocks.js?v=${ASSET_V}`,
    // Wow restyle preview (2026-12-08, agent/wow-restyle, NOT merged/shipped): Signature A, the
    // opening choreography (title rises line-by-line -> summary fades -> top progress bar draws).
    // Optional-global hook (window.MDShareWow), same pattern as 'blocks' -- loaded after 'app' so
    // app.js's afterRender() can call it once the real DOM/motion attributes are settled.
    wow: `/assets/wow-signature.js?v=${ASSET_V}`,
    // Press shell (press-full-2026-12-10, docs/ARCHITECTURE.md): the opt-in reading shell's frame
    // (shelf + book page). A no-op unless <html data-shell="press"> was set by the head boot; it
    // lazy-imports press-shell/scene.mjs (+ vendored three.js) only when WebGL2 and motion allow.
    pressShell: `/assets/press-shell/shell.js?v=${ASSET_V}`,
  };
  // pressShell: an inline loader, so the default shell downloads none of the press shell's JS. It also turns the reader's
  // saved painting set (localStorage.mds_ps_set='oil', Aa → Style → "Press · oils") into <html data-ps-set="oil"> before shell.js runs.
  return list.map((k) => (k === 'pressShell'
    ? `<script>if(document.documentElement.getAttribute('data-shell')==='press'){try{if(localStorage.getItem('mds_ps_set')==='oil')document.documentElement.setAttribute('data-ps-set','oil')}catch(e){}var s=document.createElement('script');s.src='${map[k]}';document.body.appendChild(s);}</script>`
    : `<script src="${map[k]}"></script>`)).join('\n');
}

// media-2026-12-09: `:::video`/<video src="/api/media/:id"> needs media-src to allow both the
// same-origin request (handleServe streams images itself, but a <video> tag's INITIAL request to
// /api/media/:id is still same-origin) and the 302 TARGET it redirects a video to (Supabase
// Storage's CDN origin) -- CSP3 checks every hop of a redirect chain against the directive, not
// just the first URL, so 'self' alone would block the video the moment it follows the redirect.
// Images are unaffected (img-src already allows any https origin + data:, and are streamed
// same-origin anyway, so no change there -- "Images keep working" per the task's own note).
const MEDIA_STORAGE_ORIGIN = (() => {
  try { return new URL(process.env.SUPABASE_URL || '').origin; } catch { return ''; }
})();
export const CSP_PAGE = `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' fonts.googleapis.com; font-src fonts.gstatic.com 'self'; img-src * data:; media-src 'self'${MEDIA_STORAGE_ORIGIN ? ` ${MEDIA_STORAGE_ORIGIN}` : ''}; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'self'`;

export function wordmark() {
  return '<a class="wordmark" href="/" aria-label="mdshare home"><i></i>mdshare</a>';
}

export function header({ crumbs = '', right = '', nav = '' }) {
  return `<header class="app-header">${wordmark()}${nav}${crumbs ? `<nav class="crumb" aria-label="Breadcrumb">${crumbs}</nav>` : ''}<span class="hdr-spacer"></span><div class="hdr-actions">${right}</div></header>`;
}

export function libraryNav(current) {
  const item = (href, label, key) => `<a href="${href}"${current === key ? ' aria-current="page"' : ''}>${label}</a>`;
  const links = `${item('/shelf', 'Shelf', 'shelf')}${item('/inbox', 'Inbox', 'inbox')}${item('/dashboard', 'Library', 'library')}${item('/c', 'Collections', 'collections')}${item('/settings', 'Settings', 'settings')}`;
  // P5 B6: the row is hidden under 720px, so a phone gets the same five links behind a Menu button (no JS).
  return `<nav class="hdr-nav hide-sm" aria-label="Main">${links}</nav><details class="hdr-menu"><summary aria-label="Open the main menu">Menu</summary><nav class="hdr-menu-list" aria-label="Main (menu)">${links}</nav></details>`;
}

// "Aa" reading settings — used by every reading surface (owner and reader). Settings → Reading
// (public/assets/library.js) builds the same controls with the same ids; app.js binds whichever
// set is on the page. `settingsLink`: owner pages only (Settings is owner-only).
export function aaControl({ settingsLink = false } = {}) {
  return `<div class="pop-anchor"><button class="btn icon" id="btn-aa" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="aa-pop" title="Reading settings">Aa</button>
<div class="popover wide" id="aa-pop" role="dialog" aria-label="Reading settings">
  <div class="aa-group" id="style-group"><div class="aa-label">Style<small class="style-note" id="style-note" hidden></small></div><div class="seg wrap" id="style-seg" role="group" aria-label="Style"></div></div>
  <div class="aa-group"><div class="aa-label">Text size</div><div class="aa-row"><div class="aa-size"><button type="button" id="zoom-out" aria-label="Smaller text">A−</button><output id="zoom-val">100%</output><button type="button" id="zoom-in" aria-label="Larger text">A+</button></div><button class="btn sm ghost" type="button" id="zoom-reset">Reset</button></div></div>
  <div class="aa-group"><div class="aa-label">Theme</div><div class="seg" id="theme-seg"><button type="button" data-v="light">Light</button><button type="button" data-v="paper">Paper</button><button type="button" data-v="dark">Dark</button><button type="button" data-v="system">System</button></div></div>
  <div class="aa-group"><div class="aa-label">Skin</div><div class="seg wrap" id="skin-seg"><button type="button" data-v="auto">Auto</button><button type="button" data-v="warm">Warm</button><button type="button" data-v="studio">Studio</button><button type="button" data-v="editorial">Editorial</button><button type="button" data-v="terminal">Terminal</button><button type="button" data-v="notion">Notion</button><button type="button" data-v="digest">Digest</button><button type="button" data-v="origin">Origin</button><button type="button" data-v="linear">Linear</button><button type="button" data-v="raft">Raft</button><button type="button" data-v="research">Research</button><button type="button" data-v="press">Press</button></div><a class="aa-more" id="aa-restyle-link" href="#">Restyle…<span aria-hidden="true">→</span></a></div>
  <div class="aa-group"><div class="aa-label">Line spacing</div><div class="seg" id="leading-seg"><button type="button" data-v="compact">Compact</button><button type="button" data-v="comfortable">Comfortable</button><button type="button" data-v="loose">Loose</button></div></div>
  <div class="aa-group"><div class="aa-label">Layout</div><div class="aa-row"><div class="seg" id="width-seg"><button type="button" data-v="standard">Standard</button><button type="button" data-v="wide">Wide</button></div><div class="seg" id="font-seg"><button type="button" data-v="sans">Sans</button><button type="button" data-v="serif">Serif</button></div></div></div>
  <div class="aa-group"><div class="aa-label">Tables</div><div class="seg" id="tables-seg"><button type="button" data-v="auto">Auto</button><button type="button" data-v="table">Table</button><button type="button" data-v="cards">Cards</button></div></div>
  <div class="aa-group"><div class="aa-row"><label class="lbl" for="motion-toggle">Motion<small id="motion-note">Gentle fade-ins and count-ups</small></label><label class="switch"><input type="checkbox" id="motion-toggle" checked><span></span></label></div>
  <div class="aa-row" id="motion-level-row"><span class="lbl sm">Motion style<small>How lively scrolly/stat/before-after blocks are</small></span><div class="seg" id="motion-level-seg"><button type="button" data-v="auto">Auto</button><button type="button" data-v="calm">Calm</button><button type="button" data-v="lively">Lively</button></div></div></div>
  <div class="aa-group"><div class="aa-row"><label class="lbl" for="gloss-toggle">Term hints<small>Show 术语（解释） as hover hints</small></label><label class="switch"><input type="checkbox" id="gloss-toggle"><span></span></label></div></div>
  ${settingsLink ? '<a class="aa-more" id="aa-more" href="/settings#reading">More reading settings<span aria-hidden="true">→</span></a>' : ''}
</div></div>`;
}

const KIND_RAW = { paste: (id) => `/raw/${id}`, diagram: (id) => `/api/diagram?id=${id}`, archify: (id) => `/api/archify?id=${id}` };

// Owner controls for a document/diagram/archify page: status pill + Share panel, Edit, Aa, ⋯.
export function ownerControls({ kind, id, editable = false, downloadable = true }) {
  const raw = KIND_RAW[kind](encodeURIComponent(id));
  return `<div class="pop-anchor"><button class="pill private" id="status-pill" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="share-pop"><span class="dot"></span><span id="status-text">Private</span><span class="caret">▾</span></button>
<div class="popover wide" id="share-pop" role="dialog" aria-label="Sharing">
  <p class="pop-title">Share</p><p class="pop-sub" id="share-sub">Only you can see this.</p>
  <div class="pop-row"><span class="lbl">Public link<small>Anyone with the link can view, no sign-in.</small></span><label class="switch"><input type="checkbox" id="public-toggle"><span></span></label></div>
  <div class="pop-row"><span class="lbl">⭐ Keep forever<small id="keep-sub">Turned on automatically when you publish.</small></span><label class="switch"><input type="checkbox" id="keep-toggle"><span></span></label></div>
  <div class="linkbox" id="linkbox"><input id="share-url" readonly aria-label="Link"><button class="btn primary sm" type="button" id="btn-copy-link">Copy link</button></div>
</div></div>
<button class="btn primary hide-sm" id="btn-share" type="button">Share</button>
${editable ? '<button class="btn" id="btn-edit" type="button">Edit</button>' : ''}
${aaControl({ settingsLink: true })}
<div class="pop-anchor"><button class="btn icon" id="btn-more" type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="more-pop" title="More">⋯</button>
<div class="popover" id="more-pop" role="menu">
  ${downloadable ? '<button class="menu-item" role="menuitem" type="button" id="btn-download"><span class="ic">↓</span>Download .md</button>' : ''}
  <button class="menu-item" role="menuitem" type="button" id="btn-pdf"><span class="ic">⎙</span>Export PDF</button>
  ${downloadable ? '<button class="menu-item" role="menuitem" type="button" id="btn-copy"><span class="ic">⧉</span>Copy Markdown</button>' : ''}
  <a class="menu-item" role="menuitem" href="${raw}" target="_blank" rel="noopener"><span class="ic">{ }</span>View raw</a>
  ${kind === 'paste' ? `<a class="menu-item" role="menuitem" href="?as=reader"><span class="ic">◐</span>Preview as reader</a><a class="menu-item" role="menuitem" href="?classic=1"><span class="ic">↺</span>Classic view</a>` : ''}
  <div class="menu-sep"></div>
  <button class="menu-item danger" role="menuitem" type="button" id="btn-delete"><span class="ic">✕</span>Delete…</button>
</div></div>`;
}

export function readerControls() {
  return `${aaControl()}<button class="btn" id="btn-copy-link" type="button">Copy link</button>`;
}

export function toast() {
  return '<div class="toast" id="toast" role="status" aria-live="polite"></div>';
}

export function messagePage({ title, heading, body, glyph = '✦', cta = '<a class="btn" href="/">Go to mdshare</a>' }) {
  return `${head({ title: `${title} — mdshare` })}
<body>${header({})}
<main class="center-page"><div class="msg"><div class="glyph" aria-hidden="true">${glyph}</div><h1>${esc(heading)}</h1><p>${esc(body)}</p>${cta}</div></main>
</body></html>`;
}

export function notFoundPage(what = 'link') {
  return messagePage({ title: 'Not found', heading: 'This link has expired', body: `This ${what} doesn't exist or has expired. Documents that aren't kept expire automatically.`, glyph: '⌛' });
}

export function unavailablePage() {
  return messagePage({ title: 'Unavailable', heading: 'Temporarily unavailable', body: 'Something went wrong loading this page. Try again in a moment.', glyph: '↻', cta: '<button class="btn" onclick="location.reload()">Try again</button>' });
}

// Owner sign-in card. After a successful login it reloads the SAME url (never a redirect target
// taken from the request), so the gate can't be turned into an open redirect.
export function loginPage({ title = 'Sign in', heading = 'Sign in', sub = 'Sign in as the owner to continue.', fine = '' }) {
  return `${head({ title: `${title} — mdshare` })}
<body>${header({})}
<main class="center-page"><form class="auth-card" id="login-form" onsubmit="return false">
  <div class="lock" aria-hidden="true">🔒</div>
  <h1>${esc(heading)}</h1><p>${esc(sub)}</p>
  <label for="pwd">Password</label>
  <input class="input" type="password" id="pwd" placeholder="••••••••" autocomplete="current-password" autofocus>
  <button class="btn primary" id="submit-btn" type="submit">Sign in</button>
  <p class="error-msg" id="err" role="alert"></p>
  ${fine ? `<p class="fine">${fine}</p>` : ''}
</form></main>
<script>
  document.getElementById('login-form').addEventListener('submit', login);
  async function login() {
    var pwd = document.getElementById('pwd').value;
    var btn = document.getElementById('submit-btn');
    var err = document.getElementById('err');
    if (!pwd) return;
    btn.disabled = true; btn.textContent = 'Signing in…'; err.textContent = '';
    try {
      var res = await fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pwd }) });
      if (res.ok) { window.location.reload(); return; }
      err.textContent = res.status === 429 ? 'Too many attempts. Try again later.' : 'Wrong password';
      var card = document.getElementById('login-form'); card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
      document.getElementById('pwd').select();
    } catch (e) {
      err.textContent = 'Network error, try again';
    }
    btn.disabled = false; btn.textContent = 'Sign in';
  }
</script>
</body></html>`;
}

// P5 B13: entry-link users have no password, so every owner sign-in card says where they go instead.
export const ENTRY_LINK_HINT = 'Not the owner? Open your private entry link in this browser first, then reload this page. New to mdshare? <a href="/#get-started">Get started</a>: free, no email, no password.';

export function privateGatePage({ hint } = {}) {
  return loginPage({
    title: 'Private',
    heading: 'This content is private',
    sub: 'Sign in as the owner to view it. If it is ever shared publicly, this link will work for anyone without signing in.',
    // Same text for every private document: tells an agent how to authenticate, says nothing about the document.
    fine: `${ENTRY_LINK_HINT}<br>Agent or script? Send <code>Authorization: Bearer &lt;token&gt;</code>. See <a href="/llms.txt">/llms.txt</a>.${hint ? ` <span id="agent-hint">${esc(hint)}</span>` : ''}`,
  });
}
// The one answer for "nothing here you may see" on /v, /d and /a (multi-user, 2026-11-27): a missing
// id, an expired one and someone else's private document give the same status and the same page,
// so a link never reveals whether a document exists. It depends only on who is asking: anonymous
// gets 401 with the sign-in card (an owner opening their own link in a fresh browser), a signed-in
// user a plain 404 (api/_lib/access.js notVisibleHtml picks one).
export function hiddenGatePage({ what = 'document', hint } = {}) {
  return loginPage({
    title: 'Private or expired',
    heading: 'Private or expired',
    sub: `This ${what} is private, has expired, or doesn't exist. If it's yours, sign in to open it. A document shared publicly works for anyone without signing in.`,
    fine: `${ENTRY_LINK_HINT}<br>Agent or script? Send <code>Authorization: Bearer &lt;token&gt;</code>. See <a href="/llms.txt">/llms.txt</a>.${hint ? ` <span id="agent-hint">${esc(hint)}</span>` : ''}`,
  });
}

export function hiddenSignedInPage(what = 'document') {
  return messagePage({ title: 'Not found', heading: 'This link has expired', body: `This ${what} doesn't exist, has expired, or belongs to another account. Documents that aren't kept expire automatically.`, glyph: '⌛' });
}
