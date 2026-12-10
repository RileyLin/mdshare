/* public/assets/skins.js — structural chrome for skins (public/guide.md "Page settings" -> `skin`).
 *
 * This is the one place a skin is allowed to touch the DOM, and it is deliberately boring: it only
 * MOVES already-sanitised element nodes (never creates or edits a text node) or inserts EMPTY /
 * aria-hidden decorative nodes outside #content, or adds a class to an existing node. Nothing here
 * is "document-controlled": every node moved is one render.js already produced from the sanitised
 * HTML (DOMPurify ran first), and nothing in here ever runs anything the document supplies (no
 * eval, no innerHTML from doc content, no script constructed from it).
 *
 * Taste follow-ups (2026-12-01, title glide): `.doc-cover` (h1 + meta + an aria-hidden decorative
 * `.hero-mesh` + an optional lead-paragraph "deck") is now built for EVERY skin, not just studio/
 * editorial — the whole point is that the view-transition group named `rs-title` (mdshare.css)
 * always captures the SAME wrapper element with the SAME children across a skin switch, instead
 * of sometimes being a bare `<h1>` and sometimes a `.doc-cover` div with extra content folded in.
 * Before this, switching (say) warm -> editorial named `h1` as the OLD image and `.doc-cover` (h1
 * + meta + deck, a much taller box with genuinely different content) as the NEW one; the browser
 * still interpolates one group between the two rects, but the two snapshotted IMAGES disagree on
 * what "the title" even contains, which is what read as a blurred ghost sitting in the old title's
 * place rather than one element gliding cleanly. `warm`'s own CSS gives `.doc-cover` no layout
 * rules at all (mdshare.css), so it renders exactly as if it weren't there — this is a structural,
 * not a visual, change for warm. `terminal` already HAD unused `.doc-cover`/`.doc-cover h1::before`
 * rules in skins.css (a "# " prefix on the title, matching its own h2/h3 "## "/"### " prefixes) —
 * they were simply dead code because nothing ever built the wrapper for it; enabling this activates
 * a real, already-authored piece of terminal's own design, not a new look invented for this pass.
 * `build(c, skin)` is called from app.js's `applySkin()` — both at render time AND every time a
 * reader changes the Aa-menu skin live, so it always FIRST DISSOLVES whatever wrapping currently
 * exists (a cheap no-op if there is none) and THEN re-wraps. Only `studio` additionally needs
 * full-bleed section bands (`.doc-section`) — `editorial`/`terminal`/`warm` never group sections.
 */
