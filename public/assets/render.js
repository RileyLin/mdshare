/* mdshare renderer: Markdown -> sanitized HTML -> enhanced document.
 *
 * Retrofit contract: stored Markdown is never rewritten. Everything here happens at view time, and
 * every automatic rule fires only on a clear pattern; anything it doesn't recognise renders as
 * plain Markdown always did. The optional syntax (:::blocks, ==mark==, :badge[...], > [!NOTE],
 * frontmatter) is a superset of Markdown and degrades to readable text on GitHub or in plain text.
 * See /guide for the authoring guide and /llms.txt for the agent-facing version.
 */
(function () {
  'use strict';
  var CJK = '\u3400-\u9fff\uf900-\ufaff';
  var DIRECTIVES = ['summary', 'stats', 'steps', 'compare', 'cards', 'tabs', 'note', 'tip', 'warning', 'important', 'caution', 'table', 'scrolly', 'stat', 'before-after', 'gallery', 'video', 'motion'];
  // Media blocks (media-2026-12-09, projects/mdshare/media-2026-12-09): 'gallery' falls straight
  // through buildDirectives() unchanged, same as 'scrolly'/'before-after' above -- it is plain
  // markdown (images via the `media:` scheme below) wrapped in a .md-dir box; public/assets/
  // blocks.js upgrades the already-sanitized <img> children into a grid + lightbox. 'video' gets
  // its own renderer branch (next to 'stat') because its body is ONE media id plus an optional
  // caption line, not markdown prose to pass through untouched.
  // Blocks P1 (2026-12-08, projects/mdshare/blocks-2026-12-08): 'scrolly'/'before-after' fall
  // straight through buildDirectives() unchanged (same as an unhandled name today -- a plain
  // readable .md-dir[data-dir="..."] box of fully-rendered markdown, images/headings/code and
  // all); public/assets/blocks.js upgrades that already-sanitized DOM into the real custom
  // elements from enhance() (see the window.MDShareBlocks hook near the end of this file).
  // 'stat' gets its own renderer branch below (next to the existing 'stats' one) because each
  // line is pipe-delimited DATA, not markdown prose -- the exact reason 'stats' already has one.
  // :::question / :::question-multi / :::question-text (Plannotator-compatible subset, see
  // public/assets/question-blocks.js and docs/third-party/plannotator.md): kept out of DIRECTIVES
  // itself since its renderer branch below needs the RAW body text, never the HTML-rendered
  // `inner` every other directive gets -- the question parser reads markdown syntax
  // (`- [ ]`, `Recommended:`) that marked's own block tokenizer would otherwise already have
  // turned into <ul>/<li> before this renderer ever saw it.
  var MOTION_TEMPLATES = ['flow', 'compare', 'timeline', 'architecture', 'metaphor'];
  var QUESTION_DIRECTIVES = (window.MDShareQuestionBlocks && window.MDShareQuestionBlocks.KINDS) || ['question', 'question-multi', 'question-text'];
  var CALLOUT_LABELS = { note: 'Note', tip: 'Tip', warning: 'Warning', important: 'Important', caution: 'Caution' };
  // titleVariant/summaryVariant (component variants, 2026-12-02): which already-written layout a
  // semantic block uses, independent of the active skin. 'auto' (the default when the key is
  // omitted) means "whatever the active skin has always done" — see skins.js/variants.css, which
  // key off data-variant-title/[data-variant] only when the value is NOT auto, so an old document
  // that never sets these keys renders byte-identical to before this feature existed.
  var FRONT_KEYS = {
    accent: /^(amber|terracotta|teal|indigo)$/, toc: /^(true|false)$/, layout: /^(wide|standard)$/, tables: /^(auto|table|cards|compact)$/, skin: /^(warm|studio|editorial|terminal|notion|digest|origin|linear|raft|research|press)$/,
    titleVariant: /^(auto|plain|cover|boot)$/, summaryVariant: /^(auto|box|chips|quote)$/,
    // `motion` (blocks P1, 2026-12-08): the showcase blocks' (scrolly/stat/before-after) default
    // choreography level, contract-axis-backed exactly like titleVariant/summaryVariant above
    // (api/_lib/contract.js VARIANT_AXES.motion; frontKeyRegex() below prefers the live contract
    // when it has loaded, this literal regex is only the fallback). The reader's own Aa-panel
    // choice (app.js PREFS.motionLevel) overrides this per-device, same precedent as `skin`; the
    // existing on/off Motion switch and prefers-reduced-motion both still win over everything.
    motion: /^(calm|lively|off)$/,
    // `ask` (dynamic document endings, 2026-12-06): a FREE short label the writing agent chooses
    // (decide | review | learn | fyi | anything else), not a fixed enum like the axes above --
    // the regex only sanitizes (letters/digits/_/- only, max 32 chars; the same character class
    // every OTHER frontmatter VALUE is already restricted to by the `kv` regex in
    // splitFrontmatter() below, so this adds a length cap, nothing more). Never settable via
    // style_meta: it is not in api/_lib/contract.js's VARIANT_AXES, so the server's own
    // validateStyleMeta() already refuses it with a 400 if anyone tried; mergeStyleMeta() below
    // skips it explicitly too, so a document's declared `ask` can only ever come from its own
    // authored frontmatter text, never a reader's/caller's per-document style override.
    ask: /^[\w-]{1,32}$/,
    // Press shell (press-full-2026-12-10, docs/ARCHITECTURE.md): read only by the SHELL (the
    // server's api/_lib/press-shell.js and public/assets/press-shell/shell.js), never by this
    // renderer's enhance(); listed here only so a document that sets them keeps its frontmatter
    // block valid (an unknown key drops the whole block, see splitFrontmatter). `shell`: opt this
    // document into the press shell (or pin it to the default); `cover`: a media id for its 3D
    // book cover; `backdrop`: one painting slug from the shell's PAINTINGS manifest.
    shell: /^(press|classic|default)$/, cover: /^[\w-]{1,64}$/, backdrop: /^[\w-]{1,64}$/, // default = alias of classic
  };
  // Adversarial review L6 (2026-12-02): window.MDShareContract is a mutable global property
  // NAME, and a rendered document's own content can create a same-named global through DOM
  // clobbering (an element with id="MDShareContract" survives DOMPurify's id/name allow-list,
  // and a named `<form>`/`<a>`/`<img>` shadows a same-named `window` property the instant it's
  // inserted into the live document) -- so if contract.generated.js ever failed to load (CDN
  // hiccup, a 404, a future page missing the script tag), a LATER read of
  // window.MDShareContract, after that document's own content is in the DOM, could resolve to
  // the clobbering DOM node/HTMLCollection instead of undefined. Captured exactly ONCE here, at
  // this script's own top level -- which runs before ANY document content this renderer ever
  // produces is inserted into the page -- into a closure constant every other reference in this
  // file uses instead of ever reading the live `window.MDShareContract` again. Accepted only
  // when it has `Object.prototype` as its OWN prototype (every DOM node/HTMLCollection has a
  // different or null prototype, so this alone rejects all of them) and looks like the real
  // shape (a non-empty version string) -- see contract/adversarial-c1-tools/clobber.mjs.
  var MDShareContractCaptured = (function () {
    var c = window.MDShareContract;
    if (!c || typeof c !== 'object' || Object.getPrototypeOf(c) !== Object.prototype) return null;
    if (typeof c.version !== 'string' || !c.version) return null;
    return c;
  }());
  // C1b: titleVariant/summaryVariant now read their allowed values from window.MDShareContract
  // (public/assets/contract.generated.js, a committed+generated asset — contract/PLAN.md §1.3)
  // when it has loaded, instead of trusting only the literal regexes above. The regexes above
  // stay exactly as they are and are used verbatim as the fallback when the contract script
  // hasn't loaded (a CDN hiccup, a cached-old page, a future page that forgets to add the script
  // tag): the renderer must never break, and an unrecognised value is always simply ignored (the
  // whole frontmatter block drops, same all-or-nothing rule as today). Every OTHER key
  // (accent/toc/layout/tables/skin) falls through to its literal regex unchanged, because
  // MDShareContractCaptured.variantAxes has no entry for them.
  function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function frontKeyRegex(key) {
    // Adversarial review L1 (2026-12-02): a frontmatter key named after an Object.prototype
    // member (constructor/toString/hasOwnProperty/valueOf/isPrototypeOf/__proto__) must never
    // resolve to the inherited member instead of "this key isn't in the map" -- a bare `obj[key]`
    // lookup can't tell those apart. hasOwnProperty.call() on both FRONT_KEYS (the caller already
    // guards this in splitFrontmatter, repeated here so this helper is safe to call on its own)
    // and on the parsed window.MDShareContract.variantAxes (an attacker can't control that JSON,
    // but defence in depth costs nothing) closes both paths; see the vmfm.cjs repro in
    // contract/adversarial-c1-tools/.
    var has = Object.prototype.hasOwnProperty;
    var c = MDShareContractCaptured;
    var axis = (c && c.variantAxes && has.call(c.variantAxes, key)) ? c.variantAxes[key] : null;
    var values = axis && Array.isArray(axis.values) && axis.values.length ? axis.values : null;
    if (!values) return has.call(FRONT_KEYS, key) ? FRONT_KEYS[key] : null;
    return new RegExp('^(' + values.map(escapeRegex).join('|') + ')$');
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // --- Frontmatter: only a leading block whose every line is a known `key: value` pair. An old
  // document that merely starts with a horizontal rule is left untouched.
  function splitFrontmatter(md) {
    var m = /^---[ \t]*\r?\n([\s\S]{0,600}?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(md);
    if (!m) return { meta: {}, body: md };
    var meta = {};
    var lines = m[1].split(/\r?\n/).filter(function (l) { return l.trim(); });
    if (!lines.length) return { meta: {}, body: md };
    for (var i = 0; i < lines.length; i++) {
      // [a-zA-Z]: titleVariant/summaryVariant (2026-12-02) are the first camelCase keys; every
      // existing key is still plain lowercase, so this widening changes nothing for them.
      // Adversarial review L1 (2026-12-02): `FRONT_KEYS[kv[1]]` used to look up the key by bare
      // bracket access, so a frontmatter key named e.g. `constructor`/`toString`/`hasOwnProperty`
      // resolved to the INHERITED Object.prototype member (always truthy, never a RegExp) instead
      // of "not a known key" -- the whole block then blanked #content with a thrown TypeError
      // instead of simply being ignored, on every build this far back (reproduced against ef69534
      // too, in contract/adversarial-c1-tools/vmfm.cjs). hasOwnProperty.call() can only ever be
      // true for one of this object's own seven literal keys.
      var kv = /^\s*([a-zA-Z]+)\s*:\s*([\w-]+)\s*$/.exec(lines[i]);
      if (!kv || !Object.prototype.hasOwnProperty.call(FRONT_KEYS, kv[1]) || !frontKeyRegex(kv[1]).test(kv[2])) return { meta: {}, body: md };
      meta[kv[1]] = kv[2];
    }
    return { meta: meta, body: md.slice(m[0].length) };
  }

  // C2b (contract/PLAN.md Section 2): style_meta (server-set, re-validated server-side through
  // the SAME contract.js validateStyleMeta() this file's own FRONT_KEYS mirrors) sits ABOVE
  // frontmatter in the precedence chain and must win over it for EVERY key enhance() consumes
  // during this same render() call (today: summaryVariant, read by applySummaryVariant() below;
  // titleVariant/skin are consumed later, by app.js's own afterRender()/resolveSkin(), so they
  // would have worked without this, but merging once, here, before enhance() runs, is the single
  // correct place for every current and future FRONT_KEYS-shaped axis -- not two merge points
  // that could drift). Reuses the SAME key allow-list (FRONT_KEYS) and the SAME
  // Object.prototype.hasOwnProperty guard splitFrontmatter() already uses (L1) -- no second
  // "which keys are known" list, and a style_meta-shaped object can never widen what's accepted
  // beyond what frontmatter itself could already set.
  function mergeStyleMeta(meta, styleMeta) {
    if (!styleMeta || typeof styleMeta !== 'object') return meta;
    var has = Object.prototype.hasOwnProperty;
    var out = {};
    for (var k in meta) if (has.call(meta, k)) out[k] = meta[k];
    for (var sk in styleMeta) {
      // `ask` (2026-12-06): explicitly excluded from the merge even though it is a FRONT_KEYS
      // entry -- it is an authorial, document-level declaration ("what does this doc want from
      // the reader"), never a per-reader/per-call style override, and the server's own
      // validateStyleMeta() (api/_lib/contract.js) already refuses it outright since it is not
      // one of VARIANT_AXES. Defense in depth: this line means even a style_meta row that somehow
      // held `ask` (a stale/hand-edited row, a future bug elsewhere) could never override the
      // document's own authored frontmatter value here either.
      if (sk === 'ask') continue;
      if (has.call(styleMeta, sk) && has.call(FRONT_KEYS, sk) && typeof styleMeta[sk] === 'string') out[sk] = styleMeta[sk];
    }
    return out;
  }

  var BADGE_COLORS = /^(green|red|amber|blue|accent|gray)$/;
  function autoBadgeColor(t) {
    if (/(done|live|shipped|ok|pass|ready|已上线|完成|已完成|通过|上线|✅)/i.test(t)) return 'green';
    if (/(blocked|fail|risk|down|bug|阻塞|失败|风险|下线)/i.test(t)) return 'red';
    if (/(wip|in progress|pending|beta|next|todo|进行中|待定|下一步|测试中)/i.test(t)) return 'amber';
    if (/(new|新)/i.test(t)) return 'accent';
    return '';
  }

  var configured = false;
  function configure() {
    if (configured || !window.marked) return;
    configured = true;
    var container = {
      name: 'mdContainer', level: 'block',
      start: function (src) { var m = /(^|\n):::[a-z]/.exec(src); return m ? m.index + m[1].length : undefined; },
      tokenizer: function (src) {
        var m = /^:::([a-z][a-z-]*)(?:[ \t]+([^\n]*))?\n([\s\S]*?)\n:::[ \t]*(?:\n+|$)/.exec(src);
        if (!m || (DIRECTIVES.indexOf(m[1]) === -1 && QUESTION_DIRECTIVES.indexOf(m[1]) === -1)) return undefined;
        return { type: 'mdContainer', raw: m[0], name: m[1], arg: (m[2] || '').trim(), body: m[3], tokens: this.lexer.blockTokens(m[3], []) };
      },
      renderer: function (t) {
        // Question blocks need the RAW body (markdown syntax, not marked's own HTML-rendered
        // tokens) and must never break the page on anything unparseable: render.js's own
        // enhance() pass (buildQuestionCards()) parses it client-side from this placeholder and
        // replaces it with either the card or an ordinary callout fallback.
        if (QUESTION_DIRECTIVES.indexOf(t.name) !== -1) {
          return '<div class="md-question-raw" data-q-kind="' + esc(t.name) + '" hidden>' + esc(t.body) + '</div>\n';
        }
        var inner = this.parser.parse(t.tokens);
        if (CALLOUT_LABELS[t.name]) {
          return '<div class="md-callout ' + t.name + '"><div class="md-label">' + esc(t.arg || CALLOUT_LABELS[t.name]) + '</div>' + inner + '</div>\n';
        }
        if (t.name === 'stats') {
          var cells = t.body.split(/\n/).map(function (l) { return l.trim(); }).filter(Boolean).map(function (l) {
            var tone = '';
            l = l.replace(/\s*\{(up|down|accent)\}\s*$/, function (_, x) { tone = x; return ''; });
            var parts = l.split('|');
            var v = (parts.shift() || '').trim();
            var lab = parts.join('|').trim();
            return '<div class="md-stat' + (tone ? ' ' + tone : '') + '"><span class="v">' + esc(v) + '</span>' +
              (lab ? '<span class="l">' + marked.parseInline(lab) + '</span>' : '') + '</div>';
          });
          return (t.arg ? '<div class="md-block-title">' + esc(t.arg) + '</div>' : '') + '<div class="md-stats">' + cells.join('') + '</div>\n';
        }
        // Blocks P1 (2026-12-08): ":::stat" -- the showcase "big numbers" block (north star table's
        // "stat", Stripe reference), deliberately a SEPARATE directive/class namespace from the
        // existing ":::stats" above (a compact inline mini-dashboard row) rather than widening it,
        // because blocks.js upgrades it into its OWN custom element (<mdshare-stat-row>) with a
        // richer per-line shape (an optional delta pill + an optional source footnote) that
        // ":::stats"' simpler {tone}-only callers never asked for and shouldn't have to carry.
        // One line per stat: "VALUE | LABEL" plus optional "| delta: TEXT" / "| source: TEXT"
        // fields in either order, and the SAME trailing "{up|down|accent}" tone suffix ":::stats"
        // already uses (applies to the delta pill, not the value, since the value itself never
        // changes color here). The fallback markup (no JS, or blocks.js fails to load) is plain
        // readable text -- never blank, never raw "{...}"/"|" syntax.
        if (t.name === 'stat') {
          var rows = t.body.split(/\n/).map(function (l) { return l.trim(); }).filter(Boolean).map(function (l) {
            var tone = '';
            l = l.replace(/\s*\{(up|down|accent)\}\s*$/, function (_, x) { tone = x; return ''; });
            var parts = l.split('|').map(function (s) { return s.trim(); });
            var value = parts.shift() || '';
            var label = '', delta = '', source = '';
            parts.forEach(function (p) {
              var m = /^(delta|source)\s*:\s*(.*)$/i.exec(p);
              if (m) { if (m[1].toLowerCase() === 'delta') delta = m[2].trim(); else source = m[2].trim(); }
              else if (!label) label = p;
            });
            // Delta/source are plain text (esc()), never markdown-rendered -- blocks.js reads them
            // straight off these attributes AND the mirrored textContent spans below, safe either
            // way. `label` CAN legitimately contain inline markdown (a link, `**bold**`), so it is
            // rendered into a real, already-sanitized <span> child, never a data-attribute string
            // blocks.js would have to innerHTML back in (see blocks.js's own comment on this).
            return '<div class="md-stat-raw' + (tone ? ' ' + tone : '') + '"' +
              (delta ? ' data-delta="' + esc(delta) + '"' : '') + (source ? ' data-source="' + esc(source) + '"' : '') + '>' +
              '<p><strong class="md-stat-value">' + esc(value) + '</strong>' +
              (label ? '<span class="md-stat-label">' + marked.parseInline(label) + '</span>' : '') +
              (delta ? '<span class="md-stat-delta">' + esc(delta) + '</span>' : '') + '</p>' +
              (source ? '<p class="md-stat-source">' + esc(source) + '</p>' : '') + '</div>';
          });
          return '<div class="md-dir" data-dir="stat" data-arg="' + esc(t.arg) + '">' + rows.join('') + '</div>\n';
        }
        // Media blocks (media-2026-12-09): ":::video" -- body is "media:<id>" on its own line
        // (whitespace trimmed), then an OPTIONAL caption, rendered as inline markdown (a link,
        // `**bold**`, etc. all still work). `t.arg` carries space-separated flags, today only
        // "autoplay" and "poster=<media id>" (muted+loop, gated by reduced-motion/motion-off in blocks.js -- never a
        // bare un-muted autoplay, which browsers block anyway and which would be jarring even if
        // they didn't). Malformed (no recognisable media:<id> first line) renders as a plain,
        // fully readable callout-less box -- never blank -- so a typo'd id still shows the
        // caption text instead of nothing.
        if (t.name === 'video') {
          var vLines = t.body.split(/\n/);
          var vFirst = (vLines.shift() || '').trim();
          var vMatch = /^media:([A-Za-z0-9_-]{1,64})$/.exec(vFirst);
          var vId = vMatch ? vMatch[1] : '';
          var vCaptionMd = vLines.join('\n').trim();
          var vFlags = (t.arg || '').trim().split(/\s+/).filter(Boolean).filter(function (f) { return f === 'autoplay'; });
          // `poster=<media id>` (diagram-motion-2026-12-10): a still shown before play, and to readers
          // who never autoplay (reduced motion / Motion off). Absent -> output identical to before.
          var vPosterM = /(?:^|\s)poster=([A-Za-z0-9_-]{1,64})(?=\s|$)/.exec(t.arg || '');
          return '<div class="md-dir" data-dir="video"' + (vId ? ' data-media="' + esc(vId) + '"' : '') + (vId && vPosterM ? ' data-poster="' + esc(vPosterM[1]) + '"' : '') + (vFlags.length ? ' data-flags="' + esc(vFlags.join(' ')) + '"' : '') + '>' +
            (vId ? '' : '<p>' + esc(vFirst || '(no media id)') + '</p>') +
            (vCaptionMd ? '<p class="md-video-caption-raw">' + marked.parseInline(vCaptionMd) + '</p>' : '') + '</div>\n';
        }
        // ":::motion <template> [caption=...] [from=mermaid[:N]]" (motion-block-2026-12-10): an animated
        // explainer the READER'S browser plays (Remotion Player island, blocks.js -> <mdshare-motion>).
        // The body is DATA (YAML or JSON in the shape `mdshare-cli video --data` takes, or a Mermaid
        // flowchart for `flow`), kept RAW here and shown as a readable <pre> until the island takes over
        // (no JS / export without JS / a failed island load all still show the caption + the data).
        // Caption: `caption=...` in the opening line, or the text after a lone `---` line at the end.
        // The island only ever receives the parsed text; nothing here becomes HTML except esc()'d text
        // and the marked.parseInline() caption (sanitised by DOMPurify like every other caption).
        if (t.name === 'motion') {
          var mArg = t.arg || '';
          var mCapM = /(?:^|\s)caption=(?:"([^"]*)"|'([^']*)'|(.*))$/.exec(mArg);
          var mCaption = mCapM ? (mCapM[1] !== undefined ? mCapM[1] : mCapM[2] !== undefined ? mCapM[2] : (mCapM[3] || '')).trim() : '';
          var mHead = (mCapM ? mArg.slice(0, mCapM.index) : mArg).trim().split(/\s+/).filter(Boolean);
          var mTemplate = MOTION_TEMPLATES.indexOf(mHead[0]) !== -1 ? mHead[0] : '';
          var mFromM = /^from=mermaid(?::([1-9][0-9]?))?$/.exec(mHead[1] || '');
          var mBody = t.body.replace(/^---[ \t]*\n/, '');
          var mParts = mBody.split(/\n---[ \t]*(?:\n|$)/);
          if (mParts.length > 1 && mParts[mParts.length - 1].trim()) { if (!mCaption) mCaption = mParts[mParts.length - 1].trim(); mBody = mParts.slice(0, -1).join('\n---\n'); }
          return '<div class="md-dir" data-dir="motion" data-template="' + esc(mTemplate) + '"' + (mFromM ? ' data-from="' + (mFromM[1] || '1') + '"' : '') + '>' +
            (mTemplate ? '' : '<p>:::motion needs a template: ' + MOTION_TEMPLATES.join(', ') + '. Got &ldquo;' + esc(mHead[0] || '') + '&rdquo;.</p>') +
            '<pre class="md-motion-src"><code>' + esc(mBody.trim()) + '</code></pre>' +
            (mCaption ? '<p class="md-motion-caption-raw">' + marked.parseInline(mCaption) + '</p>' : '') + '</div>\n';
        }
        return '<div class="md-dir" data-dir="' + t.name + '" data-arg="' + esc(t.arg) + '">' + inner + '</div>\n';
      },
    };
    var markExt = {
      name: 'mdMark', level: 'inline',
      start: function (src) { var i = src.indexOf('=='); return i < 0 ? undefined : i; },
      tokenizer: function (src, tokens) {
        // ==text== only: never part of a longer run of = signs ("===CHAT===", "a == b").
        var prev = tokens && tokens.length ? tokens[tokens.length - 1].raw : '';
        if (/=$/.test(prev)) return undefined;
        var m = /^==([^=\s](?:[^=\n]{0,198}[^=\s])?)==(?!=)/.exec(src);
        if (m) return { type: 'mdMark', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
      },
      renderer: function (t) { return '<mark>' + this.parser.parseInline(t.tokens) + '</mark>'; },
    };
    var badgeExt = {
      name: 'mdBadge', level: 'inline',
      start: function (src) { var i = src.indexOf(':badge['); return i < 0 ? undefined : i; },
      tokenizer: function (src) {
        var m = /^:badge\[([^\]\n]{1,40})\](?:\{([a-z]+)\})?/.exec(src);
        if (m) return { type: 'mdBadge', raw: m[0], text: m[1], color: m[2] && BADGE_COLORS.test(m[2]) ? m[2] : autoBadgeColor(m[1]) };
      },
      renderer: function (t) { return '<span class="md-badge' + (t.color && t.color !== 'gray' ? ' ' + t.color : '') + '">' + esc(t.text) + '</span>'; },
    };
    var renderer = {
      table: function (header, body) {
        return '<div class="table-wrap"><table><thead>' + header + '</thead><tbody>' + body + '</tbody></table></div>\n';
      },
      // Media blocks (media-2026-12-09): `![alt](media:<id>)` -> a real <img> pointed at the
      // serving endpoint, rewritten HERE (before marked even returns the HTML string, well before
      // DOMPurify ever runs) rather than as a post-hoc string/DOM rewrite -- `href` at this point
      // is still the RAW extracted link text (marked's own default image() renderer is what calls
      // encodeURI() on it, not the tokenizer), so a simple, exact `media:<id>` match is reliable
      // and can never misfire on an ordinary URL that merely contains the substring "media:"
      // somewhere later in its path. `/api/media/<id>` is a same-origin RELATIVE url, which
      // DOMPurify's default ALLOWED_URI_REGEXP always accepts (it starts with "/", not a letter),
      // so no sanitizer allow-list change was needed for this. Every other href falls through to
      // the exact same encodeURI() dance marked's own default renderer does (see marked's `g()`),
      // so non-media images are byte-for-byte unaffected by this override.
      image: function (href, title, text) {
        var m = /^media:([A-Za-z0-9_-]{1,64})$/.exec(href || '');
        var src;
        if (m) {
          src = '/api/media/' + m[1];
        } else {
          try { src = encodeURI(href).replace(/%25/g, '%'); } catch (e) { return text; }
        }
        var out = '<img src="' + src + '" alt="' + text + '" loading="lazy"';
        if (title) out += ' title="' + title + '"';
        out += '>';
        return out;
      },
    };
    marked.use({ gfm: true, breaks: false, renderer: renderer, extensions: [container, markExt, badgeExt] });
  }

  // ---------- Dynamic document endings (2026-12-06, "ask + agent-written questions") ----------
  // A `:::verdict` marker: a single bare line (no body, no closing fence -- "add one if
  // trivial"), recognised ANYWHERE in the body outside a fenced code block, and silently removed
  // before marked ever sees it (same timing as frontmatter stripping above) so it never shows as
  // literal text. Forces the verdict bar to show even when `ask` isn't 'decide' (see loop.js,
  // which reads this via the exported extractVerdictMarker below -- it runs BEFORE this file's
  // own render()/toHtml() ever does, see that file's comment on script-tag timing). Only the
  // FIRST such line is treated as the marker and stripped; lint.js (api/_lib/lint.js) recognises
  // the same bare word as a known block so it never warns "will show as plain text" about it.
  var VERDICT_MARKER_RE = /^:::verdict[ \t]*$/;
  // F3 (adversarial review fix, 2026-12-06): fence-aware scanning, CommonMark-compliant --
  // tracks the OPENING fence character ( ` or ~ ) and its run length, and closes only on a line
  // with the SAME character and a run AT LEAST as long (0-3 leading spaces either way), exactly
  // the rule marked's own block tokenizer uses. The old scanner only ever toggled on a bare
  // ```` ``` ```` run, so a `~~~` fence (or a longer, e.g. 4-backtick, fence showing a bare
  // ``` line as its own CONTENT) never registered as "inside a fence" at all: a `:::verdict`
  // example written inside either kind of fence turned the verdict bar on for real and silently
  // deleted the line from the shown code (the same bug hit hasQuestionDirective() below, which
  // suppressed a document's real fallback ending because of a `:::question` example shown
  // inside a `~~~` block). Shared by both scanners below so the fix lives in one place.
  var FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
  var FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
  function makeFenceTracker() {
    var fenceChar = null, fenceLen = 0;
    return function (line) {
      if (fenceChar) {
        var close = FENCE_RE.exec(line);
        if (close && close[1].charAt(0) === fenceChar && close[1].length >= fenceLen) { fenceChar = null; fenceLen = 0; }
        return true; // the fence's own opening/closing/body lines are all "inside" for our purposes
      }
      var open = FENCE_OPEN_RE.exec(line);
      if (open) { fenceChar = open[1].charAt(0); fenceLen = open[1].length; return true; }
      return false;
    };
  }
  function extractVerdictMarker(body) {
    var lines = String(body == null ? '' : body).split('\n');
    var fence = makeFenceTracker();
    var hasMarker = false;
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var inFence = fence(line);
      if (!inFence && !hasMarker && VERDICT_MARKER_RE.test(line)) { hasMarker = true; continue; }
      out.push(line);
    }
    return { body: out.join('\n'), hasMarker: hasMarker };
  }

  // Does the body already contain a real `:::question`/`:::question-multi`/`:::question-text`
  // OPENING line (fence-aware, same technique as extractVerdictMarker above)? A document with its
  // own card(s) ANYWHERE never gets a synthetic fallback ending -- the simpler of the two choices
  // the task offered (see PLAN.md decision 2): no "is this after the last top-level section"
  // heuristic to invent or keep in sync with the renderer's own heading logic.
  var QUESTION_OPEN_RE = /^:::question(?:-multi|-text)?\b/;
  function hasQuestionDirective(body) {
    var lines = String(body == null ? '' : body).split('\n');
    var fence = makeFenceTracker();
    for (var i = 0; i < lines.length; i++) {
      var inFence = fence(lines[i]);
      if (!inFence && QUESTION_OPEN_RE.test(lines[i])) return true;
    }
    return false;
  }

  // The SAME CJK-count heuristic loop.js/question-cards.js already use ("zh" = more than 30 CJK
  // characters), applied to the document BODY (post-frontmatter) so a synthetic ending's own
  // language matches the document's, never the frontmatter's.
  function isZhBody(body) {
    return ((String(body == null ? '' : body)).match(/[\u3400-\u9fff]/g) || []).length > 30;
  }

  // Fixed, renderer-authored text for the three non-'decide' built-in endings -- `ask`'s own
  // literal text never reaches this table, it only SELECTS a row (and any value outside
  // FALLBACK_ASK_IDS, per the task, falls back to 'review' -- see buildFallbackEndingMarkdown).
  // Each entry is already real `:::question*` markdown, appended to the body and run through the
  // EXACT SAME marked-container-tokenizer -> buildQuestionCards() -> question-cards.js pipeline a
  // real agent-authored card uses (PLAN.md decision 5): zero new interactive code, so the
  // existing XSS/draft/submit/answer-cap/docs-drift coverage for :::question* already applies to
  // these too. `decide` is intentionally absent here: its ending is the verdict bar (loop.js),
  // never a synthetic card.
  var FALLBACK_ENDING_MD = {
    review: {
      zh: [
        ':::question-multi', '\u4f60\u89c9\u5f97\u54ea\u91cc\u8981\u6539\uff1f', '',
        '- [ ] \u592a\u957f\u4e86', '- [ ] \u6ca1\u8bb2\u6e05', '- [ ] \u7f3a\u4f8b\u5b50', '- [ ] \u65b9\u5411\u4e0d\u5bf9',
        'Intent: improve', ':::', '',
        ':::question-text', '\u8fd8\u60f3\u8ba9\u6211\u6539\u4ec0\u4e48\uff1f', 'Intent: improve', ':::',
      ],
      en: [
        ':::question-multi', 'Feedback on this doc?', '',
        '- [ ] Too long', '- [ ] Not clear', '- [ ] Needs examples', '- [ ] Wrong direction',
        'Intent: improve', ':::', '',
        ':::question-text', 'What would you change?', 'Intent: improve', ':::',
      ],
    },
    learn: {
      zh: [
        ':::question', '\u8fd9\u7bc7\u8bb2\u6e05\u695a\u4e86\u5417\uff1f', '',
        '- [ ] \u770b\u61c2\u4e86', '- [ ] \u6709\u4e00\u6bb5\u6ca1\u61c2', '- [ ] \u60f3\u6df1\u5165\u8bb2\u54ea\u5757',
        'Intent: understanding', ':::', '',
        ':::question-text', '\u95ee\u4e00\u53e5', 'Intent: depth', ':::',
      ],
      en: [
        ':::question', 'Did this land?', '',
        '- [ ] Got it', '- [ ] One part was unclear', '- [ ] Want to go deeper on one part',
        'Intent: understanding', ':::', '',
        ':::question-text', 'Ask a question', 'Intent: depth', ':::',
      ],
    },
    fyi: {
      zh: [':::question', '\u6536\u5230\u4e86\u5417\uff1f', '', '- [ ] \u6536\u5230', 'Intent: rating', ':::'],
      en: [':::question', 'Got it?', '', '- [ ] Got it', 'Intent: rating', ':::'],
    },
  };
  var FALLBACK_ASK_IDS = ['review', 'learn', 'fyi'];
  function buildFallbackEndingMarkdown(ask, zh) {
    var row = FALLBACK_ENDING_MD[ask] || FALLBACK_ENDING_MD.review;
    return row[zh ? 'zh' : 'en'].join('\n');
  }

  // Visual fit (2026-12-20): marked 12 mis-pairs `*...**strong**...*` when the strong's `**` sit against CJK letters or punctuation (the normal case in Chinese: no
  // spaces). The strong's closing run closes the OUTER emphasis first, and two literal `*` are left in the text (the italic deck under a title showed them). A line
  // that is ONE italic span holding strong spans is written as an explicit <em>; marked then reads the inside as plain strong spans, which it gets right. Only that
  // exact shape is touched (a single line, one `*` at each end, only `**` pairs inside, no code span, no escaped star, not in a fenced block), so every other
  // document parses exactly as before (tests/visual-fit.test.mjs renders the whole fixture corpus both ways and compares).
  function italicAroundStrong(md) {
    var inFence = false, mark = '';
    return String(md).split('\n').map(function (line) {
      var f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (f) { if (!inFence) { inFence = true; mark = f[1].charAt(0); } else if (f[1].charAt(0) === mark) inFence = false; return line; }
      if (inFence) return line;
      var t = line.replace(/\s+$/, ''), lead = /^ {0,3}/.exec(t)[0], s = t.slice(lead.length), n = s.length;
      if (n < 5 || s.charAt(0) !== '*' || /[\s*]/.test(s.charAt(1)) || s.charAt(n - 1) !== '*' || /[\s*]/.test(s.charAt(n - 2))) return line;
      var inner = s.slice(1, n - 1), pairs = inner.match(/\*\*/g);
      if (!pairs || pairs.length % 2 || inner.replace(/\*\*/g, '').indexOf('*') !== -1 || inner.indexOf('`') !== -1 || inner.indexOf('\\') !== -1) return line;
      return lead + '<em>' + inner + '</em>';
    }).join('\n');
  }
  function toHtml(md, opts) {
    opts = opts || {};
    configure();
    var fm = splitFrontmatter(String(md == null ? '' : md));
    // Dynamic document endings (2026-12-06): strip a `:::verdict` marker (never shown as text)
    // ALWAYS -- harmless/desirable on every surface this renderer serves (a stray `:::verdict`
    // line should never leak as literal text anywhere, diagram notes/previews included). The
    // fallback-ending INJECTION below, by contrast, is opt-in via `opts.docEndings` -- only the
    // real document view (app.js's rerender()/renderDoc()) passes it; the editor's own live
    // preview pane, a diagram's notes blurb and the homepage markdown demo (home.js) do not, so
    // none of those secondary surfaces grows a synthetic question card the reader never asked
    // for. `decide` gets no synthetic card at all even when docEndings is on -- its ending is
    // the verdict bar, built independently by loop.js.
    var vm = extractVerdictMarker(fm.body);
    var ask = fm.meta.ask || 'review';
    var body = vm.body;
    if (opts.docEndings && ask !== 'decide' && !hasQuestionDirective(body)) {
      var widgetAsk = FALLBACK_ASK_IDS.indexOf(ask) !== -1 ? ask : 'review';
      body = body.replace(/\s+$/, '') + '\n\n' + buildFallbackEndingMarkdown(widgetAsk, isZhBody(body));
    }
    var html = window.marked ? marked.parse(italicAroundStrong(body)) : '<pre>' + esc(body) + '</pre>';
    var clean = window.DOMPurify ? DOMPurify.sanitize(html, { ADD_ATTR: ['target'] }) : esc(body);
    return { html: clean, meta: fm.meta, hasVerdictMarker: vm.hasMarker };
  }

  // ---------- Enhancement rules (DOM, after sanitising) ----------
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function kids(node) { return Array.prototype.slice.call(node.children); }
  function textOf(n) { return (n.textContent || '').replace(/\s+/g, ' ').trim(); }

  function splitBySubheads(box) {
    // Group children of a directive into sections, one per ###/#### heading (or one section).
    var sections = [], cur = null;
    kids(box).forEach(function (c) {
      if (/^H[2-4]$/.test(c.tagName)) { cur = { title: textOf(c), head: c, nodes: [] }; sections.push(cur); }
      else { if (!cur) { cur = { title: '', head: null, nodes: [] }; sections.push(cur); } cur.nodes.push(c); }
    });
    return sections;
  }

  function buildDirectives(root) {
    root.querySelectorAll('.md-dir').forEach(function (box) {
      var name = box.getAttribute('data-dir'), arg = box.getAttribute('data-arg') || '';
      // Every block keeps its argument: summary uses it as the card label, the others show it as
      // a small title above the block (the fuzzer caught ":::compare Pricing" dropping "Pricing").
      if (name === 'table') { tableDirective(box, arg); return; }
      // :::steps reveal [caption]: "reveal" is an option word, the rest is the caption.
      var reveal = name === 'steps' && /^reveal(\s|$)/.test(arg);
      if (reveal) arg = arg.replace(/^reveal\s*/, '');
      if (arg && name !== 'summary') { var title = el('div', 'md-block-title', arg); box.parentNode.insertBefore(title, box); }
      if (name === 'summary') {
        box.className = 'md-summary';
        box.insertBefore(el('div', 'md-label', arg || 'Summary'), box.firstChild);
      } else if (name === 'steps') {
        var list = box.querySelector('ol, ul');
        if (list && reveal && list.tagName === 'OL' && isStepCards(list)) {
          // A bold-led numbered list walks through as numbered step cards.
          list.classList.add('md-steps');
          var st = parseInt(list.getAttribute('start'), 10);
          if (st > 1) list.style.setProperty('--start', String(st - 1));
        } else if (list) {
          var ol = el('ol', 'md-timeline');
          kids(list).forEach(function (li) {
            var item = el('li');
            while (li.firstChild) item.appendChild(li.firstChild);
            var cb = item.querySelector('input[type=checkbox]');
            if (cb) { if (cb.checked) item.classList.add('done'); cb.remove(); }
            ol.appendChild(item);
          });
          list.replaceWith(ol);
        }
        box.className = 'md-steps-block';
        if (reveal) box.setAttribute('data-reveal', '1');
      } else if (name === 'compare' || name === 'cards' || name === 'tabs') {
        var secs = splitBySubheads(box);
        var wrap = el('div', 'md-' + name);
        secs.forEach(function (s) {
          var sec = el('section');
          if (s.head) sec.appendChild(s.head);
          s.nodes.forEach(function (n) { sec.appendChild(n); });
          sec.setAttribute('data-title', s.title);
          wrap.appendChild(sec);
        });
        if (name === 'tabs') {
          var bar = el('div', 'md-tabbar');
          bar.setAttribute('role', 'tablist');
          kids(wrap).forEach(function (sec, i) {
            var b = el('button', null, sec.getAttribute('data-title') || ('Tab ' + (i + 1)));
            b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', i === 0 ? 'true' : 'false');
            sec.hidden = i !== 0;
            b.addEventListener('click', function () {
              var show = function () {
                kids(bar).forEach(function (x, j) { x.setAttribute('aria-selected', j === i ? 'true' : 'false'); });
                kids(wrap).forEach(function (x, j) { if (x !== bar) x.hidden = (j - 1) !== i; });
              };
              if (window.MDShareMotion) window.MDShareMotion.transition(show); else show();
            });
            bar.appendChild(b);
          });
          wrap.insertBefore(bar, wrap.firstChild);
        }
        box.replaceWith(wrap);
      }
    });
  }

  // ---------- Question cards (:::question / :::question-multi / :::question-text) ----------
  // Ported subset of Plannotator's grammar (public/assets/question-blocks.js); see
  // docs/third-party/plannotator.md. Everything here is read-only/static: the tap-to-answer
  // behaviour, persistence and the storage-contract POST live in the owner-only
  // public/assets/question-cards.js (loaded the same way loop.js is). A card never shows any
  // PAST answer (none is ever embedded in the page) -- a non-owner/signed-out reader seeing "no
  // answers" falls straight out of that, with no separate check needed here.
  var QUESTION_T = {
    zh: { pickOne: '单选', pickAny: '多选', freeText: '简答', recommended: '推荐', settled: '已确定', pros: '优点', cons: '缺点', tradeoffs: '权衡', answered: '已回答', ownerOnly: '仅文档所有者可以回答', other: '其他…', otherPh: '说说看…', addNote: '加备注', notePh: '补一句…', noteSave: '保存', noteCancel: '取消', skip: '跳过', skipped: '已跳过', unskip: '取消跳过', useRec: '用这个', question: '问题', statusOpen: '待回答', statusAnswered: '已回答', acceptRec: '接受推荐' },
    en: { pickOne: 'Pick one', pickAny: 'Pick any', freeText: 'Free text', recommended: 'Recommended', settled: 'Settled', pros: 'Pros', cons: 'Cons', tradeoffs: 'Trade-offs', answered: 'answered', ownerOnly: 'Only the document owner can answer', other: 'Other…', otherPh: 'Say more…', addNote: 'Add a note', notePh: 'Add a note…', noteSave: 'Save', noteCancel: 'Cancel', skip: 'Skip', skipped: 'Skipped', unskip: 'Unskip', useRec: 'Use this', question: 'Question', statusOpen: 'Open', statusAnswered: 'Answered', acceptRec: 'Accept recommended' },
  };
  function questionCalloutFallback(kind, raw) {
    var box = el('div', 'md-callout note');
    var body = raw.length > 2000 ? raw.slice(0, 2000) + '\u2026' : raw;
    body.split(/\n{2,}/).forEach(function (para) { if (para.trim()) box.appendChild(el('p', null, para.trim())); });
    if (!box.querySelector('p')) box.appendChild(el('p', null, '\u2014'));
    return box;
  }
  function questionChoiceRow(choice, idx, name, kind, owner, T) {
    var row = el('label', 'mq-choice' + (choice.recommended ? ' mq-recommended' : '') + (choice.settled ? ' mq-settled' : ''));
    row.setAttribute('data-choice-index', String(idx));
    if (owner) {
      var input = document.createElement('input');
      input.type = kind === 'multi' ? 'checkbox' : 'radio';
      input.name = name; input.value = choice.label; input.className = 'mq-input';
      row.appendChild(input);
    } else {
      row.appendChild(el('span', 'mq-dot', ''));
    }
    var main = el('span', 'mq-choice-main');
    main.appendChild(el('span', 'mq-choice-label', choice.label));
    if (choice.description) main.appendChild(el('span', 'mq-choice-desc', choice.description));
    row.appendChild(main);
    if (choice.recommended) row.appendChild(el('span', 'mq-tag mq-tag-rec', T.recommended));
    else if (choice.settled) row.appendChild(el('span', 'mq-tag mq-tag-settled', T.settled));
    return row;
  }
  // Plannotator's "Other…" (ui/components/blocks/QuestionBlock.tsx, design reference only --
  // see docs/third-party/plannotator.md): one more row at the end of the choice list, a radio
  // (single) or checkbox (multi) like any other choice, paired with a free-text field that only
  // this row's own pick enables (question-cards.js). A reader gets the same read-only dot every
  // other choice gets, with no text field -- no stored answer is ever shown on this page anyway.
  function questionOtherRow(name, kind, owner, T) {
    var row = el('label', 'mq-choice mq-other mq-other-toggle');
    row.setAttribute('data-choice-index', 'other');
    if (owner) {
      var input = document.createElement('input');
      input.type = kind === 'multi' ? 'checkbox' : 'radio';
      input.name = name; input.value = '__other__'; input.className = 'mq-input mq-other-input';
      row.appendChild(input);
    } else {
      row.appendChild(el('span', 'mq-dot', ''));
    }
    var main = el('span', 'mq-choice-main');
    main.appendChild(el('span', 'mq-choice-label', T.other));
    if (owner) {
      var text = document.createElement('input');
      text.type = 'text'; text.className = 'mq-other-text'; text.placeholder = T.otherPh; text.disabled = true;
      main.appendChild(text);
    }
    row.appendChild(main);
    return row;
  }
  // "add a note" + "Skip" (Plannotator's QuestionAnswer.note / .skipped -- docs/third-party/
  // plannotator.md): owner-only, every kind. Mirrors mdshare's OWN existing note-chip pattern
  // (loop.js's "…" chip + its small inline form), not Plannotator's panel-row UI -- one note
  // affordance in the product, not two different-looking ones.
  // `recommend` ({ choice: <label> } | { text: <suggested text> } | null, Plannotator-grade
  // polish, 2026-12-03): a primary pill, "接受推荐"/"Accept recommended", that answers the card
  // with its recommended choice (or fills the free-text/suggestion) in ONE tap -- the exact
  // thing Riley asked for after answering 14 cards one by one by hand. Rendered only when the
  // card actually HAS a recommendation; question-cards.js wires the click (and the document-level
  // "全部接受推荐 (N)" pill that does this for every unanswered card at once).
  function questionFooter(T, recommend) {
    var footer = el('div', 'mq-footer');
    var left = el('div', 'mq-footer-secondary');
    var noteBtn = el('button', 'mq-note-btn', '\uD83D\uDCDD ' + T.addNote); noteBtn.type = 'button';
    var skipBtn = el('button', 'mq-skip-btn', T.skip); skipBtn.type = 'button';
    left.appendChild(noteBtn); left.appendChild(skipBtn);
    footer.appendChild(left);
    if (recommend) {
      var acceptBtn = document.createElement('button');
      acceptBtn.type = 'button'; acceptBtn.className = 'mq-accept-rec'; acceptBtn.textContent = T.acceptRec;
      if (recommend.choice != null) acceptBtn.setAttribute('data-rec-choice', recommend.choice);
      if (recommend.text != null) acceptBtn.setAttribute('data-rec-text', recommend.text);
      footer.appendChild(acceptBtn);
    }
    var form = el('form', 'mq-note-form'); form.hidden = true;
    var ta = document.createElement('textarea'); ta.rows = 2; ta.maxLength = 2000; ta.placeholder = T.notePh;
    var row2 = el('div');
    var cancel = el('button', null, T.noteCancel); cancel.type = 'button'; cancel.setAttribute('data-act', 'cancel');
    var save = el('button', 'primary', T.noteSave); save.type = 'submit';
    row2.appendChild(cancel); row2.appendChild(save);
    form.appendChild(ta); form.appendChild(row2);
    footer.appendChild(form);
    return footer;
  }
  function questionTradeoffs(choices, T) {
    if (!choices.some(function (c) { return c.pros || c.cons; })) return null;
    var det = el('details', 'mq-tradeoffs');
    det.appendChild(el('summary', null, T.tradeoffs));
    var table = el('div', 'mq-tradeoffs-table');
    choices.forEach(function (c) {
      if (!c.pros && !c.cons) return;
      var row = el('div', 'mq-tradeoffs-row');
      row.appendChild(el('div', 'mq-tt-label', c.label));
      var pros = el('div', 'mq-tt-pros'); pros.appendChild(el('b', null, T.pros)); pros.appendChild(el('span', null, (c.pros || []).join('; ') || '\u2013'));
      var cons = el('div', 'mq-tt-cons'); cons.appendChild(el('b', null, T.cons)); cons.appendChild(el('span', null, (c.cons || []).join('; ') || '\u2013'));
      row.appendChild(pros); row.appendChild(cons);
      table.appendChild(row);
    });
    det.appendChild(table);
    return det;
  }
  function questionSuggested(text, owner, T) {
    var box = el('div', 'mq-suggested');
    box.appendChild(el('span', 'mq-suggested-label', T.recommended + '\uff1a'));
    box.appendChild(el('span', 'mq-suggested-text', text));
    if (owner) {
      var btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'mq-suggested-use'; btn.textContent = T.useRec;
      btn.setAttribute('data-suggested-text', text);
      box.appendChild(btn);
    }
    return box;
  }
  function questionCardEl(q, number, total, owner, zh, idPrefix) {
    var T = zh ? QUESTION_T.zh : QUESTION_T.en;
    var card = el('div', 'md-question');
    card.setAttribute('data-question-key', q.key);
    card.setAttribute('data-question-kind', q.kind);
    // Dynamic document endings (2026-12-06): the block's own declared Intent (decision/improve/
    // understanding/depth/rating/other, always one of these -- question-blocks.js's
    // normalizeIntent() already defaulted an absent/unrecognised value to 'other'). Read by
    // question-cards.js and sent back on every answer POST for this card; purely a data
    // attribute, never rendered as visible text (it is metadata for aggregation, not something a
    // reader needs to see on the card itself).
    card.setAttribute('data-question-intent', q.intent || 'other');
    card.id = (idPrefix || '') + 'mdq-' + q.key;
    var eyebrow = el('div', 'mq-eyebrow');
    // Plannotator-grade polish (2026-12-03): "Question N of M" (was "Q1 / M") + a live status
    // chip (Open/Answered) question-cards.js flips once the merged (server+local) answer is
    // known -- starts "Open" here since a card's rendered markup never embeds a past answer.
    eyebrow.appendChild(el('span', 'mq-num', total > 1 ? (T.question + ' ' + number + ' / ' + total) : (T.question + ' ' + number)));
    if (owner) eyebrow.appendChild(el('span', 'mq-status-chip', T.statusOpen));
    eyebrow.appendChild(el('span', 'mq-kind-tag', q.kind === 'text' ? T.freeText : (q.kind === 'multi' ? T.pickAny : T.pickOne)));
    if (!owner) eyebrow.appendChild(el('span', 'mq-kind-tag mq-readonly', T.ownerOnly));
    card.appendChild(eyebrow);
    card.appendChild(el('p', 'mq-prompt', q.prompt));
    if (q.context && q.context.trim()) {
      var ctx = el('div', 'mq-context');
      q.context.split(/\n{2,}/).forEach(function (para) { if (para.trim()) ctx.appendChild(el('p', null, para.trim())); });
      card.appendChild(ctx);
    }
    // L4 (review fix, 2026-12-03): a `Recommended:` line that names no choice -- Plannotator's
    // own authoring guide: "other text is one more answer, tagged Recommended" -- used to be
    // silently dropped (the parser already computes suggestedText; nothing rendered it). Shown
    // for every viewer (it is part of the question's own authored content, same as the prompt);
    // the owner also gets a one-tap "Use this" that pre-fills the free-text/Other… field
    // (question-cards.js).
    if (q.suggestedText) card.appendChild(questionSuggested(q.suggestedText, owner, T));
    if (q.kind !== 'text' && q.choices.length) {
      var list = el('div', 'mq-choices');
      list.setAttribute('role', q.kind === 'multi' ? 'group' : 'radiogroup');
      q.choices.forEach(function (c, idx) { list.appendChild(questionChoiceRow(c, idx, card.id, q.kind, owner, T)); });
      list.appendChild(questionOtherRow(card.id, q.kind, owner, T));
      card.appendChild(list);
      var tt = questionTradeoffs(q.choices, T);
      if (tt) card.appendChild(tt);
    } else if (q.kind === 'text') {
      var hint = el('p', 'mq-freetext-hint', owner ? '' : T.ownerOnly);
      if (owner) {
        var ta = document.createElement('textarea');
        ta.className = 'mq-freetext'; ta.rows = 2; ta.placeholder = zh ? '写下你的答案…' : 'Write your answer\u2026';
        card.appendChild(ta);
      } else card.appendChild(hint);
    }
    // "接受推荐" (Accept recommended, 2026-12-03): a choice kind's recommendation is whichever
    // choice the parser flagged `.recommended` (there is at most one, questionChoiceRow's own
    // mq-tag-rec); a text kind's is q.suggestedText (the SAME value questionSuggested()'s own
    // "Use this" already fills in, just reachable from the footer's primary pill too).
    var recommendedChoice = q.kind !== 'text' ? (q.choices || []).find(function (c) { return c.recommended; }) : null;
    var recommend = recommendedChoice ? { choice: recommendedChoice.label } : (q.kind === 'text' && q.suggestedText ? { text: q.suggestedText } : null);
    if (owner) card.appendChild(questionFooter(T, recommend));
    return card;
  }
  function buildQuestionCards(root, zh, owner, idPrefix) {
    var boxes = root.querySelectorAll('.md-question-raw');
    if (!boxes.length) return;
    var parsed = [];
    boxes.forEach(function (box) {
      var kind = box.getAttribute('data-q-kind');
      var raw = box.textContent;
      var q = window.MDShareQuestionBlocks ? window.MDShareQuestionBlocks.parseQuestionBlock(kind, raw) : null;
      parsed.push({ box: box, kind: kind, raw: raw, q: q });
    });
    var total = parsed.filter(function (p) { return p.q; }).length;
    var seenKeys = {}; var n = 0;
    parsed.forEach(function (p) {
      if (!p.q) { p.box.replaceWith(questionCalloutFallback(p.kind, p.raw)); return; }
      n++;
      var key = p.q.key;
      seenKeys[key] = (seenKeys[key] || 0) + 1;
      if (seenKeys[key] > 1) { p.q = Object.assign({}, p.q, { key: key + '-' + seenKeys[key] }); }
      p.box.replaceWith(questionCardEl(p.q, n, total, owner, zh, idPrefix));
    });
    if (total > 0) root.setAttribute('data-question-total', String(total));
  }

  var ALERT = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i;
  var AUTO_CALLOUT = /^(注意|警告|提示|重要|小贴士|Note|Tip|Warning|Important|Caution|Heads[- ]up)\s*[：:]\s*/i;
  var AUTO_KIND = { '注意': 'warning', '警告': 'warning', '提示': 'tip', '小贴士': 'tip', '重要': 'important', note: 'note', tip: 'tip', warning: 'warning', important: 'important', caution: 'caution', 'heads-up': 'warning', 'heads up': 'warning' };
  function stripLeadingText(p, re) {
    // Remove a leading pattern that may be split across a <strong> and a text node.
    var first = p.firstChild;
    if (first && first.nodeType === 1 && first.tagName === 'STRONG' && re.test(first.textContent + (first.nextSibling && first.nextSibling.nodeType === 3 ? first.nextSibling.nodeValue : ''))) {
      var combined = first.textContent + (first.nextSibling && first.nextSibling.nodeType === 3 ? first.nextSibling.nodeValue : '');
      var rest = combined.replace(re, '');
      if (first.nextSibling && first.nextSibling.nodeType === 3) first.nextSibling.remove();
      first.replaceWith(document.createTextNode(rest));
      return;
    }
    if (first && first.nodeType === 3) first.nodeValue = first.nodeValue.replace(re, '');
  }
  function callouts(root) {
    root.querySelectorAll('blockquote').forEach(function (bq) {
      var p = bq.firstElementChild;
      if (!p || p.tagName !== 'P') return;
      var t = p.textContent.replace(/^\s+/, '');
      var kind = null, label = null, m;
      if ((m = ALERT.exec(t))) { kind = m[1].toLowerCase(); label = CALLOUT_LABELS[kind]; stripLeadingText(p, ALERT); }
      else if ((m = AUTO_CALLOUT.exec(t))) { kind = AUTO_KIND[m[1].toLowerCase()] || AUTO_KIND[m[1]] || 'note'; label = m[1]; stripLeadingText(p, AUTO_CALLOUT); }
      if (!kind) return;
      var box = el('div', 'md-callout ' + kind);
      box.appendChild(el('div', 'md-label', label));
      while (bq.firstChild) box.appendChild(bq.firstChild);
      if (p.firstChild && p.firstChild.nodeType === 3) p.firstChild.nodeValue = p.firstChild.nodeValue.replace(/^\s+/, '');
      if (!textOf(p) && !p.querySelector('img')) p.remove();
      bq.replaceWith(box);
    });
  }

  function subheads(root) {
    kids(root).forEach(function (p) {
      if (p.tagName !== 'P') return;
      var s = p.firstChild;
      if (!s || s.nodeType !== 1 || s.tagName !== 'STRONG') return;
      var label = textOf(s);
      if (!label || label.length > 40) return;
      var after = s.nextSibling;
      if (p.childNodes.length === 1 || (p.childNodes.length === 2 && after && after.nodeType === 3 && !after.nodeValue.trim())) {
        var h = el('h4', 'md-sub', label.replace(/[：:]\s*$/, ''));
        p.replaceWith(h);
      } else if (after && after.nodeType === 3 && /^[ \t]*\n/.test(after.nodeValue)) {
        var h2 = el('h4', 'md-sub', label.replace(/[：:]\s*$/, ''));
        after.nodeValue = after.nodeValue.replace(/^[ \t]*\n\s*/, '');
        s.remove();
        p.parentNode.insertBefore(h2, p);
      } else if (after && after.nodeType === 1 && after.tagName === 'BR') {
        var h3 = el('h4', 'md-sub', label.replace(/[：:]\s*$/, ''));
        s.remove(); after.remove();
        p.parentNode.insertBefore(h3, p);
      }
    });
  }

  var SUMMARY_RE = /^(一句话结论|一句话总结|一句话|核心结论|结论|总结|摘要|TL;?DR|Bottom line|Summary|Key takeaways?)$/i;
  // A numbered list of 2-12 items that all start in bold: shown as numbered step cards.
  function isStepCards(ol) {
    var items = kids(ol);
    if (items.length < 2 || items.length > 12) return false;
    return items.every(function (li) {
      var f = li.firstElementChild, first = li.firstChild;
      if (f && f.tagName === 'P') { first = f.firstChild; f = f.firstElementChild; }
      return f && f.tagName === 'STRONG' && first === f && textOf(f).length <= 60;
    });
  }
  function headTitle(h) { return textOf(h).replace(/[：:]\s*$/, '').trim(); }
  function summaryCard(root) {
    var all = kids(root);
    var h2Count = 0;
    for (var i = 0; i < all.length && i < 14; i++) {
      var n = all[i];
      if (n.tagName === 'H2') h2Count++;
      if (h2Count > 1) return;
      if (!/^H[2-4]$/.test(n.tagName)) continue;
      if (!SUMMARY_RE.test(textOf(n).replace(/[：:]\s*$/, ''))) continue;
      // Absorb only the prose right under the heading (paragraphs and lists, at most 3); stop at
      // anything else so tables, callouts or blocks stay where the author put them.
      var body = [];
      for (var j = i + 1; j < all.length && /^(P|UL|OL)$/.test(all[j].tagName) && body.length < 3; j++) body.push(all[j]);
      if (!body.length) return;
      var card = el('div', 'md-summary');
      card.appendChild(el('div', 'md-label', textOf(n).replace(/[：:]\s*$/, '')));
      n.replaceWith(card);
      body.forEach(function (b) { card.appendChild(b); });
      return;
    }
  }

  // Component variant (2026-12-02): which already-written layout a `.md-summary` card uses, set by
  // the `summaryVariant` frontmatter key (FRONT_KEYS above), independent of the active skin.
  // 'auto'/missing just tags the box 'box' (today's only look) and changes nothing else — every
  // existing document keeps its exact current rendering. Runs on every `.md-summary` the page has
  // (summaryCard() above, or a `:::summary` directive in buildDirectives()), never invents text:
  // 'chips' only REARRANGES nodes the author's markdown already produced (list items, or multiple
  // paragraphs, or — only when the single body paragraph is plain text with no child elements —
  // that one paragraph split at its own sentence punctuation). A paragraph that mixes inline markup
  // (a link, `<strong>`) is left as one chip rather than risk splitting inside a tag.
  // Round 2 (2026-12-02, design pass): a summary whose own structure has only ONE real item (a
  // single list item, or a single paragraph that doesn't split into 2+ sentences) produced exactly
  // ONE chip — a flat, borderless box with no shadow and no accent, objectively WEAKER than the
  // `box` look it replaced (confirmed on the en-research.md fixture's one-sentence TL;DR). `chips`
  // is a device for showing real plurality; with nothing to pluralize it has no reason to exist, so
  // buildChips() now returns whether it actually found 2+ items, and an explicit `chips` request
  // that can't clear that bar quietly becomes `box` instead (applySummaryVariant below) — the
  // reader never sees a worse-than-auto card, the same "never degrade below auto" rule the rest of
  // this phase's contrast checks already hold title variants to.
  // Bug fix (2026-12-02, real document): the original version only tried this split when the
  // paragraph had NO child elements at all (onlyTextChild) — but almost every real `:::summary`
  // paragraph mixes `**bold**`/a link/`code` INTO its sentences, so that guard was false on nearly
  // every real document and `chips` silently fell back to `box` every time (confirmed on Riley's
  // own real doc, p1/examples/summaryVariant-chips.md). Fixed by splitting at sentence punctuation
  // found ONLY inside the paragraph's own plain TEXT nodes, while every inline element (`strong`,
  // `a`, `code`, `em`, ...) is moved whole into whichever chip-group is currently open — a split
  // boundary is never produced inside an element's own markup, so a link's href and a bold run's
  // emphasis both survive exactly, and concatenating every group's text reproduces the paragraph's
  // own textContent exactly (nothing invented, nothing dropped, only trimmed at a group's own
  // leading/trailing whitespace boundary, matching the plain-text-only behavior this replaces).
  var SENTENCE_END_RE = /[。！？.!?；;]/;
  function splitParagraphNodes(p) {
    var groups = [], current = [];
    Array.prototype.slice.call(p.childNodes).forEach(function (node) {
      if (node.nodeType !== 3) { current.push(node); return; } // inline element: never split, move whole
      var pieces = node.textContent.split(/([。！？.!?；;])/), buf = '';
      for (var i = 0; i < pieces.length; i++) {
        buf += pieces[i];
        if (SENTENCE_END_RE.test(pieces[i])) {
          var seg = (current.length === 0 ? buf.replace(/^\s+/, '') : buf).replace(/\s+$/, '');
          if (seg) current.push(document.createTextNode(seg));
          if (current.length) { groups.push(current); current = []; }
          buf = '';
        }
      }
      if (buf) {
        var tail = current.length === 0 ? buf.replace(/^\s+/, '') : buf;
        if (tail) current.push(document.createTextNode(tail));
      }
    });
    if (current.length) groups.push(current);
    return groups;
  }
  function buildChips(card, label) {
    var body = kids(card).filter(function (n) { return n !== label; });
    var pieces = [];
    body.forEach(function (node) {
      if (/^(UL|OL)$/.test(node.tagName)) kids(node).forEach(function (li) { pieces.push({ node: li }); });
      else pieces.push({ node: node });
    });
    if (pieces.length === 1 && pieces[0].node.tagName === 'P') {
      var groups = splitParagraphNodes(pieces[0].node);
      if (groups.length > 1 && groups.length <= 5) pieces = groups.map(function (nodes) { return { nodes: nodes }; });
    }
    if (pieces.length < 2) return false; // one item: a pill row of one is not a real chips layout
    var wrap = el('div', 'summary-chips');
    pieces.forEach(function (piece) {
      var chip = el('div', 'summary-chip');
      if (piece.nodes) piece.nodes.forEach(function (n) { chip.appendChild(n); });
      else while (piece.node.firstChild) chip.appendChild(piece.node.firstChild);
      wrap.appendChild(chip);
    });
    body.forEach(function (n) { if (n.parentNode === card) n.remove(); });
    card.appendChild(wrap);
    return true;
  }
  function applySummaryVariant(root, variant) {
    root.querySelectorAll('.md-summary').forEach(function (card) {
      var label = card.querySelector(':scope > .md-label');
      var v = variant && variant !== 'auto' ? variant : 'box';
      if (v === 'chips' && !buildChips(card, label)) v = 'box'; // <2 real items: fall back to auto's own box, not a single wide pill
      card.setAttribute('data-variant', v);
    });
  }

  // Recap card: the LAST "##" section, when it is titled as a recap (要点回顾, Key takeaways, Recap …),
  // becomes a card at the end that answers the summary card at the top. Never 总结/Summary/Conclusion,
  // never a recap heading followed by another section. The heading stays an <h2> (contents, anchor);
  // the card takes the prose under it and stops at tables, code, diagrams and rules.
  var RECAP_RE = /^(要点回顾|记住这几点|记住这三点|关键要点|Key takeaways|Takeaways|Recap|What to remember)$/i;
  function recapCard(root) {
    var all = kids(root), h = null;
    for (var i = all.length - 1; i >= 0 && !h; i--) if (all[i].tagName === 'H2') h = all[i];
    if (!h || !RECAP_RE.test(headTitle(h))) return;
    var body = [];
    for (var n = h.nextElementSibling; n && body.length < 12 && (/^(P|UL|OL|H3|H4|BLOCKQUOTE)$/.test(n.tagName) || n.classList.contains('md-callout')); n = n.nextElementSibling) body.push(n);
    if (!body.length) return;
    var card = el('section', 'md-recap');
    h.parentNode.insertBefore(card, h);
    card.appendChild(h);
    body.forEach(function (b) { card.appendChild(b); });
  }

  // Glossary: a "##" section titled 术语 / 术语表 / 名词解释 / 关键术语 / Glossary / Terms / Key terms whose bullet
  // lists are all "- **TERM**：definition" becomes a tidy card, and the FIRST time each term appears in
  // the body it gets a dotted underline that opens its definition. Text nodes only (TreeWalker +
  // createElement): the readable text is unchanged, and the popover is built on demand outside the
  // document. "**TTS, Text-to-Speech（文本转语音）**" matches TTS, Text-to-Speech or 文本转语音.
  var GLOSSARY_RE = /^(术语|术语表|名词解释|关键术语|Glossary|Terms|Key terms)$/i;
  var GL_SEP = /^\s*[：:—–]\s*/;
  var CJK_CH = new RegExp('[' + CJK + ']');
  var LATIN_EDGE = /[A-Za-z0-9\u00c0-\u024f]/;
  var TERM_SKIP = 'h1, h2, h3, h4, h5, h6, a, code, pre, kbd, samp, abbr, button, summary, th, svg, .mermaid, .md-badge, .md-label, .md-block-title, .md-stat .v, .md-term, .md-glossary, .md-tabbar';
  function glossaryEntry(li) {
    var row = li.firstElementChild && li.firstElementChild.tagName === 'P' && li.firstChild === li.firstElementChild ? li.firstElementChild : li;
    var s = row.firstChild;
    if (!s || s.nodeType !== 1 || s.tagName !== 'STRONG') return null;
    var raw = textOf(s), sepIn = /[：:]$/.test(raw), term = raw.replace(/[：:]$/, '').trim();
    if (!term || term.length > 80) return null;
    var after = s.nextSibling;
    if (!sepIn && !(after && after.nodeType === 3 && GL_SEP.test(after.nodeValue))) return null;
    var def = '';
    for (var n = after; n; n = n.nextSibling) if (!(n.nodeType === 1 && /^(UL|OL)$/.test(n.tagName))) def += n.textContent;
    def = def.replace(GL_SEP, '').replace(/\s+/g, ' ').trim();
    return def ? { row: row, strong: s, term: term, def: def, sepIn: sepIn } : null;
  }
  // Card layout: term | definition. The separator stays in the text (hidden visually).
  function shapeGlossaryRow(e) {
    var row = e.row, s = e.strong, start;
    row.classList.add('md-gl-row');
    if (e.sepIn) {
      var last = s.lastChild, m = last && last.nodeType === 3 ? /[：:]\s*$/.exec(last.nodeValue) : null;
      if (m) { last.nodeValue = last.nodeValue.slice(0, m.index); s.appendChild(el('span', 'md-gl-sep', m[0])); }
      start = s.nextSibling;
    } else {
      var t = s.nextSibling, m2 = GL_SEP.exec(t.nodeValue), sep = el('span', 'md-gl-sep', m2[0]);
      t.nodeValue = t.nodeValue.slice(m2[0].length);
      row.insertBefore(sep, t);
      start = t;
    }
    var def = el('span', 'md-gl-def'), moving = [];
    for (var n = start; n; n = n.nextSibling) { if (n.nodeType === 1 && /^(UL|OL)$/.test(n.tagName)) break; moving.push(n); }
    row.insertBefore(def, start || null);
    moving.forEach(function (x) { def.appendChild(x); });
  }
  function termAliases(term) {
    var inner = [], out = [];
    // The names outside parentheses first ("TTS, Text-to-Speech"), then the ones inside ("文本转语音").
    var rest = term.replace(/[（(]([^（）()]*)[）)]/g, function (_, x) { inner.push(x); return ','; });
    [rest].concat(inner).forEach(function (p) {
      p = p.replace(/\s+[/／]\s+|／|[，、；;]|,(?!\d)/g, '\u0000').replace(new RegExp('([' + CJK + '])/(?=[' + CJK + '])', 'g'), '$1\u0000');
      p.split('\u0000').forEach(function (a) {
        a = a.replace(/\s+/g, ' ').trim();
        if (a.length >= 2 && a.length <= 40 && (/[A-Za-z]/.test(a) || CJK_CH.test(a)) && out.indexOf(a) === -1) out.push(a);
      });
    });
    return out.slice(0, 6);
  }
  // Matching works on tokens: a run of Latin letters/digits, one CJK character, or one other visible
  // character; whitespace between tokens is free (soft line breaks). Names go into a token trie, so
  // the scan is linear in the text however many names share a prefix (an alternation regex was
  // quadratic on "a a a …" glossaries: adversarial review R1). Latin tokens are whole words, so "SM"
  // never matches inside "SMS"; at the edge of a text node the neighbouring text in the same block
  // is checked too ("**SM**S").
  var TOKEN_RE = new RegExp('[A-Za-z0-9\\u00c0-\\u024f]+|[' + CJK + ']|\\S', 'g');
  var TERM_BLOCK = 'p, li, td, th, dt, dd, h1, h2, h3, h4, h5, h6, blockquote, figcaption, summary, pre, div, section';
  function tokenize(s) {
    var out = [], m;
    TOKEN_RE.lastIndex = 0;
    while ((m = TOKEN_RE.exec(s))) out.push({ t: m[0], k: m[0].toLowerCase(), i: m.index, e: m.index + m[0].length });
    return out;
  }
  function trieNode() { return { next: Object.create(null), ends: [] }; }
  function glossary(root) {
    var all = kids(root), h = null;
    for (var i = 0; i < all.length && !h; i++) if (all[i].tagName === 'H2' && GLOSSARY_RE.test(headTitle(all[i]))) h = all[i];
    if (!h) return;
    var run = [], entries = [], lists = 0;
    for (var n = h.nextElementSibling; n && (/^(P|UL|OL|H3|H4|H5|H6|BLOCKQUOTE)$/.test(n.tagName) || n.classList.contains('md-callout')); n = n.nextElementSibling) run.push(n);
    // Every list in the section must be a term list; one ordinary list means it is not a glossary.
    for (var j = 0; j < run.length; j++) {
      if (!/^(UL|OL)$/.test(run[j].tagName)) continue;
      var es = run[j].tagName === 'UL' && run[j].children.length ? kids(run[j]).map(glossaryEntry) : [null];
      if (es.some(function (e) { return !e; })) return;
      lists++;
      entries = entries.concat(es);
    }
    if (!lists) return;
    var card = el('section', 'md-glossary');
    h.parentNode.insertBefore(card, h);
    card.appendChild(h);
    run.forEach(function (x) { if (/^UL$/.test(x.tagName)) x.classList.add('md-glossary-list'); card.appendChild(x); });
    entries.forEach(shapeGlossaryRow);
    markTerms(root, entries.slice(0, 200), h);
  }
  function markTerms(root, entries, head) {
    var trie = trieNode(), names = 0;
    entries.forEach(function (e) {
      termAliases(e.term).forEach(function (a) {
        var toks = tokenize(a).slice(0, 48), node = trie;
        if (!toks.length) return;
        toks.forEach(function (tk) { node = node.next[tk.k] || (node.next[tk.k] = trieNode()); });
        // ALL-CAPS names (TTS, H100) match case-sensitively; others ignore case.
        node.ends.push({ entry: e, cs: !/[a-z]/.test(a), toks: toks.map(function (tk) { return tk.t; }), lead: LATIN_EDGE.test(toks[0].t), tail: LATIN_EDGE.test(toks[toks.length - 1].t) });
        names++;
      });
    });
    if (!names) return;
    // Every text node in order (skipped ones too), so a match at a node's edge can see its neighbours.
    var every = [], w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    while (w.nextNode()) every.push(w.currentNode);
    var blockOf = function (t) { return t.parentElement ? t.parentElement.closest(TERM_BLOCK) : null; };
    var touches = function (i, d) { // does the text right before (d=-1) / after (d=1) node i end/start with a letter?
      var n = every[i + d];
      if (!n || blockOf(n) !== blockOf(every[i])) return false;
      var v = n.nodeValue || '';
      return LATIN_EDGE.test(d < 0 ? v.charAt(v.length - 1) : v.charAt(0));
    };
    var sameCase = function (toks, a, end) { for (var q = 0; q < end.toks.length; q++) if (toks[a + q].t !== end.toks[q]) return false; return true; };
    var left = entries.length;
    for (var i = 0; i < every.length && left > 0; i++) {
      var t = every[i], s = t.nodeValue;
      if (!s.trim() || !t.parentElement || t.parentElement.closest(TERM_SKIP)) continue;
      var toks = tokenize(s), last = 0, frag = null;
      for (var k = 0; k < toks.length && left > 0; k++) {
        var node = trie, best = null, bestEnd = -1;
        for (var j = k; j < toks.length && j - k < 48; j++) {
          node = node.next[toks[j].k];
          if (!node) break;
          for (var x = 0; x < node.ends.length; x++) {
            var end = node.ends[x];
            if (end.cs && !sameCase(toks, k, end)) continue;
            if (end.lead && toks[k].i === 0 && touches(i, -1)) continue;
            if (end.tail && toks[j].e === s.length && touches(i, 1)) continue;
            best = end; bestEnd = j; break; // longest so far; keep walking for a longer one
          }
        }
        if (!best) continue;
        var st = toks[k].i, en = toks[bestEnd].e;
        k = bestEnd; // the longest name owns its words, even when its entry is already marked
        if (best.entry.marked) continue; // first occurrence only
        best.entry.marked = true; left--;
        frag = frag || document.createDocumentFragment();
        frag.appendChild(document.createTextNode(s.slice(last, st)));
        var term = el('span', 'md-term', s.slice(st, en));
        term.setAttribute('role', 'button'); term.tabIndex = 0;
        term.setAttribute('aria-haspopup', 'dialog'); term.setAttribute('aria-expanded', 'false');
        term._mdGloss = { term: best.entry.term, def: best.entry.def, head: head };
        frag.appendChild(term);
        last = en;
      }
      if (frag) { frag.appendChild(document.createTextNode(s.slice(last))); t.parentNode.replaceChild(frag, t); }
    }
    if (entries.some(function (e) { return e.marked; })) bindTerms();
  }

  // The term popover: one at a time, appended to <body> (never inside the document text), fixed
  // next to its term. Hover (mouse) previews it, keyboard focus previews it, a click/tap/Enter pins it
  // (Enter also moves focus into it); Escape, Tab out or a tap outside closes it.
  var termPop = null, termTimer = 0, termBound = false, termRefocus = false;
  function placeTermPop() {
    if (!termPop) return;
    var t = termPop.term, pop = termPop.pop;
    if (!t.isConnected) { closeTermPop(false); return; }
    var rs = t.getClientRects(), first = rs[0] || t.getBoundingClientRect(), last = rs[rs.length - 1] || first;
    var vw = document.documentElement.clientWidth, vh = innerHeight, gap = 8;
    // Never taller than the screen (it scrolls inside); below the term, else above, else as close
    // as fits (a long definition at 160% on a phone, adversarial review R3).
    pop.style.maxHeight = Math.max(120, vh - 2 * gap) + 'px';
    var pw = pop.offsetWidth, ph = pop.offsetHeight, below = vh - last.bottom - 2 * gap, above = first.top - 2 * gap;
    var up = ph > below && (ph <= above || above > below), anchor = up ? first : last;
    var top = up ? first.top - gap - ph : last.bottom + gap;
    pop.style.left = Math.round(Math.max(gap, Math.min(anchor.left, vw - pw - gap))) + 'px';
    pop.style.top = Math.round(Math.max(gap, Math.min(top, vh - gap - ph))) + 'px';
  }
  function openTermPop(t, pinned, focusIn) {
    clearTimeout(termTimer);
    if (termPop && termPop.term === t) { if (pinned) termPop.pinned = true; if (focusIn) termPop.pop.focus(); return; }
    closeTermPop(false);
    var g = t._mdGloss; if (!g) return;
    var zh = !!t.closest('.cjk');
    var pop = el('div', 'md-term-pop'); pop.id = 'md-term-pop'; pop.tabIndex = -1;
    pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-labelledby', 'md-term-pop-t'); pop.setAttribute('aria-describedby', 'md-term-pop-d');
    var title = el('div', 'md-term-pop-t', g.term); title.id = 'md-term-pop-t';
    var def = el('p', 'md-term-pop-d', g.def.length > 260 ? g.def.slice(0, 240) + '…' : g.def); def.id = 'md-term-pop-d';
    pop.appendChild(title); pop.appendChild(def);
    if (g.head && g.head.id) { var a = el('a', 'md-term-pop-all', zh ? '全部术语 →' : 'All terms →'); a.setAttribute('href', '#' + g.head.id); pop.appendChild(a); }
    document.body.appendChild(pop);
    termPop = { term: t, pop: pop, pinned: !!pinned };
    t.setAttribute('aria-expanded', 'true'); t.setAttribute('aria-controls', pop.id);
    placeTermPop();
    if (focusIn) pop.focus();
  }
  function closeTermPop(refocus) {
    clearTimeout(termTimer);
    if (!termPop) return;
    var t = termPop.term;
    termPop.pop.remove();
    termPop = null;
    t.setAttribute('aria-expanded', 'false'); t.removeAttribute('aria-controls');
    if (refocus && t.isConnected) { termRefocus = true; t.focus(); termRefocus = false; }
  }
  function termOf(n) { return n && n.closest ? n.closest('.md-term') : null; }
  function inTermPop(n) { return !!(termPop && n && (termPop.pop.contains(n) || termPop.term.contains(n))); }
  function bindTerms() {
    if (termBound) return;
    termBound = true;
    document.addEventListener('click', function (e) {
      var t = termOf(e.target);
      if (t) { if (termPop && termPop.term === t && termPop.pinned) closeTermPop(false); else openTermPop(t, true, false); return; }
      if (termPop && e.target.closest && e.target.closest('.md-term-pop-all')) {
        // The link jumps to the glossary; focus goes with it (not left on <body>).
        var head = termPop.term._mdGloss && termPop.term._mdGloss.head;
        closeTermPop(false);
        if (head && head.isConnected) { head.tabIndex = -1; head.focus({ preventScroll: true }); }
      }
    });
    document.addEventListener('keydown', function (e) {
      var t = termOf(e.target);
      if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openTermPop(t, true, true); return; }
      if (!termPop) return;
      var inside = inTermPop(e.target);
      if (e.key === 'Escape') { closeTermPop(inside); return; }
      if (e.key === 'Tab' && termPop.pop.contains(e.target)) {
        var link = termPop.pop.querySelector('a');
        if (!e.shiftKey && link && e.target !== link) { e.preventDefault(); link.focus(); return; }
        e.preventDefault(); closeTermPop(true);
      }
    });
    document.addEventListener('focusin', function (e) {
      if (termRefocus) return;
      var t = termOf(e.target);
      if (t) {
        var keyboard;
        try { keyboard = t.matches(':focus-visible'); } catch (x) { keyboard = false; }
        if (keyboard) openTermPop(t, false, false);
        return;
      }
      if (termPop && !inTermPop(e.target)) closeTermPop(false);
    });
    document.addEventListener('pointerdown', function (e) { if (termPop && !inTermPop(e.target)) closeTermPop(false); }, true);
    document.addEventListener('pointerover', function (e) {
      if (e.pointerType !== 'mouse') return;
      var t = termOf(e.target);
      if (t) { clearTimeout(termTimer); if (!(termPop && termPop.term === t)) termTimer = setTimeout(function () { openTermPop(t, false, false); }, 140); }
      else if (inTermPop(e.target)) clearTimeout(termTimer);
    });
    document.addEventListener('pointerout', function (e) {
      if (e.pointerType !== 'mouse') return;
      var from = termOf(e.target) || (inTermPop(e.target) ? e.target : null);
      if (!from || termOf(e.relatedTarget) === from || inTermPop(e.relatedTarget)) return;
      clearTimeout(termTimer);
      if (termPop && !termPop.pinned) termTimer = setTimeout(function () { if (termPop && !termPop.pinned) closeTermPop(false); }, 240);
    });
    var raf = 0;
    var follow = function () { if (termPop && !raf) raf = requestAnimationFrame(function () { raf = 0; placeTermPop(); }); };
    addEventListener('scroll', follow, { passive: true, capture: true });
    addEventListener('resize', follow);
  }

  function listRules(root) {
    root.querySelectorAll('ol').forEach(function (ol) {
      if (ol.closest('table, .md-summary, .md-timeline, .md-callout')) return;
      if (!isStepCards(ol)) return;
      ol.classList.add('md-steps');
      var start = parseInt(ol.getAttribute('start'), 10);
      if (start > 1) ol.style.setProperty('--start', String(start - 1));
    });
    root.querySelectorAll('ul').forEach(function (ul) {
      if (ul.closest('table, .md-compare, .md-cards, .md-glossary')) return;
      var items = kids(ul);
      if (items.length < 2) return;
      var ok = items.every(function (li) {
        var f = li.firstChild;
        if (!f || f.nodeType !== 1 || f.tagName !== 'STRONG') return false;
        var nx = f.nextSibling;
        var lead = (nx && nx.nodeType === 3 ? nx.nodeValue : '') || '';
        return /^\s*[：:—–-]/.test(lead) || /[：:]$/.test(f.textContent.trim());
      });
      if (ok) ul.classList.add('md-keys');
    });
  }

  // :::table [cards|table|wide|compact ...] [caption] around one Markdown table. Option words set
  // how the table is shown; every other word is kept as the caption (blocks never drop their text).
  var TABLE_OPTS = { cards: 1, table: 1, wide: 1, compact: 1 };
  function tableDirective(box, arg) {
    var words = arg.split(/\s+/).filter(Boolean), opts = [], caption = [];
    words.forEach(function (w) { (TABLE_OPTS[w.toLowerCase()] ? opts : caption).push(w); });
    var t = box.querySelector('table');
    if (t) {
      opts.forEach(function (o) {
        o = o.toLowerCase();
        if (o === 'cards' || o === 'table') t.setAttribute('data-view', o);
        else t.setAttribute('data-' + o, '1');
      });
      if (caption.length) t.setAttribute('data-caption', caption.join(' '));
    } else if (caption.length || opts.length) {
      box.parentNode.insertBefore(el('div', 'md-block-title', arg), box);
    }
    while (box.firstChild) box.parentNode.insertBefore(box.firstChild, box);
    box.remove();
  }

  // Visual width of text in em: CJK and full-width characters are ~1em, everything else ~0.55em.
  function vlen(s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); n += (c >= 0x2e80 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xff00 && c <= 0xffef) ? 1 : 0.55; }
    return n;
  }
  // Longest piece the browser can't break: a Latin word, or a short run of CJK (we don't want
  // fewer than ~4 characters on a line, so a CJK run counts as up to 4em).
  function longestChunk(s) {
    var best = 0;
    (s.match(/[A-Za-z0-9$€£%.,:/@#+_()'’-]+/g) || []).forEach(function (w) { best = Math.max(best, w.length * 0.55); });
    if (/[\u2e80-\u9fff]/.test(s)) best = Math.max(best, Math.min(4, vlen(s)));
    return best;
  }

  var NUM_RE = /^[-+−~≈]?\s?[$¥€£]?\s?\d[\d,.\s]*(%|[kKmMbB]|万|亿|x|×|倍|ms|s|GB|TB|MB)?\+?$/;
  function tables(root, meta) {
    root.querySelectorAll('table').forEach(function (t) {
      if (!t.parentElement.classList.contains('table-wrap')) {
        var w = el('div', 'table-wrap'); t.parentNode.insertBefore(w, t); w.appendChild(t);
      }
      var wrap = t.parentElement;
      if (!wrap.parentElement.classList.contains('table-block')) {
        var block = el('div', 'table-block'); wrap.parentNode.insertBefore(block, wrap); block.appendChild(wrap);
      }
      var rows = Array.prototype.slice.call(t.querySelectorAll('tbody tr'));
      var heads = Array.prototype.slice.call(t.querySelectorAll('thead th'));
      var ncol = heads.length || (rows[0] ? rows[0].children.length : 0);
      for (var c = 0; c < ncol; c++) {
        var cells = rows.map(function (r) { return r.children[c]; }).filter(Boolean);
        var filled = cells.filter(function (td) { var s = textOf(td); return s && !/^(✅|✔|☑|❌|✖|⛔|⚠|🟡)/.test(s); });
        var nums = filled.filter(function (td) { return NUM_RE.test(textOf(td)); });
        if (filled.length >= 2 && nums.length / filled.length >= 0.75) {
          cells.forEach(function (td) { td.classList.add('num'); });
          if (heads[c]) heads[c].classList.add('num');
        }
      }
      t.querySelectorAll('td').forEach(function (td) {
        var s = textOf(td);
        if (/^(✅|✔️?|☑️)/.test(s)) td.classList.add('t-ok');
        else if (/^(❌|✖️?|⛔)/.test(s)) td.classList.add('t-bad');
        else if (/^(⚠️?|🟡)/.test(s)) td.classList.add('t-warn');
      });
      shapeTable(t, rows, heads, ncol, meta || {});
    });
  }

  // Readability: measure each column, give it a sensible minimum and ideal width, keep short
  // columns on one line, label every cell with its header (for the Cards view), and record the
  // table's shape so the page layer (app.js) can widen it, scroll it or show it as cards.
  function shapeTable(t, rows, heads, ncol, meta) {
    var wrap = t.parentElement, block = wrap.parentElement;
    var labels = heads.map(textOf), ideal = 0, textCols = 0, textAvg = 0;
    rows.forEach(function (r) {
      kids(r).forEach(function (td, i) { if (labels[i]) td.setAttribute('data-label', labels[i]); });
    });
    for (var c = 0; c < ncol; c++) {
      var texts = rows.map(function (r) { return r.children[c] ? textOf(r.children[c]) : ''; });
      var lens = texts.map(vlen), max = Math.max.apply(null, lens.concat([0]));
      var avg = lens.reduce(function (a, b) { return a + b; }, 0) / Math.max(1, lens.length);
      var head = heads[c] ? vlen(textOf(heads[c])) * 0.85 : 0; // header font is smaller
      var chunk = Math.max.apply(null, texts.map(longestChunk).concat([0]));
      var isNum = heads[c] ? heads[c].classList.contains('num') : false;
      // short (≤ 8em): never wraps. medium (≤ 16em): at most two lines. long: wraps, but never
      // narrower than a readable chunk; its ideal is about a third of its longest cell.
      var short = max <= 8 || isNum, colIdeal, colMin;
      if (short) { colIdeal = Math.max(max, head); colMin = colIdeal; }
      else if (max <= 16) { colIdeal = Math.max(max, head); colMin = Math.max(max / 2 + 0.6, chunk, head); }
      else {
        colIdeal = Math.min(24, Math.max(12, max / 3, head));
        colMin = Math.min(14, Math.max(7, chunk, head, max / 5));
      }
      if (!short && !isNum) { textCols++; textAvg += avg; }
      if (heads[c]) {
        heads[c].style.setProperty('--min', colMin.toFixed(1));
        heads[c].setAttribute('data-ideal', colIdeal.toFixed(1));
      }
      if (short) {
        if (heads[c]) heads[c].classList.add('nowrap');
        rows.forEach(function (r) { if (r.children[c]) r.children[c].classList.add('nowrap'); });
      }
      ideal += colIdeal + 2; // + cell padding (≈ 28px)
    }
    var firstShort = rows.length && heads[0] && heads[0].classList.contains('nowrap');
    if (firstShort && ncol >= 3) wrap.classList.add('rowhead');
    var textHeavy = textCols >= 2 && textAvg / textCols > 6;
    if (textHeavy) wrap.classList.add('text-heavy');
    // A comparison matrix (features × options, values like "tested", "refused", "✅") repeats a few
    // values across the grid; it's for scanning across, so it stays a table on wide screens.
    var counts = {}, body = [];
    rows.forEach(function (r) { kids(r).slice(1).forEach(function (td) { var k = (textOf(td).split(/[\s(（,，;；]/)[0] || '').toLowerCase(); if (k) { body.push(k); counts[k] = (counts[k] || 0) + 1; } }); });
    var repeated = body.filter(function (k) { return counts[k] >= 3; }).length;
    if (ncol >= 4 && body.length >= 8 && repeated / body.length >= 0.4) wrap.classList.add('matrix');
    if (rows.length > 12 || t.getAttribute('data-compact') || meta.tables === 'compact') wrap.classList.add('compact');
    wrap.setAttribute('data-ideal', ideal.toFixed(1));
    wrap.setAttribute('data-cols', String(ncol));
    var pref = t.getAttribute('data-view') || (meta.tables === 'cards' || meta.tables === 'table' ? meta.tables : '');
    if (pref) block.setAttribute('data-pref', pref);
    if (t.getAttribute('data-wide')) block.setAttribute('data-force-wide', '1');
    if (block.closest('.md-compare, .md-cards, .md-tabs, .md-callout, .md-summary, li, .md-steps-block')) block.setAttribute('data-nested', '1');
    var cap = t.getAttribute('data-caption');
    if (cap && !block.querySelector('.table-caption')) block.insertBefore(el('div', 'table-caption md-block-title', cap), wrap);
  }

  function codeBlocks(root, opts) {
    root.querySelectorAll('pre > code').forEach(function (code) {
      var pre = code.parentElement;
      if (pre.parentElement && pre.parentElement.classList.contains('code-block')) return;
      var m = /language-([\w+#.-]+)/.exec(code.className || '');
      var lang = m ? m[1] : '';
      if (lang === 'mermaid') {
        var div = el('div', 'mermaid'); div.setAttribute('data-src', code.textContent); div.textContent = code.textContent;
        pre.replaceWith(div); return;
      }
      var box = el('div', 'code-block');
      var head = el('div', 'code-head');
      head.appendChild(el('span', null, lang || 'text'));
      var btn = el('button', 'code-copy', 'Copy'); btn.type = 'button';
      btn.addEventListener('click', function () {
        var done = function () { btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = 'Copy'; }, 1600); };
        if (navigator.clipboard) navigator.clipboard.writeText(code.textContent).then(done, function () { btn.textContent = 'Failed'; });
      });
      head.appendChild(btn);
      pre.parentNode.insertBefore(box, pre);
      box.appendChild(head); box.appendChild(pre);
      if (window.hljs && opts.highlight !== false) {
        try {
          if (lang && hljs.getLanguage(lang)) { code.innerHTML = hljs.highlight(code.textContent, { language: lang, ignoreIllegals: true }).value; code.classList.add('hljs'); }
          else if (!lang && code.textContent.length < 20000) { var r = hljs.highlightAuto(code.textContent); if (r.relevance > 6) { code.innerHTML = r.value; code.classList.add('hljs'); } }
        } catch (e) { /* leave plain */ }
      }
    });
  }

  // Mermaid: vendored (public/vendor, same bytes as the CDN build), loaded only when a page has a
  // diagram. Every diagram is parsed first; one mermaid can't parse shows its source with a label
  // instead of mermaid's "Syntax error" picture. Colours come from the page's CSS variables, so a
  // diagram matches the warm paper theme in light and dark. Drawn diagrams get an icon-only Expand
  // button (no text, so the readable text of the page is unchanged).
  var MERMAID_SRC = '/vendor/mermaid-11.17.2.min.js';
  var MERMAID_FONT = 'DM Sans, PingFang SC, Hiragino Sans GB, Noto Sans SC, sans-serif';
  var mermaidLoading = null;
  function cssVar(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return /^#[0-9a-f]{3,8}$/i.test(v) ? v : fallback;
  }
  // House palettes for charts (pie, xychart, quadrant, sankey) and for mindmap/timeline sections.
  // One per theme family: light, dark, and paper (warm sepia, a light-family theme). `strong` is for
  // bars, lines and sankey nodes (the page accent leads), `soft` for pie slices (dark text on them),
  // `tint`/`edge` for mindmap and timeline sections: warm tints, never mermaid's lime or yellow.
  var CHART = {
    light: {
      strong: { terracotta: '#b4532a', teal: '#2f7d79', amber: '#b7791f', indigo: '#4f5bb5', plum: '#8a4f7d', sage: '#5f7f4f', slate: '#3d6b9a', brick: '#a8382f' },
      soft: ['#e7ae92', '#9ccbc6', '#e6c58c', '#b2b8e8', '#d4adc9', '#b6caa4', '#a7c0dd', '#e3a9a2'],
      tint: ['#f5dfd1', '#efdcc6', '#f1dada', '#e8dfd0', '#e9dbe6', '#d9ebe7', '#f3e2cf', '#e3e0f0'],
      edge: ['#cf8d6b', '#c39a6e', '#c98f8f', '#b09c7b', '#ad8aa5', '#7fada6', '#c99b6c', '#9891c4'],
      sliceText: '#1f1b16',
    },
    dark: {
      strong: { terracotta: '#e08a5a', teal: '#6cc0ba', amber: '#e3ae55', indigo: '#9aa4ec', plum: '#c98fbd', sage: '#9cbf8a', slate: '#8fb4dc', brick: '#e6877c' },
      soft: ['#a45c39', '#3e7d78', '#9c7633', '#5c66ad', '#87597e', '#5f7c50', '#4f7299', '#9d4d45'],
      tint: ['#4a2f1f', '#46351f', '#472b2c', '#3d3322', '#412d40', '#233a36', '#47351f', '#322f45'],
      edge: ['#b06c44', '#a47b4f', '#a65f5f', '#8f7a56', '#93708c', '#4f8b83', '#a97a49', '#7c76ab'],
      sliceText: '#fbf6ee',
    },
    paper: {
      strong: { terracotta: '#a54b25', teal: '#2b716d', amber: '#a66d1a', indigo: '#475199', plum: '#7d466f', sage: '#566f44', slate: '#375f8a', brick: '#973128' },
      soft: ['#e0a283', '#92bdb8', '#dcb87b', '#a8aedc', '#c9a1bf', '#abbf98', '#9db4d1', '#d99b94'],
      tint: ['#efd6c3', '#e8cfb6', '#ebd2cf', '#e3d5bf', '#e2d0db', '#d2e2db', '#edd6bb', '#dcd6e8'],
      edge: ['#c07f5c', '#b48a5d', '#bb8080', '#a38e6c', '#a07e98', '#6f9f98', '#bb8c5c', '#8a83b8'],
      sliceText: '#2a2118',
    },
  };
  var TABLEAU10 = ['#4e79a7', '#f28e2c', '#e15759', '#76b7b2', '#59a14f', '#edc949', '#af7aa1', '#ff9da7', '#9c755f', '#bab0ab'];
  function themeFamily() {
    var t = document.documentElement.getAttribute('data-theme');
    return t === 'dark' ? 'dark' : t === 'paper' ? 'paper' : 'light';
  }
  function chartColors(fam) {
    var p = CHART[fam] || CHART.light, accent = document.documentElement.getAttribute('data-accent');
    var lead = p.strong[accent] ? accent : 'terracotta';
    var strong = [p.strong[lead]].concat(Object.keys(p.strong).filter(function (k) { return k !== lead; }).map(function (k) { return p.strong[k]; }));
    return { strong: strong, soft: p.soft, tint: p.tint, edge: p.edge, sliceText: p.sliceText };
  }
  // avail: the drawing width inside a diagram frame (px). Charts drawn at a fixed size by mermaid
  // (xychart, quadrant, sankey) are drawn at that width, so their labels keep their real size on a
  // phone instead of being scaled down to ~50%; a narrow pie puts its legend underneath.
  function mermaidConfig(avail) {
    var fam = themeFamily(), dark = fam === 'dark', c = chartColors(fam);
    var card = cssVar('--card', dark ? '#221d17' : '#fffdf9'), ink = cssVar('--ink', dark ? '#efe8dc' : '#1f1b16');
    var line = cssVar('--line-2', dark ? '#463d31' : '#d9d0c0'), muted = cssVar('--ink-3', dark ? '#988d7c' : '#857b6c');
    var soft = cssVar('--accent-soft', dark ? '#3a2619' : '#f6e6dc'), accent = cssVar('--accent', dark ? '#e08a5a' : '#b4532a');
    var paper2 = cssVar('--paper-2', dark ? '#1f1b15' : '#f1ece2'), ink2 = cssVar('--ink-2', dark ? '#cfc5b4' : '#4a4339');
    var card2 = cssVar('--card-2', dark ? '#1d1913' : '#fbf8f2'), accentInk = cssVar('--accent-ink', dark ? '#f0a77c' : '#8f3d1b');
    var w = Math.max(280, Math.min(720, Math.round(avail > 0 ? avail : 640))), narrow = w < 520;
    var tv = {
      background: card, mainBkg: card, primaryColor: card, primaryTextColor: ink, primaryBorderColor: line,
      secondaryColor: soft, secondaryBorderColor: accent, secondaryTextColor: ink,
      tertiaryColor: paper2, tertiaryBorderColor: line, tertiaryTextColor: ink,
      lineColor: muted, textColor: ink, nodeTextColor: ink, edgeLabelBackground: card, clusterBkg: paper2, clusterBorder: line,
      noteBkgColor: cssVar('--warn-soft', dark ? '#2e2414' : '#fbefd9'), noteBorderColor: cssVar('--warn-line', dark ? '#4d3b1d' : '#efd5a6'), noteTextColor: ink,
      actorBkg: card, actorBorder: line, actorTextColor: ink, signalColor: muted, signalTextColor: ink,
      fontSize: '15px',
      // pie
      pieStrokeColor: card, pieStrokeWidth: '2px', pieOuterStrokeColor: line, pieOuterStrokeWidth: '1px', pieOpacity: '1',
      pieTitleTextColor: ink, pieTitleTextSize: narrow ? '23px' : '20px', pieSectionTextColor: c.sliceText, pieSectionTextSize: narrow ? '19px' : '15px',
      pieLegendTextColor: ink2, pieLegendTextSize: narrow ? '20px' : '15px',
      // quadrantChart: the top-right quadrant (quadrant-1) is the one people look for first.
      quadrant1Fill: soft, quadrant2Fill: paper2, quadrant3Fill: card2, quadrant4Fill: paper2,
      quadrant1TextFill: accentInk, quadrant2TextFill: ink2, quadrant3TextFill: muted, quadrant4TextFill: ink2,
      quadrantPointFill: accent, quadrantPointTextFill: ink, quadrantXAxisTextFill: muted, quadrantYAxisTextFill: muted,
      quadrantInternalBorderStrokeFill: line, quadrantExternalBorderStrokeFill: line, quadrantTitleFill: ink,
      xyChart: {
        backgroundColor: card, titleColor: ink, dataLabelColor: ink, legendTextColor: ink2,
        xAxisTitleColor: muted, xAxisLabelColor: ink2, xAxisTickColor: line, xAxisLineColor: line,
        yAxisTitleColor: muted, yAxisLabelColor: ink2, yAxisTickColor: line, yAxisLineColor: line,
        plotColorPalette: c.strong.join(','),
      },
      // mindmap root and gitGraph main branch
      git0: accent, gitBranchLabel0: card, gitInv0: card,
    };
    for (var i = 0; i < 12; i++) {
      tv['pie' + (i + 1)] = c.soft[i % c.soft.length];
      // cScale0 is the mindmap root / first timeline section; sections cycle through warm tints.
      tv['cScale' + i] = c.tint[i % c.tint.length];
      tv['cScaleLabel' + i] = ink;
      tv['cScaleInv' + i] = c.edge[i % c.edge.length];
      tv['cScalePeer' + i] = c.edge[i % c.edge.length];
    }
    return {
      startOnLoad: false, securityLevel: 'strict', theme: 'base', darkMode: dark,
      fontFamily: MERMAID_FONT,
      themeVariables: tv,
      flowchart: { curve: 'basis', padding: 14, useMaxWidth: false }, sequence: { useMaxWidth: false }, gantt: { useMaxWidth: false },
      xyChart: {
        width: w, height: Math.round(Math.max(280, Math.min(400, w * 0.62))), titleFontSize: 17, titlePadding: 12,
        xAxis: { labelFontSize: 13, titleFontSize: 13, tickWidth: 1, axisLineWidth: 1 }, yAxis: { labelFontSize: 12, titleFontSize: 13, tickWidth: 1, axisLineWidth: 1 },
      },
      quadrantChart: {
        chartWidth: Math.min(500, w), chartHeight: Math.min(500, w), titleFontSize: 17, quadrantLabelFontSize: narrow ? 13 : 15,
        pointLabelFontSize: 13, pointRadius: 6, xAxisLabelFontSize: 13, yAxisLabelFontSize: 13, quadrantExternalBorderStrokeWidth: 1,
      },
      pie: { textPosition: 0.72, legendPosition: narrow ? 'bottom' : 'right' },
      sankey: { width: Math.min(640, w), height: Math.round(Math.max(260, Math.min(420, w * 0.62))), linkColor: 'gradient', nodeAlignment: 'justify', showValues: true },
      timeline: { taskFontFamily: MERMAID_FONT, taskFontSize: 14, leftMargin: 40, taskMargin: 30 },
      mindmap: { padding: 12, maxNodeWidth: narrow ? 150 : 200 },
    };
  }
  // Sankey takes its node colours from d3's Tableau 10, not from the theme: map them to the house
  // palette after drawing (attributes of our own freshly drawn svg; no markup is parsed).
  function recolorSankey(svg, strongList, darkOverride) {
    var fam = themeFamily(), strong = strongList || chartColors(fam).strong, map = {};
    TABLEAU10.forEach(function (hex, i) { map[hex] = strong[i % strong.length]; });
    Array.prototype.forEach.call(svg.querySelectorAll('[fill], [stroke], [stop-color]'), function (e) {
      ['fill', 'stroke', 'stop-color'].forEach(function (a) {
        var v = (e.getAttribute(a) || '').toLowerCase();
        if (map[v]) e.setAttribute(a, map[v]);
      });
    });
    // Links are blended with "multiply", which turns them black on a dark page.
    if (darkOverride != null ? darkOverride : fam === 'dark') Array.prototype.forEach.call(svg.querySelectorAll('g.link'), function (g) { g.style.mixBlendMode = 'normal'; });
  }
  // Timeline: mermaid draws its axis, guide lines and arrow in the label colour (near-black) and
  // brightens event boxes with a filter (pale yellow). Quiet lines; events a lighter shade of their
  // section (solid, so the guide line behind them doesn't show through the text).
  function mixRgb(rgb, hex, t) {
    var a = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(rgb || ''), b = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    if (!a || !b) return '';
    var out = [1, 2, 3].map(function (i) { return Math.round(+a[i] * (1 - t) + parseInt(b[i], 16) * t); });
    return 'rgb(' + out.join(', ') + ')';
  }
  function tuneTimeline(svg, o) {
    var dark = themeFamily() === 'dark', quiet = o ? o.quiet : cssVar('--ink-4', dark ? '#6c6253' : '#b3a999'), card = o ? o.card : cssVar('--card', dark ? '#221d17' : '#fffdf9');
    Array.prototype.forEach.call(svg.querySelectorAll('.lineWrapper line'), function (l) { l.style.stroke = quiet; });
    Array.prototype.forEach.call(svg.querySelectorAll('marker path'), function (p) { p.style.fill = quiet; p.style.stroke = quiet; });
    Array.prototype.forEach.call(svg.querySelectorAll('.eventWrapper'), function (g) {
      g.style.filter = 'none';
      Array.prototype.forEach.call(g.querySelectorAll('.node-bkg'), function (b) { var f = mixRgb(getComputedStyle(b).fill, card, 0.5); if (f) b.style.fill = f; });
    });
  }
  function mermaidFail(n) {
    dgReset(n);
    n.classList.remove('mermaid-drawn');
    n.classList.add('mermaid-failed');
    n.textContent = n.getAttribute('data-src') || n.textContent;
  }
  function isErrorSvg(n) {
    return !!n.querySelector('svg[aria-roledescription="error"], .error-icon') || /Syntax error in text/.test(n.textContent || '');
  }
  function diagramExpand(n) {
    if (n.querySelector('.diagram-expand')) return;
    var b = el('button', 'diagram-expand'); b.type = 'button';
    b.setAttribute('aria-label', 'Expand diagram'); b.title = 'Expand';
    b.addEventListener('click', function () {
      var svg = n.querySelector('svg'); if (!svg) return;
      var ov = el('div', 'table-overlay diagram-overlay'); ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-label', 'Diagram');
      var bar = el('div', 'to-bar'); var close = el('button', 'btn sm', 'Close'); close.type = 'button';
      bar.appendChild(el('span', 'to-title', 'Diagram')); bar.appendChild(close);
      var body = el('div', 'to-body diagram-canvas'); var copy = svg.cloneNode(true);
      copy.removeAttribute('style'); copy.style.maxWidth = 'none';
      body.appendChild(copy); ov.appendChild(bar); ov.appendChild(body); document.body.appendChild(ov);
      var done = function () { ov.remove(); document.removeEventListener('keydown', onKey); b.focus(); };
      var onKey = function (e) { if (e.key === 'Escape') done(); };
      document.addEventListener('keydown', onKey);
      close.addEventListener('click', done);
      close.focus();
    });
    n.appendChild(b);
  }
  function turnFlow(src) { return src.replace(/^(\s*(?:%%[^\n]*\n\s*)*(?:flowchart|graph))[ \t]+(LR|RL)\b/, '$1 TD'); }
  // Width of the drawing area inside a diagram frame (the frame minus its padding).
  function frameWidth(n) {
    var cs = getComputedStyle(n);
    return (n.clientWidth || 0) - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
  }
  // Do any two sankey node labels touch? (Three columns on a phone put a middle label against the
  // last column's.)
  function labelsOverlap(svg) {
    var rs = Array.prototype.filter.call(svg.querySelectorAll('.node-labels text'), function (t) { return (t.textContent || '').trim(); })
      .map(function (t) { return t.getBoundingClientRect(); });
    for (var i = 0; i < rs.length; i++) {
      for (var j = i + 1; j < rs.length; j++) {
        var a = rs[i], b = rs[j];
        // Same line and closer than ~half a word space reads as one label ("Generated 65 OK 60").
        if (a.left < b.right + 8 && b.left < a.right + 8 && a.top < b.bottom - 2 && b.top < a.bottom - 2) return true;
      }
    }
    return false;
  }
  // The size mermaid drew a diagram at. Charts with useMaxWidth have width="100%" and their real
  // width in max-width / the viewBox; reading parseFloat("100%") as 100px hid every wide chart.
  function naturalWidth(svg) {
    if (!svg) return 0;
    var wa = svg.getAttribute('width') || '';
    var w = /%\s*$/.test(wa) ? 0 : parseFloat(wa);
    if (!w) { var mw = /max-width:\s*([\d.]+)px/.exec(svg.getAttribute('style') || ''); w = mw ? parseFloat(mw[1]) : 0; }
    if (!w && svg.viewBox && svg.viewBox.baseVal) w = svg.viewBox.baseVal.width || 0;
    return w;
  }
  // @diagram-recipe:begin
  // ---------------------------------------------------------------------------------------------
  // Diagram recipes (diagram-motion-2026-12-10). A diagram takes the look of the skin the reader
  // sees: fonts, palette, line weight, corner radius, card or transparent background and mermaid's
  // own drawing style (classic | handDrawn | neo). The recipe per base lives in the contract
  // (api/_lib/contract.js DIAGRAM_RECIPES, read here from window.MDShareContract) and names TOKENS,
  // never colours or font names: every colour below is derived at draw time from the skin's own
  // custom properties (--ink, --paper, --card, --accent ...), so a Restyle skin or the press shell
  // redefining those tokens recolours diagrams with no change here. The default look (base warm,
  // no custom skin) gets recipe null and keeps the legacy mermaidConfig() above, untouched. The
  // invariant diagram-recipe-no-hardcoded-colours fails the build on a colour literal in this region.
  // ---------------------------------------------------------------------------------------------
  var DG_FALLBACK = { look: 'classic', background: 'card', stroke: 1, radiusScale: 0.5, text: 'sans', title: 'head', small: 'sans', labels: 'plain', palette: 'accent', motion: 'draw' };
  var DG_LOOKS = { hand: 'handDrawn', handdrawn: 'handDrawn', 'hand-drawn': 'handDrawn', classic: 'classic', neo: 'neo' };
  var DG_PRESS_SHELL = true;
  function dgRecipe() {
    var d = document.documentElement, skin = d.getAttribute('data-skin') || 'warm';
    var custom = !!(d.style.getPropertyValue('--ink') || d.style.getPropertyValue('--paper') || d.style.getPropertyValue('--sans'));
    // The press shell (html[data-shell=press]) redefines the tokens on warm, so its diagrams use the press recipe.
    // To switch that off, set DG_PRESS_SHELL to false: diagrams under the shell then keep the classic look.
    if (DG_PRESS_SHELL && skin === 'warm' && !custom && d.getAttribute('data-shell') === 'press') skin = 'press';
    if (skin === 'warm' && !custom) return null;
    var table = MDShareContractCaptured && MDShareContractCaptured.diagramRecipes;
    var r = table && Object.prototype.hasOwnProperty.call(table, skin) ? table[skin] : DG_FALLBACK, out = { id: /^[a-z]{3,12}$/.test(skin) ? skin : 'custom' };
    Object.keys(DG_FALLBACK).forEach(function (k) { out[k] = r && r[k] != null ? r[k] : DG_FALLBACK[k]; });
    return out;
  }
  // Leading `%% look: hand|classic|neo` / `%% flow: on` comment lines. Anything else is ignored; the
  // value is looked up in a fixed table, never passed on as text.
  function dgHints(src) {
    var out = {}, lines = String(src || '').split(/\r?\n/), seen = 0;
    for (var i = 0; i < lines.length && seen < 6; i++) {
      var l = lines[i].trim();
      if (!l) continue;
      if (!/^%%/.test(l) || /^%%\{/.test(l)) break;
      seen++;
      var m = /^%%\s*(look|flow)\s*:\s*([A-Za-z-]{1,12})\s*$/i.exec(l);
      if (!m) continue;
      var k = m[1].toLowerCase(), v = m[2].toLowerCase();
      if (k === 'look' && Object.prototype.hasOwnProperty.call(DG_LOOKS, v)) out.look = DG_LOOKS[v];
      if (k === 'flow' && (v === 'on' || v === 'true')) out.flow = true;
      if (k === 'flow' && (v === 'off' || v === 'false')) out.flow = false;
    }
    return out;
  }
  // ----- colour helpers (colours are [r, g, b] in 0..255) -----
  var dgCanvas = null, dgProbe = null;
  function dgParse(s) {
    s = String(s || '').trim();
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
    if (m) {
      var h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(s);
    if (m) return [+m[1], +m[2], +m[3]];
    if (!s || /^(transparent|inherit|initial|unset)$/i.test(s)) return null;
    // Anything else the browser understands (color-mix, oklab ...): let a canvas convert it.
    try {
      dgCanvas = dgCanvas || document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      dgCanvas.globalCompositeOperation = 'copy'; dgCanvas.fillStyle = 'transparent'; dgCanvas.fillStyle = s; dgCanvas.fillRect(0, 0, 1, 1);
      var px = dgCanvas.getImageData(0, 0, 1, 1).data;
      return px[3] ? [px[0], px[1], px[2]] : null;
    } catch (e) { return null; }
  }
  function dgTok(name) {
    var raw = getComputedStyle(document.documentElement).getPropertyValue('--' + name).trim();
    if (!raw) return null;
    var c = dgParse(raw);
    if (c) return c;
    try {
      if (!dgProbe) { dgProbe = document.createElement('span'); dgProbe.setAttribute('aria-hidden', 'true'); dgProbe.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none'; document.body.appendChild(dgProbe); }
      dgProbe.style.color = 'var(--' + name + ')';
      return dgParse(getComputedStyle(dgProbe).color);
    } catch (e) { return null; }
  }
  function dgMix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
  function dgLum(c) {
    var f = function (u) { u /= 255; return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  }
  function dgContrast(a, b) { var x = dgLum(a), y = dgLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  // Move c toward `toward` until it reaches `min`:1 against bg.
  function dgReach(c, bg, min, toward) {
    for (var i = 0; i < 14 && dgContrast(c, bg) < min; i++) c = dgMix(c, toward, 0.12);
    return c;
  }
  // The most saturated mix of c into the surface that still carries `ink` text at `min`:1.
  function dgTint(c, surface, ink, f0, min) {
    for (var f = f0; f <= 0.96; f += 0.05) { var t = dgMix(c, surface, f); if (dgContrast(ink, t) >= min) return t; }
    return dgMix(c, surface, 0.96);
  }
  function dgHex(c) {
    var h = function (v) { v = Math.round(Math.min(255, Math.max(0, v))); return (v < 16 ? '0' : '') + v.toString(16); };
    return '#' + h(c[0]) + h(c[1]) + h(c[2]);
  }
  var DG_FONT_FALLBACK = { sans: 'system-ui, sans-serif', head: 'system-ui, sans-serif', serif: 'Georgia, serif', mono: 'ui-monospace, monospace' };
  function dgFont(token) {
    var raw = getComputedStyle(document.documentElement).getPropertyValue('--' + token).trim();
    if (!raw && token === 'head') raw = getComputedStyle(document.documentElement).getPropertyValue('--sans').trim();
    return raw && /^[\w\s,'"\-.]{1,400}$/.test(raw) ? raw : DG_FONT_FALLBACK[token] || DG_FONT_FALLBACK.sans;
  }
  // Everything a recipe needs at draw time, read once per run: the skin's tokens, the palette
  // derived from them, and the font stacks.
  function dgContext(r) {
    var names = ['paper', 'paper-2', 'card', 'card-2', 'ink', 'ink-2', 'ink-3', 'ink-4', 'line', 'line-2', 'accent', 'accent-ink', 'accent-soft', 'accent-2', 'chrome-ink', 'ok', 'warn', 'bad', 'info'];
    var T = {}, cs = getComputedStyle(document.body);
    names.forEach(function (n) { T[n] = dgTok(n); });
    // Last resort when a token is missing: the page's own text and background colours.
    T.ink = T.ink || dgParse(cs.color) || [0, 0, 0];
    T.paper = T.paper || dgParse(cs.backgroundColor) || [255, 255, 255];
    T.card = T.card || T.paper;
    T.accent = T.accent || T.ink;
    var surface = r.background === 'transparent' ? T.paper : T.card, dark = dgLum(T.paper) < 0.3, a = T.accent;
    // Text colour: the token that reads best on THIS surface. A skin can put a card of the opposite
    // lightness on its paper (origin: white card, light ink on navy paper); its chrome-ink token
    // exists for exactly that, and the paper colour is the fallback for a dark card.
    var ink = [T['chrome-ink'], T.ink, T.paper].filter(Boolean).sort(function (x, y) { return dgContrast(y, surface) - dgContrast(x, surface); })[0];
    if (dgContrast(ink, surface) < 7) ink = dgReach(ink, surface, 7, dgLum(surface) > 0.4 ? [0, 0, 0] : [255, 255, 255]);
    var ink2 = dgReach(dgMix(ink, surface, 0.2), surface, 4.6, ink), ink3 = dgReach(dgMix(ink, surface, 0.4), surface, 3.2, ink);
    var a2 = T['accent-2'] || T.info || dgMix(a, ink, 0.5), info = T.info || a2;
    var pool = r.palette === 'mono'
      ? [dgMix(ink, surface, 0.15), a, ink3, dgMix(ink, surface, 0.55), dgMix(a, ink, 0.5), dgMix(ink, surface, 0.72), dgMix(a, surface, 0.5)]
      : r.palette === 'duo'
        ? [a, ink, dgMix(a, ink, 0.5), ink3, dgMix(a, surface, 0.4), dgMix(ink, surface, 0.5), T['accent-ink'] || a, ink2]
        : [a, info, T.ok || a2, T.warn || a, a2, T.bad || a, dgMix(a, ink, 0.5), ink3];
    var strong = pool.map(function (c) { return dgReach(c, surface, 3, ink); });
    // Light fills that carry `ink` text (pie slices, mindmap and timeline sections). Quiet palettes
    // vary in lightness as well as hue, so neighbouring slices still tell apart.
    var ladder = [0, 0.14, 0.28, 0.4];
    var tintOf = function (f0) { return strong.map(function (c, i) { return dgTint(c, surface, ink, f0 + (r.palette === 'accent' ? 0 : ladder[i % 4]), 4.6); }); };
    var border = dgReach(dgMix(ink, surface, 0.4), surface, 3, ink), edge = dgReach(dgMix(ink, surface, 0.34), surface, 3.4, ink);
    // Mindmap root (and gitGraph main branch): the accent with a label colour that reads on it.
    var root = strong[0], onAccent = dgContrast(T.paper, root) >= dgContrast(ink, root) ? T.paper : ink;
    var away = dgContrast(onAccent, ink) >= dgContrast(onAccent, T.paper) ? ink : T.paper;
    for (var k = 0; k < 16 && dgContrast(onAccent, root) < 4.8; k++) root = dgMix(root, away, 0.1);
    return {
      T: T, dark: dark, surface: surface, ink: ink, ink2: ink2, strong: strong, soft: tintOf(0.3), tint: tintOf(0.5), edge: strong.map(function (c) { return dgMix(c, surface, 0.28); }),
      nodeFill: r.palette === 'accent' ? dgMix(surface, a, dark ? 0.1 : 0.07) : surface, border: border, edge1: edge,
      root: root, cluster: dgMix(surface, ink, dark ? 0.07 : 0.035), note: dgMix(surface, a, dark ? 0.16 : 0.12), onAccent: onAccent,
      fonts: { text: dgFont(r.text), title: dgFont(r.title), small: dgFont(r.small) },
      radius: Math.max(0, Math.min(12, Math.round((parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--radius')) || 8) * r.radiusScale))),
    };
  }
  function dgConfig(avail, r, look, c) {
    var w = Math.max(280, Math.min(720, Math.round(avail > 0 ? avail : 640))), narrow = w < 520, H = dgHex, ink = H(c.ink);
    var ink2 = H(c.ink2), muted = H(c.edge1), surface = H(c.surface), line = H(c.border), nodeFill = H(c.nodeFill), accent = H(c.strong[0]);
    var tv = {
      background: surface, mainBkg: nodeFill, primaryColor: nodeFill, primaryTextColor: ink, primaryBorderColor: line,
      secondaryColor: H(c.note), secondaryBorderColor: accent, secondaryTextColor: ink,
      tertiaryColor: H(c.cluster), tertiaryBorderColor: line, tertiaryTextColor: ink,
      lineColor: muted, textColor: ink, nodeTextColor: ink, edgeLabelBackground: surface,
      clusterBkg: H(c.cluster), clusterBorder: line, nodeBorder: line,
      noteBkgColor: H(c.note), noteBorderColor: line, noteTextColor: ink,
      actorBkg: nodeFill, actorBorder: line, actorTextColor: ink, signalColor: muted, signalTextColor: ink,
      fontSize: '15px', fontFamily: c.fonts.text,
      pieStrokeColor: surface, pieStrokeWidth: '2px', pieOuterStrokeColor: line, pieOuterStrokeWidth: r.stroke + 'px', pieOpacity: '1',
      pieTitleTextColor: ink, pieTitleTextSize: narrow ? '23px' : '20px', pieSectionTextColor: ink, pieSectionTextSize: narrow ? '19px' : '15px',
      pieLegendTextColor: ink2, pieLegendTextSize: narrow ? '20px' : '15px',
      quadrant1Fill: H(c.note), quadrant2Fill: H(c.cluster), quadrant3Fill: nodeFill, quadrant4Fill: H(c.cluster),
      quadrant1TextFill: ink, quadrant2TextFill: ink2, quadrant3TextFill: ink2, quadrant4TextFill: ink2,
      quadrantPointFill: accent, quadrantPointTextFill: ink, quadrantXAxisTextFill: ink2, quadrantYAxisTextFill: ink2,
      quadrantInternalBorderStrokeFill: line, quadrantExternalBorderStrokeFill: line, quadrantTitleFill: ink,
      xyChart: {
        backgroundColor: surface, titleColor: ink, dataLabelColor: ink, legendTextColor: ink2,
        xAxisTitleColor: ink2, xAxisLabelColor: ink2, xAxisTickColor: line, xAxisLineColor: line,
        yAxisTitleColor: ink2, yAxisLabelColor: ink2, yAxisTickColor: line, yAxisLineColor: line,
        plotColorPalette: c.strong.map(H).join(','),
      },
      git0: H(c.root), gitBranchLabel0: H(c.onAccent), gitInv0: surface,
    };
    for (var i = 0; i < 12; i++) {
      tv['pie' + (i + 1)] = H(c.soft[i % c.soft.length]);
      tv['cScale' + i] = H(c.tint[i % c.tint.length]);
      tv['cScaleLabel' + i] = ink;
      tv['cScaleInv' + i] = H(c.edge[i % c.edge.length]);
      tv['cScalePeer' + i] = H(c.edge[i % c.edge.length]);
    }
    var cfg = {
      startOnLoad: false, securityLevel: 'strict', theme: 'base', darkMode: c.dark, fontFamily: c.fonts.text, themeVariables: tv,
      flowchart: { curve: 'basis', padding: 14, useMaxWidth: false }, sequence: { useMaxWidth: false }, gantt: { useMaxWidth: false },
      xyChart: {
        width: w, height: Math.round(Math.max(280, Math.min(400, w * 0.62))), titleFontSize: 17, titlePadding: 12,
        xAxis: { labelFontSize: 13, titleFontSize: 13, tickWidth: 1, axisLineWidth: 1 }, yAxis: { labelFontSize: 12, titleFontSize: 13, tickWidth: 1, axisLineWidth: 1 },
      },
      quadrantChart: {
        chartWidth: Math.min(500, w), chartHeight: Math.min(500, w), titleFontSize: 17, quadrantLabelFontSize: narrow ? 13 : 15,
        pointLabelFontSize: 13, pointRadius: 6, xAxisLabelFontSize: 13, yAxisLabelFontSize: 13, quadrantExternalBorderStrokeWidth: 1,
      },
      pie: { textPosition: 0.72, legendPosition: narrow ? 'bottom' : 'right' },
      sankey: { width: Math.min(640, w), height: Math.round(Math.max(260, Math.min(420, w * 0.62))), linkColor: 'gradient', nodeAlignment: 'justify', showValues: true },
      timeline: { taskFontFamily: c.fonts.text, taskFontSize: 14, leftMargin: 40, taskMargin: 30 },
      mindmap: { padding: 12, maxNodeWidth: narrow ? 150 : 200 },
    };
    if (look) { cfg.look = look; if (look === 'handDrawn') cfg.handDrawnSeed = 7; }
    return cfg;
  }
  // Make sure the skin's fonts are loaded before mermaid measures text with them (it sizes every
  // node box from the width of its label); gives up after 900 ms rather than hold the diagram.
  function dgFontsReady(c) {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    var loads = [c.fonts.text, c.fonts.title, c.fonts.small].filter(function (f, i, a) { return a.indexOf(f) === i; })
      .map(function (f) { return document.fonts.load('15px ' + f).catch(function () { return []; }); });
    return Promise.race([Promise.all(loads), new Promise(function (res) { setTimeout(res, 900); })]);
  }
  // Which svg parts draw on how: n = nodes (fade in), e = edges (stroke along their direction),
  // l = labels and furniture (fade in), g = bars (grow). Ordered by position, so a flow reads in order.
  var DG_FLOW = { n: 'g.node, g.rough-node, g.cluster', e: '.edgePaths path', l: 'g.edgeLabel' };
  var DG_PARTS = {
    'flowchart-v2': DG_FLOW, flowchart: DG_FLOW, stateDiagram: DG_FLOW, class: DG_FLOW, classDiagram: DG_FLOW, er: DG_FLOW, mindmap: DG_FLOW,
    sequence: { n: 'rect.actor, text.actor, rect.note, text.noteText', e: 'line.actor-line, line.messageLine0', l: 'text.messageText, line.messageLine1' },
    pie: { n: 'path.pieCircle', e: '', l: 'text.slice, text.pieTitleText, g.legend, circle.pieOuterCircle' },
    xychart: { g: 'g[class^="bar-plot"] rect', e: 'g[class^="line-plot"] path', l: 'g.chart-title, g.bottom-axis, g.left-axis' },
    timeline: { n: 'g.timeline-node, g.eventWrapper', e: 'g.lineWrapper line', l: '' },
  };
  function dgTier() {
    var d = document.documentElement;
    if (!d.classList.contains('motion-ok') || d.getAttribute('data-motion') === 'off') return 0;
    var lvl = window.MDShareMotionLevel && window.MDShareMotionLevel.resolve ? window.MDShareMotionLevel.resolve() : (d.getAttribute('data-motion-level') || 'lively');
    return lvl === 'off' ? 0 : lvl === 'calm' ? 1 : 2;
  }
  function dgReset(n) {
    if (n.__dg) { try { n.__dg.destroy(); } catch (e) { /* already gone */ } n.__dg = null; }
    ['data-recipe', 'data-look', 'data-bg', 'data-labels', 'data-dg', 'data-dg-run', 'data-dg-flow'].forEach(function (a) { n.removeAttribute(a); });
    ['--dg-stroke', '--dg-title', '--dg-small', '--dg-accent'].forEach(function (p) { n.style.removeProperty(p); });
  }
  // Per-edge ids of a flowchart (mermaid names an edge L_<from>_<to>_<n> and a node flowchart-<id>-<n>).
  // Of several readings of an edge id, the one whose end nodes sit where the path actually starts and ends.
  function dgNearest(cand, nodes, p) {
    try {
      var len = p.getTotalLength(), m = p.getScreenCTM(), a = p.getPointAtLength(0), b = p.getPointAtLength(len);
      var pa = { x: m.a * a.x + m.c * a.y + m.e, y: m.b * a.x + m.d * a.y + m.f }, pb = { x: m.a * b.x + m.c * b.y + m.e, y: m.b * b.x + m.d * b.y + m.f };
      var gap = function (pt, g) { var r = g.getBoundingClientRect(); var dx = Math.max(r.left - pt.x, 0, pt.x - r.right), dy = Math.max(r.top - pt.y, 0, pt.y - r.bottom); return dx * dx + dy * dy; };
      var best = null, bestCost = Infinity;
      cand.forEach(function (c) { var cost = gap(pa, nodes[c.from]) + gap(pb, nodes[c.to]); if (cost < bestCost) { bestCost = cost; best = c; } });
      return best;
    } catch (e) { return cand[0]; }
  }
  function dgGraph(svg) {
    var nodes = {}, ids = {}, edges = [];
    Array.prototype.forEach.call(svg.querySelectorAll('g.node, g.rough-node'), function (g) {
      var m = /-flowchart-(.+)-\d+$/.exec(g.id || ''); if (m) { nodes[m[1]] = g; ids[m[1]] = 1; }
    });
    Array.prototype.forEach.call(svg.querySelectorAll('.edgePaths path'), function (p) {
      var m = /^L_(.+)_\d+$/.exec(p.getAttribute('data-id') || (/-(L_.+_\d+)$/.exec(p.id || '') || [])[1] || ''); if (!m) return;
      var parts = m[1].split('_'), cand = [];
      for (var i = 1; i < parts.length; i++) {
        var a = parts.slice(0, i).join('_'), b = parts.slice(i).join('_');
        if (ids[a] && ids[b]) cand.push({ from: a, to: b, path: p, id: p.getAttribute('data-id') || p.id });
      }
      // snake_case ids make the split ambiguous (`a_b_c` is a-b_c or a_b-c): the endpoints on screen decide
      if (cand.length > 1) cand = [dgNearest(cand, nodes, p)];
      if (cand[0]) edges.push(cand[0]);
    });
    var labels = {};
    Array.prototype.forEach.call(svg.querySelectorAll('g.edgeLabel g.label[data-id]'), function (g) { labels[g.getAttribute('data-id')] = g.closest('g.edgeLabel'); });
    return { nodes: nodes, edges: edges, labels: labels };
  }
  function dgReach2(edges, start, dirFrom) {
    var seen = {}, pe = {}, queue = [start], adj = {}, qi = 0;
    edges.forEach(function (e) { var here = dirFrom ? e.from : e.to; (adj[here] = adj[here] || []).push(e); });
    seen[start] = 1;
    while (qi < queue.length) {
      var cur = queue[qi++];
      (adj[cur] || []).forEach(function (e) {
        var next = dirFrom ? e.to : e.from; pe[e.id] = 1;
        if (!seen[next]) { seen[next] = 1; queue.push(next); }
      });
    }
    return { nodes: seen, edges: pe };
  }
  // Hover (mouse) or tap (touch) a node or an edge label: its whole path through the diagram,
  // upstream and downstream, stays lit; the rest dims. Tap the same place or outside to clear.
  function dgHighlight(n, svg, bag) {
    var g = dgGraph(svg);
    if (!g.edges.length) return;
    svg.classList.add('dg-hl-ready');
    var pinned = null;
    var clear = function () { svg.classList.remove('dg-hl'); Array.prototype.forEach.call(svg.querySelectorAll('.dg-dim'), function (e) { e.classList.remove('dg-dim'); }); };
    var light = function (nodeIds, edgeIds) {
      svg.classList.add('dg-hl');
      Object.keys(g.nodes).forEach(function (id) { g.nodes[id].classList.toggle('dg-dim', !nodeIds[id]); });
      g.edges.forEach(function (e) { e.path.classList.toggle('dg-dim', !edgeIds[e.id]); if (g.labels[e.id]) g.labels[e.id].classList.toggle('dg-dim', !edgeIds[e.id]); });
    };
    var focusNode = function (id) {
      var up = dgReach2(g.edges, id, false), down = dgReach2(g.edges, id, true), ns = {}, es = {};
      [up, down].forEach(function (s) { Object.keys(s.nodes).forEach(function (k) { ns[k] = 1; }); Object.keys(s.edges).forEach(function (k) { es[k] = 1; }); });
      light(ns, es);
    };
    var focusEdge = function (e) {
      var up = dgReach2(g.edges, e.from, false), down = dgReach2(g.edges, e.to, true), ns = {}, es = {};
      [up, down].forEach(function (s) { Object.keys(s.nodes).forEach(function (k) { ns[k] = 1; }); Object.keys(s.edges).forEach(function (k) { es[k] = 1; }); });
      es[e.id] = 1; ns[e.from] = 1; ns[e.to] = 1;
      light(ns, es);
    };
    var at = function (t) {
      var node = t.closest && t.closest('g.node, g.rough-node'), m = node && /-flowchart-(.+)-\d+$/.exec(node.id || '');
      if (m && g.nodes[m[1]]) return { key: 'n:' + m[1], run: function () { focusNode(m[1]); } };
      var lab = t.closest && t.closest('g.edgeLabel, .edgePaths path');
      if (lab) for (var i = 0; i < g.edges.length; i++) {
        var e = g.edges[i];
        if (lab === e.path || lab === g.labels[e.id]) return { key: 'e:' + e.id, run: function () { focusEdge(e); } };
      }
      return null;
    };
    var over = function (ev) { if (pinned || ev.pointerType === 'touch') return; var h = at(ev.target); if (h) h.run(); else clear(); };
    var out = function (ev) { if (!pinned && ev.pointerType !== 'touch') clear(); };
    var tap = function (ev) {
      var h = at(ev.target);
      if (!h || h.key === pinned) { pinned = null; clear(); return; }
      pinned = h.key; h.run();
    };
    svg.addEventListener('pointerover', over); svg.addEventListener('pointerleave', out); svg.addEventListener('click', tap);
    bag.push(function () { svg.removeEventListener('pointerover', over); svg.removeEventListener('pointerleave', out); svg.removeEventListener('click', tap); });
  }
  function dgFitLabels(svg) {
    Array.prototype.forEach.call(svg.querySelectorAll('.edgeLabel foreignObject'), function (fo) {
      var div = fo.firstElementChild, w0 = parseFloat(fo.getAttribute('width')) || 0;
      if (!div || !w0) return;
      var w = Math.ceil(div.scrollWidth || 0);
      if (w <= w0 + 1) return;
      fo.setAttribute('width', String(w));
      var g = fo.parentNode, m = /translate\(\s*(-?[\d.]+)[ ,]+(-?[\d.]+)\s*\)/.exec(g.getAttribute('transform') || '');
      if (m) g.setAttribute('transform', 'translate(' + (parseFloat(m[1]) - (w - w0) / 2) + ', ' + m[2] + ')');
    });
  }
  // After a diagram is drawn: stamp the recipe on its frame (CSS reads these) and set up motion.
  function dgFinish(n, svg, r, c, hints, look, tier) {
    var kind = svg.getAttribute('aria-roledescription') || '';
    n.setAttribute('data-recipe', r.id); n.setAttribute('data-look', look || 'classic'); n.setAttribute('data-bg', r.background); n.setAttribute('data-labels', r.labels);
    n.style.setProperty('--dg-stroke', String(r.stroke)); n.style.setProperty('--dg-accent', dgHex(c.strong[0])); n.style.setProperty('--dg-title', c.fonts.title); n.style.setProperty('--dg-small', c.fonts.small);
    if (!look || look === 'classic') {
      Array.prototype.forEach.call(svg.querySelectorAll('.node rect.basic, .node rect.label-container, rect.actor, rect.note'), function (e) { e.setAttribute('rx', String(c.radius)); e.setAttribute('ry', String(c.radius)); });
    }
    if (r.labels === 'bracket' || r.small !== r.text) dgFitLabels(svg);
    if (r.motion !== 'draw') return;
    var bag = [], run = function (on) { n.setAttribute('data-dg-run', on ? '1' : '0'); };
    if (kind === 'flowchart-v2' || kind === 'flowchart') { try { dgHighlight(n, svg, bag); } catch (e) { /* highlight is optional */ } }
    var flowOn = hints.flow === true && tier > 0 && (kind === 'flowchart-v2' || kind === 'flowchart');
    if (flowOn) {
      Array.prototype.forEach.call(svg.querySelectorAll('.edgePaths path'), function (p) {
        var ov = p.cloneNode(false);
        ['id', 'marker-end', 'marker-start', 'data-id', 'data-points', 'class', 'style'].forEach(function (a) { ov.removeAttribute(a); });
        ov.setAttribute('class', 'dg-flow-ov'); ov.setAttribute('aria-hidden', 'true');
        p.parentNode.insertBefore(ov, p.nextSibling);
      });
    }
    var parts = tier > 0 ? (DG_PARTS[kind] || null) : null, fade = tier > 0 && !parts;
    var prepared = false;
    var prepare = function () {
      if (prepared) return; prepared = true;
      var box = svg.getBoundingClientRect(), wide = box.width >= box.height, scale = tier === 1 ? 0.6 : 1;
      var order = function (list) {
        return list.map(function (e) { var b = e.getBoundingClientRect(); return { e: e, k: wide ? b.left - box.left + (b.top - box.top) / 1000 : b.top - box.top + (b.left - box.left) / 1000 }; })
          .sort(function (x, y) { return x.k - y.k; }).map(function (x) { return x.e; });
      };
      var pick = function (sel) { return sel ? Array.prototype.slice.call(svg.querySelectorAll(sel)).filter(function (e) { return !e.closest('defs, marker') && !e.classList.contains('dg-flow-ov'); }) : []; };
      var mark = function (list, cls, t0, span, dur) {
        var els = order(list);
        els.forEach(function (e, i) {
          e.classList.add(cls);
          e.style.setProperty('--dg-d', Math.round((t0 + (els.length > 1 ? i / (els.length - 1) : 0) * span) * scale) + 'ms');
          e.style.setProperty('--dg-t', Math.round(dur * scale) + 'ms');
        });
        return els;
      };
      mark(pick(parts.n), 'dg-n', 0, 380, 380);
      mark(pick(parts.g), 'dg-g', 0, 420, 520);
      mark(pick(parts.l), 'dg-l', 480, 260, 320);
      var edges = mark(pick(parts.e), 'dg-e', 160, 360, 520);
      edges.forEach(function (p) {
        var dashed = getComputedStyle(p).strokeDasharray;
        if (/[1-9]/.test(dashed)) { p.classList.remove('dg-e'); p.classList.add('dg-l'); return; }
        try { p.style.setProperty('--dg-len', String(Math.ceil(p.getTotalLength()) + 2)); } catch (e) { p.classList.remove('dg-e'); p.classList.add('dg-l'); }
      });
    };
    var timer = 0, started = false;
    var play = function () {
      if (started) return; started = true;
      if (!parts && !fade) { n.setAttribute('data-dg', 'done'); return; }
      if (parts) { try { prepare(); } catch (e) { parts = null; fade = true; } }
      n.setAttribute('data-dg', fade ? 'fade' : 'play');
      timer = setTimeout(function () { n.setAttribute('data-dg', 'done'); if (flowOn) n.setAttribute('data-dg-flow', '1'); }, tier === 1 ? 800 : 1250);
    };
    var io = null;
    if (tier > 0) {
      n.setAttribute('data-dg', 'pre');
      if ('IntersectionObserver' in window) {
        io = new IntersectionObserver(function (es) {
          if (!n.isConnected) { if (n.__dg) n.__dg.destroy(); return; } // the page re-rendered: this diagram is gone
          es.forEach(function (en) { run(en.isIntersecting); if (en.isIntersecting) play(); });
        }, { threshold: 0.01, rootMargin: '0px 0px -12% 0px' }); // starts once the top has risen into view, however tall the diagram is
        io.observe(n);
      } else { play(); }
    } else { run(true); }
    n.__dg = { destroy: function () { clearTimeout(timer); if (io) io.disconnect(); bag.forEach(function (f) { f(); }); } };
  }
  // @diagram-recipe:end

  function mermaidRun(root) {
    var nodes = Array.prototype.slice.call(root.querySelectorAll('.mermaid:not([data-done])'));
    if (!nodes.length) return;
    var go = function () {
      var m = window.mermaid;
      var avail = 0, recipe = null, dg = null;
      // recipe is null for the default look: the legacy config below runs exactly as before.
      var cfgFor = function (look, tweak) {
        var cfg = dg ? dgConfig(avail, recipe, look, dg) : mermaidConfig(avail);
        if (!dg && look) { cfg.look = look; if (look === 'handDrawn') cfg.handDrawnSeed = 7; }
        if (tweak) tweak(cfg);
        return cfg;
      };
      try {
        nodes.forEach(function (n) { dgReset(n); avail = Math.max(avail, frameWidth(n)); });
        recipe = dgRecipe(); dg = recipe ? dgContext(recipe) : null;
        m.initialize(cfgFor(null));
      } catch (e) { nodes.forEach(mermaidFail); return; }
      var tier = recipe && recipe.motion === 'draw' ? dgTier() : 0;
      // The look one diagram is drawn in: its own `%% look:` hint, else the skin's recipe, else mermaid's default.
      var lookOf = function (n) { var h = n.__dgHints; return (h && h.look) || (recipe ? recipe.look : '') || ''; };
      nodes.forEach(function (n) { n.setAttribute('data-done', '1'); n.__dgHints = dgHints(n.getAttribute('data-src') || ''); if (tier > 0) n.setAttribute('data-dg', 'pre'); });
      // On a phone a left-to-right flowchart is drawn top-to-bottom instead, so it fits the
      // screen. View time only: data-src (what's stored, and what a failure shows) is unchanged.
      var narrow = (root.clientWidth || innerWidth) < 600;
      Promise.all(nodes.map(function (n) {
        var src = n.getAttribute('data-src') || '';
        if (narrow) {
          var turned = turnFlow(src);
          if (turned !== src) { n.textContent = turned; n.setAttribute('data-turned', '1'); src = turned; }
        }
        return Promise.resolve().then(function () { return m.parse(src, { suppressErrors: true }); })
          .then(function (ok) { if (!ok) { mermaidFail(n); return null; } return n; }, function () { mermaidFail(n); return null; });
      })).then(function (parsed) {
        var good = parsed.filter(Boolean);
        if (!good.length) return;
        // One mermaid.initialize per drawing style (classic / handDrawn / neo): diagrams are drawn in
        // groups, in order, so a `%% look:` hint changes only its own diagram.
        var draw = function (list, tweak) {
          var groups = {};
          list.forEach(function (n) { var k = lookOf(n); (groups[k] = groups[k] || []).push(n); });
          return Object.keys(groups).reduce(function (p, k) {
            return p.then(function () {
              try { m.initialize(cfgFor(k, tweak)); } catch (e) { /* drawn with the previous config; checked below */ }
              return m.run({ nodes: groups[k], suppressErrors: true });
            }).catch(function () { /* checked below */ });
          }, dg ? dgFontsReady(dg) : Promise.resolve());
        };
        var natural = function (n) { return naturalWidth(n.querySelector('svg')); };
        return draw(good).then(function () {
          // A left-to-right flowchart that doesn't fit the column (it would shrink below 80%) is
          // redrawn top-to-bottom, at any screen width. View time only; data-src is unchanged.
          var retry = good.filter(function (n) {
            if (n.getAttribute('data-turned') || n.getAttribute('data-widened') || !n.querySelector('svg') || isErrorSvg(n)) return false;
            // A sankey on a phone whose node labels collide is redrawn at mermaid's own 600px; it then
            // keeps that size and scrolls inside its frame (see diagram-wide below).
            if (n.querySelector('svg').getAttribute('aria-roledescription') === 'sankey' && avail < 520 && labelsOverlap(n.querySelector('svg'))) {
              n.removeAttribute('data-processed'); n.setAttribute('data-widened', '1');
              n.textContent = n.getAttribute('data-src') || '';
              return true;
            }
            var w = natural(n); if (!w || !n.clientWidth || w <= n.clientWidth / 0.8) return false;
            var src = n.getAttribute('data-src') || '', turned = turnFlow(src);
            if (turned === src) return false;
            n.removeAttribute('data-processed'); n.textContent = turned; n.setAttribute('data-turned', '1');
            return true;
          });
          if (!retry.length) return null;
          var widen = retry.some(function (n) { return n.getAttribute('data-widened'); }) ? function (cfg) { cfg.sankey.width = 600; cfg.sankey.height = 400; } : null;
          return draw(retry, widen);
        }).then(function () {
          good.forEach(function (n) {
            if (!n.querySelector('svg') || isErrorSvg(n)) { mermaidFail(n); return; }
            n.classList.add('mermaid-drawn');
            // The svg sits in its own scroller so the Expand button stays put. A diagram that would
            // still shrink below ~65% of its drawn size keeps its size and scrolls sideways inside
            // its frame (the page never does); Expand shows it whole.
            var svg = n.querySelector('svg'), w = natural(n), kind = svg.getAttribute('aria-roledescription') || '';
            if (kind === 'sankey') recolorSankey(svg, dg ? dg.strong.map(dgHex) : null, dg ? dg.dark : null);
            if (kind === 'timeline') tuneTimeline(svg, dg ? { quiet: dgHex(dgMix(dg.ink, dg.surface, 0.62)), card: dgHex(dg.nodeFill) } : null);
            var sc = el('div', 'diagram-scroll'); n.insertBefore(sc, svg); sc.appendChild(svg);
            if (w && n.clientWidth && w > n.clientWidth / 0.65) {
              n.classList.add('diagram-wide');
              // A chart drawn with width="100%" would still shrink to the frame: pin its drawn size.
              if (/%\s*$/.test(svg.getAttribute('width') || '')) svg.style.width = Math.ceil(w) + 'px';
              // A mindmap grows from its centre: start the frame there, not at the left edge.
              if (kind === 'mindmap') sc.scrollLeft = Math.max(0, (sc.scrollWidth - sc.clientWidth) / 2);
              // Visual fit D12: say that it scrolls. can-l / can-r fade the edge that has more (mdshare.css), so a node is never just cut off.
              var more = function () { sc.classList.toggle('can-l', sc.scrollLeft > 2); sc.classList.toggle('can-r', sc.scrollLeft + sc.clientWidth < sc.scrollWidth - 2); };
              sc.addEventListener('scroll', more, { passive: true });
              if (window.ResizeObserver) new ResizeObserver(more).observe(sc);
              more();
            }
            diagramExpand(n);
            var look = lookOf(n);
            if (recipe && dg) { try { dgFinish(n, svg, recipe, dg, n.__dgHints || {}, look, tier); } catch (e) { dgReset(n); } }
            else if (look) n.setAttribute('data-look', look);
          });
        });
      }).catch(function () { nodes.forEach(function (n) { if (!n.classList.contains('mermaid-drawn')) mermaidFail(n); }); });
    };
    if (window.mermaid) return go();
    if (!mermaidLoading) {
      mermaidLoading = new Promise(function (resolve) {
        var s = document.createElement('script');
        s.src = MERMAID_SRC;
        s.onload = resolve; s.onerror = resolve;
        document.head.appendChild(s);
      });
    }
    mermaidLoading.then(function () { if (window.mermaid) go(); else nodes.forEach(mermaidFail); });
  }

  function slug(s, used) {
    var base = s.toLowerCase().replace(/[^\w\u3400-\u9fff\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'section';
    var id = base, i = 2;
    while (used[id]) id = base + '-' + (i++);
    used[id] = true;
    return id;
  }
  function headings(root, opts) {
    var used = {};
    root.querySelectorAll('h1, h2, h3, h4').forEach(function (h) {
      if (!h.id) h.id = (opts.idPrefix || '') + slug(textOf(h), used);
      if (h.tagName !== 'H1' && opts.anchors !== false) {
        var a = el('a', 'anchor', '#'); a.href = '#' + h.id; a.setAttribute('aria-label', 'Link to this section');
        h.insertBefore(a, h.firstChild);
      }
    });
  }

  function links(root) {
    root.querySelectorAll('a[href]').forEach(function (a) {
      var href = a.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href) && a.host !== location.host) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    });
    root.querySelectorAll('img').forEach(function (img) { img.loading = 'lazy'; img.decoding = 'async'; });
    root.querySelectorAll('li > input[type=checkbox]').forEach(function (cb) { cb.parentElement.classList.add('task'); });
  }

  // Term hints (opt-in): "lint 规则（静态检查规则：…）" -> term with a dotted underline and the
  // explanation in a tooltip. Conservative on purpose; off unless the reader turns it on.
  var GLOSS = new RegExp('([A-Za-z][A-Za-z0-9.+/#-]*(?: [A-Za-z0-9.+/#-]+){0,3}(?: ?(?:规则|工具|框架|协议|接口|模型|测试|函数|服务|平台|系统))?)（([^（）]{4,80})）', 'g');
  var GLOSS_SKIP = /^(含|包括|见|如|例如|比如|即|注|约|共|原文|幻灯片|来源)|["“”「」『』]/;
  function glosses(root) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) { return n.parentElement.closest('code, pre, a, abbr, h1, h2, h3, h4, .md-badge, th, .md-term, .md-glossary') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT; },
    });
    var list = [];
    while (walker.nextNode()) list.push(walker.currentNode);
    var cjk = new RegExp('[' + CJK + ']');
    list.forEach(function (t) {
      var s = t.nodeValue;
      GLOSS.lastIndex = 0;
      if (!GLOSS.test(s)) return;
      GLOSS.lastIndex = 0;
      var frag = document.createDocumentFragment(), last = 0, m, changed = false;
      while ((m = GLOSS.exec(s))) {
        if (!cjk.test(m[2]) || GLOSS_SKIP.test(m[2])) continue;
        frag.appendChild(document.createTextNode(s.slice(last, m.index)));
        var ab = el('abbr', 'md-gloss', m[1]); ab.tabIndex = 0;
        ab.appendChild(el('span', 'md-tip', m[2]));
        frag.appendChild(ab);
        last = GLOSS.lastIndex; changed = true;
      }
      if (!changed) return;
      frag.appendChild(document.createTextNode(s.slice(last)));
      t.replaceWith(frag);
    });
  }

  // Motion, only under html.motion-ok (PREFS_BOOT in api/_lib/ui.js sets it when the reader's Motion
  // switch is on, the OS doesn't ask for reduced motion and IntersectionObserver exists; app.js keeps
  // it current). Top-level blocks that start below the screen rise 8px and fade in over 220ms as
  // they arrive; lists and card grids bring their first 8 children in 35ms apart. A block already on
  // screen when the page opens (or next to a #link target) is never hidden, nothing is hidden without
  // JS, print shows everything, and the classes go once a block has arrived.
  var RV_MS = 220, RV_STEP = 35, RV_MAX = 8, revealIO = null, revealRoot = null;
  function motionOn() { return document.documentElement.classList.contains('motion-ok') && 'IntersectionObserver' in window; }
  function staggerKids(c) {
    if (/^(UL|OL)$/.test(c.tagName) || /(^|\s)md-(stats|cards|compare)(\s|$)/.test(c.className)) return kids(c);
    var tl = c.classList.contains('md-steps-block') && c.querySelector('.md-timeline');
    return tl ? kids(tl) : null;
  }
  function hashTarget() {
    var h = location.hash.slice(1);
    if (!h) return null;
    var id;
    try { id = decodeURIComponent(h); } catch (e) { id = h; /* malformed escape: use it as written */ }
    return document.getElementById(id);
  }
  function settle(c) {
    c.classList.remove('rv', 'rv-group', 'rv-in');
    Array.prototype.forEach.call(c.querySelectorAll('.rv-k'), function (k) { k.classList.remove('rv-k'); k.style.removeProperty('--rv-d'); });
  }
  function arrive(c) {
    var n = c.classList.contains('rv-group') ? Math.min(c.querySelectorAll('.rv-k').length, RV_MAX) : 1;
    c.classList.add('rv-in');
    Array.prototype.forEach.call(c.querySelectorAll('.md-stat .v'), countUp);
    setTimeout(function () { settle(c); }, RV_MS + Math.max(0, n - 1) * RV_STEP + 80);
  }
  function motion(root) {
    if (revealIO) { revealIO.disconnect(); revealIO = null; }
    if (!motionOn()) return;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var target = hashTarget(), near = target && root.contains(target) ? target.getBoundingClientRect().top : null;
    revealIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { revealIO.unobserve(e.target); arrive(e.target); } });
    }, { rootMargin: '0px 0px -6% 0px' });
    revealRoot = root;
    // Measure every block first, then mark: interleaving reads and class writes would restyle the
    // page once per block on a long document.
    var blocks = kids(root), rects = blocks.map(function (c) { return c.getBoundingClientRect(); });
    blocks.forEach(function (c, i) {
      var r = rects[i];
      var onScreen = (r.bottom > 0 && r.top < vh) || (near !== null && r.bottom > near - vh && r.top < near + vh);
      if (onScreen) { Array.prototype.forEach.call(c.querySelectorAll('.md-stat .v'), countUp); return; }
      var group = staggerKids(c);
      if (group && group.length) {
        c.classList.add('rv-group');
        group.forEach(function (k, j) { k.classList.add('rv-k'); k.style.setProperty('--rv-d', Math.min(j, RV_MAX - 1) * RV_STEP + 'ms'); });
      } else {
        c.classList.add('rv');
      }
      revealIO.observe(c);
    });
  }

  // :::stats count-up: once, when the card is first on screen, 600ms ease-out from 0. Only a value
  // with exactly one number animates ("$140.6M", "+1,252%", "25,000", "1.2万", "3x"); a year, a
  // "Q3"-style label, a range or a date stays still. It ends on the original text, exactly, and
  // stops at once if motion is switched off or the page is printed.
  var COUNT_MS = 600, counting = [];
  function countable(text) {
    var m = /^(\D*?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(\D*)$/.exec(text);
    if (!m || /[A-Za-z]$/.test(m[1])) return null;
    if (!m[3] && /^(1[5-9]|2[01])\d\d$/.test(m[2])) return null;
    var target = parseFloat(m[2].replace(/,/g, '') + (m[3] || ''));
    return target > 0 ? { pre: m[1], post: m[4], target: target, decimals: m[3] ? m[3].length - 1 : 0, comma: m[2].indexOf(',') > -1 } : null;
  }
  function countUp(v) {
    if (!v || v.getAttribute('data-counted') || !motionOn()) return;
    v.setAttribute('data-counted', '1');
    var text = v.textContent, c = countable(text);
    if (!c) return;
    var job = { v: v, text: text }, t0 = null;
    function fmt(x) {
      var s = x.toFixed(c.decimals);
      if (c.comma) { var p = s.split('.'); p[0] = p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ','); s = p.join('.'); }
      return c.pre + s + c.post;
    }
    function end() { v.textContent = text; var i = counting.indexOf(job); if (i >= 0) counting.splice(i, 1); }
    function step(ts) {
      if (job.stop || !motionOn()) { end(); return; }
      if (t0 === null) t0 = ts;
      var k = Math.min(1, (ts - t0) / COUNT_MS);
      if (k >= 1) { end(); return; }
      v.textContent = fmt(c.target * (1 - Math.pow(1 - k, 3)));
      requestAnimationFrame(step);
    }
    counting.push(job);
    v.textContent = fmt(0);
    requestAnimationFrame(step);
  }
  window.addEventListener('beforeprint', function () { counting.slice().forEach(function (j) { j.stop = true; j.v.textContent = j.text; }); });

  function isCjk(root) {
    var s = (root.textContent || '').slice(0, 4000), n = 0;
    for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); if (c >= 0x3400 && c <= 0x9fff) n++; }
    return n > 60 && n / Math.max(1, s.replace(/\s/g, '').length) > 0.2;
  }

  // :::steps reveal — show step 1, then one more per "Next step (2/N)"; "Show all" opens the rest.
  // Hidden steps use a screen-only class: printing (and the no-JS page) shows every step. The step
  // that appears animates only when the page allows motion (html.motion-ok; never with reduced
  // motion). Focus stays on Next, and moves to the last step when the controls go away.
  var revealSeq = 0;
  function stepReveal(root, zh, prefix) {
    root.querySelectorAll('.md-steps-block[data-reveal]').forEach(function (block) {
      var list = block.querySelector('ol.md-timeline, ol.md-steps'), items = list ? kids(list) : [];
      if (items.length < 2 || block.querySelector('.md-reveal-bar')) return;
      var shown = 1, n = items.length;
      list.id = list.id || (prefix || '') + 'md-steps-' + (++revealSeq);
      list.setAttribute('aria-live', 'polite');
      block.classList.add('md-reveal');
      items.forEach(function (li, i) { if (i > 0) li.classList.add('md-step-hidden'); });
      var bar = el('div', 'md-reveal-bar');
      var next = el('button', 'btn sm md-reveal-next'); next.type = 'button'; next.setAttribute('aria-controls', list.id);
      var all = el('button', 'linkish md-reveal-all', zh ? '全部展开' : 'Show all'); all.type = 'button'; all.setAttribute('aria-controls', list.id);
      var label = function () { next.textContent = (zh ? '下一步 (' : 'Next step (') + (shown + 1) + '/' + n + ')'; };
      var show = function (li) { li.classList.remove('md-step-hidden'); li.classList.add('md-step-in'); };
      var finish = function (focusTo) {
        bar.remove(); block.classList.add('md-revealed');
        if (focusTo) { focusTo.tabIndex = -1; focusTo.focus({ preventScroll: true }); }
      };
      next.addEventListener('click', function () {
        show(items[shown]); shown++;
        if (shown >= n) finish(items[n - 1]); else label();
      });
      all.addEventListener('click', function () {
        var first = items[shown];
        for (; shown < n; shown++) show(items[shown]);
        finish(first);
      });
      label();
      bar.appendChild(next); bar.appendChild(all);
      block.appendChild(bar);
    });
  }

  // Dynamic document endings (2026-12-06): a faint, document-level indicator of what this doc
  // wants from the reader -- shown for EVERY viewer (informational, not a secret, exactly like
  // the question cards' own static markup), always, at the very end of the rendered content
  // (after any cards, custom or fallback). Built with textContent only (el()), never innerHTML --
  // it is appended to the already-sanitized DOM here, not baked into the markdown body in
  // toHtml(), so it never interacts with marked's own token stream (no new directive to secure
  // or test) and can never be affected by anything DOMPurify would otherwise need to strip. `ask`
  // defaults to 'review' (the same default toHtml() uses to pick a fallback widget) when the
  // document declared none at all; an unrecognised custom value is still shown LITERALLY here
  // (only the fallback WIDGET choice normalizes to 'review' -- the label stays true to what the
  // author actually wrote, already sanitized to [\w-]{1,32} by FRONT_KEYS.ask at parse time).
  function askNote(root, meta, zh) {
    var ask = (meta && meta.ask) || 'review';
    // The four built-in asks read as plain words (Riley, 2026-12-06: no raw ids in the UI);
    // any other author-chosen id is shown as written.
    var ZH = { decide: '\u4f60\u62cd\u677f', review: '\u4f60\u6311\u6311\u6bdb\u75c5', learn: '\u4f60\u770b\u61c2', fyi: '\u4f60\u77e5\u9053\u4e00\u4e0b' };
    var EN = { decide: 'your decision', review: 'your feedback', learn: 'you to understand it', fyi: 'you to know' };
    // F7 (adversarial review fix, 2026-12-06): `ask` passes the `[\w-]{1,32}` frontmatter regex,
    // which allows every Object.prototype member name (constructor/toString/__proto__/valueOf/
    // hasOwnProperty/isPrototypeOf/...) -- a bare `ZH[ask]`/`EN[ask]` lookup on these plain
    // object literals resolved the INHERITED member instead of "not a known id", stringifying
    // `function Object() { [native code] }` (or `[object Object]` for `__proto__`) into the
    // page for every viewer. `Object.prototype.hasOwnProperty.call()` is the same guard
    // splitFrontmatter()/frontKeyRegex() above already use for the identical bug class (L1,
    // 2026-12-02); this is text-only (`el()`/`textContent`, never innerHTML), so it was never
    // XSS, but it did leak JS internals onto a public page.
    var has = Object.prototype.hasOwnProperty;
    var zhWord = has.call(ZH, ask) ? ZH[ask] : null;
    var enWord = has.call(EN, ask) ? EN[ask] : null;
    var text = zh ? ('\u8fd9\u7bc7\u60f3\u8981' + (zhWord ? zhWord : '\uff1a' + ask)) : ('This wants ' + (enWord || ': ' + ask));
    root.appendChild(el('p', 'md-ask-note', text));
  }

  function enhance(root, opts) {
    opts = opts || {};
    if (termPop && !termPop.term.isConnected) closeTermPop(false);
    buildDirectives(root);
    // Blocks P1 (2026-12-08, projects/mdshare/blocks-2026-12-08): upgrades the already-sanitized
    // .md-dir[data-dir="scrolly|stat|before-after"] boxes buildDirectives() left untouched above
    // into the real custom elements (public/assets/blocks.js), by moving/wrapping existing DOM
    // nodes only -- it never receives a raw string to innerHTML. Optional-global hook, same
    // pattern as MDShareMotion/MDShareQuestionBlocks/mermaidRun: a page that never loaded
    // blocks.js (or a future page that doesn't need it) renders these boxes exactly as any other
    // unhandled directive name always has -- a plain, fully readable div.
    if (window.MDShareBlocks) window.MDShareBlocks.build(root, opts);
    callouts(root);
    subheads(root);
    summaryCard(root);
    applySummaryVariant(root, opts.meta && opts.meta.summaryVariant);
    recapCard(root);
    glossary(root);
    listRules(root);
    tables(root, opts.meta);
    codeBlocks(root, opts);
    links(root);
    if (opts.gloss) glosses(root);
    headings(root, opts);
    var zh = isCjk(root);
    if (zh) root.classList.add('cjk');
    stepReveal(root, zh, opts.idPrefix);
    buildQuestionCards(root, zh, !!opts.owner, opts.idPrefix);
    if (opts.docEndings) askNote(root, opts.meta, zh);
    mermaidRun(root);
    if (opts.motion) motion(root);
  }

  function render(md, target, opts) {
    opts = opts || {};
    if (revealIO && target === revealRoot) { revealIO.disconnect(); revealIO = null; }
    var out = toHtml(md, opts);
    var meta = mergeStyleMeta(out.meta, opts.styleMeta);
    if (termPop && target.contains(termPop.term)) closeTermPop(false);
    target.innerHTML = out.html;
    if (opts.classic) return meta;
    enhance(target, Object.assign({ meta: meta }, opts));
    return meta;
  }

  window.MDShareRender = {
    render: render, toHtml: toHtml, enhance: enhance, splitFrontmatter: splitFrontmatter, rerunMermaid: mermaidRun, diagramHints: dgHints, italicAroundStrong: italicAroundStrong,
    // For the e2e contrast checks: the recipe in force and the palette derived from the live tokens (null under the default look).
    diagramPalette: function () { var r = dgRecipe(); return r ? { recipe: r, ctx: dgContext(r) } : null; }, diagramContrast: dgContrast,
    // Exposed for tests/render-merge-style.test.mjs (L4/L5, adversarial review 2026-12-02): a
    // pure, already-safe function (no DOM touches) — exposing it lets a vm-loaded unit test prove
    // the FRONT_KEYS allow-list and the built-in-skin merge path directly, the same "small vm
    // unit test" the review asked for, instead of only ever exercising it indirectly through a
    // full render() + enhance() pass.
    mergeStyleMeta: mergeStyleMeta,
    // Dynamic document endings (2026-12-06): exposed so loop.js (which runs BEFORE this file's
    // own render()/toHtml() on first load -- see that file's comment on script order) can decide
    // the verdict bar's visibility independently, straight from D.content, without waiting for
    // (or depending on the timing of) a render() call. Also exposed for unit tests.
    extractVerdictMarker: extractVerdictMarker,
    hasQuestionDirective: hasQuestionDirective,
    buildFallbackEndingMarkdown: buildFallbackEndingMarkdown,
    FALLBACK_ASK_IDS: FALLBACK_ASK_IDS,
  };
})();
