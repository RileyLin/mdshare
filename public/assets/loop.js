/* mdshare reading loop (owner pages only; api/render.js loads this only when the owner views a
 * document). Five jobs, none of which touch the rendered document in #content except to lay a
 * <mark> over an already-quoted passage (job 2b) or an inline status chip/card right after it
 * (job 2c):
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
 *  2c. Live feedback loop (2026-12-06, "mdshare live feedback" PRD): a toast on submit, a small
 *     "Kit 正在改…" chip once an agent acks a submitted item (POST ?action=ack, migration 029),
 *     and a reply card ("Kit：<reply>" + "看新版 →") once it resolves -- all without a reload,
 *     via a visibility-aware poll (15 s, backing off to 60 s after 10 minutes, stopped entirely
 *     once nothing is open). See renderInlineStatus()/schedulePoll() below.
 *  3. Versions: the server renders the version line / banner; this adds the "What changed" diff,
 *     and (2026-12-06) a best-effort jump to the revised section when arriving via a resolved
 *     item's own "看新版" link.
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
    ? { note: '写一句…', sent: '已记下，Kit 会处理', fail: '没发出去：', notePh: '想让 Kit 怎么改？', send: '发送', cancel: '取消', fb: '反馈', none: '还没有反馈。选中文字就能反馈。', open: '待处理', draft: '草稿', resolved: '已处理', dismissed: '已忽略', inVer: '新版', diffTitle: '和上一版相比', same: '两版内容一样。', loading: '加载中…', close: '关闭', verdictLabel: '这篇文档：', verdictNotePh: '可以但…想说点什么？', verdictSaved: '已记下你的看法', verdictCurrent: '当前：', verdictHintDefault: '已记下，还没发送 · 点"发送"发出', verdictHintNamed: '已记下，还没发送 · 点"发给 %s"发出', answerLabel: '回答', annotations: '标注', edit: '编辑', save: '保存', delete: '删除', deleted: '已删除', editSaved: '已保存', submitMarked: '已标 %n 处', submitAnswered: '已答 %a/%t', submitBtnDefault: '发送', submitBtnNamed: '发给 %s', submitDone: '已发给 %s ✓', submitDoneDefault: '已发送 ✓', submitFail: '没发出去，再试一次：', handled: '%s 已处理', dock: '文档操作栏', sentToKitDefault: '已发给 Kit，一般 2 分钟内开始处理', sentToKitNamed: '已发给 %s，一般 2 分钟内开始处理', ackChip: 'Kit 正在改…', ackChipNamed: '%s 正在改…', replyPrefix: 'Kit：', replyPrefixNamed: '%s：', resolvedShort: '已改好', viewNewVersion: '看新版 →' }
    : { note: 'Note…', sent: 'Sent to the author', fail: 'Not sent: ', notePh: 'What should change?', send: 'Send', cancel: 'Cancel', fb: 'Feedback', none: 'No feedback yet. Select text to leave some.', open: 'Open', draft: 'Draft', resolved: 'Resolved', dismissed: 'Dismissed', inVer: 'new version', diffTitle: 'Changes from the previous version', same: 'Both versions are identical.', loading: 'Loading…', close: 'Close', verdictLabel: 'This document:', verdictNotePh: 'Approved, but what should change?', verdictSaved: 'Your verdict is saved', verdictCurrent: 'Current:', verdictHintDefault: 'Saved, not sent yet \u00b7 Tap "Send" to send', verdictHintNamed: 'Saved, not sent yet \u00b7 Tap "Send to %s" to send', answerLabel: 'Answer', annotations: 'Annotations', edit: 'Edit', save: 'Save', delete: 'Delete', deleted: 'Deleted', editSaved: 'Saved', submitMarked: '%n marked', submitAnswered: '%a/%t answered', submitBtnDefault: 'Send', submitBtnNamed: 'Send to %s', submitDone: 'Sent to %s ✓', submitDoneDefault: 'Sent ✓', submitFail: 'Not sent, try again: ', handled: '%s handled this', dock: 'Document actions', sentToKitDefault: 'Sent to Kit, usually picked up within 2 minutes', sentToKitNamed: 'Sent to %s, usually picked up within 2 minutes', ackChip: 'Kit is working on it…', ackChipNamed: '%s is working on it…', replyPrefix: 'Kit: ', replyPrefixNamed: '%s: ', resolvedShort: 'Fixed', viewNewVersion: 'See the new version →' };
  var fmt = function (s, repl) { return Object.keys(repl).reduce(function (acc, k) { return acc.split('%' + k).join(repl[k]); }, s); };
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

  // CI fix (2026-12-04, run 47285872453): sendLabel/sendNote/sendVerdict used to call
  // loadFeedback() -- a SECOND network round-trip (GET, on top of the write's own POST) -- as
  // the ONLY way the submit bar/pill/panel ever learned a new draft exists; on the CI runner's
  // slower/colder connection the two round-trips combined sometimes exceeded the e2e test's own
  // short wait budget (`page.waitForSelector('#submit-bar:not([hidden])', {timeout:3000})`),
  // even though both passed every time on this machine (same root cause class as H2's own fix,
  // adversarial review R3). The real fix: `post('feedback', ...)` already returns the exact row
  // it just created (`{ ok, feedback }`, api/doc.js) -- apply it to `cachedItems` and re-render
  // the dock/pill/panel from THAT, synchronously, the instant the write's own POST settles. The
  // slower GET (loadFeedback(), still called right after, in the background) remains the one
  // source of truth for anything this optimistic patch can't know locally (another device's
  // concurrent write, highlight de-dup bookkeeping) -- it simply no longer gates the FIRST,
  // correct render of this browser's own action.
  //
  // `renderSeq` (full-suite-only flake, found while proving this fix, 2026-12-04): every write
  // on this page fires its own BACKGROUND loadFeedback() GET (below) in addition to this
  // synchronous patch, so several of those GETs can be in flight at once (one per quick label/
  // answer/panel edit/delete in a single test). Under load heavy enough to reorder them (seen
  // directly: passed standalone every time, failed once full-suite-only, same class of problem
  // ship-with-checks §12 already names for this exact feature), an OLDER GET that happens to
  // resolve AFTER a NEWER write's own optimistic patch (or after the submit bar's own
  // 'submit-done' state) would overwrite the page with its own STALE snapshot -- e.g. a
  // draft/panel GET issued before the submit button was even clicked, resolving a moment after
  // submitAll() already flipped everything to 'open' and showed the confirmation, silently
  // reverting the UI back to "still has a draft" and the submit bar's own hide-after-1700ms never
  // firing (`#submit-bar.hidden` stays false past the test's own wait). `renderSeq` is bumped by
  // EVERY render decision this file makes (this synchronous patch, delete/edit below, the
  // answers-changed listener, AND loadFeedback() itself at the moment it starts the fetch); a GET
  // that resolves after a NEWER one started -- synchronous patch or fetch -- is simply discarded,
  // the same "only the latest request wins" guard a debounced search box needs for the identical
  // reason.
  var renderSeq = 0;
  function applyLocalFeedback(row) {
    if (!row || !row.id) return;
    cachedItems = [row].concat(cachedItems.filter(function (f) { return f.id !== row.id; }));
    renderSeq++;
    renderFeedbackUI(cachedItems);
  }
  async function sendLabel(label) {
    if (!pending) return;
    // R3 (2026-12-03, submit flow): every quick-label tap saves as a DRAFT -- nothing is lost,
    // but it is not "sent to Kit" until the submit bar's own request flips every draft to open.
    var body = { id: D.id, label: label, quote: pending.quote, context: pending.context, source: 'page', draft: true };
    var def = LABEL_BY_ID[label];
    hideBar();
    try {
      var res = await post('feedback', body);
      if (navigator.vibrate) { try { navigator.vibrate(10); } catch (e) { /* unsupported */ } }
      toast(def ? labelText(def) : T.sent);
      pending = null;
      var s = getSelection(); if (s) s.removeAllRanges();
      applyLocalFeedback(res && res.feedback);
      loadFeedback();
    } catch (e) { toast(T.fail + e.message, true); }
  }
  async function sendNote(note) {
    if (!pending) return;
    var body = { id: D.id, kind: 'note', quote: pending.quote, note: note, context: pending.context, source: 'page', draft: true };
    hideBar();
    try {
      var res = await post('feedback', body);
      toast(T.sent);
      pending = null;
      var s = getSelection(); if (s) s.removeAllRanges();
      applyLocalFeedback(res && res.feedback);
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
  function highlightQuote(root, quote, color, fbId) {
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
      if (fbId) mark.setAttribute('data-fb-id', fbId);
      range.surroundContents(mark);
      return true;
    } catch (e) { return false; } // a range that can't be cleanly wrapped: leave it unhighlighted
  }
  var highlighted = {};
  function highlightAll(items) {
    items.forEach(function (f) {
      if (!f.id || highlighted[f.id] || !f.label || !f.quote) return;
      var def = LABEL_BY_ID[f.label];
      if (highlightQuote(content, f.quote, def ? def.color : null, f.id)) highlighted[f.id] = true;
    });
  }
  // Clicking an Annotations-panel item (R3, 2026-12-03): scroll to + briefly pulse whatever it
  // points at -- its highlighted quote (a label), or the verdict bar itself (a verdict); a plain
  // note with no quote has nothing on the page to point at, so this is simply a no-op for it.
  function pulse(el) {
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    // A heading (jumpToRevisedSection(), 2026-12-06) gets its own background-flash class --
    // mdshare.css's box-shadow ring reads oddly on a full-measure block of text.
    var cls = /^H[1-4]$/.test(el.tagName) ? 'fb-heading-pulse' : 'fb-pulse';
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    setTimeout(function () { el.classList.remove(cls); }, 1500);
  }
  function jumpToItem(f) {
    if (f.kind === 'verdict') { pulse(verdictBar); return; }
    var mark = content && content.querySelector('mark.fb-mark[data-fb-id="' + f.id + '"]');
    if (mark) pulse(mark);
  }

  // ---------- 2b. Verdict bar (可以 / 可以但… / 不行) ----------
  var verdictBar = document.createElement('div');
  verdictBar.className = 'verdict-bar'; verdictBar.id = 'verdict-bar'; verdictBar.setAttribute('role', 'group'); verdictBar.setAttribute('aria-label', T.verdictLabel);
  verdictBar.innerHTML = '<span class="vb-label">' + esc(T.verdictLabel) + '</span>' +
    LBL.VERDICTS.map(function (v) { return '<button type="button" data-verdict="' + esc(v.id) + '">' + esc(verdictText(v)) + '</button>'; }).join('') +
    '<form class="vb-note" hidden><textarea rows="2" maxlength="2000" placeholder="' + esc(T.verdictNotePh) + '"></textarea><div><button type="button" data-act="cancel">' + esc(T.cancel) + '</button><button type="submit" class="primary">' + esc(T.send) + '</button></div></form>' +
    '<span class="vb-status" id="vb-status" hidden></span>' +
    '<button type="button" class="vb-hint" id="vb-hint" hidden></button>';
  if (content && content.parentNode) content.parentNode.insertBefore(verdictBar, content.nextSibling);
  // Dynamic document endings (2026-12-06): the verdict bar now shows ONLY when the document
  // declares `ask: decide` or contains a `:::verdict` marker -- every other document gets its
  // ask-specific built-in fallback ending (or its own :::question cards) instead, never this bar
  // (see render.js). Computed straight from `D.content` (the raw markdown already embedded in
  // the page) via window.MDShareRender's own splitFrontmatter()/extractVerdictMarker(), rather
  // than depending on render()'s returned docMeta -- THIS script's own top-level code runs
  // SYNCHRONOUSLY as the browser parses it (no DOMContentLoaded gate), which is BEFORE app.js's
  // renderDoc() (deferred to DOMContentLoaded) ever executes on first load, so docMeta would
  // still be its initial `{}` the first time this ran. The element is always created either way
  // (every other piece of code in this section already assumes it exists via `$('vb-status')`
  // etc. -- `$` is a plain `document.getElementById`, which only finds elements actually in the
  // DOM) -- only its `hidden` state changes, so nothing downstream needs a null-check added.
  function computeShowVerdict() {
    var R = window.MDShareRender;
    if (!R || !R.splitFrontmatter) return true; // renderer somehow missing: fail open, same as before this feature
    var fm = R.splitFrontmatter(D.content || '');
    var ask = fm.meta.ask || 'review';
    var vm = R.extractVerdictMarker ? R.extractVerdictMarker(fm.body) : { hasMarker: false };
    // F5 (adversarial review fix, 2026-12-06): also show the bar when this document already HAS
    // a verdict row -- submitted, or a still-unsent DRAFT. Every document published before this
    // branch (or simply not `ask: decide`) has neither `ask: decide` nor a `:::verdict` marker,
    // so an owner who already tapped 可以/可以但…/不行 on it would otherwise lose the bar entirely:
    // it could never be seen again, let alone changed, and a pending (not yet sent) draft verdict
    // would have nothing on the page showing what will be sent or letting the owner delete it.
    // `cachedItems` (this file's own merged server+local feedback snapshot, declared further
    // down in the "Feedback pill + panel" section) is `undefined` on the very FIRST synchronous
    // call made right after this function is defined -- `(cachedItems || [])` degrades that to
    // "no verdict row yet", which is corrected the moment the real list is known: both
    // loadFeedback() and every optimistic local patch call syncVerdictVisibility() again (via
    // renderFeedbackUI()) once cachedItems actually holds the document's rows.
    //
    // Not chosen instead: also listing verdicts in the Feedback panel (the review's other
    // offered option). The panel already deliberately filters `kind === 'verdict'` out
    // (PLAN.md's own original design: the verdict bar IS the UI for a verdict, the panel is for
    // quote-anchored annotations) -- adding a second place that shows the same state would be
    // the "second engine for the same job" this project's own rule (ship-with-checks §3) rejects.
    // Restoring the bar's own visibility is the single change that makes the existing, intended
    // UI reachable again, with nothing new to keep in sync.
    var hasVerdictRow = (cachedItems || []).some(function (f) { return f.kind === 'verdict'; });
    return ask === 'decide' || !!vm.hasMarker || hasVerdictRow;
  }
  function syncVerdictVisibility() { verdictBar.hidden = !computeShowVerdict(); }
  syncVerdictVisibility();

  // Floating-stack polish (owner screenshot review, 2026-12-03): see mdshare.css's own comment on
  // `.verdict-bar`'s bottom margin -- an earlier version of this fix hid the Feedback/Restyle/
  // reading-modes pills via an IntersectionObserver-driven `body.vb-in-view` class the instant
  // any part of the verdict bar scrolled into view, which an e2e mutation proof caught disabling
  // reading-modes/Restyle entirely on any document short enough that the verdict bar is already
  // on screen with nothing to scroll. Replaced with a pure-CSS reserved margin below the bar, so
  // nothing here needs to react to scroll position at all.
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
  // Riley's own bug report (2026-12-04): he tapped 可以 on a document with no labels or cards
  // and believed he had responded, because a verdict only ever saves as a DRAFT -- it still
  // needs the dock's own "发给 Kit" press (#submit-bar's submit-btn, the ONE send path; a
  // verdict deliberately does NOT auto-submit, so a mis-tap is never sent by accident). Fixing
  // the actual confusion instead: right after ANY verdict tap, an inline hint appears under the
  // bar naming exactly what to do, with a one-tap shortcut that triggers the SAME #submit-bar
  // click handler (submitBtn.click() -- no second submit path), plus a brief attention pulse on
  // the dock button itself so the eye has somewhere to go. `submitBtn` is declared further down
  // this same top-to-bottom script (the dock/submit-bar section below) -- safe to reference from
  // a function that is only ever CALLED after the whole script has finished running once (a
  // click handler fires no earlier than that), the same hoisting-is-fine pattern every other
  // forward reference in this file (`submitAll`, from the verdict/label senders) already relies on.
  var vbHint = verdictBar.querySelector('.vb-hint');
  function verdictHintText() {
    return D.agentLabel ? fmt(T.verdictHintNamed, { s: D.agentLabel }) : T.verdictHintDefault;
  }
  function showVerdictHint() {
    vbHint.textContent = verdictHintText();
    vbHint.hidden = false;
    if (submitBtn) {
      submitBtn.classList.remove('pulse'); void submitBtn.offsetWidth; submitBtn.classList.add('pulse');
      setTimeout(function () { submitBtn.classList.remove('pulse'); }, 1600);
    }
  }
  vbHint.addEventListener('click', function () { if (submitBtn && !submitBtn.disabled) submitBtn.click(); });
  async function sendVerdict(verdict, note) {
    try {
      var res = await post('feedback', { id: D.id, verdict: verdict, note: note || null, source: 'page', draft: true });
      verdictBar.querySelector('.vb-note').hidden = true;
      renderVerdict({ verdict: verdict, note: note || null });
      toast(T.verdictSaved);
      applyLocalFeedback(res && res.feedback);
      loadFeedback();
      showVerdictHint();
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

  // ---------- R3 dock (2026-12-03 redesign): ONE bottom dock instead of six scattered floating
  // controls (owner screenshot review of submit-flow-390.png: '全部接受推荐', '0/3 已回答', the
  // feedback pill, a label toast, the reading-modes compass and Restyle piled into the same
  // ~150px band and overlapped each other and the footer; the old top submit bar also covered
  // '加备注' on scroll 0). Three zones, left to right: the Feedback entry ('反馈 N', this file),
  // the question status + 'accept all recommended' (question-cards.js writes into #mdock-mid --
  // same engine, no duplicate pill family), and the primary 'send' action (ex-submit-bar, kept
  // under id #submit-bar/.submit-count/.submit-btn unchanged so every existing e2e assertion
  // that reads those still holds -- only its PARENT and position move). Hidden entirely when
  // there is nothing dockable (no question cards and no feedback items yet) -- see
  // syncDockVisibility(). Reading modes (#modes-pill) and Restyle (#restyle-pill) are NOT folded
  // into this dock (see mdshare.css's 'R3 dock' comment on .restyle-pill/.modes-pill for why) --
  // they keep their own elements/ids/click handlers untouched (zero risk to their own, already
  // large, e2e coverage) and are simply lifted to sit stacked just above this dock instead of in
  // its way, via a dock-height-aware CSS offset (--mdock-h, set below).
  var mdock = document.createElement('div');
  mdock.className = 'mdock'; mdock.id = 'mdock'; mdock.hidden = true; mdock.setAttribute('role', 'toolbar'); mdock.setAttribute('aria-label', T.dock);
  var mdockMid = document.createElement('div');
  mdockMid.className = 'mdock-mid'; mdockMid.id = 'mdock-mid';
  mdock.appendChild(mdockMid);
  document.body.appendChild(mdock);
  // Dynamic height reserve (same measured-not-assumed precedent reading-modes.js's own
  // reserveBottomForPills() already set for the pill stack): the dock's rendered height varies
  // with text wrap at narrow widths/zoom levels, so a fixed CSS constant would under- or
  // over-reserve body padding and FAB clearance. Every consumer (article bottom padding, the
  // reading-modes/Restyle FAB stack, the toast) reads the SAME --mdock-h custom property instead
  // of guessing it independently.
  function syncDockHeight() {
    document.documentElement.style.setProperty('--mdock-h', mdock.hidden ? '0px' : Math.ceil(mdock.getBoundingClientRect().height) + 'px');
  }
  function syncDockVisibility() {
    var midHasVisibleChild = Array.prototype.some.call(mdockMid.children, function (c) { return !c.hidden; });
    mdock.hidden = pill.hidden && !midHasVisibleChild;
    syncDockHeight();
  }
  addEventListener('resize', syncDockHeight, { passive: true });
  // question-cards.js's own qc-pill/qc-accept-all append into #mdock-mid (falling back to
  // document.body if this file somehow hasn't run yet) and call refresh() after every update --
  // the one shared coordination point between the two files' independent update cycles.
  window.MDShareDock = { refresh: syncDockVisibility, mid: function () { return mdockMid; } };

  // ---------- Submit bar (R3, 2026-12-03): drafts -> open, in one tap. Now the dock's RIGHT
  // zone (moved out of its own fixed-top floating pill, which used to cover '加备注' on a fresh
  // load -- design-critic finding, submit-flow-light.png) -- same element id/classes/children
  // (#submit-bar/.submit-count/.submit-btn), so this is a pure reposition, not a rebuild. ----------
  // Riley's own words after answering 14 question cards one by one: "我没有 submit button … 怎么
  // 感觉没有 plannotator 酷" (no submit button; feels less cool than Plannotator). Every quick
  // label/note/verdict/answer now saves as a DRAFT as it happens (nothing is ever lost); this
  // bar is the one explicit, satisfying "send" action -- appears the moment there is >=1 draft,
  // shows what's about to go out, and flips every draft of this document to 'open' in one POST.
  var submitBar = document.createElement('div');
  submitBar.className = 'submit-bar'; submitBar.id = 'submit-bar'; submitBar.hidden = true; submitBar.setAttribute('role', 'status');
  submitBar.innerHTML = '<span class="submit-count"></span><button type="button" class="submit-btn"></button>';
  mdock.appendChild(submitBar);
  var submitBtn = submitBar.querySelector('.submit-btn');
  var submitCount = submitBar.querySelector('.submit-count');
  function questionCounts() {
    var els = content ? content.querySelectorAll('.md-question') : [];
    var total = els.length, answered = 0;
    els.forEach(function (c) { if (c.classList.contains('mq-answered')) answered++; });
    return { total: total, answered: answered };
  }
  // `n`: the total pending draft count -- the dock's own right-zone button reads '发给 Kit (N)'
  // (the task's literal ask for the dock contract), not just a plain '发给 Kit', so the primary
  // action itself always shows what's about to go out, not only the smaller .submit-count text
  // beside it.
  function submitButtonLabel(n) {
    var base = D.agentLabel ? fmt(T.submitBtnNamed, { s: D.agentLabel }) : T.submitBtnDefault;
    return n ? base + ' (' + n + ')' : base;
  }
  // `items`: the full feedback list loadFeedback() already fetched -- no second request.
  function renderSubmitBar(items) {
    var drafts = items.filter(function (f) { return f.status === 'draft'; });
    if (!drafts.length) { submitBar.hidden = true; syncDockVisibility(); return; }
    var marks = drafts.filter(function (f) { return f.kind !== 'answer'; }).length;
    var q = questionCounts();
    var parts = [];
    if (marks) parts.push(fmt(T.submitMarked, { n: marks }));
    if (q.total) parts.push(fmt(T.submitAnswered, { a: q.answered, t: q.total }));
    submitBar.hidden = false;
    submitBar.classList.remove('submit-done');
    submitCount.textContent = parts.join(' · ');
    submitBtn.textContent = submitButtonLabel(drafts.length);
    submitBtn.disabled = false;
    syncDockVisibility();
  }
  async function submitAll() {
    submitBtn.disabled = true;
    try {
      // H2 (adversarial review fix, 2026-12-03): wait for every answer POST question-cards.js
      // still has in flight before telling the server to submit. Before this fix, "全部接受推荐"
      // immediately followed by a tap on 发给 Kit could show "已发送 ✓" while one answer write was
      // still on the wire -- the submit's own PATCH (status=eq.draft -> open) ran BEFORE that
      // answer's draft row existed, so it was never included and was left behind forever (the
      // review's H2, scenario 2: "3 s later server: q-534f:open q-d576:draft"). question-cards.js
      // may not have loaded on a page with no question cards at all, so this is defensive.
      if (window.MDShareQuestionCards && window.MDShareQuestionCards.flush) await window.MDShareQuestionCards.flush();
      await post('feedback', { submit: true, doc: D.id });
      // CI fix (2026-12-04): bump `renderSeq` (see its own comment above) the instant the submit
      // POST itself settles -- an EARLIER write's own still-in-flight background loadFeedback()
      // GET (issued before this submit, carrying pre-submit draft data) must never be allowed to
      // land after this point and revert the confirmation state below back to "has a draft".
      // Keep `cachedItems` consistent with what the server now has (every draft of this doc is
      // 'open') so anything reading it before the scheduled loadFeedback() below runs sees the
      // same truth the DOM already shows.
      renderSeq++;
      cachedItems = cachedItems.map(function (f) { return f.status === 'draft' ? Object.assign({}, f, { status: 'open' }) : f; });
      // Live feedback loop (2026-12-06 PRD): a distinct confirmation toast on SUBMIT itself (not
      // the quick per-tap "已记下" draft toast above) -- names when to expect the FIRST visible
      // sign of progress (the ack chip this same page now polls for), closing the "did that even
      // go anywhere?" gap the dock bar's own quieter inline text doesn't fully answer.
      toast(D.agentLabel ? fmt(T.sentToKitNamed, { s: D.agentLabel }) : T.sentToKitDefault);
      submitBar.classList.add('submit-done');
      submitCount.textContent = D.agentLabel ? fmt(T.submitDone, { s: D.agentLabel }) : T.submitDoneDefault;
      submitBtn.textContent = submitButtonLabel(0);
      // The verdict bar's own "not sent yet" hint (above) is now stale -- this submit (whether
      // from the dock button directly or the hint's own one-tap shortcut) just sent everything.
      if (vbHint) vbHint.hidden = true;
      if (navigator.vibrate) { try { navigator.vibrate([10, 40, 10]); } catch (e) { /* unsupported */ } }
      // Leave the confirmation on screen for a moment before the next loadFeedback() (which now
      // sees zero drafts) hides the bar -- an instant hide would read as the tap doing nothing.
      // CI fix (2026-12-04, run 47330381922): hide the bar from what THIS tab already knows (the
      // submit succeeded, so every draft is now 'open' in cachedItems) instead of depending on the
      // follow-up GET. That GET used to be the only thing that could hide the bar: when it failed,
      // or was discarded as stale by renderSeq, the bar sat on "已发给 Kit ✓" forever even though
      // the server already had zero drafts (the CI diagnostic showed exactly that state). The GET
      // still runs right after, to pick up anything another device changed.
      setTimeout(function () {
        renderSeq++;
        renderFeedbackUI(cachedItems);
        loadFeedback();
      }, 1700);
    } catch (e) {
      toast(T.submitFail + e.message, true);
      submitBtn.disabled = false;
    }
  }
  submitBtn.addEventListener('click', submitAll);

  // ---------- Live feedback loop (2026-12-06, "mdshare live feedback" PRD): close the silent
  // gap between submit and resolve (Riley's own measured report: ~4 minutes of nothing visible
  // on the open page). Two parts:
  //  a. Inline status under a highlighted passage (renderInlineStatus, called from
  //     renderFeedbackUI below): a small "Kit 正在改…" chip once an agent acks an open item
  //     (migration 029's ack_at/ack_note, POST ?action=ack), and a reply card ("Kit：<reply>" +
  //     "看新版 →", or "已改好 · 看新版 →" with no reply) once it resolves -- only for an item
  //     that is actually highlighted (has a label + a quote this page could anchor a mark to); a
  //     plain note with no quote has nothing on the page to attach inline status to, same as
  //     jumpToItem()'s own no-op case above.
  //  b. Polling (schedulePoll/loadFeedback below): while the tab is VISIBLE and this document has
  //     at least one item still 'open' (not yet acked, or acked but not yet resolved -- both read
  //     the same `status: 'open'`), re-GET feedback every POLL_FAST_MS so an ack chip or a
  //     resolved reply appears with NO reload; backs off to POLL_SLOW_MS after
  //     POLL_BACKOFF_AFTER_MS of continuous polling, and stops entirely the instant nothing is
  //     open (pollStartedAt resets to 0, so a LATER new open item starts fresh at the fast
  //     interval, not wherever the backoff had drifted to). Hidden tabs never poll -- the
  //     existing beacon/read-receipt code above already treats `document.hidden` the same way --
  //     and polling resumes immediately on `visibilitychange` back to visible. This is the SAME
  //     GET ?action=feedback loadFeedback() already calls (one credential, one rate limit,
  //     READ_RATE_LIMIT 60/min -- a poll every 15s is nowhere near it), never a second endpoint.
  var POLL_FAST_MS = 15000, POLL_SLOW_MS = 60000, POLL_BACKOFF_AFTER_MS = 10 * 60000;
  var pollTimer = null, pollStartedAt = 0;
  function hasPendingFeedback(items) { return (items || []).some(function (f) { return f.status === 'open'; }); }
  function stopPolling() { if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } }
  function schedulePoll() {
    stopPolling();
    if (document.visibilityState !== 'visible') return; // resumed by the visibilitychange listener below
    if (!hasPendingFeedback(cachedItems)) { pollStartedAt = 0; return; }
    if (!pollStartedAt) pollStartedAt = Date.now();
    var delay = (Date.now() - pollStartedAt) > POLL_BACKOFF_AFTER_MS ? POLL_SLOW_MS : POLL_FAST_MS;
    pollTimer = setTimeout(function () { loadFeedback(); }, delay);
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') schedulePoll(); else stopPolling();
  });
  addEventListener('pagehide', stopPolling);

  // Under a highlighted passage: an ack chip while an agent is working on it, or a reply card
  // once it resolves. Fully owned elements (class `fb-inline`), cleared and rebuilt on every
  // render -- cheap at this scale, and simpler than diffing against the previous pass.
  function clearInlineStatus() {
    if (!content) return;
    var old = content.querySelectorAll('.fb-inline');
    for (var i = 0; i < old.length; i++) old[i].parentNode.removeChild(old[i]);
  }
  function ackChipText(f) {
    var base = D.agentLabel ? fmt(T.ackChipNamed, { s: D.agentLabel }) : T.ackChip;
    return f.ack_note ? base + '\uff08' + f.ack_note + '\uff09' : base;
  }
  function replyPrefixText() { return D.agentLabel ? fmt(T.replyPrefixNamed, { s: D.agentLabel }) : T.replyPrefix; }
  function renderInlineStatus(items) {
    clearInlineStatus();
    if (!content) return;
    items.forEach(function (f) {
      if (f.kind === 'verdict' || !f.quote) return;
      var mark = content.querySelector('mark.fb-mark[data-fb-id="' + f.id + '"]');
      if (!mark) return;
      var el = document.createElement('span');
      el.setAttribute('data-fb-inline-id', f.id);
      if (f.status === 'resolved') {
        el.className = 'fb-inline fb-inline-resolved';
        var link = f.resolved_in ? (' <a href="/v/' + esc(f.resolved_in) + '#fb-' + esc(f.id) + '">' + esc(T.viewNewVersion) + '</a>') : '';
        el.innerHTML = (f.reply ? ('<b>' + esc(replyPrefixText()) + '</b>' + esc(f.reply)) : esc(T.resolvedShort)) + link;
      } else if (f.status === 'open' && f.ack_at) {
        el.className = 'fb-inline fb-inline-ack';
        el.textContent = ackChipText(f);
      } else {
        return; // nothing to show inline yet (no ack, not resolved)
      }
      mark.insertAdjacentElement('afterend', el);
    });
  }

  // ---------- Feedback pill + panel (lists quick labels, notes and the verdict) ----------
  // The dock's LEFT zone (R3 dock redesign) -- same element id/class, just appended to #mdock
  // instead of document.body. The panel itself stays a document.body-level floating/sheet
  // surface (bottom sheet on phone, right column on wide desktop), unchanged.
  var pill = document.createElement('button');
  pill.type = 'button'; pill.className = 'fb-pill'; pill.id = 'fb-pill'; pill.hidden = true;
  var panel = document.createElement('div');
  panel.className = 'fb-panel'; panel.id = 'fb-panel'; panel.hidden = true; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', T.fb);
  var panelHead = document.createElement('div');
  panelHead.className = 'fb-panel-head';
  panelHead.innerHTML = '<b class="fb-panel-title"></b><button type="button" class="fb-panel-close" aria-label="' + esc(T.close) + '">\u00d7</button>';
  var panelBody = document.createElement('div');
  panelBody.className = 'fb-panel-body';
  panel.appendChild(panelHead); panel.appendChild(panelBody);
  panelHead.querySelector('.fb-panel-close').addEventListener('click', function () { panel.hidden = true; });
  mdock.insertBefore(pill, mdock.firstChild); document.body.appendChild(panel);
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
  // R3: a submitted item's status line names WHO handled it when known ("Kit 已处理"), rather
  // than a generic "已处理" -- the task's own example. Falls back to the generic text when the
  // document's origin names no agent.
  function statusText(f) {
    if (f.status === 'resolved' && D.agentLabel) return fmt(T.handled, { s: D.agentLabel });
    return T[f.status] || f.status;
  }
  var itemsById = {};
  // CI fix (2026-12-04): the local snapshot every optimistic render (sendLabel/sendNote/
  // sendVerdict/deleteDraftItem/editDraftItem, and the answers-changed listener below) patches
  // before the next loadFeedback() GET confirms it from the server -- see applyLocalFeedback()
  // above and renderFeedbackUI() below.
  var cachedItems = [];
  // Draft items only: delete removes the row outright; edit changes its note text in place.
  // Both are scoped server-side to status 'draft' (api/_lib/activity.js), so a tap here can
  // never touch something already submitted -- these buttons simply aren't rendered for those.
  // L2 (adversarial review fix, 2026-12-03): for a `kind:'answer'` item, dispatch
  // `mdshare:answer-row-synced` right after the server call succeeds -- question-cards.js's own
  // in-memory `answers`/localStorage copy (and the DOM it drives) is a completely separate store
  // from this panel, so without this, deleting an answer draft here left the card permanently
  // "已回答" with nothing left to send (the server row was gone but the card never heard about
  // it), and editing one's note got silently erased the next time the card itself changed
  // (activity.js's editDraftFeedback now writes an answer's note into `answer.note`, the SAME
  // field question-cards.js's own composeAnswer()/persist() read and write, instead of the row's
  // unused top-level `note` column -- this event is what makes that visible without a reload).
  async function deleteDraftItem(id) {
    var f = itemsById[id];
    try {
      await post('feedback', { deleteDraft: true, ids: [id] });
      toast(T.deleted);
      if (f && f.kind === 'answer' && f.question_key) document.dispatchEvent(new CustomEvent('mdshare:answer-row-synced', { detail: { questionKey: f.question_key, deleted: true } }));
      // CI fix (2026-12-04): same optimistic-then-reconcile pattern as applyLocalFeedback() above
      // -- the panel/pill/submit-bar drop this item instantly instead of waiting on the next GET.
      cachedItems = cachedItems.filter(function (x) { return x.id !== id; });
      renderSeq++;
      renderFeedbackUI(cachedItems);
      loadFeedback();
    } catch (e) { toast(T.fail + e.message, true); }
  }
  async function editDraftItem(id, note) {
    var f = itemsById[id];
    try {
      await post('feedback', { editId: id, note: note });
      toast(T.editSaved);
      if (f && f.kind === 'answer' && f.question_key) document.dispatchEvent(new CustomEvent('mdshare:answer-row-synced', { detail: { questionKey: f.question_key, note: note } }));
      cachedItems = cachedItems.map(function (x) { return x.id === id ? Object.assign({}, x, { note: note }) : x; });
      renderSeq++;
      renderFeedbackUI(cachedItems);
      loadFeedback();
    } catch (e) { toast(T.fail + e.message, true); }
  }
  panelBody.addEventListener('click', function (e) {
    var item = e.target.closest('.fb-item'); if (!item) return;
    var id = item.getAttribute('data-fb-id');
    if (e.target.closest('[data-act="delete"]')) { deleteDraftItem(id); return; }
    if (e.target.closest('[data-act="edit"]')) {
      var form = item.querySelector('.fb-edit-form');
      form.hidden = !form.hidden;
      if (!form.hidden) form.querySelector('textarea').focus();
      return;
    }
    if (e.target.closest('[data-act="cancel"]')) { item.querySelector('.fb-edit-form').hidden = true; return; }
    if (e.target.closest('.fb-edit-form') || e.target.closest('.fb-item-actions')) return;
    // Anywhere else in the item: scroll to + pulse whatever it points at (Plannotator-grade
    // polish -- clicking an annotation in the panel/sheet jumps to it on the page).
    var f = itemsById[id];
    if (f) jumpToItem(f);
  });
  panelBody.addEventListener('submit', function (e) {
    var form = e.target.closest('.fb-edit-form'); if (!form) return;
    e.preventDefault();
    var item = form.closest('.fb-item');
    editDraftItem(item.getAttribute('data-fb-id'), form.querySelector('textarea').value);
  });
  async function loadFeedback() {
    var mySeq = ++renderSeq;
    try {
      var r = await fetch('/api/doc?action=feedback&id=' + encodeURIComponent(D.id), { credentials: 'same-origin' });
      if (!r.ok) return;
      var items = (await r.json()).items || [];
      // CI fix (2026-12-04): a newer render (another loadFeedback() issued after this one, or
      // any of this file's own optimistic patches) already happened while this GET was in
      // flight -- see `renderSeq`'s own comment above. Applying this GET's now-stale snapshot
      // would silently revert that newer state (observed directly: the submit bar's
      // 'submit-done' confirmation reverting back to "has a draft" when an EARLIER write's own
      // background GET resolved just after the submit).
      if (renderSeq !== mySeq) return;
      cachedItems = items;
      renderFeedbackUI(items);
    } catch (e) { schedulePoll(); /* the panel is optional; still retry on the usual schedule */ }
  }
  // CI fix (2026-12-04): the body of loadFeedback() used to run only after its own fetch
  // resolved -- factored out so applyLocalFeedback()/deleteDraftItem()/editDraftItem() (above)
  // and the answers-changed listener (below) can call it SYNCHRONOUSLY against a locally-patched
  // `cachedItems`, the instant a write this tab just made settles, without waiting for this GET
  // to come back round-trip. loadFeedback() itself (the authoritative GET) still calls this too,
  // and remains the only thing that can ever pick up another device's concurrent write.
  function renderFeedbackUI(items) {
    itemsById = {};
    items.forEach(function (f) { itemsById[f.id] = f; });
    var annotations = items.filter(function (f) { return f.kind !== 'verdict'; });
    var open = annotations.filter(function (f) { return f.status === 'open'; }).length;
    var summary = labelSummary(annotations);
    pill.hidden = items.length === 0;
    pill.textContent = T.fb + (open ? ' · ' + open + ' ' + T.open : ' · ' + annotations.length) + (summary ? ' · ' + summary : '');
    pill.classList.toggle('has-open', open > 0);
    syncDockVisibility();
    panelHead.querySelector('.fb-panel-title').textContent = T.annotations + ' ' + items.length;
    panelBody.innerHTML = (summary ? '<div class="fb-summary">' + esc(summary) + '</div>' : '') + (annotations.length ? annotations.map(function (f) {
      var isDraft = f.status === 'draft';
      return '<div class="fb-item" data-status="' + esc(f.status) + '" data-fb-id="' + esc(f.id) + '"><div class="fb-head"><b>' + esc(itemKindText(f)) + '</b><span class="fb-status">' + esc(statusText(f)) +
        (f.resolved_in ? ' · <a href="/v/' + esc(f.resolved_in) + '">' + esc(T.inVer) + '</a>' : '') + '</span></div>' +
        (f.quote ? '<blockquote>' + esc(f.quote) + '</blockquote>' : '') + (f.note ? '<p>' + esc(f.note) + '</p>' : '') +
        (isDraft ? '<div class="fb-item-actions"><button type="button" data-act="edit">' + esc(T.edit) + '</button><button type="button" data-act="delete">' + esc(T.delete) + '</button></div>' +
          '<form class="fb-edit-form" hidden><textarea rows="2" maxlength="2000">' + esc(f.note || '') + '</textarea><div><button type="button" data-act="cancel">' + esc(T.cancel) + '</button><button type="submit" class="primary">' + esc(T.save) + '</button></div></form>' : '') +
        '</div>';
    }).join('') : '<div class="fb-empty">' + esc(T.none) + '</div>');
    highlightAll(annotations);
    renderInlineStatus(annotations);
    // The most recent verdict (items are newest-first) decides the bar's picked state.
    renderVerdict(items.filter(function (f) { return f.kind === 'verdict'; })[0] || null);
    renderSubmitBar(items);
    // F5 (adversarial review fix, 2026-12-06): re-check the bar's own visibility every time the
    // merged list changes -- the FIRST computeShowVerdict() call (above, at script load) ran
    // before `cachedItems` held anything; this is what actually restores the bar for an existing
    // verdict once the real list (or this tab's own optimistic patch) is known.
    syncVerdictVisibility();
    // Live feedback loop (2026-12-06): every render decision re-evaluates whether to keep
    // polling -- see schedulePoll()'s own comment above.
    schedulePoll();
  }
  loadFeedback();

  // question-cards.js dispatches this after every answer change (a pick, "接受推荐", "全部接受
  // 推荐", Other…/note/Skip) -- an answer draft never otherwise goes through this file's own
  // write path, so without this the submit bar/pill/panel would miss it entirely until the next
  // page load. CI fix (2026-12-04): `detail.questionKey`/`detail.keep` (question-cards.js's own
  // `persist()`, passed through -- see that file's comment) let this patch `cachedItems` and
  // re-render SYNCHRONOUSLY the instant the write settles, the same optimistic-then-reconcile
  // pattern as applyLocalFeedback() above -- without it, the submit bar's very first appearance
  // for a page whose FIRST-EVER draft is a card answer (H2's own test scenario) depended on this
  // listener's loadFeedback() GET completing within the e2e test's short wait budget, which the
  // CI runner's slower connection sometimes missed even though the write itself had already
  // succeeded (same root cause class as sendLabel/sendNote/sendVerdict, above). The synthetic
  // local row carries no real id (`local:<key>`) -- loadFeedback()'s own GET, still called right
  // after, replaces it with the server's real row (and is the only thing that can ever notice
  // ANOTHER device's concurrent answer) -- this optimistic patch only has to be good enough for
  // "is there at least one draft, for THIS question, right now", which it always is.
  document.addEventListener('mdshare:answers-changed', function (e) {
    var d = (e && e.detail) || {};
    if (d.questionKey) {
      cachedItems = cachedItems.filter(function (f) { return !(f.kind === 'answer' && f.question_key === d.questionKey); });
      if (d.keep) cachedItems = [{ id: 'local:' + d.questionKey, kind: 'answer', question_key: d.questionKey, status: 'draft' }].concat(cachedItems);
      renderSeq++;
      renderFeedbackUI(cachedItems);
    }
    loadFeedback();
  });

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
    // Dynamic document endings (2026-12-06): an edit-save may have changed the document's own
    // `ask`/`:::verdict` declaration -- re-check every time, not just once at load.
    syncVerdictVisibility();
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

  // ---------- 4. New version: best-effort jump to the revised section (2026-12-06 PRD) ----------
  // Arriving via a resolved item's inline "看新版 →" link (#fb-<id>, set by renderInlineStatus
  // above): the OLD document's feedback row named a section heading at the time it was filed
  // (context.heading, selectionInfo()); this best-effort matches that same heading text in the
  // NEW version's own rendered headings and scrolls/pulses it, so the reader lands on the
  // revised passage instead of just the top of the new page. Looked up from D.parentId (the
  // version this page replaces, already embedded for the existing "What changed" diff above) --
  // never a second write, read-only, and simply does nothing when the heading can't be matched
  // (a heavily restructured revision, or the item was never a labelled/quoted one to begin with).
  (function jumpToRevisedSection() {
    var m = /^#fb-(fb_[A-Za-z0-9_-]{1,40})$/.exec(location.hash);
    if (!m || !D.parentId || !content) return;
    fetch('/api/doc?action=feedback&id=' + encodeURIComponent(D.parentId), { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var item = j && (j.items || []).filter(function (f) { return f.id === m[1]; })[0];
        var heading = item && item.context && item.context.heading;
        if (!heading) return;
        var hs = content.querySelectorAll('h1, h2, h3, h4');
        for (var i = 0; i < hs.length; i++) {
          if (headingText(hs[i]) === heading) { pulse(hs[i]); return; }
        }
      })
      .catch(function () { /* best effort only */ });
  })();

  // `poll` (e2e instrumentation, 2026-12-06): forces an immediate feedback re-fetch without
  // waiting for schedulePoll()'s own timer -- e2e/run.mjs's live-feedback test calls this
  // instead of waiting out a real 15s interval; production code never calls it directly.
  window.MDShareLoop = { diff: diff, beacon: beacon, poll: loadFeedback };
})();
