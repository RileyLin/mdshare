/* mdshare reading loop (owner pages only; api/render.js loads this only when the owner views a
 * document). Four jobs, none of which touch the rendered document in #content except to lay a
 * <mark> over an already-quoted passage (job 2b):
 *  1. Read receipts: one beacon on open, then scroll depth + active seconds every 30 s and when
 *     the page is hidden. POST /api/doc?action=read.
 *  2. Feedback: select text in the document -> a row of quick-label chips (R1 of "corrections
 *     become rules", 2026-12-03 -- api/_lib/labels.js is the catalog this file never duplicates;
 *     window.MDShareLabels is its generated client copy, loaded just before this script,
 *     scripts/build-labels-assets.mjs). Tapping a chip highlights the quoted text in the label's
 *     colour (persists on reload), vibrates lightly where supported, toasts the label, and posts
 *     {label, quote, context} to POST /api/doc?action=feedback -- the server fills label_tip from
 *     the catalog, never the client. The four labels that are also the original FEEDBACK_KINDS
 *     (举个例子/没看懂/这里不对/展开讲) keep storing under that same kind, so an agent reading the
 *     old vocabulary sees nothing new unless it also reads `label`/`label_tip`. "…" opens a note
 *     (free text, kind 'note', unchanged from before this feature). A "Feedback" pill shows a
 *     per-document Label Summary (e.g. "🙋×2 📊×1") and lists every item, including verdicts.
 *  2b. Verdict bar: at the end of the document, 可以 / 可以但… / 不行 -- {id, verdict, note?} to the
 *     SAME action, shows the current verdict and lets it be changed.
 *  3. Versions: the server renders the version line / banner; this adds the "What changed" diff.
 *
 * Forked in part from Plannotator (github.com/backnotprop/plannotator, commit 05d1429,
 * packages/ui/components/AnnotationToolbar.tsx's touch placement, packages/ui/utils/
 * touchToolbarPlacement.ts), MIT License, (c) 2025 backnotprop. See docs/third-party/
 * plannotator.md. What we changed: a single always-on selection toolbar (no separate "touch
 * opt-in" mode switch -- mdshare's reader is touch-first by default), placement decided by one
 * `matchMedia('(pointer: coarse)')` check rather than a host-configurable seam, and the catalog/
 * highlighting/verdict-bar pieces below are original to mdshare.
 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var D = window.MDShareState || {};
  if (D.view !== 'doc' || !D.authed || !D.id) return;
  var content = $('content');
  var zh = ((D.content || '').match(/[\u3400-\u9fff]/g) || []).length > 30;
  var T = zh
    ? { note: '写一句…', sent: '已记下，Kit 会处理', fail: '没发出去：', notePh: '想让 Kit 怎么改？', send: '发送', cancel: '取消', fb: '反馈', none: '还没有反馈。选中文字就能反馈。', open: '待处理', resolved: '已处理', dismissed: '已忽略', inVer: '新版', diffTitle: '和上一版相比', same: '两版内容一样。', loading: '加载中…', close: '关闭', verdictLabel: '这篇文档：', verdictNotePh: '可以但…想说点什么？', verdictSaved: '已记下你的看法', verdictCurrent: '当前：', answerLabel: '回答' }
    : { note: 'Note…', sent: 'Sent to the author', fail: 'Not sent: ', notePh: 'What should change?', send: 'Send', cancel: 'Cancel', fb: 'Feedback', none: 'No feedback yet. Select text to leave some.', open: 'Open', resolved: 'Resolved', dismissed: 'Dismissed', inVer: 'new version', diffTitle: 'Changes from the previous version', same: 'Both versions are identical.', loading: 'Loading…', close: 'Close', verdictLabel: 'This document:', verdictNotePh: 'Approved, but what should change?', verdictSaved: 'Your verdict is saved', verdictCurrent: 'Current:', answerLabel: 'Answer' };
  // Legacy kinds whose buttons loop.js has always shown; 'label'/'verdict'/'answer' are new
  // storage kinds (api/_lib/activity.js FEEDBACK_KINDS), never rendered as their own button here.
  var LEGACY_KIND_TEXT = zh
    ? { example: '举个例子', unclear: '没看懂', wrong: '这里不对', expand: '展开讲' }
    : { example: 'Example', unclear: 'Unclear', wrong: 'Wrong', expand: 'Expand' };
  // The quick-label catalog's generated client copy (scripts/build-labels-assets.mjs), loaded
  // just before this script on every owner page (api/_lib/ui.js scripts()). Falls back to a
  // literal copy -- same precedent window.MDShareContract's readers (render.js/skins.js) already
  // follow -- so a missing/failed asset load never blanks the feedback bar; label_tip is never
  // part of either copy (server-only, api/_lib/activity.js).
  var LBL = (window.MDShareLabels && window.MDShareLabels.LABELS && window.MDShareLabels.LABELS.length) ? window.MDShareLabels : {
    LABELS: [
      { id: 'ask', emoji: '🙋', zh: '用问的', en: "Ask, don't assert", color: 'info' },
      { id: 'lead', emoji: '🧭', zh: '先说结论', en: 'Lead with the answer', color: 'accent' },
      { id: 'source', emoji: '📊', zh: '要有来源', en: 'Source this number', color: 'warn' },
      { id: 'example', emoji: '🔬', zh: '举个例子', en: 'Give me an example', color: 'info' },
      { id: 'verify', emoji: '🔍', zh: '核实一下', en: 'Verify this', color: 'warn' },
      { id: 'unclear', emoji: '❓', zh: '没看懂', en: 'Unclear', color: 'warn' },
      { id: 'wrong', emoji: '❌', zh: '这里不对', en: 'This is wrong', color: 'bad' },
      { id: 'expand', emoji: '➕', zh: '展开讲', en: 'Expand', color: 'ok' },
      { id: 'long', emoji: '📏', zh: '太长了', en: 'Too long', color: 'warn' },
      { id: 'offtopic', emoji: '🎯', zh: '跑题了', en: 'Off-topic', color: 'bad' },
      { id: 'tradeoff', emoji: '⚖️', zh: '说清取舍', en: 'Show the trade-offs', color: 'accent' },
      { id: 'good', emoji: '👍', zh: '这个好', en: 'Looks good', color: 'ok' },
    ],
    VERDICTS: [
      { id: 'approved', zh: '可以', en: 'Approved' },
      { id: 'approved-with-notes', zh: '可以但…', en: 'Approved, with notes' },
      { id: 'denied', zh: '不行', en: 'Denied' },
    ],
    LEGACY_LABEL_IDS: ['example', 'unclear', 'wrong', 'expand'],
  };
  var LABEL_BY_ID = {};
  LBL.LABELS.forEach(function (l) { LABEL_BY_ID[l.id] = l; });
  var VERDICT_BY_ID = {};
  LBL.VERDICTS.forEach(function (v) { VERDICT_BY_ID[v.id] = v; });
  function labelText(l) { return l.emoji + ' ' + (zh ? l.zh : l.en); }
  function verdictText(v) { return zh ? v.zh : v.en; }
  function toast(m, err) { if (window.MDShareToast) window.MDShareToast(m, err); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  async function post(action, body) {
    var r = await fetch('/api/doc?action=' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
    var j = r.status === 204 ? {} : await r.json().catch(function () { return {}; });
    if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  }
  var COARSE = (function () { try { return matchMedia('(pointer: coarse)').matches; } catch (e) { return false; } })();

  // ---------- 1. Read receipts ----------
  var maxScroll = 0, active = 0, sentActive = 0, sentScroll = -1, lastInput = Date.now();
  function scrollPct() {
    var el = content || document.body, r = el.getBoundingClientRect();
    var total = Math.max(1, r.height - innerHeight * 0.5);
    var seen = Math.min(r.height, innerHeight - r.top);
    return Math.max(0, Math.min(100, Math.round(seen / total * 100)));
  }
  function beacon(open) {
    var body = { id: D.id, scroll: maxScroll, seconds: active - sentActive, open: !!open };
    if (!open && body.seconds <= 0 && maxScroll === sentScroll) return;
    sentActive = active; sentScroll = maxScroll;
    var data = JSON.stringify(body);
    if (!open && navigator.sendBeacon && navigator.sendBeacon('/api/doc?action=read', new Blob([data], { type: 'application/json' }))) return;
    fetch('/api/doc?action=read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: data, keepalive: true }).catch(function () { /* best effort */ });
  }
  ['scroll', 'keydown', 'pointerdown', 'pointermove', 'touchstart', 'wheel'].forEach(function (ev) {
    addEventListener(ev, function () { lastInput = Date.now(); }, { passive: true });
  });
  addEventListener('scroll', function () { maxScroll = Math.max(maxScroll, scrollPct()); }, { passive: true });
  var tick = setInterval(function () {
    if (document.visibilityState === 'visible' && Date.now() - lastInput < 60000) active++;
  }, 1000);
  var flush = setInterval(function () { beacon(false); }, 30000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') beacon(false); });
  addEventListener('pagehide', function () { beacon(false); clearInterval(tick); clearInterval(flush); });
  setTimeout(function () { maxScroll = Math.max(maxScroll, scrollPct()); beacon(true); }, 400);

  // ---------- 2. Feedback: quick-label chips + note ----------
  var bar = document.createElement('div');
  bar.className = 'fb-bar'; bar.id = 'fb-bar'; bar.hidden = true; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', T.fb);
  var chipsHtml = LBL.LABELS.map(function (l, i) {
    var digit = i < 9 ? String(i + 1) : (i === 9 ? '0' : '');
    return '<button type="button" class="fb-chip" data-label="' + esc(l.id) + '" data-color="' + esc(l.color) + '"' + (digit ? ' data-key="' + digit + '"' : '') + '>' + esc(labelText(l)) + '</button>';
  }).join('') + '<button type="button" class="fb-chip fb-chip-note" data-act="note">… ' + esc(T.note.replace(/…$/, '').trim() || T.note) + '</button>';
  bar.innerHTML = chipsHtml +
    '<form class="fb-note" hidden><textarea rows="3" maxlength="2000" placeholder="' + esc(T.notePh) + '"></textarea><div><button type="button" data-act="cancel">' + esc(T.cancel) + '</button><button type="submit" class="primary">' + esc(T.send) + '</button></div></form>';
  document.body.appendChild(bar);
  var pending = null; // {quote, context, rect}

  function headingText(h) {
    var c = h.cloneNode(true);
    Array.prototype.forEach.call(c.querySelectorAll('.anchor'), function (a) { a.remove(); });
    return c.textContent.trim();
  }
  function selectionInfo() {
    var sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount || !content) return null;
    var range = sel.getRangeAt(0);
    if (!content.contains(range.commonAncestorContainer)) return null;
    var quote = sel.toString().replace(/\s+/g, ' ').trim();
    if (quote.length < 2) return null;
    var full = (content.textContent || '').replace(/\s+/g, ' ');
    var at = full.indexOf(quote.slice(0, 80));
    var heading = '';
    var node = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    var hs = content.querySelectorAll('h1, h2, h3, h4');
    for (var i = 0; i < hs.length; i++) {
      if (hs[i].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING || hs[i].contains(node)) heading = headingText(hs[i]);
    }
    return {
      quote: quote.slice(0, 1000), rect: range.getBoundingClientRect(),
      context: { heading: heading.slice(0, 200), before: at > 0 ? full.slice(Math.max(0, at - 120), at).trim() : '', after: at >= 0 ? full.slice(at + quote.length, at + quote.length + 120).trim() : '' },
    };
  }
  // Touch placement (ported in spirit from Plannotator's AnnotationToolbar touch placement,
  // simplified to one check): on a coarse pointer the toolbar goes BELOW the selection first,
  // because iOS/Android draw their own Copy/Look Up menu above a selection and a page can't turn
  // that off; it flips above only when there's no room below. A mouse/trackpad keeps the
  // original above-first placement.
  function place(rect) {
    bar.hidden = false;
    var w = bar.offsetWidth, h = bar.offsetHeight;
    var left = Math.max(8, Math.min(innerWidth - w - 8, rect.left + rect.width / 2 - w / 2));
    var top;
    if (COARSE) {
      top = rect.bottom + 10;
      if (top + h > innerHeight - 8) top = rect.top - h - 10;
    } else {
      top = rect.top - h - 10;
      if (top < 8) top = rect.bottom + 10;
    }
    bar.style.left = Math.round(left) + 'px';
    bar.style.top = Math.round(Math.max(8, Math.min(innerHeight - h - 8, top))) + 'px';
  }
  function hideBar() { bar.hidden = true; bar.querySelector('.fb-note').hidden = true; bar.classList.remove('noting'); }
  var selTimer;
  function onSelect() {
    clearTimeout(selTimer);
    selTimer = setTimeout(function () {
      if (bar.classList.contains('noting')) return;
      var info = selectionInfo();
      if (!info) { hideBar(); pending = null; return; }
      pending = info; place(info.rect);
    }, 120);
  }
  document.addEventListener('selectionchange', onSelect);
  addEventListener('scroll', function () { if (!bar.hidden && !bar.classList.contains('noting')) hideBar(); }, { passive: true });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !bar.hidden) { hideBar(); return; }
    // Digit shortcuts 1-9,0 (desktop; Plannotator's own convention) for the first ten chips —
    // never while typing in the note textarea, and never with a modifier held.
    if (bar.hidden || bar.classList.contains('noting') || e.metaKey || e.ctrlKey || e.altKey) return;
    var active = document.activeElement;
    if (active && /^(INPUT|TEXTAREA)$/.test(active.tagName)) return;
    var hit = bar.querySelector('[data-key="' + e.key + '"]');
    if (hit) { e.preventDefault(); hit.click(); }
  });

  function pop(el) { el.classList.remove('fb-pop'); void el.offsetWidth; el.classList.add('fb-pop'); }

  async function sendLabel(label) {
    if (!pending) return;
    var body = { id: D.id, label: label, quote: pending.quote, context: pending.context, source: 'page' };
    var def = LABEL_BY_ID[label];
    hideBar();
    try {
      await post('feedback', body);
      if (navigator.vibrate) { try { navigator.vibrate(10); } catch (e) { /* unsupported */ } }
      toast(def ? labelText(def) : T.sent);
      pending = null;
      var s = getSelection(); if (s) s.removeAllRanges();
      loadFeedback();
    } catch (e) { toast(T.fail + e.message, true); }
  }
  async function sendNote(note) {
    if (!pending) return;
    var body = { id: D.id, kind: 'note', quote: pending.quote, note: note, context: pending.context, source: 'page' };
    hideBar();
    try {
      await post('feedback', body);
      toast(T.sent);
      pending = null;
      var s = getSelection(); if (s) s.removeAllRanges();
      loadFeedback();
    } catch (e) { toast(T.fail + e.message, true); }
  }
  bar.addEventListener('mousedown', function (e) { if (!e.target.closest('textarea')) e.preventDefault(); }); // keep the selection
  bar.addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.getAttribute('data-act') === 'cancel') { hideBar(); return; }
    if (b.getAttribute('data-act') === 'note') {
      bar.classList.add('noting'); var f = bar.querySelector('.fb-note'); f.hidden = false;
      place(pending ? pending.rect : bar.getBoundingClientRect()); f.querySelector('textarea').focus(); return;
    }
    var label = b.getAttribute('data-label');
    if (label) { pop(b); sendLabel(label); }
  });
  bar.querySelector('.fb-note').addEventListener('submit', function (e) {
    e.preventDefault();
    var v = this.querySelector('textarea').value.trim(); if (!v) return;
    this.querySelector('textarea').value = '';
    sendNote(v);
  });

  // ---------- 2a. Highlighting a label's quote, and keeping it highlighted on reload ----------
  // No build step, no web-highlighter (Plannotator's own dependency for this): a small text-map
  // walk over #content's text nodes, collapsing whitespace the same way selectionInfo() already
  // does when it captures a quote, so a stored quote (always whitespace-collapsed) can be found
  // again in the live DOM (whose text nodes are not). Best-effort: a quote the document no longer
  // contains, or one that can't be cleanly wrapped (its Range crosses a non-text boundary oddly),
  // is simply left unhighlighted -- there is no "unanchored" UI here, this is a highlight, not an
  // annotation anchor.
  function buildTextMap(root) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) { return (n.parentElement && n.parentElement.closest('mark.fb-mark')) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT; },
    });
    var nodes = [], raw = '', n;
    while ((n = walker.nextNode())) { nodes.push({ node: n, start: raw.length }); raw += n.nodeValue; }
    var collapsed = '', map = [], lastSpace = false;
    for (var i = 0; i < raw.length; i++) {
      var ch = raw[i];
      if (/\s/.test(ch)) { if (!lastSpace) { collapsed += ' '; map.push(i); lastSpace = true; } }
      else { collapsed += ch; map.push(i); lastSpace = false; }
    }
    function locate(rawOffset) {
      for (var j = nodes.length - 1; j >= 0; j--) if (nodes[j].start <= rawOffset) return { node: nodes[j].node, offset: rawOffset - nodes[j].start };
      return null;
    }
    return { collapsed: collapsed, locate: locate, map: map };
  }
  function highlightQuote(root, quote, color) {
    if (!quote || !root) return false;
    var map;
    try { map = buildTextMap(root); } catch (e) { return false; }
    var idx = map.collapsed.indexOf(quote);
    if (idx < 0) return false;
    var startLoc = map.locate(map.map[idx]);
    var endLoc = map.locate(map.map[idx + quote.length - 1] + 1);
    if (!startLoc || !endLoc) return false;
    try {
      var range = document.createRange();
      range.setStart(startLoc.node, Math.min(startLoc.offset, startLoc.node.nodeValue.length));
      range.setEnd(endLoc.node, Math.min(endLoc.offset, endLoc.node.nodeValue.length));
      if (range.collapsed) return false;
      var mark = document.createElement('mark');
      mark.className = 'fb-mark';
      if (color) mark.setAttribute('data-color', color);
      range.surroundContents(mark);
      return true;
    } catch (e) { return false; } // a range that can't be cleanly wrapped: leave it unhighlighted
  }
  var highlighted = {};
  function highlightAll(items) {
    items.forEach(function (f) {
      if (!f.id || highlighted[f.id] || !f.label || !f.quote) return;
      var def = LABEL_BY_ID[f.label];
      if (highlightQuote(content, f.quote, def ? def.color : null)) highlighted[f.id] = true;
    });
  }

  // ---------- 2b. Verdict bar (可以 / 可以但… / 不行) ----------
  var verdictBar = document.createElement('div');
  verdictBar.className = 'verdict-bar'; verdictBar.id = 'verdict-bar'; verdictBar.setAttribute('role', 'group'); verdictBar.setAttribute('aria-label', T.verdictLabel);
  verdictBar.innerHTML = '<span class="vb-label">' + esc(T.verdictLabel) + '</span>' +
    LBL.VERDICTS.map(function (v) { return '<button type="button" data-verdict="' + esc(v.id) + '">' + esc(verdictText(v)) + '</button>'; }).join('') +
    '<form class="vb-note" hidden><textarea rows="2" maxlength="2000" placeholder="' + esc(T.verdictNotePh) + '"></textarea><div><button type="button" data-act="cancel">' + esc(T.cancel) + '</button><button type="submit" class="primary">' + esc(T.send) + '</button></div></form>' +
    '<span class="vb-status" id="vb-status" hidden></span>';
  if (content && content.parentNode) content.parentNode.insertBefore(verdictBar, content.nextSibling);
  // Floating-stack polish (owner screenshot review, 2026-12-03): on a 390px phone, the Feedback
  // pill, the toast, the reading-modes compass pill and the Restyle (换个读法) pill are
  // ALL position:fixed in the bottom corners, and the verdict bar is a wide, non-fixed block near
  // the end of #content -- at narrow widths it spans close to the full column, so whichever of
  // those pills happens to be in view lands ON TOP of its buttons/text once the reader scrolls
  // that far. One shared rule beats four one-off nudges: whenever ANY part of the verdict bar is
  // in the viewport, every bottom-corner floating control (this file's own fb-pill, plus
  // question-cards.js's qc-pill, restyle.js's restyle-pill and reading-modes.js's modes-pill,
  // app.js's to-top) fades out and -- critically -- goes pointer-events:none (mdshare.css
  // body.vb-in-view rules), which also makes elementFromPoint skip straight through to the
  // verdict button underneath: "not covered" and "fully tappable" are the SAME property, not two
  // separate things to get right. They return the instant the verdict bar scrolls back out.
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      document.body.classList.toggle('vb-in-view', entries[0].isIntersecting);
    }).observe(verdictBar);
  }
  function renderVerdict(item) {
    var buttons = verdictBar.querySelectorAll('button[data-verdict]');
    for (var i = 0; i < buttons.length; i++) buttons[i].classList.toggle('picked', !!item && buttons[i].getAttribute('data-verdict') === item.verdict);
    var status = $('vb-status');
    if (item && VERDICT_BY_ID[item.verdict]) {
      status.hidden = false;
      status.textContent = T.verdictCurrent + ' ' + verdictText(VERDICT_BY_ID[item.verdict]) + (item.note ? ' — ' + item.note : '');
    } else {
      status.hidden = true; status.textContent = '';
    }
  }
  async function sendVerdict(verdict, note) {
    try {
      await post('feedback', { id: D.id, verdict: verdict, note: note || null, source: 'page' });
      verdictBar.querySelector('.vb-note').hidden = true;
      renderVerdict({ verdict: verdict, note: note || null });
      toast(T.verdictSaved);
      loadFeedback();
    } catch (e) { toast(T.fail + e.message, true); }
  }
  verdictBar.addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.getAttribute('data-act') === 'cancel') { verdictBar.querySelector('.vb-note').hidden = true; return; }
    var v = b.getAttribute('data-verdict'); if (!v) return;
    if (v === 'approved-with-notes') { var f = verdictBar.querySelector('.vb-note'); f.hidden = false; f.querySelector('textarea').focus(); return; }
    sendVerdict(v, null);
  });
  verdictBar.querySelector('.vb-note').addEventListener('submit', function (e) {
    e.preventDefault();
    var v = this.querySelector('textarea').value.trim(); if (!v) return;
    sendVerdict('approved-with-notes', v);
  });

  // ---------- Feedback pill + panel (lists quick labels, notes and the verdict) ----------
  var pill = document.createElement('button');
  pill.type = 'button'; pill.className = 'fb-pill'; pill.id = 'fb-pill'; pill.hidden = true;
  var panel = document.createElement('div');
  panel.className = 'fb-panel'; panel.id = 'fb-panel'; panel.hidden = true; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', T.fb);
  document.body.appendChild(pill); document.body.appendChild(panel);
  pill.addEventListener('click', function () { panel.hidden = !panel.hidden; });
  document.addEventListener('click', function (e) { if (!panel.hidden && !panel.contains(e.target) && e.target !== pill) panel.hidden = true; });
  function itemKindText(f) {
    if (f.label && LABEL_BY_ID[f.label]) return labelText(LABEL_BY_ID[f.label]);
    if (f.kind === 'verdict' && VERDICT_BY_ID[f.verdict]) return verdictText(VERDICT_BY_ID[f.verdict]);
    if (f.kind === 'answer') return T.answerLabel;
    return LEGACY_KIND_TEXT[f.kind] || (f.kind === 'note' ? T.note.replace('…', '').trim() : f.kind);
  }
  function labelSummary(items) {
    var counts = {};
    items.forEach(function (f) { if (f.label) counts[f.label] = (counts[f.label] || 0) + 1; });
    return LBL.LABELS.filter(function (l) { return counts[l.id]; }).map(function (l) { return l.emoji + '\u00d7' + counts[l.id]; }).join(' ');
  }
  async function loadFeedback() {
    try {
      var r = await fetch('/api/doc?action=feedback&id=' + encodeURIComponent(D.id), { credentials: 'same-origin' });
      if (!r.ok) return;
      var items = (await r.json()).items || [];
      var annotations = items.filter(function (f) { return f.kind !== 'verdict'; });
      var open = annotations.filter(function (f) { return f.status === 'open'; }).length;
      var summary = labelSummary(annotations);
      pill.hidden = items.length === 0;
      pill.textContent = T.fb + (open ? ' · ' + open + ' ' + T.open : ' · ' + annotations.length) + (summary ? ' · ' + summary : '');
      pill.classList.toggle('has-open', open > 0);
      panel.innerHTML = (summary ? '<div class="fb-summary">' + esc(summary) + '</div>' : '') + (annotations.length ? annotations.map(function (f) {
        return '<div class="fb-item" data-status="' + esc(f.status) + '"><div class="fb-head"><b>' + esc(itemKindText(f)) + '</b><span class="fb-status">' + esc(T[f.status] || f.status) +
          (f.resolved_in ? ' · <a href="/v/' + esc(f.resolved_in) + '">' + esc(T.inVer) + '</a>' : '') + '</span></div>' +
          (f.quote ? '<blockquote>' + esc(f.quote) + '</blockquote>' : '') + (f.note ? '<p>' + esc(f.note) + '</p>' : '') + '</div>';
      }).join('') : '<div class="fb-empty">' + esc(T.none) + '</div>');
      highlightAll(annotations);
      // The most recent verdict (items are newest-first) decides the bar's picked state.
      renderVerdict(items.filter(function (f) { return f.kind === 'verdict'; })[0] || null);
    } catch (e) { /* the panel is optional */ }
  }
  loadFeedback();

  // Shared re-scan hook (app.js's rerender(), fired after the owner edits and saves, dispatches
  // ONE event that both this file and question-cards.js listen for -- not two separate per-script
  // mechanisms): rerender() replaces #content's innerHTML wholesale, which wipes any <mark>
  // highlight this file already applied. `highlighted` just tracks which feedback ids already
  // got a mark so loadFeedback() doesn't re-search a quote it already placed; after a rerender
  // those marks are gone, so the tracker is cleared too, or a real edit (not just a no-op save)
  // would leave every highlight missing until the next full page load.
  document.addEventListener('mdshare:content-rerendered', function () {
    highlighted = {};
    loadFeedback();
  });

  // ---------- 3. What changed (version diff) ----------
  function lines(s) { return String(s || '').replace(/\r/g, '').split('\n'); }
  // Line-level LCS diff; falls back to a plain before/after when the documents are very long.
  function diff(a, b) {
    var n = a.length, m = b.length;
    if (n * m > 4e6) return a.map(function (l) { return ['-', l]; }).concat(b.map(function (l) { return ['+', l]; }));
    var dp = []; for (var i = 0; i <= n; i++) dp.push(new Uint16Array(m + 1));
    for (i = n - 1; i >= 0; i--) for (var j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    var out = []; i = 0; j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { out.push([' ', a[i]]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push(['-', a[i]]); i++; } else { out.push(['+', b[j]]); j++; }
    }
    while (i < n) out.push(['-', a[i++]]);
    while (j < m) out.push(['+', b[j++]]);
    return out;
  }
  function diffHtml(ops) {
    if (!ops.some(function (o) { return o[0] !== ' '; })) return '<p class="fb-empty">' + esc(T.same) + '</p>';
    var keep = ops.map(function () { return false; });
    ops.forEach(function (o, k) { if (o[0] !== ' ') for (var d = -2; d <= 2; d++) if (ops[k + d]) keep[k + d] = true; });
    var html = '', gap = false;
    ops.forEach(function (o, k) {
      if (!keep[k]) { if (!gap) { html += '<div class="d-gap">⋯</div>'; gap = true; } return; }
      gap = false;
      html += '<div class="d-' + (o[0] === '+' ? 'add' : o[0] === '-' ? 'del' : 'ctx') + '"><span>' + (o[0] === ' ' ? '' : o[0]) + '</span>' + (esc(o[1]) || '&nbsp;') + '</div>';
    });
    return html;
  }
  var diffBtn = $('btn-diff');
  if (diffBtn && D.parentId) diffBtn.addEventListener('click', async function () {
    var ov = document.createElement('div');
    ov.className = 'table-overlay diff-overlay'; ov.id = 'diff-overlay'; ov.setAttribute('role', 'dialog');
    ov.innerHTML = '<div class="to-bar"><span class="to-title">' + esc(T.diffTitle) + '</span><button class="btn sm" type="button" data-act="close">' + esc(T.close) + '</button></div><div class="to-body"><div class="diff" id="diff-body">' + esc(T.loading) + '</div></div>';
    document.body.appendChild(ov);
    function close() { ov.remove(); document.removeEventListener('keydown', onKey); }
    function onKey(e) { if (e.key === 'Escape') close(); }
    document.addEventListener('keydown', onKey);
    ov.addEventListener('click', function (e) { if (e.target.closest('[data-act="close"]')) close(); });
    try {
      var r = await fetch('/api/share?id=' + encodeURIComponent(D.parentId), { credentials: 'same-origin' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      $('diff-body').innerHTML = diffHtml(diff(lines(await r.text()), lines(D.content)));
    } catch (e) { $('diff-body').textContent = T.fail + e.message; }
  });

  window.MDShareLoop = { diff: diff, beacon: beacon };
})();
