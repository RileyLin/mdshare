/* mdshare page behaviour: reading preferences, popovers, share/keep, edit, delete, TOC/progress.
 * Server pages embed their state in <script type="application/json" id="mdshare-data">. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var root = document.documentElement;
  var dataEl = $('mdshare-data');
  var D = dataEl ? JSON.parse(dataEl.textContent) : {};
  window.MDShareState = D;

  // ---------- Toast ----------
  var toastTimer;
  // `action` (optional): { label, onClick } — a small inline button (Restyle's commit undo: "已换成
  // X · 撤销"). Without it this is exactly the old plain-text, non-interactive toast every other
  // caller already uses (pointer-events stays none unless an action is present).
  // Visual fit D5: on a phone with the answer dock up, the toast rests just ABOVE the dock (it used to sit under the top bar, on the heading the reader
  // was on). The one exception is P5 N3: when an open question card keeps its choices / Other… field / note control exactly there, it goes to the top.
  function placeToast(t) {
    t.classList.remove('toast-top');
    var dock = document.getElementById('mdock');
    if (!dock || dock.hidden || !window.matchMedia || !window.matchMedia('(max-width: 640px)').matches) return;
    var vw = document.documentElement.clientWidth, vh = window.innerHeight, dh = Math.ceil(dock.getBoundingClientRect().height);
    var w = t.offsetWidth, h = t.offsetHeight;
    var box = { l: (vw - w) / 2, r: (vw + w) / 2, t: vh - dh - 14 - h, b: vh - dh - 14 };
    var hit = Array.prototype.some.call(document.querySelectorAll('.md-question button, .md-question input, .md-question textarea, .md-question .mq-choice, .mq-other-text, .mq-note-btn'), function (e) {
      var r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.right > box.l && r.left < box.r && r.bottom > box.t && r.top < box.b;
    });
    if (hit) t.classList.add('toast-top');
  }
  function toast(msg, err, action) {
    var t = $('toast'); if (!t) return;
    t.innerHTML = '';
    var span = document.createElement('span'); span.textContent = msg; t.appendChild(span);
    if (action) {
      var sep = document.createElement('span'); sep.className = 'sep'; sep.textContent = '·'; t.appendChild(sep);
      var b = document.createElement('button'); b.type = 'button'; b.className = 'act'; b.textContent = action.label;
      b.addEventListener('click', function () { t.classList.remove('show'); action.onClick(); });
      t.appendChild(b);
    }
    t.classList.toggle('has-action', !!action);
    t.classList.toggle('err', !!err);
    placeToast(t);
    t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, action ? 5000 : 2600);
  }
  window.MDShareToast = toast;

  // ---------- Preferences ----------
  // Reading preferences live in localStorage on this device. PREFS_BOOT (api/_lib/ui.js) puts them
  // on <html> before first paint: data-theme, --zoom, data-width, data-font, data-leading,
  // data-motion="off" and the class motion-ok. This keeps them in step when they change. The Aa menu
  // and Settings → Reading (library.js) use the same control ids, so every page follows either.
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) { /* private mode */ } },
  };
  // name: [key, default, allowed values]. The defaults are the reading experience before any choice.
  var PREFS = {
    theme: ['mdshare-theme', 'system', ['system', 'light', 'paper', 'dark']],
    width: ['mdshare-width', 'standard', ['standard', 'wide']],
    font: ['mdshare-font', 'sans', ['sans', 'serif']],
    tables: ['mdshare-tables', 'auto', ['auto', 'table', 'cards']],
    leading: ['mdshare-leading', 'comfortable', ['compact', 'comfortable', 'loose']],
    motion: ['mdshare-motion', 'on', ['on', 'off']],
    // Blocks P1 (2026-12-08): a SEPARATE, additive axis from `motion` above -- that switch stays
    // the global on/off kill switch exactly as it always has (e2e/run.mjs's reader-motion/
    // settings-reading/reading-settings features assert its checkbox shape byte-for-byte).
    // `motionLevel` only decides HOW lively the showcase blocks' (:::scrolly/:::stat/
    // :::before-after) own choreography is once motion is already on: 'auto' follows the
    // document's `motion:` frontmatter/style_meta (api/_lib/contract.js VARIANT_AXES.motion,
    // default 'lively' — see resolveMotionLevel() below), an explicit reader choice overrides
    // every document, same precedent as `skin`'s 'auto'.
    motionLevel: ['mdshare-motion-level', 'auto', ['auto', 'calm', 'lively']],
    gloss: ['mdshare-gloss', 'off', ['on', 'off']],
    // Auto: follow the document's `skin:` page setting (warm if it has none). An explicit choice
    // here always wins over the document, on every document, like every other reading preference.
    // 'custom': a one-sentence generated skin (Restyle, public/assets/restyle.js); its tokens are
    // cached separately (mdshare-skin-custom) since there can be many saved custom skins but only
    // one active at a time on this device.
    skin: ['mdshare-skin', 'auto', ['auto', 'warm', 'studio', 'editorial', 'terminal', 'notion', 'digest', 'origin', 'linear', 'raft', 'research', 'press', 'custom']],
  };
  function pref(name) { var p = PREFS[name], v = store.get(p[0]); return p[2].indexOf(v) >= 0 ? v : p[1]; }
  var mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  var reducedMq = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  function themePref() { return pref('theme'); }
  var themeColors = Array.prototype.map.call(document.querySelectorAll('meta[name="theme-color"]'), function (m) { return [m, m.getAttribute('content')]; });
  function applyTheme() {
    var p = themePref(), t = p === 'system' ? (mq && mq.matches ? 'dark' : 'light') : p;
    var changed = root.getAttribute('data-theme') !== t;
    root.setAttribute('data-theme', t);
    setSeg('theme-seg', p);
    // The browser (and Telegram) toolbar follows an explicit choice; System keeps the <head> pair.
    var bg = p === 'system' ? '' : getComputedStyle(root).getPropertyValue('--paper').trim();
    themeColors.forEach(function (x) { x[0].setAttribute('content', bg || x[1]); });
    if (changed && window.MDShareRender && $('content')) rerender();
  }
  if (mq && mq.addEventListener) mq.addEventListener('change', function () { if (themePref() === 'system') applyTheme(); });
  // Motion is on unless the reader switched it off or the OS asks for reduced motion (that always
  // wins). motion-ok is what render.js checks before hiding anything for a reveal.
  function motionAllowed() { return pref('motion') === 'on' && !(reducedMq && reducedMq.matches) && 'IntersectionObserver' in window; }
  function applyMotion() {
    root.classList.toggle('motion-ok', motionAllowed());
    if (pref('motion') === 'off') root.setAttribute('data-motion', 'off'); else root.removeAttribute('data-motion');
    var reduced = !!(reducedMq && reducedMq.matches), sw = $('motion-toggle'), note = $('motion-note');
    if (sw) { sw.checked = pref('motion') === 'on' && !reduced; sw.disabled = reduced; }
    if (note) {
      if (!note.hasAttribute('data-text')) note.setAttribute('data-text', note.textContent);
      note.textContent = reduced ? 'Off: this device asks for reduced motion' : note.getAttribute('data-text');
    }
  }
  if (reducedMq && reducedMq.addEventListener) reducedMq.addEventListener('change', applyMotion);
  // Blocks P1 (2026-12-08): the showcase blocks' own choreography intensity, read by
  // public/assets/blocks.js off `html[data-motion-level="calm"]` (absent = 'lively', the
  // default, same "default value gets no attribute" convention every other axis here follows).
  // Never touches `html.motion-ok` / `data-motion="off"` -- those two keep meaning exactly what
  // they always have; a block still checks `motion-ok` first (off entirely when that's absent)
  // and only consults `data-motion-level` to decide calm vs. the full lively treatment.
  function resolveMotionLevel() {
    var v = pref('motionLevel');
    if (v !== 'auto') return v;
    return (docMeta && docMeta.motion) || 'lively';
  }
  function applyMotionLevel() {
    if (motionAllowed() && resolveMotionLevel() === 'calm') root.setAttribute('data-motion-level', 'calm');
    else root.removeAttribute('data-motion-level');
    setSeg('motion-level-seg', pref('motionLevel'));
  }
  window.MDShareMotionLevel = { resolve: resolveMotionLevel };
  // A visible switch (theme, Table/Cards, tabs, and since the review fixes of 2026-12-01, every
  // live Restyle switch too — see previewSkin() below) cross-fades with the View Transitions API
  // when motion is on and the browser has it; a clean Web-Animations cross-fade of the whole page
  // when motion is on but the browser lacks the API; instant, no animation at all, when motion is
  // off (the OS's prefers-reduced-motion, or the reader's own Motion switch). The browser still
  // runs `change` when it skips a transition (another one started, the tab is hidden); it then
  // rejects `ready`, which is expected and needs no handling beyond that — a native transition's
  // `change` callback always still runs fully and synchronously even when its own animation gets
  // skipped, so two rapid calls can never leave a structural skin half-applied.
  var fallbackAnim = null, fallbackApply = null;
  // Finishes whatever fallback cross-fade is in flight RIGHT NOW, synchronously, before starting a
  // new one — the same "never two in flight, never half-applied" guarantee the native API gives
  // for free, reproduced by hand for the no-startViewTransition path.
  function finishFallback() {
    if (fallbackAnim) { try { fallbackAnim.cancel(); } catch (e) { /* already finished */ } fallbackAnim = null; }
    if (fallbackApply) { var fn = fallbackApply; fallbackApply = null; fn(); }
  }
  function fallbackCrossFade(change) {
    if (!document.body.animate) { change(); return; } // Web Animations API missing too: instant, no crash
    finishFallback();
    var el = document.body;
    fallbackApply = change;
    var outAnim = el.animate([{ opacity: 1 }, { opacity: .08 }], { duration: 120, easing: 'ease-out', fill: 'forwards' });
    fallbackAnim = outAnim;
    outAnim.onfinish = function () {
      if (fallbackAnim !== outAnim) return; // superseded by a newer call's finishFallback()
      fallbackAnim = null;
      var fn = fallbackApply; fallbackApply = null;
      if (fn) fn();
      // Motion pass (2026-12-01, found by this review): this was `easing: 'ease-in'` on an
      // ENTERING element (the page fading back in after the swap) — Emil's `animate` skill calls
      // `ease-in` on UI a hard block ("it starts slow, delaying the exact moment the user is
      // watching" — "never use ease-in for UI animations"). WAAPI can't read a CSS custom
      // property, so this is the same curve `--ease` resolves to, written out literally to stay
      // in the same easing family as the native-API path (::view-transition-new(root) above uses
      // var(--ease) too) rather than inventing a second one for just this fallback.
      el.animate([{ opacity: .08 }, { opacity: 1 }], { duration: 160, easing: 'cubic-bezier(.2, .7, .2, 1)' });
    };
  }
  function withTransition(change) {
    if (!root.classList.contains('motion-ok')) { finishFallback(); change(); return; }
    if (!document.startViewTransition) { fallbackCrossFade(change); return; }
    finishFallback(); // a native transition is about to run `change` itself; no fallback may also be pending
    var t = document.startViewTransition(change);
    if (t && t.ready) t.ready.catch(function () { /* skipped: the change itself still ran */ });
  }
  window.MDShareMotion = { transition: withTransition, on: function () { return root.classList.contains('motion-ok'); } };
  // Restyle's morph, support element 4/4 (mdshare.css names rs-title/rs-header/rs-toc/rs-status by
  // plain CSS selector — all four are singular and stable). A document can legally contain more
  // than one `.md-summary` (an auto-detected one plus a `:::summary` directive elsewhere in the
  // body, render.js's summaryCard()/buildDirectives()), and the View Transitions spec aborts the
  // WHOLE transition — not just the summary group — if two elements in the same captured tree
  // share one view-transition-name. CSS can't express "the first one, whichever that is" safely,
  // so this tags only the first `.md-summary` inside #content, as an inline style, and untags
  // whichever element held the name before (never leaves a stale name on a node that stops being
  // first — e.g. after an edit that removes the top summary but keeps a later directive one).
  var morphSummaryEl = null;
  function tagMorphSummary(c) {
    var next = c ? c.querySelector('.md-summary') : null;
    if (morphSummaryEl && morphSummaryEl !== next) morphSummaryEl.style.removeProperty('view-transition-name');
    if (next) next.style.setProperty('view-transition-name', 'rs-summary');
    morphSummaryEl = next;
  }
  function zoom() { var z = parseFloat(store.get('mdshare-zoom')); return z >= 0.85 && z <= 1.6 ? z : 1; }
  function setZoom(z) {
    z = Math.min(1.6, Math.max(0.85, Math.round(z * 100) / 100));
    store.set('mdshare-zoom', String(z)); root.style.setProperty('--zoom', z);
    var o = $('zoom-val'); if (o) o.textContent = Math.round(z * 100) + '%';
  }
  function setSeg(id, v) {
    var seg = $(id); if (!seg) return;
    Array.prototype.forEach.call(seg.querySelectorAll('button'), function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-v') === v ? 'true' : 'false'); });
  }
  // Binding is idempotent (data-bound), so Settings can build its panel and call bind() before or
  // after boot; every call also re-syncs what the controls show.
  function once(el) { if (!el || el.getAttribute('data-bound')) return false; el.setAttribute('data-bound', '1'); return true; }
  function bindSeg(id, name, apply) {
    var seg = $(id); if (!seg) return;
    setSeg(id, pref(name));
    if (!once(seg)) return;
    seg.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-v]'); if (!b) return;
      store.set(PREFS[name][0], b.getAttribute('data-v')); setSeg(id, b.getAttribute('data-v')); apply(b.getAttribute('data-v'));
    });
  }
  function applyWidth(v) { if (v === 'wide') root.setAttribute('data-width', 'wide'); else root.removeAttribute('data-width'); }
  function applyFont(v) { if (v === 'serif') root.setAttribute('data-font', 'serif'); else root.removeAttribute('data-font'); }
  function applyLeading(v) { if (v === 'compact' || v === 'loose') root.setAttribute('data-leading', v); else root.removeAttribute('data-leading'); }
  // Skin: Auto follows the document's `skin:` page setting read off docMeta (set in afterRender,
  // below); any explicit reader choice overrides every document, the same precedent as every
  // other reading preference. 'warm' is the unstyled default, so it never gets an attribute.
  // A custom skin (Restyle) is cached as validated CSS tokens under 'mdshare-skin-custom' — read
  // only here and in PREFS_BOOT (api/_lib/ui.js), applied only through MDShareSkins.applyTokens()
  // (style.setProperty with its own regex check: SPEC's "second check", independent of the server's).
  function customSkinCache() {
    try {
      var raw = store.get('mdshare-skin-custom');
      var o = raw ? JSON.parse(raw) : null;
      return o && typeof o === 'object' && o.css && typeof o.css === 'object' ? o : null;
    } catch (e) { return null; }
  }
  // ref: 'auto'|'warm'|'studio'|'editorial'|'terminal'|'custom'. `extra` (only for 'custom'): the
  // skin object a skin-generate/skin-list response shaped like ({ id, name, base, backdrop, css }).
  // Passing `extra` previews a skin that was never committed (not yet in the cache) — the live
  // generating-result preview the Restyle panel shows before "保留" commits it.
  function resolveSkin(v, extra) {
    if (v === 'custom') {
      var c = extra || customSkinCache();
      if (c) return { skin: c.base || 'warm', tokens: c.css, backdrop: c.backdrop || 'none', id: c.id || null };
    }
    // C2b: a reader who hasn't made their own Aa choice ('auto', the default) sees the owner's
    // style_meta-selected SAVED skin, exactly as if they had picked "custom" themselves -- same
    // resolved shape, same applyTokens() call below, no new skin-application code path. An
    // explicit reader choice (any OTHER value) always wins and never reaches this branch.
    //
    // M1 (adversarial review 2026-12-02): the saved skin's OWN colour tokens are only safe to
    // apply when they were designed for the theme the reader is actually in right now (`dark` on
    // the resolved skin, carried from api/_lib/style.js since this fix) -- otherwise an inline
    // custom property beats mdshare.css's [data-theme="dark"] rule, and the reader's own Aa
    // theme choice (which contract/PLAN.md Section 2 says always wins) would silently lose to a
    // document the reader never asked to override it. `root.getAttribute('data-theme')` is
    // already set by applyTheme() (initPrefs(), called before any skin is ever applied) to
    // 'light'/'paper'/'dark' -- 'paper' counts as light here, the same as mdshare.css's own
    // `[data-theme="dark"]`-only override rule treats anything else. When it mismatches,
    // `skipColors: true` tells applyTokens() (skins.js) to keep the skin's base/fonts/radius/
    // motif but let the theme's own palette supply the colours -- the same answer a frontmatter
    // `skin: editorial` base already gives for the same reader.
    if (v === 'auto' && docStyleSkin) {
      var themeNow = root.getAttribute('data-theme') === 'dark';
      var skinIsDark = docStyleSkin.dark === true;
      return { skin: docStyleSkin.base || 'warm', tokens: docStyleSkin.css, backdrop: docStyleSkin.backdrop || 'none', id: docStyleSkin.id || null, skipColors: skinIsDark !== themeNow };
    }
    return { skin: v === 'auto' ? (docMeta.skin || 'warm') : v, tokens: null, backdrop: 'none', id: null };
  }
  // research-skin-2026-12-09: builds the #doc-meta line. Every skin BUT research keeps the exact
  // plain "date · N min read" text it always had; research alone gets a small Published/Author/
  // Category/Read-time table (the plan's "metadata table", modelled on Anthropic's own). Callable
  // any time #content already has its rendered DOM (afterRender, and every later live skin
  // switch through applySkinResolved) -- resolveSkin() is read fresh each time so switching INTO
  // or OUT OF research via the Aa panel/Restyle rebuilds this line immediately, with no reload.
  function rebuildDocMeta() {
    var meta = $('doc-meta'); var c = $('content');
    if (!meta || !c) return;
    var txt = c.textContent || '', cjk = (txt.match(/[\u3400-\u9fff]/g) || []).length, words = (txt.replace(/[\u3400-\u9fff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
    var mins = Math.max(1, Math.round(cjk / 400 + words / 220));
    var metaSkin = resolveSkin(pref('skin')).skin;
    meta.innerHTML = '';
    if (metaSkin === 'research') {
      meta.classList.add('doc-meta-table');
      var isZh = cjk > 30;
      // A fixed, bilingual label for the 4 documented `ask:` values (public/llms.txt); any other
      // short word an agent wrote is title-cased and shown as-is in both languages -- the same
      // "never reject, just show it" posture `ask`'s own FRONT_KEYS regex already has.
      var ASK_LABELS = { decide: ['Decision', '决定'], review: ['Review', '审阅'], learn: ['Explainer', '讲解'], fyi: ['FYI', '速览'] };
      var askRaw = (docMeta.ask || 'review');
      var askPair = ASK_LABELS[askRaw] || [askRaw.charAt(0).toUpperCase() + askRaw.slice(1), askRaw];
      var cols = [];
      if (D.createdAt) cols.push([isZh ? '发布' : 'Published', new Date(D.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })]);
      // D.agentLabel (api/render.js resolveAgentLabel(), already length-capped server-side): the
      // OpenClaw agent/session that created this doc, or the creating token's own name -- exactly
      // the name loop.js's dock button already shows as "发给 <agent>", reused here as the
      // "author". Absent for an anonymous/no-origin create -- that column is just skipped, never
      // a placeholder. Set with textContent (never innerHTML) -- an owner-chosen token name is
      // free text up to 40 chars and must never be treated as markup.
      if (D.agentLabel) cols.push([isZh ? '作者' : 'Author', D.agentLabel]);
      cols.push([isZh ? '类型' : 'Category', isZh ? askPair[1] : askPair[0]]);
      cols.push([isZh ? '阅读时间' : 'Read time', mins + (isZh ? ' 分钟' : ' min')]);
      cols.forEach(function (col) {
        var cell = document.createElement('div'); cell.className = 'meta-col';
        var k = document.createElement('span'); k.className = 'meta-k'; k.textContent = col[0];
        var v = document.createElement('span'); v.className = 'meta-v'; v.textContent = col[1];
        cell.appendChild(k); cell.appendChild(v); meta.appendChild(cell);
      });
    } else {
      meta.classList.remove('doc-meta-table');
      var parts = [];
      if (D.createdAt) parts.push(new Date(D.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(D.createdAt).getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined }));
      parts.push(mins + ' min read');
      parts.forEach(function (p, i) {
        if (i > 0) { var sep = document.createElement('span'); sep.className = 'sep'; sep.textContent = '·'; meta.appendChild(sep); }
        var span = document.createElement('span'); span.textContent = p; meta.appendChild(span);
      });
    }
  }
  function applySkinResolved(r) {
    if (r.skin && r.skin !== 'warm') root.setAttribute('data-skin', r.skin); else root.removeAttribute('data-skin');
    rebuildDocMeta();
    var c = $('content');
    if (c && window.MDShareSkins) {
      window.MDShareSkins.build(c, r.skin);
      window.MDShareSkins.applyTokens(r.tokens, r.backdrop, { skipColors: !!r.skipColors });
      window.MDShareSkins.reflowMermaid(c);
    }
    // press-2026-12-09: press.js's own cover/colour/motion sync -- a no-op for every skin except
    // 'press' (public/assets/press.js's sync()). Guarded the same way the MDShareSkins calls
    // above are (an early call before press.js has loaded simply skips; afterRender()'s later
    // call, once everything has loaded, is the one that actually applies).
    if (window.MDSharePress) window.MDSharePress.sync(r.skin, c);
  }
  function applySkin(v) { applySkinResolved(resolveSkin(v)); }
  // Live preview only — no localStorage write (browsing the Restyle panel, before "用这个" commits).
  // Review fixes (2026-12-01, HIGH-3): every live Restyle switch (tap, arrow keys, swipe, a
  // generate result landing, 撤销, Esc revert) calls previewSkin() or commitSkin() (which calls
  // previewSkin()) and nothing else — wrapping the DOM mutation here, once, the same way the
  // theme toggle already wraps applyTheme(), is therefore enough to cover all of them without
  // restyle.js calling MDShareMotion.transition() itself at every call site. The panel's OWN
  // open/close animation (the sheet/card sliding in) is unrelated CSS and untouched.
  function previewSkin(v, extra) { withTransition(function () { applySkinResolved(resolveSkin(v, extra)); }); }
  // Commits: the same storage as every other reading preference, so it survives a reload and a
  // plain Aa-menu choice sees it too.
  function commitSkin(v, extra) {
    store.set(PREFS.skin[0], v);
    if (v === 'custom' && extra) store.set('mdshare-skin-custom', JSON.stringify({ id: extra.id, name: extra.name, base: extra.base, backdrop: extra.backdrop, css: extra.css }));
    setSeg('skin-seg', PREFS.skin[2].indexOf(v) >= 0 ? v : 'auto');
    previewSkin(v, extra);
  }
  // What's committed right now (for "Esc / close reverts" and the panel's initial highlighted card).
  function currentSkin() {
    var v = pref('skin');
    if (v === 'custom') { var c = customSkinCache(); return { ref: 'custom', extra: c }; }
    return { ref: v, extra: null };
  }
  function applyTables() {
    Array.prototype.forEach.call(document.querySelectorAll('.table-block[data-view-user]'), function (b) { b.removeAttribute('data-view-user'); });
    if (layoutTables.run) layoutTables.run();
  }
  // [ STYLE ] picker (press-default 2026-12-10): Press (the default shell), Classic (the previous
  // default look, exactly), and the built-in skins on the classic shell. The shell is resolved
  // before first paint by the head boot (api/_lib/ui.js shellBootFn) from localStorage.mds_shell,
  // so a change saves the choice and reloads. A document that sets its own `shell:`/`skin:` keeps
  // its look (the boot's first rule); the note says so instead of silently doing nothing.
  var STYLE_CHOICES = [['press', 'Press'], ['press-oils', 'Press · oils'], ['classic', 'Classic'], ['research', 'Research'], ['editorial', 'Editorial'], ['studio', 'Studio'], ['terminal', 'Terminal'], ['notion', 'Notion'], ['digest', 'Digest'], ['origin', 'Origin'], ['linear', 'Linear'], ['raft', 'Raft'], ['press-jacket', 'Jacket']];
  function currentStyle() {
    if (window.MDS_SHELL === 'press') return store.get('mds_ps_set') === 'oil' ? 'press-oils' : 'press';
    var sk = pref('skin');
    if (sk === 'press') return 'press-jacket';
    return sk && sk !== 'auto' && sk !== 'warm' && sk !== 'custom' ? sk : 'classic';
  }
  function docStyleHint() {
    var m = document.querySelector('meta[name="mds-shell"]'), c = m ? String(m.getAttribute('content') || '') : '';
    return /^doc:(press|classic)$/.test(c) ? c.slice(4) : '';
  }
  function bindStyle() {
    var seg = $('style-seg'); if (!seg) return;
    if (!seg.children.length) {
      STYLE_CHOICES.forEach(function (c) { var b = document.createElement('button'); b.type = 'button'; b.setAttribute('data-v', c[0]); b.textContent = c[1]; seg.appendChild(b); });
    }
    setSeg('style-seg', currentStyle());
    var note = $('style-note'), hint = docStyleHint();
    if (note && hint) { note.hidden = false; note.textContent = 'This document sets its own style; your choice applies to other pages.'; }
    if (!once(seg)) return;
    seg.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-v]'); if (!b) return;
      var v = b.getAttribute('data-v');
      if (v === currentStyle()) return;
      store.set('mds_shell', v === 'press' || v === 'press-oils' ? 'press' : 'classic');
      // "Press · oils" = the press shell with the earlier European oil paintings + grey-blue paper (shell.js / skins-press-shell.css, data-ps-set)
      if (v === 'press' || v === 'press-oils') store.set('mds_ps_set', v === 'press-oils' ? 'oil' : 'ink');
      store.set(PREFS.skin[0], v === 'press' || v === 'press-oils' || v === 'classic' ? 'auto' : (v === 'press-jacket' ? 'press' : v));
      setSeg('style-seg', v);
      location.reload();
    });
  }
  function bindPrefs() {
    bindStyle();
    bindSeg('theme-seg', 'theme', function () { withTransition(applyTheme); });
    bindSeg('width-seg', 'width', applyWidth);
    bindSeg('font-seg', 'font', applyFont);
    bindSeg('leading-seg', 'leading', applyLeading);
    bindSeg('tables-seg', 'tables', applyTables);
    bindSeg('skin-seg', 'skin', applySkin);
    var o = $('zoom-val'); if (o) o.textContent = Math.round(zoom() * 100) + '%';
    var zi = $('zoom-in'), zo = $('zoom-out'), zr = $('zoom-reset');
    if (once(zi)) zi.addEventListener('click', function () { setZoom(zoom() + 0.1); });
    if (once(zo)) zo.addEventListener('click', function () { setZoom(zoom() - 0.1); });
    if (once(zr)) zr.addEventListener('click', function () { setZoom(1); });
    var g = $('gloss-toggle');
    if (g) g.checked = pref('gloss') === 'on';
    if (once(g)) g.addEventListener('change', function () { store.set('mdshare-gloss', g.checked ? 'on' : 'off'); rerender(); });
    var m = $('motion-toggle');
    if (once(m)) m.addEventListener('change', function () { store.set('mdshare-motion', m.checked ? 'on' : 'off'); applyMotion(); applyMotionLevel(); });
    applyMotion();
    bindSeg('motion-level-seg', 'motionLevel', applyMotionLevel);
    applyMotionLevel();
  }
  // Settings → Reading → Reset: every reading preference back to its default on this device.
  function resetPrefs() {
    var hadGloss = pref('gloss') === 'on';
    Object.keys(PREFS).forEach(function (n) { store.del(PREFS[n][0]); });
    store.del('mdshare-skin-custom');
    setZoom(1);
    applyWidth('standard'); applyFont('sans'); applyLeading('comfortable'); applyTables(); applySkin('auto');
    withTransition(applyTheme);
    if (hadGloss) rerender();
    bindPrefs();
  }
  window.MDSharePrefs = {
    get: pref, bind: bindPrefs, reset: resetPrefs,
    // Restyle (public/assets/restyle.js): preview (no persistence) while browsing the panel,
    // commit (persists + applies) for "用这个", current() to know what to revert to on Esc/close.
    previewSkin: previewSkin, commitSkin: commitSkin, currentSkin: currentSkin,
    // L3 (adversarial review 2026-12-02): restyle.js needs to know whether a SAVED style_meta
    // skin is currently active to show the panel's real state (resolvedAutoRef() alone can only
    // ever name a built-in base) -- a function, not the value, since `docStyleSkin` below is
    // assigned after this object literal runs, and because exposing app.js's OWN already-
    // validated shape check here means restyle.js never re-declares a second copy of it.
    docStyleSkin: function () { return docStyleSkin; },
  };
  function initPrefs() {
    applyTheme();
    setZoom(zoom());
    bindPrefs();
    document.addEventListener('keydown', function (e) {
      if (!(e.ctrlKey || e.metaKey) || document.body.classList.contains('editing')) return;
      if (e.key === '=' || e.key === '+') { e.preventDefault(); setZoom(zoom() + 0.1); }
      else if (e.key === '-') { e.preventDefault(); setZoom(zoom() - 0.1); }
      else if (e.key === '0') { e.preventDefault(); setZoom(1); }
    });
  }

  // ---------- Popovers ----------
  var openPop = null;
  function closePop() {
    if (!openPop) return;
    openPop.pop.classList.remove('open');
    openPop.pop.style.left = ''; openPop.pop.style.right = ''; // revealPop() may have moved it sideways
    openPop.btn.setAttribute('aria-expanded', 'false');
    openPop = null;
  }
  function togglePop(btn, popId) {
    var pop = $(popId); if (!pop) return;
    if (openPop && openPop.pop === pop) return closePop();
    closePop();
    pop.classList.add('open'); btn.setAttribute('aria-expanded', 'true');
    openPop = { pop: pop, btn: btn };
    revealPop(pop);
  }
  // Visual fit D7 (tablet / laptop): the press header row (Private, Edit, Aa, ⋯) sits under the cover stage, near the bottom of the first screen, and its dropdown opens BELOW it: 50 px of a 670 px panel
  // were on screen. Scroll just enough to show the whole panel, never so far that its top would go under the bar. Phones get a fixed sheet from CSS instead.
  function revealPop(pop) {
    if (window.matchMedia && window.matchMedia('(max-width: 720px)').matches) return;
    requestAnimationFrame(function () {
      // sideways: a panel that hangs off its button's RIGHT edge ran 152 px off the left of a 768 px screen when the button was the Private pill, at the left of the row
      var r0 = pop.getBoundingClientRect();
      if (r0.width && r0.left < 8) {
        pop.style.right = 'auto'; pop.style.left = '0px';
        var r1 = pop.getBoundingClientRect(), vw = document.documentElement.clientWidth;
        if (r1.right > vw - 8) pop.style.left = -Math.round(r1.right - (vw - 8)) + 'px';
      }
      var r = pop.getBoundingClientRect(); if (!r.height) return;
      var dock = document.getElementById('mdock'), dh = dock && !dock.hidden ? Math.ceil(dock.getBoundingClientRect().height) : 0;
      var bar = document.querySelector('.ps-bar, .app-header'), barB = bar ? Math.max(0, bar.getBoundingClientRect().bottom) : 0;
      var need = r.bottom - (window.innerHeight - dh - 12);
      if (need <= 0) return;
      var by = Math.min(need, Math.max(0, r.top - (barB + 8)));
      if (by > 0) window.scrollBy({ top: by, behavior: 'auto' });
    });
  }
  function bindPop(btnId, popId, alsoBtnId) {
    var b = $(btnId); if (b) b.addEventListener('click', function (e) { e.stopPropagation(); togglePop(b, popId); });
    var b2 = alsoBtnId && $(alsoBtnId); if (b2) b2.addEventListener('click', function (e) { e.stopPropagation(); togglePop(b || b2, popId); });
  }
  document.addEventListener('click', function (e) { if (openPop && !openPop.pop.contains(e.target)) closePop(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closePop(); });
  window.MDSharePop = { bind: bindPop, close: closePop };

  // ---------- Status, share, keep ----------
  function relExpiry(iso) {
    var ms = new Date(iso) - Date.now();
    if (!(ms > 0)) return 'soon';
    var h = ms / 3600000;
    if (h < 1) return 'in <1h';
    if (h < 48) return 'in ' + Math.round(h) + 'h';
    return 'in ' + Math.round(h / 24) + 'd';
  }
  function fmtDate(iso) { try { return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch (e) { return iso; } }
  function autoKeepOn() { return store.get('mdshare-autokeep') !== 'off'; }
  function syncStatus() {
    var pill = $('status-pill'); if (!pill) return;
    pill.classList.toggle('public', !!D.isPublic); pill.classList.toggle('private', !D.isPublic);
    $('status-text').innerHTML = (D.isPublic ? 'Public' : 'Private') + '<span class="long"> · ' + (D.kept ? 'Kept' : 'expires ' + relExpiry(D.expiresAt)) + '</span>';
    pill.title = D.kept ? 'Kept forever' : 'Expires ' + fmtDate(D.expiresAt);
    var pub = $('public-toggle'), keep = $('keep-toggle');
    if (pub) pub.checked = !!D.isPublic;
    if (keep) keep.checked = !!D.kept;
    var sub = $('share-sub'); if (sub) sub.textContent = D.isPublic ? 'Anyone with the link can view it.' : 'Only you can see this. Others get a sign-in page.';
    var ks = $('keep-sub'); if (ks) ks.textContent = D.kept ? 'Never expires.' : ('Expires ' + fmtDate(D.expiresAt) + '.' + (autoKeepOn() ? ' Turns on when you publish.' : ''));
    var lb = $('linkbox'); if (lb) lb.classList.toggle('disabled', !D.isPublic);
  }
  function shareUrl() { return location.origin + location.pathname; }
  async function api(url, opts) {
    var res = await fetch(url, opts);
    var body = await res.json().catch(function () { return {}; });
    if (!res.ok && res.status !== 207) throw new Error(body.error || ('HTTP ' + res.status));
    return body;
  }
  async function setPublic(on) {
    var pub = $('public-toggle'); pub.disabled = true;
    var wantKeep = on && !D.kept && autoKeepOn();
    try {
      var body = await api('/api/pin', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ id: D.id, kind: D.kind, is_public: on }, wantKeep ? { keep: true } : {})) });
      D.isPublic = on;
      if (body.kept) { D.kept = true; if (body.expires_at) D.expiresAt = body.expires_at; }
      toast(on ? (body.kept && wantKeep ? 'Public, and kept forever' : 'Public: anyone with the link can view') : 'Private again: the link now asks for sign-in');
    } catch (e) { toast('Could not update sharing: ' + e.message, true); }
    pub.disabled = false; syncStatus();
  }
  async function setKeep(on) {
    var keep = $('keep-toggle'); keep.disabled = true;
    try {
      var body = await api('/api/pin', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: D.id, type: D.kind, pinned: on }) });
      D.kept = on; if (body.expires_at) D.expiresAt = body.expires_at;
      toast(on ? 'Kept forever' : 'No longer kept: expires ' + fmtDate(D.expiresAt));
    } catch (e) { toast('Could not update: ' + e.message, true); }
    keep.disabled = false; syncStatus();
  }
  async function copyText(text, okMsg) {
    try { await navigator.clipboard.writeText(text); toast(okMsg); return true; }
    catch (e) {
      var ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
      var ok = false; try { ok = document.execCommand('copy'); } catch (x) { /* ignore */ }
      ta.remove(); toast(ok ? okMsg : 'Copy failed: select and copy manually', !ok); return ok;
    }
  }
  function initOwner() {
    if (!$('status-pill')) return;
    bindPop('status-pill', 'share-pop', 'btn-share');
    bindPop('btn-more', 'more-pop');
    var url = $('share-url'); if (url) url.value = shareUrl();
    $('public-toggle').addEventListener('change', function (e) { setPublic(e.target.checked); });
    $('keep-toggle').addEventListener('change', function (e) { setKeep(e.target.checked); });
    syncStatus();
    setInterval(syncStatus, 60000);
    var dl = $('btn-download'); if (dl) dl.addEventListener('click', function () { closePop(); downloadMd(); });
    var pdf = $('btn-pdf'); if (pdf) pdf.addEventListener('click', function () { closePop(); exportPdf(); });
    var cp = $('btn-copy'); if (cp) cp.addEventListener('click', function () { closePop(); copyText(D.content || '', 'Markdown copied'); });
    var del = $('btn-delete'); if (del) del.addEventListener('click', function () { closePop(); deleteItem(); });
    var ed = $('btn-edit'); if (ed) ed.addEventListener('click', enterEdit);
  }
  function initCopyLink() {
    var b = $('btn-copy-link'); if (b) b.addEventListener('click', function () { copyText(shareUrl(), D.isPublic || !D.authed ? 'Link copied' : 'Link copied (private: others will see a sign-in page)'); });
  }
  function fileName() { return ((D.title || ('mdshare-' + D.id)).replace(/[^\p{L}\p{N}_\-. ]/gu, '_').trim() || 'mdshare') + '.md'; }
  function downloadMd() {
    var blob = new Blob([D.content || ''], { type: 'text/markdown;charset=utf-8' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = fileName();
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  function exportPdf() {
    var t = document.title; document.title = (D.title || 'mdshare');
    window.print(); setTimeout(function () { document.title = t; }, 1000);
  }
  var DELETE_URL = { paste: '/api/share?id=', diagram: '/api/diagram?id=', archify: '/api/archify?id=' };
  async function deleteItem() {
    var what = D.kind === 'paste' ? 'document' : D.kind;
    if (!window.confirm('Delete this ' + what + ' permanently? This cannot be undone.')) return;
    try {
      await api(DELETE_URL[D.kind] + encodeURIComponent(D.id), { method: 'DELETE' });
      toast('Deleted');
      window.location.replace('/dashboard?deleted=1');
    } catch (e) { toast('Delete failed: ' + e.message, true); }
  }

  // ---------- Document rendering, TOC, progress ----------
  var docMeta = {};
  // C2b (contract/PLAN.md Section 2, precedence: built-in default < frontmatter < style_meta <
  // the reader's own Aa choice): D.style is this document's style_meta, already re-validated
  // SERVER-SIDE (api/_lib/style.js's resolveDocStyleForRender -> sanitizeStyleMeta, the only
  // validator) before it ever reached this page's data block. The actual titleVariant/
  // summaryVariant/skin-name merge over frontmatter happens inside render.js's own render()
  // (mergeStyleMeta(), called before enhance() -- the single correct place, since
  // applySummaryVariant() consumes meta.summaryVariant DURING that same call; merging only
  // AFTER render() returned would be too late for any key enhance() itself reads). This file
  // only ever passes D.style straight into renderOpts() below, and separately resolves
  // `docStyleSkin` (non-null only when style.skin names a SAVED skin, not a built-in base) --
  // the exact {id, base, backdrop, css} shape resolveSkin('custom') already knows how to apply,
  // the SAME engine as a Restyle-saved custom skin, reused here instead of duplicated.
  var docStyleSkin = (D.styleSkin && typeof D.styleSkin === 'object' && D.styleSkin.css && typeof D.styleSkin.css === 'object') ? D.styleSkin : null;
  function renderOpts(extra) {
    return Object.assign({ gloss: pref('gloss') === 'on', motion: true, styleMeta: D.style, owner: !!D.authed }, extra || {});
  }
  // The date line and the phone contents sit right under the title, inside #content. Lift them
  // out before re-rendering so innerHTML doesn't destroy them.
  var chrome = {};
  function stashChrome(c) {
    chrome.meta = chrome.meta || $('doc-meta'); chrome.mob = chrome.mob || $('toc-mobile');
    [chrome.mob, chrome.meta].forEach(function (n) { if (n && c.contains(n)) c.parentNode.insertBefore(n, c); });
  }
  var hasRenderedOnce = false;
  function notifyContentRerendered(c) {
    document.dispatchEvent(new CustomEvent('mdshare:content-rerendered', { detail: { content: c } }));
  }
  function rerender() {
    var c = $('content'); if (!c || D.content == null) return;
    stashChrome(c);
    var y = window.scrollY;
    // `docEndings: D.view === 'doc'` (2026-12-06): MDShareApp.renderDoc/this function are also
    // called directly by the static /guide, /agents and /privacy pages (guide.html/agents.html/
    // privacy.html, each view:'guide'|'agents', never 'doc') to render their own committed
    // .md file inline through this SAME renderer -- those are documentation, not a reading-loop
    // document, and must never grow a synthetic fallback question card or the faint "this
    // wants:" note just because one of THEM happens to have no :::question of its own.
    docMeta = MDShareRender.render(D.content, c, renderOpts({ motion: false, docEndings: D.view === 'doc' })) || {};
    afterRender(c); window.scrollTo(0, y);
    // Shared re-scan hook (one event, not two ad hoc mechanisms): loop.js (highlights, the
    // Feedback pill/panel, the verdict bar's picked state) and question-cards.js (card tap
    // bindings + the N/M answered pill) both listen for this -- rerender() just replaced
    // #content's innerHTML wholesale, which wipes any <mark>/input state either of them had
    // placed inside it. renderDoc() (below) dispatches the SAME event on every call after the
    // first (M1 fix, 2026-12-03), so Edit -> Save (which calls renderDoc(), not this function)
    // rebinds too, not just a theme switch or the gloss toggle.
    hasRenderedOnce = true;
    notifyContentRerendered(c);
  }
  function renderDoc() {
    var c = $('content'); if (!c || D.content == null || !window.MDShareRender) return;
    stashChrome(c);
    docMeta = MDShareRender.render(D.content, c, renderOpts({ docEndings: D.view === 'doc' })) || {};
    afterRender(c);
    // M1 (adversarial review, 2026-12-03): after the owner edits and saves, saveEdit() calls this
    // function (renderDoc), NOT rerender() -- so before this fix, every question card went dead
    // and every highlight disappeared, because the shared `mdshare:content-rerendered` event
    // (loop.js re-applying highlights, question-cards.js rebinding every card) was dispatched
    // only from rerender()'s own theme-switch/gloss-toggle path, never from here. Dispatched here
    // too now, since renderDoc() is the one place BOTH the first page load and every later
    // Edit -> Save repaint pass through -- guarded by hasRenderedOnce so only the FIRST call
    // (page load, before loop.js/question-cards.js have registered their DOMContentLoaded-
    // deferred listeners) stays silent; every later call (Edit -> Save) fires it.
    if (hasRenderedOnce) notifyContentRerendered(c);
    hasRenderedOnce = true;
  }
  // Round 2 (2026-12-02, design pass): keep a quoted phrase in a titleVariant headline on ONE
  // line. `word-break: keep-all`/`line-break: strict` (variants.css) turned out NOT to be enough
  // on their own -- proven wrong empirically, not assumed right: straight ASCII quote marks,
  // what every fixture and most authored titles actually use, aren't resolved as CJK-aware
  // quotation punctuation by Chromium's line breaker, so a Hanzi-Hanzi pair INSIDE the quotes
  // (the two characters in the middle of a 3-character quoted phrase) is exactly as breakable as
  // one outside them -- which pair `text-wrap: balance` actually picks depends on how much the
  // line overflows, so a narrower column (found on the `boot` variant combined with the
  // `editorial` skin's own layout) can still land the break inside the quote even with
  // keep-all/strict set. This wraps each "..." run already in the title's OWN text (built from
  // text nodes only, via document.createTextNode/createElement -- no innerHTML, so nothing here
  // can introduce markup the title didn't already have) in a span with `white-space: nowrap`,
  // making the quoted phrase a single atomic unit the line breaker cannot split, while leaving
  // every other character exactly where keep-all/balance already puts it. Scoped to an explicit
  // titleVariant only (the caller's guard below) -- `auto` documents are untouched.
  function wrapQuotedSpans(h1) {
    if (!h1 || h1.querySelector('a, code, strong, em, b, i')) return; // leave inline markup alone; never risk splitting a tag
    var QUOTE_RE = /"([^"\n]{1,40})"/g;
    Array.prototype.slice.call(h1.childNodes).forEach(function (node) {
      if (node.nodeType !== 3) return; // text nodes only
      var text = node.nodeValue;
      if (text.indexOf('"') === -1) return;
      QUOTE_RE.lastIndex = 0;
      var frag = document.createDocumentFragment(), last = 0, m, any = false;
      while ((m = QUOTE_RE.exec(text))) {
        // Visual fit (2026-12-20): a nowrap span wider than the line widens the page. Only a SHORT quoted phrase that is CJK is made atomic;
        // a quoted run of Latin words wraps like the rest of the title.
        if (!CJK_RE.test(m[1]) || m[0].length > 18) continue;
        if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
        var span = document.createElement('span');
        span.className = 'h1-nowrap';
        span.textContent = m[0]; // the quote marks AND their content, verbatim -- no text invented or dropped
        frag.appendChild(span);
        last = m.index + m[0].length;
        any = true;
      }
      if (!any) return;
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    });
  }
  // Round 3 (2026-12-02, bug fix): word-break:keep-all/line-break:strict (variants.css, round 2's
  // comment on .doc-cover h1) only stop a break between a CJK run and ADJACENT LATIN text -- the
  // Unicode Line Breaking Algorithm (UAX#14) still allows a break between any two CJK ideographs
  // by default, because Chinese has no spaces and the browser has no Chinese word dictionary to
  // tell it otherwise. That is exactly how a large explicit titleVariant headline (cover's
  // centred, scaled-up type is the width-constrained case this was found on, at 1280px on the
  // default/warm skin -- shots-round2/zh-warm-light-title-cover-1280.png) can still break INSIDE
  // a real word -- '...日语学 / 习节奏...' splits 学习 -- even with every property round 2 already
  // set, and even though round 2's OWN fix (wrapQuotedSpans above) already proves the general
  // technique works: it just only covers the one run (an explicitly quoted phrase) this codebase
  // already knew the boundaries of. An un-quoted word has no such marker in the source Markdown,
  // so there's no regex for it; the boundaries have to come from an actual Chinese phrase model.
  // Fixed with BudouX (Google, Apache-2.0, public/vendor/budoux-0.10.5/, zh-hans phrase model),
  // loaded lazily on demand -- same pattern as render.js's mermaidLoading -- only when an
  // explicit titleVariant's own h1 text actually contains a CJK character, so a pure-English or
  // mostly-Latin title ("English and mixed titles must still wrap normally") never starts the
  // dynamic import and pays nothing for it (confirmed: CJK_RE.test() returns before loadBudoux()
  // is ever called). parser.parse(text) returns the model's own phrase strings verbatim --
  // proven byte-for-byte against the title's OWN text node, nothing invented or dropped -- each
  // phrase wrapped in its own `white-space: nowrap` span (h1-phrase, variants.css): the browser
  // can still break BETWEEN two such spans (that boundary is exactly where UAX#14 already allows
  // one -- the whole point, so the headline keeps wrapping normally at a narrower width) but
  // never WITHIN one. Runs AFTER wrapQuotedSpans (afterRender below) on purpose, so it only ever
  // sees the plain text nodes LEFT OVER outside an already-wrapped quote span -- it can't see
  // inside that span's own text node to re-split it. Async: the vendor script fetch can finish
  // after the title is already painted, so afterRender() doesn't block on it; a later rerender()
  // before it resolves is handled by the `h1.isConnected` guard (the stale h1 was thrown away
  // with the old innerHTML) rather than wrapping a title the reader can no longer see.
  var CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
  var BUDOUX_SRC = { parser: '/vendor/budoux-0.10.5/parser.js', model: '/vendor/budoux-0.10.5/data/models/zh-hans.js' };
  var budouxLoading = null;
  function loadBudoux() {
    // local-mode-2026-12-09 fix (also a real production robustness gap, not local-export-only):
    // `import()` of an absolute path is fetched against the page's origin root. Under `file:`
    // that's the literal filesystem root, and Chromium/Firefox both treat a `file:` document as
    // an opaque ('null') origin for module fetches, so the request is BOTH pointed at a path
    // that cannot exist there AND blocked by CORS before it could resolve regardless -- the
    // browser logs "Failed to load resource"/a CORS error to the console the moment the request
    // is ISSUED, independent of the `.catch`-equivalent rejection handler below (that only stops
    // an unhandled-rejection error; it can't un-log a request the network layer already failed).
    // Skip the attempt entirely in that one case, so the only user-visible effect is the exact
    // same graceful no-wrap fallback the rejection handler already provides for every other
    // failure (offline, blocked, 404) -- never a console error for something that can never
    // succeed. Any `http(s):` deployment (hosted or self-hosted) is completely unaffected.
    if (!budouxLoading) {
      budouxLoading = typeof location !== 'undefined' && location.protocol === 'file:'
        ? Promise.reject(new Error('budoux: skipped under file: (dynamic import cannot succeed there)'))
        : Promise.all([import(BUDOUX_SRC.parser), import(BUDOUX_SRC.model)])
          .then(function (mods) { return new mods[0].Parser(mods[1].model); });
    }
    return budouxLoading;
  }
  // R2 (2026-12-08, wow-restyle fix): the CJK "line must not START with this punctuation"
  // (kinsoku) rule -- '，。：；！？、）」』' must never be the first character rendered on a
  // line. BudouX's phrase model is grammar-based, not punctuation-based, so it is not GUARANTEED
  // to always keep one of these glued to the phrase before it -- found in dev: the Trainium
  // demo's h1 ("...跑得最快：一次手写...") split into "...最快" + "：一次手写...", landing the colon at the
  // START of line 2 -- the exact bug this whole function exists to prevent, one layer up. See
  // glueKinsoku() below for the deterministic fix (independent of model quality).
  var LEADING_FORBIDDEN_RE = /^[，。：；！？、）」』》〉】〕｝”’…]+/;
  // Visual fit (2026-12-20): the mirror rule. An OPENING bracket or quote ('（「『《〈【〔｛“‘') must never be the LAST character on a
  // line either, and it must travel with the phrase after it. Both rules are applied to the DOM structure, not left to the line
  // breaker: between two inline boxes (phrase spans, wow-signature's per-character atoms) the browser may break wherever the
  // boxes meet, whatever the characters on either side are.
  var TRAILING_FORBIDDEN_RE = /[（「『《〈【〔｛“‘]+$/;
  // A phrase is made unbreakable (nowrap) only when it is CJK AND short. A nowrap span wider than its line widens the whole page
  // (Latin runs such as "mixed-language title," did exactly that on tablets and desktops), so Latin runs, digits and spaces stay
  // plain text that wraps like any other text, and an absurdly long CJK phrase is left plain too.
  var CJK_IDEO_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
  var CJK_RUN_RE = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef\u2014\u2026\u2018\u2019\u201c\u201d]+/g;
  var MAX_NOWRAP_PHRASE = 10;
  // text -> [{ t, phrase }]: alternating CJK runs (phrase: true) and everything else (phrase: false). A run with no ideograph in it
  // (just punctuation, e.g. the "，" between two English words) is not a phrase.
  function splitCjkRuns(text) {
    var out = [], last = 0, m, push = function (t, phrase) {
      if (!t) return;
      var prev = out[out.length - 1];
      if (prev && prev.phrase === phrase && !phrase) prev.t += t; else out.push({ t: t, phrase: phrase });
    };
    CJK_RUN_RE.lastIndex = 0;
    while ((m = CJK_RUN_RE.exec(text))) {
      push(text.slice(last, m.index), false);
      push(m[0], CJK_IDEO_RE.test(m[0]));
      last = m.index + m[0].length;
    }
    push(text.slice(last), false);
    return out;
  }
  // The kinsoku glue, on the items [{ t, phrase }] of one text node (characters only move between neighbours; none is added or lost):
  // leading closing punctuation joins the item before it, trailing opening brackets join the item after it.
  function glueKinsoku(items) {
    var i, m;
    for (i = items.length - 1; i >= 1; i--) {
      m = LEADING_FORBIDDEN_RE.exec(items[i].t);
      if (!m) continue;
      items[i - 1].t += m[0];
      items[i].t = items[i].t.slice(m[0].length);
      if (!items[i].t) items.splice(i, 1);
    }
    for (i = 0; i < items.length - 1; i++) {
      m = TRAILING_FORBIDDEN_RE.exec(items[i].t);
      if (!m) continue;
      items[i + 1].t = m[0] + items[i + 1].t;
      items[i].t = items[i].t.slice(0, items[i].t.length - m[0].length);
      if (!items[i].t) { items.splice(i, 1); i--; }
    }
    return items;
  }
  // Visual fit follow-up (2026-12-20): a short digit/Latin token (4 characters at most: 5, 20, K3.1, 92%) that sits right before a CJK phrase, with or without ONE space, travels with it as one
  // nowrap unit ("5 件事", "4 小时", "20 道"). The phrase wrap alone left "二、这两天动手做的 5" / "件事（按顺序，" on two lines. Only the LAST word of a Latin run can join, and only if it is that
  // short, so a long Latin run stays plain, breakable text (the D3 fix: a long nowrap Latin run widened the page).
  var SHORT_TOKEN_TAIL_RE = /(^|\s)([A-Za-z0-9][A-Za-z0-9.%]{0,3})( ?)$/;
  // How much of a line a nowrap unit takes, in CJK characters: an ASCII character is about half as wide. A unit over MAX_NOWRAP_PHRASE would not fit a phone line and is left as plain text.
  function nowrapCost(t) { var c = 0; for (var i = 0; i < t.length; i++) c += t.charCodeAt(i) < 128 ? 0.55 : 1; return c; }
  function joinShortTokens(items) {
    for (var i = 1; i < items.length; i++) {
      var cur = items[i], prev = items[i - 1], m;
      if (!cur.phrase || prev.phrase || !(m = SHORT_TOKEN_TAIL_RE.exec(prev.t))) continue;
      var tail = m[2] + m[3];
      if (nowrapCost(tail + cur.t) > MAX_NOWRAP_PHRASE) continue;
      prev.t = prev.t.slice(0, prev.t.length - tail.length);
      cur.t = tail + cur.t;
      if (!prev.t) { items.splice(i - 1, 1); i--; }
    }
    return items;
  }
  // The pieces of one text node, in order, characters unchanged: [{ t, nowrap }] (nowrap pieces become `.h1-phrase` spans, the rest stays plain text), with .nPhrases = how many phrases the model found.
  // `parse(run)` is BudouX's parser.parse; CJK runs only go to it, so Latin, digits and spaces between them can never be cut by a phrase boundary.
  function phraseUnits(text, parse) {
    var nPhrases = 0;
    var items = splitCjkRuns(text).reduce(function (acc, it) {
      if (!it.phrase) { acc.push(it); return acc; }
      parse(it.t).forEach(function (ph) { acc.push({ t: ph, phrase: true }); nPhrases++; });
      return acc;
    }, []);
    glueKinsoku(items);
    joinShortTokens(items);
    var out = items.map(function (it) { return { t: it.t, nowrap: it.phrase && nowrapCost(it.t) <= MAX_NOWRAP_PHRASE }; });
    out.nPhrases = nPhrases;
    return out;
  }
  // Bug fix (2026-12-09, polish pass): MUST return a promise that settles only once the title's
  // own text nodes are either phrase-wrapped or deliberately left alone -- wow-signature.js's
  // openCeremony() awaits this exact promise before it runs its OWN word-splitting pass over the
  // SAME h1 (see afterRender() below). Before this fix, both passes raced: wrapCjkPhrases()'s own
  // BudouX load is async (a dynamic import), and openCeremony() was fired in the same tick,
  // itself waiting on document.fonts.ready/a 1200ms timeout -- so whichever settled first tore
  // apart the title's child nodes out from under the other. Confirmed directly (a throwaway
  // Playwright probe against the real Glean doc, reducedMotion left at its default so Signature
  // A's real motion path runs): wow-signature's wrapWords() usually wins the race and replaces
  // h1's plain-text child nodes with one `<span class="wow-word">` per character BEFORE BudouX's
  // phrase-wrap ever runs -- so when wrapCjkPhrases()'s own `.then()` callback finally runs, the
  // `node.nodeType !== 3` guard below skips every one of those (now element, not text) nodes, the
  // forEach body never executes, and `data-cjk-phrased` is still set to '1' regardless -- a
  // SILENT no-op. The title then renders as a flat sequence of individually-breakable one-
  // character boxes with no `.h1-phrase` nowrap wrapper ever applied, so the browser's own UAX#14
  // ideograph-pair break opportunity (the one BudouX exists to close off) reopens and a real
  // title breaks mid-phrase ("...公司现 / 状，...") even though every other kinsoku/quote-nowrap
  // guard in this file is intact. Returning a real promise here, and awaiting it in afterRender()
  // before calling openCeremony(), makes the two passes run in a fixed, deterministic ORDER
  // instead of racing -- BudouX's phrase spans exist (or the title is confirmed non-CJK/already
  // marked-inline) before wow-signature's wrapWords() ever looks at the same child nodes, so it
  // recurses INTO each `.h1-phrase` span (as its own comment already documents) rather than
  // finding plain text there. The extra wait is the BudouX dynamic import's own load time -- a
  // local vendor asset, already warm after the first title on the page -- not a second network
  // fetch per document.
  function wrapCjkPhrases(h1) {
    if (!h1) return Promise.resolve();
    // No CJK, or inline markup (same guard as wrapQuotedSpans -- never risk splitting a tag): mark
    // ready with nothing to do, so a caller waiting on the readiness attribute isn't left hanging.
    // (the section permalink `a.anchor` render.js appends to every h2/h3 is not inline markup: it is skipped below, so the guard must not trip on it -- it did, and no section heading was ever phrase-wrapped)
    if (!CJK_RE.test(h1.textContent) || h1.querySelector('a:not(.anchor), code, strong, em, b, i')) { h1.setAttribute('data-cjk-phrased', '1'); return Promise.resolve(); }
    return loadBudoux().then(function (parser) {
      if (h1.isConnected) {
        Array.prototype.slice.call(h1.childNodes).forEach(function (node) {
          if (node.nodeType !== 3 || !CJK_RE.test(node.nodeValue)) return; // text nodes only, and only ones with CJK left to segment (not wrapQuotedSpans' own quote span, not a plain-Latin run)
          // CJK runs only go to BudouX; Latin, digits and spaces between them stay plain text, so a Latin word can never be cut by a phrase boundary (a 4-character token before a phrase joins it: phraseUnits()).
          var units = phraseUnits(node.nodeValue, function (run) { return parser.parse(run); });
          if (units.nPhrases < 2) return; // one phrase: nothing to keep apart
          var frag = document.createDocumentFragment(), plain = '';
          var flush = function () { if (plain) { frag.appendChild(document.createTextNode(plain)); plain = ''; } };
          units.forEach(function (it) {
            if (!it.nowrap) { plain += it.t; return; } // plain text: breaks like any text (an over-long phrase must not widen the page)
            flush();
            var span = document.createElement('span');
            span.className = 'h1-phrase';
            span.textContent = it.t; // the phrase text verbatim: nothing is rewritten, characters only moved between neighbours
            frag.appendChild(span);
          });
          flush();
          node.parentNode.replaceChild(frag, node);
        });
        h1.setAttribute('data-cjk-phrased', '1');
      }
    }, function () {
      // Vendor script failed to load (offline, blocked, 404): leave the title as plain text --
      // exactly like before this fix existed -- rather than leave the reader with a half-wrapped
      // title or a thrown error.
      if (h1.isConnected) h1.setAttribute('data-cjk-phrased', '1');
    });
  }
  // The press shell's phone title band (press-default) reuses this exact phrase wrap.
  window.MDSharePhrase = { wrap: wrapCjkPhrases };
  function afterRender(c) {
    if (docMeta.accent && docMeta.accent !== 'terracotta') root.setAttribute('data-accent', docMeta.accent); else root.removeAttribute('data-accent');
    if (docMeta.titleVariant && docMeta.titleVariant !== 'auto') root.setAttribute('data-variant-title', docMeta.titleVariant); else root.removeAttribute('data-variant-title');
    if (docMeta.layout === 'wide' && !store.get('mdshare-width')) root.setAttribute('data-width', 'wide');
    var h1 = c.querySelector('h1');
    // R2 (2026-12-08, wow-restyle fix): previously gated behind an explicit titleVariant, which
    // left the common case -- no titleVariant set, the plain `.prose h1` path -- with NEITHER
    // the quote-nowrap nor the BudouX phrase-nowrap treatment, so a mixed CJK+Latin title could
    // (and did) break with a piece of CJK punctuation starting line 2. Both functions already
    // guard themselves (no-op on non-CJK/no-quote text, on inline markup, on a stale/disconnected
    // h1), so calling them unconditionally is safe for every document, variant or not.
    wrapQuotedSpans(h1);
    // Bug fix (2026-12-09): capture the promise -- Signature A (below) must not start its own
    // word-wrap on this SAME h1 until this settles (see wrapCjkPhrases()'s own comment above for
    // why racing the two silently breaks phrase integrity).
    var h1PhraseReady = wrapCjkPhrases(h1);
    // Section headings (##/###) can carry the same CJK+punctuation mix as the title -- same fix,
    // same guards, just plural. Signature A never touches h2/h3, so there is no race to order here.
    Array.prototype.forEach.call(c.querySelectorAll('h2, h3'), wrapCjkPhrases);
    var crumb = $('crumb-title'); if (crumb && h1) crumb.textContent = h1.textContent;
    if (h1) D.title = h1.textContent.trim();
    tagMorphSummary(c);
    var meta = chrome.meta || $('doc-meta');
    if (meta) {
      rebuildDocMeta();
      if (h1) h1.parentNode.insertBefore(meta, h1.nextSibling);
      var mob = chrome.mob || $('toc-mobile'); if (mob && meta.parentNode) meta.parentNode.insertBefore(mob, meta.nextSibling);
    }
    applySkin(pref('skin'));
    applyMotionLevel();
    buildToc(c);
    layoutTables(c);
    // Wow restyle preview (2026-12-08, agent/wow-restyle): Signature A, the opening choreography.
    // Optional-global hook, same pattern as MDShareBlocks/MDShareSkins -- called once per real
    // render, after the skin/motion attributes and the doc-cover/toc DOM are all settled.
    // Bug fix (2026-12-09): wait for h1PhraseReady (above) first -- see wrapCjkPhrases()'s own
    // comment for why starting this in parallel silently broke the BudouX phrase-nowrap fix on a
    // real-motion page load. `c` is read from the closure at call time, not captured early, so a
    // later rerender() before this settles still opens the ceremony on the CURRENT content (and
    // openCeremony()'s own `h1.isConnected`/`data-wow-done` guards drop a now-stale call safely).
    if (window.MDShareWow) h1PhraseReady.then(function () { window.MDShareWow.openCeremony(c); });
  }

  // ---------- Tables: widen, scroll, cards, expand, copy ----------
  // render.js measured each table (data-ideal in cell-em, data-cols, text-heavy, data-pref).
  // Here we use the real page: widen a table into free space beside the column, decide Table vs
  // Cards, and add a small toolbar. Reader choices win over the author's; nothing is persisted per
  // table, the Aa setting is.
  var tableSeq = 0;
  function tablePref() { return pref('tables'); }
  function cellPx(wrap) {
    var t = wrap.querySelector('table'); if (!t) return 15;
    return parseFloat(getComputedStyle(t).fontSize) || 15;
  }
  function chooseView(block, wrap, avail) {
    block.removeAttribute('data-auto');
    if (block.getAttribute('data-view-user')) return block.getAttribute('data-view-user');
    var g = tablePref(); if (g !== 'auto') return g;
    var author = block.getAttribute('data-pref'); if (author) return author;
    block.setAttribute('data-auto', '1');
    var cols = +wrap.getAttribute('data-cols') || 0;
    if (avail < 600 && cols >= 3 && (wrap.classList.contains('text-heavy') || cols >= 4)) return 'cards';
    return 'table';
  }
  function placeTable(block, art) {
    var wrap = block.querySelector('.table-wrap'); if (!wrap) return;
    block.style.marginLeft = block.style.marginRight = '';
    block.classList.remove('is-wide');
    var artBox = art.getBoundingClientRect(), vw = document.documentElement.clientWidth;
    var view = chooseView(block, wrap, artBox.width);
    wrap.setAttribute('data-view', view);
    setPressed(block, view);
    if (view === 'table' && !block.getAttribute('data-nested') && !block.closest('.table-overlay')) {
      var want = (+wrap.getAttribute('data-ideal') || 0) * cellPx(wrap) + 2;
      if (block.getAttribute('data-force-wide')) want = Math.max(want, vw);
      var extra = want - artBox.width;
      if (extra > 24) {
        var toc = $('toc'), side = toc && getComputedStyle(toc).display !== 'none';
        var gutter = Math.max(16, Math.min(40, vw * 0.03));
        // a floating Restyle / Reading-modes pill owns the bottom-right corner: a wide table stops short of it (the pill's width + its 22px inset + 16px air)
        var pillEl = document.querySelector('.restyle-pill, .modes-pill'), reserve = vw <= 1099 && pillEl && getComputedStyle(pillEl).display !== 'none' ? Math.round(pillEl.getBoundingClientRect().width + 38) : 0; // up to 1099 px only, the range the lane covers: a laptop has the room beside the column
        var right = Math.max(0, vw - artBox.right - gutter - reserve), left = side ? 0 : Math.max(0, artBox.left - gutter);
        var cap = Math.max(0, 1600 - artBox.width);
        extra = Math.min(extra, cap, side ? right : left + right);
        if (extra > 24) {
          var r = side ? extra : Math.min(right, extra / 2 + Math.max(0, extra / 2 - left));
          var l = side ? 0 : extra - r;
          block.style.marginRight = r > 0 ? -Math.round(r) + 'px' : ''; // r = 0: leave the stylesheet's own margin (the pills' lane) alone
          block.style.marginLeft = -Math.round(l) + 'px';
          block.classList.add('is-wide');
        }
      }
    }
    var scrolls = view === 'table' && wrap.scrollWidth > wrap.clientWidth + 2;
    // A text-heavy table that still doesn't fit (it would scroll, or some cell needs 5+ lines)
    // reads better as cards. Only when the view was chosen automatically; data tables keep scrolling.
    if (block.getAttribute('data-auto') && wrap.classList.contains('text-heavy') && !wrap.classList.contains('matrix') && !block.closest('.table-overlay') && view === 'table' && (scrolls || maxCellLines(wrap) >= 5)) {
      view = 'cards'; scrolls = false;
      wrap.setAttribute('data-view', view); setPressed(block, view);
      block.style.marginLeft = block.style.marginRight = ''; block.classList.remove('is-wide');
    }
    wrap.classList.toggle('scrolls', scrolls);
    wrap.classList.toggle('at-end', !scrolls || wrap.scrollLeft + wrap.clientWidth >= wrap.scrollWidth - 2);
  }
  function maxCellLines(wrap) {
    var worst = 0, rg = document.createRange();
    Array.prototype.forEach.call(wrap.querySelectorAll('tbody td'), function (td) {
      rg.selectNodeContents(td);
      var tops = {}, n = 0;
      Array.prototype.forEach.call(rg.getClientRects(), function (r) { var k = Math.round(r.top); if (r.width > 0 && !tops[k]) { tops[k] = 1; n++; } });
      if (n > worst) worst = n;
    });
    return worst;
  }
  function setPressed(block, view) {
    Array.prototype.forEach.call(block.querySelectorAll('.table-tools [data-view]'), function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-view') === view ? 'true' : 'false'); });
  }
  function tableTsv(t) {
    return Array.prototype.map.call(t.querySelectorAll('tr'), function (tr) {
      return Array.prototype.map.call(tr.children, function (cell) { return (cell.textContent || '').replace(/[\t\r\n]+/g, ' ').trim(); }).join('\t');
    }).join('\n');
  }
  // Small, simple tables are already easy to read; a toolbar would only be noise.
  function isSmallTable(block, wrap, t) {
    if (block.getAttribute('data-pref') || block.getAttribute('data-force-wide') || wrap.classList.contains('text-heavy')) return false;
    return (+wrap.getAttribute('data-cols') || 0) <= 3 && t.querySelectorAll('tbody tr').length <= 8;
  }
  function addTableTools(block) {
    if (block.querySelector('.table-tools')) return;
    var wrap = block.querySelector('.table-wrap'), t = wrap && wrap.querySelector('table'); if (!t) return;
    if (isSmallTable(block, wrap, t)) return;
    var id = 'tbl-' + (++tableSeq);
    wrap.id = id;
    var bar = document.createElement('div');
    bar.className = 'table-tools';
    bar.innerHTML = '<div class="seg sm" role="group" aria-label="Table view"><button type="button" data-view="table" aria-controls="' + id + '">Table</button><button type="button" data-view="cards" aria-controls="' + id + '">Cards</button></div>' +
      '<button type="button" class="tt-btn" data-act="expand" aria-controls="' + id + '" title="Open full screen">⤢ Expand</button>' +
      '<button type="button" class="tt-btn" data-act="copy" title="Copy for a spreadsheet">Copy</button>';
    var cap = block.querySelector('.table-caption');
    if (cap) { cap.parentNode.insertBefore(bar, cap.nextSibling); block.classList.add('has-caption'); } else block.insertBefore(bar, wrap);
    bar.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.getAttribute('data-view')) { var v = b.getAttribute('data-view'); withTransition(function () { block.setAttribute('data-view-user', v); placeTable(block, articleOf(block)); }); return; }
      if (b.getAttribute('data-act') === 'copy') { copyText(tableTsv(t), 'Table copied. Paste it into a spreadsheet.'); return; }
      if (b.getAttribute('data-act') === 'expand') expandTable(block);
    });
    wrap.addEventListener('scroll', function () { wrap.classList.toggle('at-end', wrap.scrollLeft + wrap.clientWidth >= wrap.scrollWidth - 2); }, { passive: true });
  }
  function articleOf(block) { return block.closest('.prose') || block.parentElement; }
  function expandTable(block) {
    var ph = document.createComment('table'), overlay = document.createElement('div');
    overlay.className = 'table-overlay';
    overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-label', 'Table');
    overlay.innerHTML = '<div class="to-bar"><span class="to-title"></span><button type="button" class="btn sm" data-act="close">Close  Esc</button></div><div class="to-body prose"></div>';
    var cap = block.querySelector('.table-caption'), h = null;
    if (!cap) { var n = block.previousElementSibling; while (n && !/^H[1-4]$/.test(n.tagName)) n = n.previousElementSibling; h = n; }
    var hText = '';
    if (h) { var hc = h.cloneNode(true); Array.prototype.forEach.call(hc.querySelectorAll('.anchor'), function (a) { a.remove(); }); hText = hc.textContent.trim(); }
    overlay.querySelector('.to-title').textContent = cap ? cap.textContent : (hText || 'Table');
    block.parentNode.insertBefore(ph, block);
    overlay.querySelector('.to-body').appendChild(block);
    document.body.appendChild(overlay);
    document.body.classList.add('overlay-open');
    var prev = block.getAttribute('data-view-user');
    block.setAttribute('data-view-user', 'table');
    placeTable(block, overlay.querySelector('.to-body'));
    function close() {
      document.removeEventListener('keydown', onKey);
      if (prev) block.setAttribute('data-view-user', prev); else block.removeAttribute('data-view-user');
      ph.parentNode.insertBefore(block, ph); ph.remove(); overlay.remove();
      document.body.classList.remove('overlay-open');
      placeTable(block, articleOf(block));
      var b = block.querySelector('[data-act="expand"]'); if (b) b.focus();
    }
    function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); close(); } }
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', function (e) { if (e.target === overlay || e.target.closest('[data-act="close"]')) close(); });
    overlay.querySelector('[data-act="close"]').focus();
  }
  var tableRO = null;
  function layoutTables(c) {
    var blocks = Array.prototype.slice.call(c.querySelectorAll('.table-block'));
    if (!blocks.length) return;
    blocks.forEach(function (b) { if (!b.getAttribute('data-nested')) addTableTools(b); });
    var run = function () { blocks.forEach(function (b) { if (b.isConnected && !b.closest('.table-overlay')) placeTable(b, articleOf(b)); }); };
    run();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(run);
    if (tableRO) tableRO.disconnect();
    if (window.ResizeObserver) { var pending = 0; tableRO = new ResizeObserver(function () { cancelAnimationFrame(pending); pending = requestAnimationFrame(run); }); tableRO.observe(c); tableRO.observe(document.documentElement); }
    layoutTables.run = run;
  }
  var spy = null;
  function buildToc(c) {
    var side = $('toc'), mob = $('toc-mobile');
    if (!side) return;
    // Headings inside blocks (compare columns, cards, tabs, callouts) are labels, not sections.
    var inBlock = function (h) { return !!h.closest('.md-compare, .md-cards, .md-tabs, .md-callout, .md-summary, .md-steps-block'); };
    var hs = Array.prototype.slice.call(c.querySelectorAll('h2, h3')).filter(function (h) { return !inBlock(h); });
    var h2s = hs.filter(function (h) { return h.tagName === 'H2'; });
    if (h2s.length < 3 && hs.length < 4) hs = hs.concat(Array.prototype.slice.call(c.querySelectorAll('h4.md-sub'))).sort(function (a, b) { return a.compareDocumentPosition(b) & 4 ? -1 : 1; });
    var show = docMeta.toc !== 'false' && (h2s.length >= 3 || (hs.length >= 4 && (c.textContent || '').length > 2500));
    side.hidden = !show; if (mob) mob.hidden = !show;
    if (spy) { spy.disconnect(); spy = null; }
    if (!show) return;
    var html = '';
    hs.forEach(function (h) {
      var label = (h.textContent || '').replace(/^#/, '').trim();
      html += '<a href="#' + h.id + '" class="' + (h.tagName === 'H2' ? 'l2' : 'l3') + '" data-id="' + h.id + '">' + label.replace(/</g, '&lt;') + '</a>';
    });
    side.innerHTML = '<div class="toc-h">Contents</div>' + html;
    if (mob) mob.querySelector('nav').innerHTML = html;
    var links = side.querySelectorAll('a');
    var vis = {};
    spy = new IntersectionObserver(function (es) {
      es.forEach(function (e) { vis[e.target.id] = e.isIntersecting ? e.boundingClientRect.top : undefined; });
      var current = null;
      for (var i = 0; i < hs.length; i++) { if (hs[i].getBoundingClientRect().top < 140) current = hs[i].id; }
      if (!current && hs[0]) current = hs[0].id;
      Array.prototype.forEach.call(links, function (a) { a.classList.toggle('on', a.getAttribute('data-id') === current); });
    }, { rootMargin: '-40px 0px -60% 0px' }); // -40px (was -80): an anchored heading now lands ~16px under the bar (60-72px from the top) and must still be inside the observed band, or the contents highlight would not move
    hs.forEach(function (h) { spy.observe(h); });
  }
  function initProgress() {
    var bar = $('progress'), top = $('to-top');
    if (!bar && !top) return;
    var tick = false, lastY = scrollY, intent = false, intentTimer = 0, wanted = false;
    // Layout change (2026-12-20, D4/D8): `.show` still means "scrolled past 900px" (what the rest of the page and its tests read). Whether the FLOATING arrow is
    // actually drawn is a second question, `html.up-wanted`: only while the reader is heading back up (and for 2.2 s after), or when the end of the page is
    // reached. Mid-page, at rest, nothing floats over the text. The arrow in the dock (loop.js) has no such rule: it covers nothing.
    function schedule() { if (!tick) { tick = true; requestAnimationFrame(upd); } }
    function upd() {
      tick = false;
      var max = document.documentElement.scrollHeight - innerHeight, y = scrollY;
      var p = max > 0 ? Math.min(1, y / max) : 0;
      if (bar) bar.style.setProperty('--p', p.toFixed(4));
      if (top) top.classList.toggle('show', y > 900);
      var du = $('dock-up'); if (du) du.classList.toggle('show', y > 900);
      if (y < lastY - 6) { intent = true; clearTimeout(intentTimer); intentTimer = setTimeout(function () { intent = false; schedule(); }, 2200); }
      else if (y > lastY + 6) { intent = false; clearTimeout(intentTimer); }
      lastY = y;
      var w = intent || (max > 0 && y >= max - 24);
      if (w !== wanted) { wanted = w; root.classList.toggle('up-wanted', w); }
    }
    addEventListener('scroll', schedule, { passive: true });
    upd();
    if (top) top.addEventListener('click', function () { scrollTo({ top: 0, behavior: root.classList.contains('motion-ok') ? 'smooth' : 'auto' }); });
  }

  // ---------- Resume where you left off (documents) ----------
  // This device remembers, per document id, the section you were in and how far down you were:
  // localStorage 'mdshare-resume' = { <id>: { h: heading id, r: 0..1, t: ms } }, newest 200 kept.
  // Reopening a document you were part-way through (10-95%, within 30 days, no #link) offers a
  // pill; it hides after 8 s or when you scroll. The page never moves by itself.
  var RESUME_KEY = 'mdshare-resume', RESUME_MAX = 200, RESUME_DAYS = 30;
  function resumeAll() {
    var raw = store.get(RESUME_KEY), all;
    try { all = raw ? JSON.parse(raw) : {}; } catch (e) { all = null; /* not ours or truncated: start over */ }
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  }
  function sectionHeads(c) {
    return Array.prototype.filter.call(c.querySelectorAll('h2[id], h3[id]'), function (h) { return !h.closest('.md-compare, .md-cards, .md-tabs, .md-callout, .md-summary, .md-steps-block'); });
  }
  function headText(h) { var x = h.cloneNode(true); Array.prototype.forEach.call(x.querySelectorAll('.anchor'), function (a) { a.remove(); }); return x.textContent.replace(/\s+/g, ' ').trim(); }
  function saveSpot() {
    var c = $('content'); if (!c || !D.id || document.body.classList.contains('editing')) return;
    var max = document.documentElement.scrollHeight - innerHeight; if (max <= 0) return;
    var h = '', hs = sectionHeads(c);
    for (var i = 0; i < hs.length && hs[i].getBoundingClientRect().top < 140; i++) h = hs[i].id;
    var all = resumeAll();
    all[D.id] = { h: h, r: Math.round(Math.min(1, Math.max(0, scrollY / max)) * 1000) / 1000, t: Date.now() };
    var ids = Object.keys(all);
    if (ids.length > RESUME_MAX) {
      ids.sort(function (a, b) { return ((all[b] && all[b].t) || 0) - ((all[a] && all[a].t) || 0); })
        .slice(RESUME_MAX).forEach(function (k) { delete all[k]; });
    }
    store.set(RESUME_KEY, JSON.stringify(all));
  }
  function initResume() {
    var c = $('content'); if (!c || !D.id) return;
    var moved = false, timer = 0;
    // Saved only once the reader has scrolled in this visit, so opening a page and leaving keeps the
    // old spot. At most once a second while scrolling, and when the page is hidden or left.
    addEventListener('scroll', function () {
      moved = true;
      if (!timer) timer = setTimeout(function () { timer = 0; saveSpot(); }, 1000);
    }, { passive: true });
    var flush = function () { if (moved) saveSpot(); };
    addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(); });
    var spot = resumeAll()[D.id];
    if (location.hash || !spot || !(spot.r > 0.1 && spot.r < 0.95) || !(Date.now() - spot.t < RESUME_DAYS * 864e5)) return;
    // After load, so the browser's own scroll restoration (reload, back) has happened first, and after
    // any finite entrance animation on a box that holds the text (the press column slides up 10px):
    // the B16 check in offerResume measures where the <h1> is, and a title measured mid-slide ends up
    // under the pill once it settles. Capped so a slow animation can never hold the offer back long.
    var settled = function () {
      var all = document.getAnimations ? document.getAnimations() : [];
      var moving = all.filter(function (a) {
        var t = a.effect && a.effect.target, end = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming().endTime : Infinity;
        return a.playState === 'running' && end !== Infinity && t && t.nodeType === 1 && t.contains(c);
      });
      if (!moving.length) return Promise.resolve();
      var cap = new Promise(function (r) { setTimeout(r, 1500); });
      return Promise.race([Promise.all(moving.map(function (a) { return a.finished.catch(function () {}); })), cap]);
    };
    var offer = function () { settled().then(function () { requestAnimationFrame(function () { offerResume(c, spot); }); }); };
    if (document.readyState === 'complete') offer(); else addEventListener('load', offer, { once: true });
  }
  function offerResume(c, spot) {
    var max = document.documentElement.scrollHeight - innerHeight; if (max <= 0) return;
    var h = spot.h ? document.getElementById(spot.h) : null;
    if (h && !c.contains(h)) h = null;
    var targetY = function () { return h ? Math.max(0, h.getBoundingClientRect().top + scrollY - 72) : spot.r * (document.documentElement.scrollHeight - innerHeight); };
    // Already there (restored by the browser) or the reader has started moving: no offer.
    if (scrollY > innerHeight * 0.5 || targetY() - scrollY < innerHeight * 0.75) return;
    var zh = c.classList.contains('cjk') || D.lang === 'zh';
    var pill = document.createElement('button');
    pill.type = 'button'; pill.className = 'resume-pill'; pill.id = 'resume-pill';
    pill.setAttribute('lang', zh ? 'zh' : 'en');
    var ic = document.createElement('span'); ic.className = 'ic'; ic.setAttribute('aria-hidden', 'true'); ic.textContent = '↓';
    var t = document.createElement('span'); t.className = 't'; t.textContent = zh ? '从上次读到的地方继续' : 'Continue where you left off';
    pill.appendChild(ic); pill.appendChild(t);
    var label = h ? headText(h) : '';
    if (label) { var s = document.createElement('span'); s.className = 'sec'; s.textContent = '\u00a0\u00b7\u00a0' + label; pill.appendChild(s); }
    var live = document.createElement('div'); live.className = 'resume'; live.setAttribute('role', 'status');
    live.appendChild(pill); document.body.appendChild(live);
    // P5 B16: at phone width a title can sit exactly where the fixed pill lands. Lift the pill to just
    // above any <h1> or press-shell title-block line ("← Shelf", the Public/Edit row, the "Document · agent"
    // kicker: all sit above the title) it would cover; if that leaves no room under the header, skip the offer.
    // Press shell: the "← Shelf" link, the kicker line and the Public/Edit/Aa row stack above the title.
    var RESUME_AVOID = 'h1, .ps-kicker, .ps-esc, .ps-col .app-header';
    var covered = function () {
      var pr = pill.getBoundingClientRect(), pTop = pr.top - 10, pBot = pr.bottom - 10; // -10: the hidden pill's slide-in offset
      return Array.prototype.find.call(document.querySelectorAll(RESUME_AVOID), function (e) {
        var b = e.getBoundingClientRect();
        return b.height > 0 && b.bottom > pTop - 4 && b.top < pBot + 4;
      });
    };
    for (var tries = 0, hit; tries < 6 && (hit = covered()); tries++) {
      pill.style.bottom = (innerHeight - hit.getBoundingClientRect().top + 12) + 'px';
      if (pill.getBoundingClientRect().top - 10 < 60) { live.remove(); return; }
    }
    if (covered()) { live.remove(); return; }
    var y0 = scrollY, hideTimer = 0;
    function hide() {
      clearTimeout(hideTimer);
      removeEventListener('scroll', onScroll); document.removeEventListener('keydown', onKey);
      pill.classList.remove('show');
      setTimeout(function () { live.remove(); }, root.classList.contains('motion-ok') ? 240 : 0);
    }
    function onScroll() { if (Math.abs(scrollY - y0) > 24) hide(); }
    function onKey(e) { if (e.key === 'Escape') hide(); }
    pill.addEventListener('click', function () {
      var y = targetY();
      hide();
      scrollTo({ top: y, behavior: root.classList.contains('motion-ok') ? 'smooth' : 'auto' });
      if (h) { if (!h.hasAttribute('tabindex')) h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
    });
    addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('keydown', onKey);
    hideTimer = setTimeout(hide, 8000);
    requestAnimationFrame(function () { pill.classList.add('show'); });
  }

  // ---------- Editing (documents) ----------
  var previewTimer = null;
  function enterEdit() {
    var ta = $('md-editor'); if (!ta) return;
    ta.value = D.content || '';
    MDShareRender.render(ta.value, $('preview-content'), { motion: false, anchors: false, idPrefix: 'pv-', owner: true });
    document.body.classList.add('editing');
    ta.focus(); ta.setSelectionRange(0, 0); ta.scrollTop = 0;
  }
  function cancelEdit() {
    if ($('md-editor').value !== (D.content || '') && !window.confirm('Discard your changes?')) return;
    document.body.classList.remove('editing');
  }
  async function saveEdit() {
    var btn = $('btn-save-edit'), next = $('md-editor').value;
    if (!next.trim()) { toast('A document can’t be empty', true); return; }
    btn.disabled = true; btn.textContent = 'Saving…';
    try {
      await api('/api/share', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: D.id, content: next }) });
      D.content = next;
      renderDoc();
      document.body.classList.remove('editing');
      toast('Saved');
    } catch (e) { toast('Save failed: ' + e.message, true); }
    btn.disabled = false; btn.textContent = 'Save';
  }
  function initEditor() {
    var ta = $('md-editor'); if (!ta) return;
    ta.addEventListener('input', function () {
      clearTimeout(previewTimer);
      previewTimer = setTimeout(function () { MDShareRender.render(ta.value, $('preview-content'), { motion: false, anchors: false, idPrefix: 'pv-', owner: true }); }, 160);
    });
    ta.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveEdit(); }
      else if (e.key === 'Escape') { cancelEdit(); }
      else if (e.key === 'Tab') { e.preventDefault(); var s = ta.selectionStart; ta.setRangeText('  ', s, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); }
    });
    $('btn-cancel').addEventListener('click', cancelEdit);
    $('btn-save-edit').addEventListener('click', saveEdit);
  }

  // ---------- Diagram page ----------
  function initDiagram() {
    var frame = $('svg-frame'); if (!frame || !window.DOMPurify) return;
    var svg = D.svg || '';
    frame.innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ['script', 'foreignObject'], FORBID_ATTR: ['onload', 'onerror', 'onclick', 'onmouseover', 'onfocus', 'onblur'] });
    var svgEl = frame.querySelector('svg'), rect = svgEl && svgEl.querySelector('rect');
    var fill = rect ? (rect.getAttribute('fill') || '').toLowerCase() : '';
    if (/^(#f|#e|white|#fff)/.test(fill)) frame.classList.add('light-bg');
    var notes = $('content');
    // L2 (adversarial review, 2026-12-03): a diagram's notes are rendered with `owner: false`
    // here, always -- regardless of D.authed (the diagram's own owner controls above still use
    // D.authed for everything else) -- because /d pages never load loop.js/question-cards.js
    // (api/_lib/diagram-page.js's scripts() list), so any :::question block in a diagram's notes
    // used to render FULL answer controls (radios, "Other…", note, Skip) with nothing wired to
    // them: a tap toggled the radio locally, there was no POST, and it was gone on reload. Diagram
    // ids aren't `mdshare_pastes` ids anyway, so a real POST would 404 even if the scripts were
    // added -- read-only is the correct behaviour here, not a missing feature. No `docEndings`
    // here either (dynamic document endings, 2026-12-06): a diagram's notes are a short caption,
    // not a document with its own reading loop -- it must never grow a synthetic fallback
    // question card or the faint "this wants:" note the real document view gets.
    if (notes && D.content) MDShareRender.render(D.content, notes, renderOpts({ owner: false }));
  }

  function boot() {
    initPrefs();
    bindPop('btn-aa', 'aa-pop');
    initOwner();
    initCopyLink();
    if (D.view === 'doc') { renderDoc(); initProgress(); initEditor(); initResume(); }
    if (D.view === 'diagram') initDiagram();
    if (/[?&]deleted=1/.test(location.search)) toast('Deleted');
  }
  window.MDShareApp = { renderDoc: renderDoc, initProgress: initProgress };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
