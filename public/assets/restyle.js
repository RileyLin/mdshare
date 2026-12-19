/* public/assets/restyle.js — "换个读法 / Restyle": the live skin switcher + one-sentence skins
 * (public/guide.md "Page settings" -> `skin`; migration 017, api/_lib/skins.js). Loaded after
 * app.js/skins.js on reader pages (/v/:id) only (api/render.js). Everything here is UI: the actual
 * skin tokens only ever reach the page through window.MDSharePrefs.previewSkin/commitSkin (app.js)
 * -> window.MDShareSkins.applyTokens (skins.js, its own regex check) — this file never touches a
 * CSS custom property directly.
 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var D = window.MDShareState || {};

  // L3 (adversarial review 2026-12-02): app.js's own already-validated shape check for "is a
  // SAVED style_meta skin actually active on this document", read lazily (never cached at module
  // load, since restyle.js's own doc comment only promises app.js loads FIRST, not that
  // window.MDSharePrefs is ready at parse time) -- reusing app.js's check instead of restyle.js
  // declaring a second copy of the same `D.styleSkin` shape guard.
  function activeDocStyleSkin() {
    return (window.MDSharePrefs && typeof window.MDSharePrefs.docStyleSkin === 'function') ? window.MDSharePrefs.docStyleSkin() : null;
  }

  // Same convention app.js's offerResume() already uses: the UI chrome follows the document's own
  // language, not a separate site-wide setting.
  function zhPage() {
    var c = $('content');
    return !!((c && c.classList.contains('cjk')) || D.lang === 'zh');
  }

  var BUILTINS = [
    { ref: 'warm', name_zh: '暖调', name_en: 'Warm', paper: '#f8f5ef', ink: '#1f1b16', accent: '#b4532a', font: "'Georgia', serif" },
    { ref: 'studio', name_zh: '工作室', name_en: 'Studio', paper: '#fdfdfb', ink: '#161615', accent: '#5b4fe6', font: "'Helvetica Neue', Arial, sans-serif" },
    { ref: 'editorial', name_zh: '刊物', name_en: 'Editorial', paper: '#f5f0e6', ink: '#1b1812', accent: '#a54a22', font: "Georgia, serif" },
    { ref: 'terminal', name_zh: '终端', name_en: 'Terminal', paper: '#0b0c0a', ink: '#e7e2cf', accent: '#e3ae55', font: "ui-monospace, monospace" },
  ];

  var CHIPS_ZH = ['GTA 6 霓虹日落', '像 Kinfolk 杂志那样安静', '80 年代 Macintosh', '宣纸水墨', 'Bloomberg 终端'];
  var CHIPS_EN = ['GTA 6 neon sunset', 'quiet, like a Kinfolk magazine', 'an 80s Macintosh', 'rice-paper ink wash', 'a Bloomberg terminal'];

  // One table, no duplication: every panel/chip/result/toast/error string the pill's own
  // language rule (zhPage()) governs, keyed zh/en. (Owner review, 2026-12-01: the panel used to
  // read English even when the pill said 换个读法 — in fact it never did once zhPage() ran before
  // build(), but this table is kept single-source so that can never drift again.)
  function strings(zh) {
    return {
      pill: zh ? '换个读法' : 'Restyle',
      panelTitle: zh ? '换个读法' : 'Restyle',
      mine: zh ? '我的皮肤' : 'My skins',
      use: zh ? '用这个' : 'Use this',
      placeholder: zh ? '一句话描述你想要的感觉…' : 'Describe the feeling in one sentence…',
      generate: zh ? '生成' : 'Generate',
      stages: zh ? ['调色…', '挑字体…', '排版…'] : ['Mixing colours…', 'Picking fonts…', 'Laying it out…'],
      keep: zh ? '保留' : 'Keep',
      again: zh ? '再来一个' : 'Try another',
      undo: zh ? '撤销' : 'Undo',
      close: zh ? '关闭' : 'Close',
      preview: zh ? '预览' : 'Preview',
      applied: function (name) { return (zh ? '已换成 ' + name + ' · ' : 'Switched to ' + name + ' · ') ; },
      saved: zh ? '已存进我的皮肤' : 'Saved to My skins',
      deleted: zh ? '已删除' : 'Deleted',
      signIn: zh ? '登录后才能生成你自己的皮肤' : 'Sign in to generate your own skin',
      quota429: zh ? '今天生成次数用完了，明天再试试' : "You've used today's generations — try again tomorrow",
      timeout: zh ? '设计模型响应太慢，再试一次？' : 'The design model timed out — try again?',
      offline: zh ? '暂时连不上设计模型' : 'Could not reach the design model right now',
      modelErr: zh ? '设计模型出了点问题，再试一次？' : 'The design model had a problem — try again?',
      deleteTitle: zh ? '删除' : 'Delete',
    };
  }

  // ---------- Custom-skin swatch helper: build the node with DOM APIs only, never innerHTML -----
  // Review fixes (2026-12-01, HIGH-1): c.paper/c.ink/c.accent/c.font for a custom skin come from
  // the skinlist/skin-generate response; the server now re-sanitises them on the way out too
  // (api/_lib/skins.js toApi()/sanitizeStoredCss()), but this file checks them AGAIN,
  // independently, before they ever reach a style property — the same "second regex check" the
  // brief asks for everywhere a custom skin's values reach the page (skins.js applyTokens()).
  // Anything that doesn't match falls back to the warm built-in's own swatch colours, never
  // trusts a value just because the server currently guarantees it. No innerHTML/outerHTML/
  // insertAdjacentHTML anywhere in this file (scripts/check-invariants.mjs "restyle-no-raw-html").
  var SAFE_HEX = (window.MDShareSkins && window.MDShareSkins.SAFE_HEX) || /^#[0-9a-f]{6}$/i;
  var SAFE_FONT_STACKS = (window.MDShareSkins && window.MDShareSkins.SAFE_FONT_STACKS) || [];
  function buildSwatch(paper, ink, accent, font) {
    var fallback = BUILTINS[0]; // warm: always a safe, local, hard-coded literal
    var builtinFonts = BUILTINS.map(function (b) { return b.font; });
    var p = (typeof paper === 'string' && SAFE_HEX.test(paper)) ? paper : fallback.paper;
    var ik = (typeof ink === 'string' && SAFE_HEX.test(ink)) ? ink : fallback.ink;
    var ac = (typeof accent === 'string' && SAFE_HEX.test(accent)) ? accent : fallback.accent;
    var fn = (typeof font === 'string' && (SAFE_FONT_STACKS.indexOf(font) > -1 || builtinFonts.indexOf(font) > -1)) ? font : fallback.font;
    var span = document.createElement('span');
    span.className = 'rs-swatch';
    span.style.setProperty('background', p);
    var i = document.createElement('i');
    i.style.setProperty('background', ac);
    span.appendChild(i);
    var b = document.createElement('b');
    b.style.setProperty('color', ik);
    b.style.setProperty('font-family', fn);
    b.textContent = 'Aa 文';
    span.appendChild(b);
    return span;
  }

  // ---------- Build the pill + panel once (idempotent: afterRender may call init() again) ------
  var built = false, panel, pill, rail, S;
  var customSkins = null; // fetched lazily, null until the panel has opened once
  var beforeOpen = null; // { ref, extra } to revert to on Esc/outside/close
  var selected = null; // { ref, extra } currently previewed
  var genSeq = 0; // guards a stale generate response from a previous 再来一个/prompt

  // Tiny DOM-builder helper (review fixes 2026-12-01, HIGH-1): every dynamic node in this file is
  // built this way, never via innerHTML — attrs.text sets textContent (always escaped by the DOM,
  // never parsed as markup), kids are appended as real nodes.
  function ce(tag, attrs, kids) {
    var e = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      if (k === 'text') e.textContent = attrs[k];
      else if (k === 'className') e.className = attrs[k];
      else e.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (kid) { if (kid) e.appendChild(kid); });
    return e;
  }

  function build() {
    if (built || !$('content')) return;
    built = true;
    S = strings(zhPage());

    pill = ce('button', {
      type: 'button', className: 'restyle-pill', id: 'restyle-pill',
      'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'restyle-panel',
    }, [
      ce('span', { className: 'ic', 'aria-hidden': 'true', text: '✨' }),
      ce('span', { className: 't', text: S.pill }),
    ]);
    document.body.appendChild(pill);

    var closeBtn = ce('button', { className: 'btn icon ghost', id: 'restyle-close', type: 'button', 'aria-label': S.close, text: '✕' });
    var head = ce('div', { className: 'rs-head' }, [
      ce('span', { className: 'rs-title', text: S.panelTitle }),
      closeBtn,
    ]);

    var railWrap = ce('div', { className: 'rs-rail-wrap' }, [
      ce('div', { className: 'rs-rail', id: 'restyle-rail', role: 'listbox', 'aria-label': 'Skins' }),
    ]);
    var useBtn = ce('button', { className: 'btn primary', id: 'restyle-use', type: 'button', text: S.use });
    var input = ce('input', { type: 'text', id: 'restyle-input', maxlength: '200', placeholder: S.placeholder, 'aria-label': S.placeholder });
    var genSubmit = ce('button', { className: 'btn primary', type: 'submit', text: S.generate });
    var inputRow = ce('div', { className: 'rs-input-row' }, [input, genSubmit]);
    var chips = ce('div', { className: 'rs-chips', id: 'restyle-chips' });
    var form = ce('form', { className: 'rs-form', id: 'restyle-form' }, [inputRow, chips]);

    // The wait "as part of the show" (SPEC B): a few candidate-palette swatches (the real
    // built-in accents, not decorative colour — restyle.js is the only module that knows them —
    // hard-coded local literals, but still set through style.setProperty, never a style string)
    // with a shimmer sweep, staged status text, and a small step indicator — never a bare
    // spinner. All of it (the swatch marquee + shimmer) is gated off under prefers-reduced-motion
    // by CSS (html.motion-ok); the text still advances either way.
    var genSwatches = ce('div', { className: 'rs-gen-swatches', id: 'restyle-gen-swatches', 'aria-hidden': 'true' },
      BUILTINS.map(function (b) {
        var s = ce('s', {});
        s.style.setProperty('background', b.accent);
        var i = ce('i', {}, [s]);
        i.style.setProperty('background', b.paper);
        return i;
      })
    );
    var stageEl = ce('p', { className: 'rs-stage', id: 'restyle-stage' });
    var stageDots = ce('div', { className: 'rs-stage-dots', id: 'restyle-stage-dots', 'aria-hidden': 'true' }, [ce('span'), ce('span'), ce('span')]);
    var generatingBox = ce('div', { className: 'rs-generating', id: 'restyle-generating', role: 'status', 'aria-live': 'polite' }, [genSwatches, stageEl, stageDots]);
    generatingBox.hidden = true;

    var resultName = ce('p', { className: 'rs-result-name', id: 'restyle-result-name' });
    var resultWhy = ce('p', { className: 'rs-result-why', id: 'restyle-result-why' });
    var againBtn = ce('button', { className: 'btn', id: 'restyle-again', type: 'button', text: S.again });
    var undoBtn = ce('button', { className: 'btn', id: 'restyle-undo-result', type: 'button', text: S.undo });
    var keepBtn = ce('button', { className: 'btn primary', id: 'restyle-keep', type: 'button', text: S.keep });
    var resultActions = ce('div', { className: 'rs-result-actions' }, [againBtn, undoBtn, keepBtn]);
    var resultBox = ce('div', { className: 'rs-result', id: 'restyle-result' }, [resultName, resultWhy, resultActions]);
    resultBox.hidden = true;

    var errorP = ce('p', { className: 'rs-error', id: 'restyle-error', role: 'alert' });
    errorP.hidden = true;

    var body = ce('div', { className: 'rs-body' }, [railWrap, useBtn, form, generatingBox, resultBox, errorP]);

    panel = ce('div', {
      className: 'restyle-panel', id: 'restyle-panel',
      role: 'dialog', 'aria-modal': 'false', 'aria-label': S.panelTitle,
    }, [head, body]);
    panel.hidden = true;
    document.body.appendChild(panel);
    rail = $('restyle-rail');

    (zhPage() ? CHIPS_ZH : CHIPS_EN).forEach(function (c) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'rs-chip'; b.textContent = c;
      b.addEventListener('click', function () { $('restyle-input').value = c; $('restyle-input').focus(); });
      chips.appendChild(b);
    });

    renderRail();
    bind();
  }

  function cardsList() {
    var list = BUILTINS.map(function (b) { return { ref: b.ref, extra: null, name: zhPage() ? b.name_zh : b.name_en, paper: b.paper, ink: b.ink, accent: b.accent, font: b.font }; });
    // L3 (adversarial review 2026-12-02): when a SAVED style_meta skin is actually driving the
    // page right now (Auto, the default -- no reader override), the rail needs a card that
    // actually represents it: before this fix, Auto resolved to whichever BUILT-IN base happened
    // to share the skin's `base` field (resolvedAutoRef() below reads data-skin, which the saved
    // skin's structural base sets) and silently mislabeled the owner's exact custom colours as
    // that plain built-in. This card sits at the very front, uses ref 'auto' (so sameRef() below
    // matches it regardless of `extra`, and "Use this" on it commits 'auto' -- a true no-op that
    // can never drop the owner's colours, unlike committing the built-in base it used to be
    // mislabeled as).
    var docSkin = activeDocStyleSkin();
    if (docSkin && docSkin.css) {
      list.unshift({
        ref: 'auto', extra: null, auto: true,
        name: zhPage() ? '自动（本文档的皮肤）' : 'Auto (this document’s skin)',
        paper: docSkin.css.paper, ink: docSkin.css.ink, accent: docSkin.css.accent, font: docSkin.css.serif,
      });
    }
    // A pending (not-yet-kept) generated result rides at the FRONT of the custom group, for as
    // long as it exists — browsing other cards and coming back to it still works, exactly like a
    // saved skin, until 撤销/再来一个/保留 replaces or clears it (owner review, 2026-12-01: before
    // this a generated skin was never a card at all, so nothing in the rail ever reflected it —
    // it just kept showing whichever built-in card was selected before generating).
    if (pendingResult) {
      list.push({ ref: 'custom', extra: pendingResult, name: pendingResult.name, paper: pendingResult.css.paper, ink: pendingResult.css.ink, accent: pendingResult.css.accent, font: pendingResult.css.serif, id: pendingResult.id || null, draft: true });
    }
    (customSkins || []).forEach(function (s) {
      list.push({ ref: 'custom', extra: s, name: s.name, paper: s.css.paper, ink: s.css.ink, accent: s.css.accent, font: s.css.serif, id: s.id });
    });
    return list;
  }

  function sameRef(a, b) {
    if (!a || !b) return a === b;
    if (a.ref !== b.ref) return false;
    if (a.ref !== 'custom') return true;
    if (a.extra === b.extra) return true; // the common case: the exact object this session made
    return !!(a.extra && b.extra && a.extra.id != null && a.extra.id === b.extra.id); // across a re-fetch
  }

  // Index of the first custom-group card (the 4 builtins never change count, but L3's "Auto (this
  // document's skin)" card, when present, adds one more non-custom card ahead of them) — used to
  // drop the "我的皮肤" separator only once there is at least one custom/draft card to introduce.
  function customStart() { return BUILTINS.length + (activeDocStyleSkin() ? 1 : 0); }

  function renderRail() {
    while (rail.firstChild) rail.removeChild(rail.firstChild);
    var list = cardsList();
    list.forEach(function (c, i) {
      if (i === customStart() && list.length > customStart()) {
        var sep = document.createElement('span');
        sep.className = 'rs-rail-sep'; sep.setAttribute('role', 'separator'); sep.setAttribute('aria-label', S.mine);
        rail.appendChild(sep);
      }
      var btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'rs-card' + (c.draft ? ' rs-draft' : ''); btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', sameRef(selected, { ref: c.ref, extra: c.extra }) ? 'true' : 'false');
      btn.dataset.idx = String(i);
      btn.appendChild(buildSwatch(c.paper, c.ink, c.accent, c.font));
      if (c.draft) {
        var badge = document.createElement('span'); badge.className = 'rs-badge'; badge.textContent = S.preview;
        btn.appendChild(badge);
      }
      var nameSpan = document.createElement('span'); nameSpan.className = 'rs-name'; nameSpan.textContent = c.name;
      btn.appendChild(nameSpan);
      if (c.ref === 'custom' && !c.draft) {
        var del = document.createElement('button');
        del.type = 'button'; del.className = 'rs-del'; del.title = S.deleteTitle; del.setAttribute('aria-label', S.deleteTitle); del.textContent = '×';
        del.addEventListener('click', function (e) { e.stopPropagation(); removeSkin(c.id); });
        btn.appendChild(del);
      }
      btn.addEventListener('click', function () { previewCard(i); });
      rail.appendChild(btn);
    });
  }

  // ---------- Live preview (tap / arrow / swipe) — never persists until "Use this" ----------
  function previewCard(i) {
    var list = cardsList();
    var c = list[i]; if (!c) return;
    selected = { ref: c.ref, extra: c.extra };
    highlightSelected();
    window.MDSharePrefs.previewSkin(c.ref, c.extra);
    hideResult();
  }
  function highlightSelected() {
    Array.prototype.forEach.call(rail.querySelectorAll('.rs-card'), function (b) {
      b.setAttribute('aria-selected', sameRef(selected, cardsList()[Number(b.dataset.idx)]) ? 'true' : 'false');
    });
  }
  function selectedIndex() {
    var list = cardsList();
    for (var i = 0; i < list.length; i++) if (sameRef(selected, { ref: list[i].ref, extra: list[i].extra })) return i;
    return 0;
  }
  // The rail's last card used to sit flush against the panel edge with nothing to signal more
  // content was scrollable (owner review, 2026-12-01) — scrollIntoView keeps whichever card is
  // selected clear of both edges; the CSS fade (.rs-rail-wrap::after) handles the resting state.
  function scrollSelectedIntoView() {
    var el = rail.querySelectorAll('.rs-card')[selectedIndex()];
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function stepCard(delta) {
    var list = cardsList();
    var i = Math.min(list.length - 1, Math.max(0, selectedIndex() + delta));
    previewCard(i);
    scrollSelectedIntoView();
  }

  // ---------- Open / close ----------
  function isOpen() { return panel && !panel.hidden; }
  function openPanel() {
    if (isOpen()) return;
    build();
    beforeOpen = window.MDSharePrefs.currentSkin();
    // L3 (adversarial review 2026-12-02): Auto only resolves to a mislabeled built-in base
    // (resolvedAutoRef()) when there is no ACTUAL saved-skin card to represent it instead -- see
    // cardsList()'s "Auto (this document's skin)" card above, which this keeps `selected`
    // pointing at.
    selected = { ref: beforeOpen.ref === 'auto' ? (activeDocStyleSkin() ? 'auto' : resolvedAutoRef()) : beforeOpen.ref, extra: beforeOpen.extra };
    renderRail();
    panel.hidden = false;
    requestAnimationFrame(function () { panel.classList.add('open'); });
    pill.setAttribute('aria-expanded', 'true');
    if (customSkins === null) fetchSkinList();
    document.addEventListener('keydown', onKeydown);
    document.addEventListener('click', onDocClick, true);
    scheduleDodge();
  }
  function resolvedAutoRef() {
    // Auto never means a custom skin; it's whichever built-in is actually showing right now.
    var skin = document.documentElement.getAttribute('data-skin');
    return skin || 'warm';
  }
  function closePanel(revert) {
    if (!isOpen()) return;
    panel.classList.remove('open');
    pill.setAttribute('aria-expanded', 'false');
    document.removeEventListener('keydown', onKeydown);
    document.removeEventListener('click', onDocClick, true);
    if (revert && beforeOpen) window.MDSharePrefs.previewSkin(beforeOpen.ref, beforeOpen.extra);
    var done = function () { panel.hidden = true; scheduleDodge(); };
    if (document.documentElement.classList.contains('motion-ok')) setTimeout(done, 180); else done();
  }
  function onDocClick(e) {
    if (panel.contains(e.target) || pill.contains(e.target)) return;
    closePanel(true);
  }
  function onKeydown(e) {
    if (e.key === 'Escape') { closePanel(true); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); stepCard(1); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); stepCard(-1); return; }
  }

  // ---------- Swipe (phone): left/right across the rail steps through cards ----------
  function bindSwipe(el) {
    var x0 = null, y0 = null;
    el.addEventListener('touchstart', function (e) { var t = e.touches[0]; x0 = t.clientX; y0 = t.clientY; }, { passive: true });
    el.addEventListener('touchend', function (e) {
      if (x0 === null) return;
      var t = e.changedTouches[0], dx = t.clientX - x0, dy = t.clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) stepCard(dx < 0 ? 1 : -1);
    }, { passive: true });
  }

  // ---------- "Use this" commits whatever is currently previewed ----------
  function useSelected() {
    if (!selected) return;
    var list = cardsList(), c = list[selectedIndex()];
    var prev = beforeOpen; // what was active before this panel session (the toast's "撤销")
    window.MDSharePrefs.commitSkin(selected.ref, selected.extra);
    beforeOpen = { ref: selected.ref, extra: selected.extra };
    closePanel(false);
    window.MDShareToast(S.applied(c ? c.name : ''), false, {
      label: S.undo,
      onClick: function () { window.MDSharePrefs.commitSkin(prev.ref, prev.extra); beforeOpen = prev; },
    });
  }

  // ---------- The one-sentence flow ----------
  function api(action, opts) {
    opts = opts || {};
    return fetch('/api/doc?action=' + action, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
    });
  }
  function fetchSkinList() {
    api('skinlist').then(function (r) {
      customSkins = (r.ok && r.body && Array.isArray(r.body.skins)) ? r.body.skins : [];
      if (isOpen()) renderRail();
    }).catch(function () { customSkins = []; });
  }
  function showError(msg) {
    hideGenerating();
    var e = $('restyle-error'); e.textContent = msg; e.hidden = false;
  }
  function hideError() { var e = $('restyle-error'); e.hidden = true; }
  function hideResult() { $('restyle-result').hidden = true; }
  var stageTimer = null, swatchTimer = null;
  function showGenerating() {
    hideError(); hideResult();
    document.documentElement.setAttribute('data-restyle-generating', '1');
    var g = $('restyle-generating'), stageEl = $('restyle-stage');
    g.hidden = false;
    var stages = S.stages, i = 0;
    stageEl.textContent = stages[0];
    setStageDot(0);
    setActiveSwatch(0);
    clearInterval(stageTimer);
    stageTimer = setInterval(function () { i = (i + 1) % stages.length; stageEl.textContent = stages[i]; setStageDot(i); }, 1300);
    clearInterval(swatchTimer);
    // The candidate-palette marquee only runs under motion-ok; reduced motion gets one calm,
    // static swatch lit (never a continuously running animation) while the stage text still
    // advances on its own (text is not motion, SPEC 1's "static, calm version").
    if (document.documentElement.classList.contains('motion-ok')) {
      var j = 0;
      swatchTimer = setInterval(function () { j = (j + 1) % BUILTINS.length; setActiveSwatch(j); }, 480);
    }
  }
  function hideGenerating() {
    clearInterval(stageTimer); stageTimer = null;
    clearInterval(swatchTimer); swatchTimer = null;
    document.documentElement.removeAttribute('data-restyle-generating');
    $('restyle-generating').hidden = true;
  }
  function setStageDot(i) {
    var dots = $('restyle-stage-dots'); if (!dots) return;
    Array.prototype.forEach.call(dots.children, function (d, idx) { d.classList.toggle('on', idx === i); });
  }
  function setActiveSwatch(i) {
    var sw = $('restyle-gen-swatches'); if (!sw) return;
    Array.prototype.forEach.call(sw.children, function (d, idx) { d.classList.toggle('active', idx === i); });
  }
  var lastPrompt = '', variation = 0, pendingResult = null, beforeGenerate = null;
  function generate(prompt) {
    prompt = (prompt || $('restyle-input').value || '').trim();
    if (!prompt) return;
    lastPrompt = prompt; variation = 0;
    // The card the panel was actually previewing (not the last *committed* skin — owner review,
    // 2026-12-01: 撤销 must land back on whatever was live when "生成" was pressed, which on an
    // untouched-but-browsed panel is a different thing than the stored preference).
    beforeGenerate = selected ? { ref: selected.ref, extra: selected.extra } : window.MDSharePrefs.currentSkin();
    runGenerate();
  }
  function again() { variation += 1; runGenerate(); }
  function runGenerate() {
    var seq = ++genSeq;
    showGenerating();
    var base = document.documentElement.getAttribute('data-skin') || 'warm';
    api('skingenerate', { method: 'POST', body: { prompt: lastPrompt, base: base, variation: variation || undefined } }).then(function (r) {
      if (seq !== genSeq) return; // a newer request already answered
      hideGenerating();
      if (!r.ok) {
        if (r.status === 401) return showError(S.signIn);
        if (r.status === 429) return showError(S.quota429);
        if (r.body && r.body.kind === 'timeout') return showError(S.timeout);
        if (r.body && r.body.kind === 'offline') return showError(S.offline);
        return showError((r.body && r.body.error) || S.modelErr);
      }
      pendingResult = r.body;
      selected = { ref: 'custom', extra: pendingResult };
      // The generated skin is a real card now, at the front of 我的皮肤, selected and scrolled
      // into view — not just a live preview nobody can see reflected in the rail (the owner
      // review's main finding: the rail used to keep highlighting whichever built-in was active
      // before generating).
      renderRail();
      scrollSelectedIntoView();
      window.MDSharePrefs.previewSkin('custom', pendingResult);
      $('restyle-result-name').textContent = pendingResult.name || '';
      $('restyle-result-why').textContent = pendingResult.why || '';
      $('restyle-result').hidden = false;
    }, function () { if (seq === genSeq) showError(S.offline); });
  }
  function keepResult() {
    if (!pendingResult) return;
    api('skinsave', { method: 'POST', body: { name: pendingResult.name, prompt: lastPrompt, tokens: pendingResult } }).then(function (r) {
      if (!r.ok) return showError((r.body && r.body.error) || S.modelErr);
      var saved = r.body.skin;
      pendingResult = null; // the draft card's job is done; `saved` is the real card now
      customSkins = [saved].concat(customSkins || []);
      selected = { ref: 'custom', extra: saved };
      beforeOpen = selected;
      window.MDSharePrefs.commitSkin('custom', saved);
      hideResult();
      renderRail();
      scrollSelectedIntoView();
      closePanel(false);
      window.MDShareToast(S.saved, false, null);
    });
  }
  function undoResult() {
    hideResult(); hideError();
    var back = beforeGenerate;
    pendingResult = null;
    if (back) {
      window.MDSharePrefs.previewSkin(back.ref, back.extra);
      selected = back;
    }
    // Not just a re-tag of the existing buttons: the draft card itself must disappear from the
    // DOM (cardsList() drops it once pendingResult is null), and the previously-active card is
    // the one that should end up selected and back in view.
    renderRail();
    scrollSelectedIntoView();
  }
  function removeSkin(id) {
    api('skindelete', { method: 'POST', body: { id: id } }).then(function (r) {
      if (!r.ok) return;
      customSkins = (customSkins || []).filter(function (s) { return s.id !== id; });
      if (selected && selected.extra && selected.extra.id === id) { selected = { ref: 'warm', extra: null }; window.MDSharePrefs.previewSkin('warm'); }
      if (beforeOpen && beforeOpen.extra && beforeOpen.extra.id === id) { beforeOpen = { ref: 'warm', extra: null }; window.MDSharePrefs.commitSkin('warm'); }
      renderRail();
      window.MDShareToast(S.deleted, false, null);
    });
  }

  function bind() {
    pill.addEventListener('click', function () { if (isOpen()) closePanel(true); else openPanel(); });
    $('restyle-close').addEventListener('click', function () { closePanel(true); });
    $('restyle-use').addEventListener('click', useSelected);
    $('restyle-form').addEventListener('submit', function (e) { e.preventDefault(); generate(); });
    $('restyle-again').addEventListener('click', again);
    $('restyle-undo-result').addEventListener('click', undoResult);
    $('restyle-keep').addEventListener('click', keepResult);
    bindSwipe(panel);
  }

  // ---------- Global "S" shortcut (ignored while typing or editing a document) ----------
  document.addEventListener('keydown', function (e) {
    if (e.key !== 's' && e.key !== 'S') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var a = document.activeElement;
    if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) return;
    if (document.body.classList.contains('editing')) return;
    if (!$('content')) return;
    e.preventDefault();
    if (isOpen()) closePanel(true); else openPanel();
  });

  // The Aa menu's "Restyle…" link (api/_lib/ui.js aaControl()): close the popover, open the panel.
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('#aa-restyle-link');
    if (!a) return;
    e.preventDefault();
    if (window.MDSharePop) window.MDSharePop.close();
    openPanel();
  });

  // N4 (P5 retest 2): on a phone the document's own H1 can land in the bottom-right band of the
  // first screen (tall cover), right under this fixed pill, and the pill hid its last character.
  // The pill keeps its place, id and click handler; it only steps aside (class `rs-dodge`,
  // mdshare.css) while the real text boxes of an H1 are under its box, and returns as soon as the
  // heading scrolls away. Never while the panel is open or the pill has keyboard focus (:focus-visible; a tap/click focus does not count).
  var DODGE_GAP = 6;
  function h1UnderPill() {
    var p = pill.getBoundingClientRect();
    if (!p.width || !p.height) return false;
    var heads = document.querySelectorAll('h1');
    for (var i = 0; i < heads.length; i++) {
      var walker = document.createTreeWalker(heads[i], NodeFilter.SHOW_TEXT);
      var range = document.createRange();
      for (var n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!/\S/.test(n.nodeValue)) continue;
        range.selectNodeContents(n);
        var rects = range.getClientRects();
        for (var k = 0; k < rects.length; k++) {
          var b = rects[k];
          if (b.width > 0 && b.height > 0 && b.right > p.left - DODGE_GAP && b.left < p.right + DODGE_GAP &&
              b.bottom > p.top - DODGE_GAP && b.top < p.bottom + DODGE_GAP) return true;
        }
      }
    }
    return false;
  }
  function updateDodge() {
    if (!pill) return;
    var off = !isOpen() && !pill.matches(':focus-visible') && h1UnderPill();
    if (pill.classList.contains('rs-dodge') !== off) pill.classList.toggle('rs-dodge', off);
  }
  var dodgeQueued = false;
  function scheduleDodge() {
    if (dodgeQueued) return;
    dodgeQueued = true;
    requestAnimationFrame(function () { dodgeQueued = false; updateDodge(); });
  }
  function watchHeadlines() {
    window.addEventListener('scroll', scheduleDodge, { passive: true });
    window.addEventListener('resize', scheduleDodge);
    window.addEventListener('load', scheduleDodge);
    document.addEventListener('load', scheduleDodge, true); // images (the cover) change where the H1 sits
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(scheduleDodge);
    var c = $('content');
    if (c && window.MutationObserver) new MutationObserver(scheduleDodge).observe(c, { childList: true, subtree: true });
    scheduleDodge();
  }

  function init() { build(); if (pill) watchHeadlines(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