(function () {
  'use strict';

  var NEEDS = {
    studio: { sections: true },
    // style-v2 (2026-12-01): origin/linear reuse the same full-bleed section-band mechanism
    // studio introduced — no new structural primitive, only new CSS (public/assets/skins2.css).
    origin: { sections: true }, linear: { sections: true },
  };

  // ---------- .doc-cover: h1 + the meta line + (if present) the lead paragraph as a "deck" ----------
  // DOM order never changes relative to today's (h1, then meta): a skin that wants the kicker
  // above the title (editorial) does that with CSS `order` inside a flex `.doc-cover`, never by
  // moving text.
  function buildCover(c) {
    var h1 = c.firstElementChild;
    if (!h1 || h1.tagName !== 'H1') return null;
    var meta = h1.nextElementSibling && h1.nextElementSibling.id === 'doc-meta' ? h1.nextElementSibling : null;
    var mob = meta && meta.nextElementSibling && meta.nextElementSibling.id === 'toc-mobile' ? meta.nextElementSibling : null;
    var afterChrome = mob ? mob.nextElementSibling : (meta ? meta.nextElementSibling : h1.nextElementSibling);
    var deck = afterChrome && afterChrome.tagName === 'P' ? afterChrome : null;
    var cover = document.createElement('div');
    cover.className = 'doc-cover';
    c.insertBefore(cover, h1);
    cover.appendChild(h1);
    if (meta) cover.appendChild(meta);
    var mesh = document.createElement('div');
    mesh.className = 'hero-mesh';
    mesh.setAttribute('aria-hidden', 'true');
    cover.appendChild(mesh);
    if (deck) { deck.classList.add('ed-deck'); cover.appendChild(deck); }
    return cover;
  }
  function dissolveCover(c) {
    var cover = c.querySelector(':scope > .doc-cover');
    if (!cover) return;
    var deck = cover.querySelector('.ed-deck');
    if (deck) deck.classList.remove('ed-deck');
    var mesh = cover.querySelector('.hero-mesh');
    if (mesh) mesh.remove();
    while (cover.firstChild) c.insertBefore(cover.firstChild, cover);
    cover.remove();
  }

  // ---------- .doc-section (studio only): one wrapper per "##" run ----------
  // A section directive (recap, glossary) already replaced its own `##` + body with ONE top-level
  // `<section>` node (render.js), so it rides along inside whichever group it lands in — it
  // doesn't start a new one, which only matters for the band colouring (cosmetic).
  function buildSections(c, cover) {
    var kids = Array.prototype.slice.call(c.children);
    var start = cover ? kids.indexOf(cover) + 1 : 0;
    var groups = [], cur = null;
    for (var i = start; i < kids.length; i++) {
      var node = kids[i];
      if (node.tagName === 'H2') { cur = { nodes: [node] }; groups.push(cur); }
      else if (cur) cur.nodes.push(node);
    }
    groups.forEach(function (g, gi) {
      var sec = document.createElement('section');
      sec.className = 'doc-section ' + (gi % 2 ? 'even' : 'odd');
      c.insertBefore(sec, g.nodes[0]);
      g.nodes.forEach(function (n) { sec.appendChild(n); });
    });
  }
  function dissolveSections(c) {
    var secs = Array.prototype.slice.call(c.querySelectorAll(':scope > .doc-section'));
    secs.forEach(function (sec) {
      while (sec.firstChild) c.insertBefore(sec.firstChild, sec);
      sec.remove();
    });
  }

  // ---------- The last paragraph, wherever it actually is: terminal's blinking cursor target. ----
  // A class, not a new text node — added to/removed from at most one existing <p> per call.
  function markLastParagraph(c) {
    var marked = c.querySelectorAll('.doc-last-p');
    Array.prototype.forEach.call(marked, function (p) { p.classList.remove('doc-last-p'); });
    var ps = c.querySelectorAll('p');
    if (ps.length) ps[ps.length - 1].classList.add('doc-last-p');
  }

  // ---------- terminal's status line: filename · reading % · word count, outside #content ----------
  // Lives beside .app-header, not inside #content, so a Markdown edit re-render never needs to
  // rebuild it — only its text updates. Inert (display:none, mdshare.css) for every skin except
  // terminal; the scroll listener is a cheap no-op check for every other skin, same pattern as
  // every other scroll-driven chrome on this page (app.js's progress bar, resume-spot tracker).
  var statusEl = null;
  function ensureStatus() {
    if (statusEl) return statusEl;
    var header = document.querySelector('.app-header');
    if (!header || !header.parentNode) return null;
    statusEl = document.createElement('div');
    statusEl.className = 'doc-status';
    statusEl.id = 'doc-status';
    statusEl.setAttribute('aria-hidden', 'true');
    // Review fixes (2026-12-01, HIGH-1): this file never assigns innerHTML (restyle-no-raw-html
    // invariant), even for a block this static — every node is built with createElement/textContent.
    ['ds-file', 'ds-sep', 'ds-pct', 'ds-sep', 'ds-words'].forEach(function (cls, i) {
      var span = document.createElement('span');
      span.className = cls;
      if (cls === 'ds-sep') span.textContent = '\u00b7';
      else if (cls === 'ds-pct') span.textContent = '0%';
      statusEl.appendChild(span);
    });
    header.parentNode.insertBefore(statusEl, header.nextSibling);
    return statusEl;
  }
  function wordCount(c) {
    var txt = (c.textContent || '');
    var cjk = (txt.match(/[\u3400-\u9fff]/g) || []).length;
    var latin = (txt.replace(/[\u3400-\u9fff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
    return cjk + latin;
  }
  function updateStatus(c) {
    var el = ensureStatus(); if (!el) return;
    var title = (window.MDShareState && window.MDShareState.title) || document.title.replace(/\s*\u2014\s*mdshare$/, '');
    var slug = String(title || 'untitled').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'untitled';
    el.querySelector('.ds-file').textContent = '~/' + slug + '.md';
    el.querySelector('.ds-words').textContent = wordCount(c) + ' words';
  }
  var statusTick = false;
  function updatePercent() {
    statusTick = false;
    if (document.documentElement.getAttribute('data-skin') !== 'terminal' || !statusEl) return;
    var max = document.documentElement.scrollHeight - innerHeight;
    var p = max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 0;
    var pctEl = statusEl.querySelector('.ds-pct');
    if (pctEl) pctEl.textContent = Math.round(p * 100) + '%';
  }
  addEventListener('scroll', function () {
    if (document.documentElement.getAttribute('data-skin') !== 'terminal') return;
    if (!statusTick) { statusTick = true; requestAnimationFrame(updatePercent); }
  }, { passive: true });

  // Called from app.js's applySkin(), both at render time and on every live Aa-menu change.
  // `buildCover` always runs now (title glide, 2026-12-01) — see the file header.
  function build(c, skin) {
    if (!c) return;
    dissolveSections(c);
    dissolveCover(c);
    var cover = buildCover(c);
    var need = NEEDS[skin] || {};
    if (need.sections) buildSections(c, cover);
    markLastParagraph(c);
    updateStatus(c);
    updatePercent();
  }

  // ---------- Restyle (migration 017): applying a custom skin's resolved CSS tokens ----------
  // The ONE client-side point a custom skin's values ever reach the page: inline
  // style.setProperty on :root, each value checked against its own regex (defence in depth —
  // independent of and in addition to the server's validateTokens(), per the brief: "no
  // string-concatenated CSS, no innerHTML of model text"). Anything that doesn't match is simply
  // skipped (the built-in skin's own stylesheet value for that token keeps showing through), never
  // concatenated into a style string.
  var CUSTOM_COLOR_KEYS = ['paper', 'paper-2', 'card', 'card-2', 'ink', 'ink-2', 'ink-3', 'ink-4', 'line', 'line-2', 'accent', 'accent-ink', 'accent-soft', 'accent-line', 'accent-2', 'chrome-ink', 'chrome-ink-2', 'chrome-line'];
  var SAFE_HEX = /^#[0-9a-f]{6}$/i;
  var SAFE_RADIUS = /^(?:[0-9]|1[0-9]|2[0-4])px$/;
  // style-v2 (2026-12-01): a CJK DISPLAY heading font is a fourth font slot, independent of
  // sans/serif (which stay Latin-only, per public/fonts/cjk/README.md) — 'none' clears the
  // override back to whatever the chosen base layout already does for CJK headings (unchanged
  // behaviour for warm/studio/editorial/terminal when a generated skin doesn't ask for one).
  //
  // C1b: these five allow-lists now read window.MDShareContract (public/assets/
  // contract.generated.js, a committed+generated asset -- contract/PLAN.md section 1.3) instead
  // of each being its own hand-maintained literal copy -- the exact drift risk the old "kept in
  // lockstep" comments used to flag by discipline alone. Each falls back to the literal list
  // right below it (unchanged from before this change) if the contract script hasn't loaded for
  // any reason: applyTokens() must never break, and an unrecognised value is always simply
  // ignored, same as today. Computed once at script-load (this file's own load order, api/_lib/
  // ui.js, guarantees contract.generated.js runs first), matching the one-time `var` style this
  // file already used for these lists.
  var FALLBACK_CJK_HEAD_STACKS = [
    "'Smiley Sans', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', system-ui, sans-serif",
    "'LXGW WenKai', 'Noto Serif SC', 'Songti SC', Georgia, serif",
    "'Noto Serif SC Display', 'Noto Serif SC', 'Songti SC', Georgia, serif",
    "'ZCOOL QingKe HuangYou', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', system-ui, sans-serif",
  ];
  // style-v2 (2026-12-01): the generator's three new composable enums (D in the brief) — each one
  // a plain allow-listed string written straight onto <html> as a data-attribute, consumed only by
  // public/assets/skins2.css. Never free text, never touches #content.
  var FALLBACK_MOTIFS = ['numerals', 'prompt', 'seal', 'rule-marks', 'corner-mark', 'bubble', 'none'];
  var FALLBACK_COLOR_FIELDS = ['full-bleed', 'band', 'duotone', 'none'];
  var FALLBACK_CARD_SHAPES = ['sharp', 'pill', 'bracket', 'rounded'];
  // The exact font stacks api/_lib/skins.js's FONT_STACKS can send — only these literal strings
  // are ever accepted, never an arbitrary font-family value. Space Grotesk/Archivo/Space Mono
  // added 2026-12-01 (taste follow-ups) — self-hosted the same way as Inter/Fraunces/JetBrains
  // Mono (public/fonts/README.md), OFL, Latin + Latin-Ext only.
  var FALLBACK_FONT_STACKS = [
    "'Inter', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
    "'DM Sans', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
    "'Fraunces', 'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', Georgia, serif",
    "'Instrument Serif', 'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', Georgia, serif",
    "'JetBrains Mono', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', ui-monospace, monospace",
    "'Space Grotesk', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
    "'Archivo', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif",
    "'Space Mono', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', ui-monospace, monospace",
    "'Newsreader', 'Noto Serif SC Display', 'Noto Serif SC', 'Songti SC', Georgia, serif",
  ];
  // skinAxes.<axis>.values includes 'auto' (server-side "inherit the base layout's own default");
  // the client never receives an unresolved 'auto' inside a resolved token set, so it's filtered
  // out here the same way the literal FALLBACK_* lists above never had it.
  //
  // Adversarial review L6 (2026-12-02): same reasoning as public/assets/render.js's
  // MDShareContractCaptured -- window.MDShareContract is a clobberable global property name, so
  // it's read exactly ONCE here, at this script's own top level (before any document content
  // this renderer produces is ever inserted into the page), and rejected unless it has
  // Object.prototype as its OWN prototype (every DOM node/HTMLCollection has a different or null
  // prototype) with a non-empty version string. These two helpers are already only ever called
  // once each (at the SAFE_* var initializations right below), so the window read already
  // happened before any clobbering content could exist -- this closes the same gap render.js's
  // frontKeyRegex() had (which WAS re-read on every call) by construction, and keeps both files
  // doing the exact same thing instead of one being "safe by accident of call timing."
  var MDShareContractCaptured = (function () {
    var c = window.MDShareContract;
    if (!c || typeof c !== 'object' || Object.getPrototypeOf(c) !== Object.prototype) return null;
    if (typeof c.version !== 'string' || !c.version) return null;
    return c;
  }());
  function contractSkinValues(axis) {
    var c = MDShareContractCaptured, a = c && c.skinAxes && c.skinAxes[axis];
    var values = a && Array.isArray(a.values) ? a.values : null;
    return values ? values.filter(function (v) { return v !== 'auto'; }) : null;
  }
  function contractStacks(axis) {
    var c = MDShareContractCaptured, a = c && c.skinAxes && c.skinAxes[axis];
    var stacks = a && a.stacks && typeof a.stacks === 'object' ? a.stacks : null;
    if (!stacks) return null;
    var out = [];
    for (var k in stacks) if (Object.prototype.hasOwnProperty.call(stacks, k)) out.push(stacks[k]);
    return out.length ? out : null;
  }
  var SAFE_CJK_HEAD_STACKS = contractStacks('cjkHead') || FALLBACK_CJK_HEAD_STACKS;
  var SAFE_MOTIFS = contractSkinValues('motif') || FALLBACK_MOTIFS;
  var SAFE_COLOR_FIELDS = contractSkinValues('colorField') || FALLBACK_COLOR_FIELDS;
  var SAFE_CARD_SHAPES = contractSkinValues('cardShape') || FALLBACK_CARD_SHAPES;
  var SAFE_FONT_STACKS = contractStacks('headFont') || FALLBACK_FONT_STACKS;
  var BACKDROP_VALUES = ['glow', 'sunset', 'grid', 'paper-grain', 'scanlines'];
  // A pure-CSS background layer (public/assets/skins.css, :root[data-skin-backdrop="..."] body),
  // same technique as data-skin/data-theme/data-accent — no new DOM element, no image, no network.
  function updateBackdrop(mode) {
    if (mode && BACKDROP_VALUES.indexOf(mode) > -1) document.documentElement.setAttribute('data-skin-backdrop', mode);
    else document.documentElement.removeAttribute('data-skin-backdrop');
  }
  // tokens: the server's resolved css set ({paper, 'paper-2', ..., sans, serif, radius}) or null to
  // clear back to the active (structural) skin's own stylesheet values. `opts.skipColors` (M1,
  // adversarial review 2026-12-02): applies everything EXCEPT the colour custom properties --
  // used by app.js's resolveSkin('auto') branch when a document's own saved-skin colours were
  // designed for the OTHER theme (light tokens while the reader is in Dark, or vice versa) --
  // inline custom properties always beat mdshare.css's [data-theme="dark"] rules, so applying them
  // unconditionally would silently override the one thing contract/PLAN.md Section 2 says a
  // document may never override: the reader's own Aa choice. Skipping just the colours still lets
  // the skin's fonts/radius/motif/colour-field/card-shape apply, and the base's OWN theme-aware
  // CSS supplies the colours instead -- the same answer a frontmatter `skin: editorial` base
  // already gives for the same reader. Every OTHER caller (an explicit reader-chosen skin,
  // Restyle) passes no third argument and is byte-for-byte unchanged.
  function applyTokens(tokens, backdrop, opts) {
    var skipColors = !!(opts && opts.skipColors);
    var s = document.documentElement.style;
    var d = document.documentElement;
    CUSTOM_COLOR_KEYS.forEach(function (k) { s.removeProperty('--' + k); });
    s.removeProperty('--sans'); s.removeProperty('--serif'); s.removeProperty('--radius'); s.removeProperty('--cjk-head');
    ['data-motif', 'data-color-field', 'data-card-shape'].forEach(function (a) { d.removeAttribute(a); });
    updateBackdrop(null);
    if (!tokens) return;
    if (!skipColors) CUSTOM_COLOR_KEYS.forEach(function (k) { var v = tokens[k]; if (typeof v === 'string' && SAFE_HEX.test(v)) s.setProperty('--' + k, v.toLowerCase()); });
    if (typeof tokens.sans === 'string' && SAFE_FONT_STACKS.indexOf(tokens.sans) > -1) s.setProperty('--sans', tokens.sans);
    if (typeof tokens.serif === 'string' && SAFE_FONT_STACKS.indexOf(tokens.serif) > -1) s.setProperty('--serif', tokens.serif);
    if (typeof tokens.radius === 'string' && SAFE_RADIUS.test(tokens.radius)) s.setProperty('--radius', tokens.radius);
    if (typeof tokens['cjk-head'] === 'string' && SAFE_CJK_HEAD_STACKS.indexOf(tokens['cjk-head']) > -1) s.setProperty('--cjk-head', tokens['cjk-head']);
    if (typeof tokens.motif === 'string' && SAFE_MOTIFS.indexOf(tokens.motif) > -1 && tokens.motif !== 'none') d.setAttribute('data-motif', tokens.motif);
    if (typeof tokens['color-field'] === 'string' && SAFE_COLOR_FIELDS.indexOf(tokens['color-field']) > -1 && tokens['color-field'] !== 'none') d.setAttribute('data-color-field', tokens['color-field']);
    if (typeof tokens['card-shape'] === 'string' && SAFE_CARD_SHAPES.indexOf(tokens['card-shape']) > -1 && tokens['card-shape'] !== 'rounded') d.setAttribute('data-card-shape', tokens['card-shape']);
    updateBackdrop(backdrop);
  }

  // ---------- Re-colouring mermaid/charts on a LIVE skin switch ----------
  // render.js's cssVar() reads --card/--ink/--line/--accent* at DRAW time, so a diagram always
  // matches whatever skin set those tokens when it was first drawn — but a live switch (the Aa
  // menu, or Restyle) only ever changed the custom properties, never re-ran mermaid, so an
  // already-drawn diagram kept its OLD colours until the next full page load. This resets each
  // drawn diagram back to its stored source (data-src is untouched, never the diagram's content)
  // and reruns the exact same draw path a fresh page load uses.
  function reflowMermaid(c) {
    if (!c || !window.MDShareRender) return;
    var nodes = c.querySelectorAll('.mermaid[data-done]');
    if (!nodes.length) return;
    Array.prototype.forEach.call(nodes, function (n) {
      ['data-done', 'data-turned', 'data-widened', 'data-processed'].forEach(function (a) { n.removeAttribute(a); });
      n.classList.remove('mermaid-drawn', 'mermaid-failed', 'diagram-wide');
      n.textContent = n.getAttribute('data-src') || n.textContent;
    });
    window.MDShareRender.rerunMermaid(c);
  }

  window.MDShareSkins = {
    build: build, applyTokens: applyTokens, reflowMermaid: reflowMermaid,
    // Exposed for restyle.js's buildSwatch() (review fixes 2026-12-01, HIGH-1): the exact same
    // regex/allowlist applyTokens() uses, reused rather than duplicated, so the two files can
    // never drift into checking different things for the same values.
    SAFE_HEX: SAFE_HEX, SAFE_FONT_STACKS: SAFE_FONT_STACKS, SAFE_CJK_HEAD_STACKS: SAFE_CJK_HEAD_STACKS,
    SAFE_MOTIFS: SAFE_MOTIFS, SAFE_COLOR_FIELDS: SAFE_COLOR_FIELDS, SAFE_CARD_SHAPES: SAFE_CARD_SHAPES,
  };
})();
