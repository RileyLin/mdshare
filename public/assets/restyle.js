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

  function strings(zh) {
    return {
      pill: zh ? '换个读法' : 'Restyle',
      panelTitle: zh ? '换个读法' : 'Restyle',
      mine: zh ? '我的皮肤' : 'My skins',
      add: zh ? '＋ 一句话做一个' : '+ one sentence',
      use: zh ? '用这个' : 'Use this',
      placeholder: zh ? '一句话描述你想要的感觉…' : 'Describe the feeling in one sentence…',
      generate: zh ? '生成' : 'Generate',
      stages: zh ? ['调色…', '挑字体…', '排版…'] : ['Mixing colours…', 'Picking fonts…', 'Laying it out…'],
      keep: zh ? '保留' : 'Keep',
      again: zh ? '再来一个' : 'Try another',
      undo: zh ? '撤销' : 'Undo',
      close: zh ? '关闭' : 'Close',
      applied: function (name) { return (zh ? '已换成 ' + name + ' · ' : 'Switched to ' + name + ' · ') ; },
      saved: zh ? '已保存到「我的皮肤」' : 'Saved to My skins',
      deleted: zh ? '已删除' : 'Deleted',
      signIn: zh ? '登录后才能生成你自己的皮肤' : 'Sign in to generate your own skin',
      quota429: zh ? '今天生成次数用完了，明天再试试' : "You've used today's generations — try again tomorrow",
      timeout: zh ? '设计模型响应太慢，再试一次？' : 'The design model timed out — try again?',
      offline: zh ? '暂时连不上设计模型' : 'Could not reach the design model right now',
      modelErr: zh ? '设计模型出了点问题，再试一次？' : 'The design model had a problem — try again?',
      deleteTitle: zh ? '删除' : 'Delete',
    };
  }

  // ---------- Custom-skin swatch helper: real hex values already resolved server-side ----------
  function swatchHtml(paper, ink, accent, font) {
    return '<span class="rs-swatch" style="background:' + paper + '"><i style="background:' + accent + '"></i><b style="color:' + ink + ';font-family:' + font.replace(/"/g, '') + '">Aa 文</b></span>';
  }

  // ---------- Build the pill + panel once (idempotent: afterRender may call init() again) ------
  var built = false, panel, pill, rail, S;
  var customSkins = null; // fetched lazily, null until the panel has opened once
  var beforeOpen = null; // { ref, extra } to revert to on Esc/outside/close
  var selected = null; // { ref, extra } currently previewed
  var genSeq = 0; // guards a stale generate response from a previous 再来一个/prompt

  function build() {
    if (built || !$('content')) return;
    built = true;
    S = strings(zhPage());

    pill = document.createElement('button');
    pill.type = 'button'; pill.className = 'restyle-pill'; pill.id = 'restyle-pill';
    pill.setAttribute('aria-haspopup', 'dialog'); pill.setAttribute('aria-expanded', 'false'); pill.setAttribute('aria-controls', 'restyle-panel');
    pill.innerHTML = '<span class="ic" aria-hidden="true">✨</span><span class="t">' + S.pill + '</span>';
    document.body.appendChild(pill);

    panel = document.createElement('div');
    panel.className = 'restyle-panel'; panel.id = 'restyle-panel';
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'false'); panel.setAttribute('aria-label', S.panelTitle);
    panel.hidden = true;
    panel.innerHTML =
      '<div class="rs-head"><span class="rs-title">' + S.panelTitle + '</span><button class="btn icon ghost" id="restyle-close" type="button" aria-label="' + S.close + '">✕</button></div>' +
      '<div class="rs-body">' +
        '<div class="rs-rail" id="restyle-rail" role="listbox" aria-label="Skins"></div>' +
        '<button class="btn primary" id="restyle-use" type="button">' + S.use + '</button>' +
        '<form class="rs-form" id="restyle-form">' +
          '<div class="rs-input-row"><input type="text" id="restyle-input" maxlength="200" placeholder="' + S.placeholder + '" aria-label="' + S.placeholder + '"><button class="btn primary" type="submit">' + S.generate + '</button></div>' +
          '<div class="rs-chips" id="restyle-chips"></div>' +
        '</form>' +
        '<div class="rs-generating" id="restyle-generating" hidden role="status" aria-live="polite"><p class="rs-stage" id="restyle-stage"></p></div>' +
        '<div class="rs-result" id="restyle-result" hidden>' +
          '<p class="rs-result-name" id="restyle-result-name"></p>' +
          '<p class="rs-result-why" id="restyle-result-why"></p>' +
          '<div class="rs-result-actions">' +
            '<button class="btn" id="restyle-again" type="button">' + S.again + '</button>' +
            '<button class="btn" id="restyle-undo-result" type="button">' + S.undo + '</button>' +
            '<button class="btn primary" id="restyle-keep" type="button">' + S.keep + '</button>' +
          '</div>' +
        '</div>' +
        '<p class="rs-error" id="restyle-error" hidden role="alert"></p>' +
      '</div>';
    document.body.appendChild(panel);
    rail = $('restyle-rail');

    var chips = $('restyle-chips');
    (zhPage() ? CHIPS_ZH : CHIPS_EN).forEach(function (c) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'rs-chip'; b.textContent = c;
      b.addEventListener('click', function () { $('restyle-input').value = c; generate(c); });
      chips.appendChild(b);
    });

    renderRail();
    bind();
  }

  function cardsList() {
    var list = BUILTINS.map(function (b) { return { ref: b.ref, extra: null, name: zhPage() ? b.name_zh : b.name_en, paper: b.paper, ink: b.ink, accent: b.accent, font: b.font }; });
    (customSkins || []).forEach(function (s) {
      list.push({ ref: 'custom', extra: s, name: s.name, paper: s.css.paper, ink: s.css.ink, accent: s.css.accent, font: s.css.serif, id: s.id });
    });
    return list;
  }

  function sameRef(a, b) {
    if (!a || !b) return a === b;
    if (a.ref !== b.ref) return false;
    if (a.ref !== 'custom') return true;
    return a.extra && b.extra && a.extra.id === b.extra.id;
  }

  function renderRail() {
    rail.innerHTML = '';
    var list = cardsList();
    list.forEach(function (c, i) {
      var btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'rs-card'; btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', sameRef(selected, { ref: c.ref, extra: c.extra }) ? 'true' : 'false');
      btn.dataset.idx = String(i);
      btn.innerHTML = swatchHtml(c.paper, c.ink, c.accent, c.font) + '<span class="rs-name">' + escText(c.name) + '</span>';
      if (c.ref === 'custom') {
        var del = document.createElement('button');
        del.type = 'button'; del.className = 'rs-del'; del.title = S.deleteTitle; del.setAttribute('aria-label', S.deleteTitle); del.textContent = '×';
        del.addEventListener('click', function (e) { e.stopPropagation(); removeSkin(c.id); });
        btn.appendChild(del);
      }
      btn.addEventListener('click', function () { previewCard(i); });
      rail.appendChild(btn);
    });
    var add = document.createElement('button');
    add.type = 'button'; add.className = 'rs-card rs-add'; add.setAttribute('role', 'option'); add.setAttribute('aria-selected', 'false');
    add.innerHTML = '<span class="rs-swatch"><b>＋</b></span><span class="rs-name">' + escText(S.add) + '</span>';
    add.addEventListener('click', function () { $('restyle-input').focus(); });
    rail.appendChild(add);
  }

  function escText(s) { var d = document.createElement('div'); d.textContent = String(s == null ? '' : s); return d.innerHTML; }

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
    Array.prototype.forEach.call(rail.querySelectorAll('.rs-card:not(.rs-add)'), function (b) {
      b.setAttribute('aria-selected', sameRef(selected, cardsList()[Number(b.dataset.idx)]) ? 'true' : 'false');
    });
  }
  function selectedIndex() {
    var list = cardsList();
    for (var i = 0; i < list.length; i++) if (sameRef(selected, { ref: list[i].ref, extra: list[i].extra })) return i;
    return 0;
  }
  function stepCard(delta) {
    var list = cardsList();
    var i = Math.min(list.length - 1, Math.max(0, selectedIndex() + delta));
    previewCard(i);
    var el = rail.children[i]; if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // ---------- Open / close ----------
  function isOpen() { return panel && !panel.hidden; }
  function openPanel() {
    if (isOpen()) return;
    build();
    beforeOpen = window.MDSharePrefs.currentSkin();
    selected = { ref: beforeOpen.ref === 'auto' ? resolvedAutoRef() : beforeOpen.ref, extra: beforeOpen.extra };
    renderRail();
    panel.hidden = false;
    requestAnimationFrame(function () { panel.classList.add('open'); });
    pill.setAttribute('aria-expanded', 'true');
    if (customSkins === null) fetchSkinList();
    document.addEventListener('keydown', onKeydown);
    document.addEventListener('click', onDocClick, true);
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
    var done = function () { panel.hidden = true; };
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
  var stageTimer = null;
  function showGenerating() {
    hideError(); hideResult();
    document.documentElement.setAttribute('data-restyle-generating', '1');
    var g = $('restyle-generating'), stageEl = $('restyle-stage');
    g.hidden = false;
    var stages = S.stages, i = 0;
    stageEl.textContent = stages[0];
    clearInterval(stageTimer);
    stageTimer = setInterval(function () { i = (i + 1) % stages.length; stageEl.textContent = stages[i]; }, 1300);
  }
  function hideGenerating() {
    clearInterval(stageTimer); stageTimer = null;
    document.documentElement.removeAttribute('data-restyle-generating');
    $('restyle-generating').hidden = true;
  }
  var lastPrompt = '', variation = 0, pendingResult = null, beforeGenerate = null;
  function generate(prompt) {
    prompt = (prompt || $('restyle-input').value || '').trim();
    if (!prompt) return;
    lastPrompt = prompt; variation = 0;
    beforeGenerate = window.MDSharePrefs.currentSkin();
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
      customSkins = [saved].concat(customSkins || []);
      selected = { ref: 'custom', extra: saved };
      beforeOpen = selected;
      window.MDSharePrefs.commitSkin('custom', saved);
      hideResult();
      renderRail();
      closePanel(false);
      window.MDShareToast(S.saved, false, null);
    });
  }
  function undoResult() {
    hideResult(); hideError();
    pendingResult = null;
    if (beforeGenerate) { window.MDSharePrefs.previewSkin(beforeGenerate.ref, beforeGenerate.extra); selected = beforeGenerate; highlightSelected(); }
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
    bindSwipe(rail); bindSwipe(panel);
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

  function init() { build(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
