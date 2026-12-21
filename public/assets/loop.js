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
  // Pure helpers (feedback toast, 2026-12-21): no DOM and nothing page-specific, exported BEFORE the
  // owner-page check below so tests/feedback-toast.test.mjs can load this file in a node `vm` and call them.
  // blockFor() only reads tagName/className/parentElement, so plain objects stand in for elements there.
  window.MDShareLoopHelpers = { lines: lines, diff: diff, findIn: findIn, locateQuote: locateQuote, blockFor: blockFor, plainText: plainText, mdBlocks: mdBlocks, firstChangedBlock: firstChangedBlock };
  var D = window.MDShareState || {};
  if (D.view !== 'doc' || !D.authed || !D.id) return;
  var content = $('content');
  var zh = ((D.content || '').match(/[\u3400-\u9fff]/g) || []).length > 30;
  var T = zh
    ? { note: '写一句…', sent: '已记下，Kit 会处理', fail: '没发出去：', notePh: '想让 Kit 怎么改？', send: '发送', cancel: '取消', fb: '反馈', none: '还没有反馈。选中文字就能反馈。', open: '待处理', draft: '草稿', resolved: '已处理', dismissed: '已忽略', inVer: '新版', diffTitle: '和上一版相比', same: '两版内容一样。', loading: '加载中…', close: '关闭', verdictLabel: '这篇文档：', verdictNotePh: '可以但…想说点什么？', verdictSaved: '已记下你的看法', verdictCurrent: '当前：', verdictHintDefault: '已记下，还没发送 · 点"发送"发出', verdictHintNamed: '已记下，还没发送 · 点"发给 %s"发出', answerLabel: '回答', annotations: '标注', edit: '编辑', save: '保存', delete: '删除', deleted: '已删除', editSaved: '已保存', submitMarked: '已标 %n 处', submitAnswered: '已答 %a/%t', submitBtnDefault: '发送', submitBtnNamed: '发给 %s', submitDone: '已发给 %s ✓', submitDoneDefault: '已发送 ✓', submitFail: '没发出去，再试一次：', handled: '%s 已处理', dock: '文档操作栏', sentToKitDefault: '已发给 Kit，一般 2 分钟内开始处理', sentToKitNamed: '已发给 %s，一般 2 分钟内开始处理', sentToKitToken: '已发给 %s，它下次开工时处理', replyPrefix: 'Kit：', replyPrefixNamed: '%s：', resolvedShort: '已改好', viewNewVersion: '看新版 →', sentState: '已发送', stuck: '还没接到 · 已等 %n 分钟', ackLineDefault: 'Kit 收到了 · %t', ackLineNamed: '%s 收到了 · %t', repliesBadge: '回复 %n', repliesHead: '回复 (%n)' }
    : { note: 'Note…', sent: 'Sent to the author', fail: 'Not sent: ', notePh: 'What should change?', send: 'Send', cancel: 'Cancel', fb: 'Feedback', none: 'No feedback yet. Select text to leave some.', open: 'Open', draft: 'Draft', resolved: 'Resolved', dismissed: 'Dismissed', inVer: 'new version', diffTitle: 'Changes from the previous version', same: 'Both versions are identical.', loading: 'Loading…', close: 'Close', verdictLabel: 'This document:', verdictNotePh: 'Approved, but what should change?', verdictSaved: 'Your verdict is saved', verdictCurrent: 'Current:', verdictHintDefault: 'Saved, not sent yet \u00b7 Tap "Send" to send', verdictHintNamed: 'Saved, not sent yet \u00b7 Tap "Send to %s" to send', answerLabel: 'Answer', annotations: 'Annotations', edit: 'Edit', save: 'Save', delete: 'Delete', deleted: 'Deleted', editSaved: 'Saved', submitMarked: '%n marked', submitAnswered: '%a/%t answered', submitBtnDefault: 'Send', submitBtnNamed: 'Send to %s', submitDone: 'Sent to %s ✓', submitDoneDefault: 'Sent ✓', submitFail: 'Not sent, try again: ', handled: '%s handled this', dock: 'Document actions', sentToKitDefault: 'Sent to Kit, usually picked up within 2 minutes', sentToKitNamed: 'Sent to %s, usually picked up within 2 minutes', sentToKitToken: 'Sent to %s, picked up next time it starts working', replyPrefix: 'Kit: ', replyPrefixNamed: '%s: ', resolvedShort: 'Fixed', viewNewVersion: 'See the new version →', sentState: 'Sent', stuck: 'Not picked up yet \u00b7 waited %n min', ackLineDefault: 'Kit received it \u00b7 %t', ackLineNamed: '%s received it \u00b7 %t', repliesBadge: '%n replied', repliesHead: 'Replies (%n)' };
  var fmt = function (s, repl) { return Object.keys(repl).reduce(function (acc, k) { return acc.split('%' + k).join(repl[k]); }, s); };
  // Done toast + auto-jump (feedback toast, 2026-12-21). %s is the agent's name (D.agentLabel, default Kit).
  Object.assign(T, zh
    ? { doneOne: '%s 改好了', doneMany: '%s 改好了 %n 处', replied: '%s 回复了', repliedMany: '%s 回复了 %n 条', viewReply: '查看', jumpIn: '%n 秒后跳到新版' }
    : { doneOne: '%s made the change', doneMany: '%s made %n changes', replied: '%s replied', repliedMany: '%s replied to %n items', viewReply: 'View', jumpIn: 'Opening the new version in %n s' });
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
  function hideBar() { bar.hidden = true; bar.querySelector('.fb-note').hidden = true; bar.classList.remove('noting'); document.dispatchEvent(new CustomEvent('mdshare:selection-hide')); }
  var selTimer;
  function onSelect() {
    clearTimeout(selTimer);
    selTimer = setTimeout(function () {
      if (bar.classList.contains('noting')) return;
      var info = selectionInfo();
      if (!info) { hideBar(); pending = null; return; }
      pending = info; place(info.rect);
      // Inline answer cards (migration 030, 2026-12-07): the ONLY hook public/assets/inline-cards.js
      // needs into this file -- a plain DOM event carrying the same {quote, context, rect} this
      // bar already placed itself with, so a second selection-toolbar row ("Explain here") can be
      // positioned and shown without inline-cards.js duplicating selectionInfo()/place() here.
      document.dispatchEvent(new CustomEvent('mdshare:selection', { detail: info }));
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
    // The Replies summary (2026-12-07 receipts fix) can jump to a question-card answer too --
    // a card has no highlighted <mark> of its own (it isn't selected text), so this matches by
    // the card's own data-question-key instead (SAFE_QUESTION_KEY, defined with the receipt
    // helpers further down -- re-checked here even though the server already constrains the
    // charset, same defensive posture as renderCardReceipts()).
    if (f.kind === 'answer' && f.question_key && SAFE_QUESTION_KEY.test(f.question_key)) {
      var card = content && content.querySelector('.md-question[data-question-key="' + f.question_key + '"]');
      if (card) pulse(card);
      return;
    }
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
    '<button type="button" class="vb-hint" id="vb-hint" hidden></button>' +
    // Live feedback loop receipts (2026-12-07 fix): a verdict is a whole-document submission with
    // no quote to anchor an inline chip/reply card to (renderInlineStatus below only ever attaches
    // to a highlighted <mark>) -- Riley answered 3 decision cards/verdicts on 2026-12-07 and Kit's
    // reply never showed anywhere on the page. This is the verdict's own receipt slot, filled by
    // renderVerdictReceipt() from the SAME sent/ack/resolved state every other receipt uses.
    '<span class="vb-receipt fb-receipt" id="vb-receipt" hidden></span>';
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
  // Layout change (2026-12-20, D4/D8): the back-to-top arrow lives IN the dock. A dock is never on top of text; the floating arrow was, and the 50 px
  // reading lane kept for it squeezed every phone paragraph. app.js shows it past the same scroll threshold as the floating one; mdshare.css hides the
  // floating one while a dock is up (and the arrow floats again, on the reader's way up or at the end, whenever the dock is hidden).
  var dockUp = document.createElement('button');
  dockUp.type = 'button'; dockUp.className = 'btn icon dock-up'; dockUp.id = 'dock-up'; dockUp.textContent = '\u2191';
  dockUp.setAttribute('aria-label', zh ? '回到顶部' : 'Back to top');
  dockUp.addEventListener('click', function () { var t = document.getElementById('to-top'); if (t) t.click(); else window.scrollTo(0, 0); });
  mdock.appendChild(dockUp);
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
  // P5 B11: the label comes from the agent's own label and can be long. The wording goes in its own span
  // that ellipsises, the "(n)" stays visible beside it, and the full text is the tooltip/aria-label.
  function setSubmitLabel(n) {
    var base = D.agentLabel ? fmt(T.submitBtnNamed, { s: D.agentLabel }) : T.submitBtnDefault;
    submitBtn.textContent = '';
    var lbl = document.createElement('span'); lbl.className = 'submit-lbl'; lbl.textContent = base; submitBtn.appendChild(lbl);
    if (n) submitBtn.appendChild(document.createTextNode(' (' + n + ')'));
    submitBtn.title = submitButtonLabel(n);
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
    setSubmitLabel(drafts.length);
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
      // Token-origin expectation (2026-12-07 receipts fix): a document created by a token with
      // no OpenClaw-session origin (Claude Code, Codex -- D.agentTokenOrigin, api/render.js
      // resolveAgentLabel()) has no background run that will "usually start within 2 minutes";
      // it only picks feedback up the next time a human starts that agent working.
      toast(D.agentTokenOrigin && D.agentLabel ? fmt(T.sentToKitToken, { s: D.agentLabel }) : (D.agentLabel ? fmt(T.sentToKitNamed, { s: D.agentLabel }) : T.sentToKitDefault));
      submitBar.classList.add('submit-done');
      submitCount.textContent = D.agentLabel ? fmt(T.submitDone, { s: D.agentLabel }) : T.submitDoneDefault;
      setSubmitLabel(0);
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

  // Receipts (2026-12-07 fix, Riley's own bug report: he answered 3 decision cards/verdicts,
  // Kit replied within minutes, and the page showed nothing -- he had no way to tell anyone was
  // even working on it). ONE state machine, ONE set of helpers, rendered in FOUR places: under a
  // highlighted passage (renderInlineStatus, quote-anchored items only), under its own question
  // card (renderCardReceipts, kind:'answer'), under the verdict bar (renderVerdictReceipt), and
  // inside every Feedback-panel item (renderFeedbackUI's own panelBody build, below) -- the one
  // place a quote-less note (no highlight to attach to) ever gets a receipt at all. States, in
  // order (an item only ever shows the most advanced one it has reached):
  //   1. sent      status 'open', no ack_at yet                  -- T.sentState ("已发送")
  //   2. stuck     sent, but STILL no ack after STUCK_AFTER_MIN  -- T.stuck (muted warning,
  //                informational only -- polling never stops because of it)
  //   3. ack       ack_at set, not yet resolved                  -- "<agent> 收到了 · <time>"
  //                (+ ack_note in parens, e.g. "开始做：…")
  //   4. resolved  status 'resolved'                             -- "<agent>：<reply>" + a
  //                "看新版 →" link when resolved_in is set, or just "已改好 · 看新版 →" with no
  //                reply. A 'dismissed' item gets no receipt here (its panel status chip already
  //                says so); a 'draft' item never reaches createFeedback()'s submitted state at
  //                all, so it never gets a receipt either -- consistent with every other
  //                submit-gated UI piece in this file.
  // Elapsed time is measured from `created_at` (no new column -- migration 029 already added
  // everything this feature needs; `created_at` is set once, at the ORIGINAL tap, which is at
  // most a few seconds to a minute before the dock's own submit in the normal flow, close enough
  // for a minute-granularity "how long has this been waiting" signal).
  var STUCK_AFTER_MIN = 5;
  function minutesSince(iso) { return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000)); }
  function hhmm(iso) {
    var d = new Date(iso); var h = d.getHours(), m = d.getMinutes();
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }
  function replyPrefixText() { return D.agentLabel ? fmt(T.replyPrefixNamed, { s: D.agentLabel }) : T.replyPrefix; }
  function ackLineText(f) {
    var base = D.agentLabel ? fmt(T.ackLineNamed, { s: D.agentLabel, t: hhmm(f.ack_at) }) : fmt(T.ackLineDefault, { t: hhmm(f.ack_at) });
    return f.ack_note ? base + '\uff08' + f.ack_note + '\uff09' : base;
  }
  // HTML (not textContent): the agent prefix is bold and a resolved item may carry a link -- the
  // only two receipt states that are ever more than plain text. `f.reply`/`f.ack_note` are
  // agent-authored text, always run through esc() here, never trusted as markup (same posture as
  // every other reader-/agent-authored string this file renders, e.g. labelText/verdictText).
  function replyCardInner(f) {
    var link = f.resolved_in ? (' <a href="/v/' + esc(f.resolved_in) + '#fb-' + esc(f.id) + '">' + esc(T.viewNewVersion) + '</a>') : '';
    return (f.reply ? ('<b>' + esc(replyPrefixText()) + '</b>' + esc(f.reply)) : esc(T.resolvedShort)) + link;
  }
  // The CSS state suffix (shared by the inline `fb-inline-*` and block `fb-receipt-*` variants --
  // mdshare.css keys both off the same four suffixes) and the escaped inner HTML for one item;
  // '' from receiptHtml() means "nothing to show" (a draft or dismissed item).
  function receiptStateClass(f) {
    if (f.status === 'resolved') return 'resolved';
    if (f.ack_at) return 'ack';
    return minutesSince(f.created_at) >= STUCK_AFTER_MIN ? 'stuck' : 'sent';
  }
  function receiptHtml(f) {
    if (!f || f.status === 'draft' || f.status === 'dismissed') return '';
    if (f.status === 'resolved') return replyCardInner(f);
    if (f.status !== 'open') return '';
    if (f.ack_at) return esc(ackLineText(f));
    var mins = minutesSince(f.created_at);
    return mins >= STUCK_AFTER_MIN ? esc(fmt(T.stuck, { n: mins })) : esc(T.sentState);
  }
  // The three in-document locations (inline mark, question card, verdict bar) all live INSIDE
  // or right beside #content, and this project pins an existing invariant there (e2e
  // 'feedback-loop': "the rendered document text is unchanged by feedback", checked seconds
  // after a plain submit, long before any ack) -- a merely SUBMITTED item with nothing to show
  // yet must insert NO new text there. Only once an agent has actually responded (ack/resolved)
  // -- or gone quiet long enough to need the stuck warning -- does new text belong next to the
  // reader's own words; that is exactly the same bar the ORIGINAL ack-chip-only version of this
  // feature already held itself to (nothing rendered for a plain 'open, no ack' item). The plain
  // "已发送" state is therefore shown ONLY in the Feedback panel (receiptHtml() above,
  // used there directly) -- which is a document.body-level overlay, outside #content, so showing
  // it there was never in tension with that invariant.
  function respondedReceiptHtml(f) {
    if (f && f.status === 'open' && !f.ack_at && minutesSince(f.created_at) < STUCK_AFTER_MIN) return '';
    return receiptHtml(f);
  }

  // 1. Under a highlighted passage (quote-anchored items only -- kind:'answer' and 'verdict' get
  // their own receipt slot below; a plain note/label with no quote has no mark to attach to, and
  // gets its receipt only in the Feedback panel). Fully owned elements (class `fb-inline`),
  // cleared and rebuilt on every render -- cheap at this scale, and simpler than diffing against
  // the previous pass.
  function clearInlineStatus() {
    if (!content) return;
    var old = content.querySelectorAll('.fb-inline');
    for (var i = 0; i < old.length; i++) old[i].parentNode.removeChild(old[i]);
  }
  function renderInlineStatus(items) {
    clearInlineStatus();
    if (!content) return;
    var tm = null;
    items.forEach(function (f) {
      if (f.kind === 'verdict' || f.kind === 'answer' || !f.quote) return;
      var html = respondedReceiptHtml(f);
      if (!html) return;
      var mark = content.querySelector('mark.fb-mark[data-fb-id="' + f.id + '"]');
      // No <mark> (a note is never highlighted, and a quote across table cells or formatting can't be
      // wrapped): a block receipt right after the whole block holding the quote, never inside a cell.
      // Before 2026-12-21 this case had no receipt on the page at all, only in the panel.
      var spot = mark ? null : quoteSpot(f, tm || (tm = textMap(content)));
      if (!mark && !spot) return;
      var el = document.createElement(mark ? 'span' : 'div');
      el.setAttribute('data-fb-inline-id', f.id);
      el.className = 'fb-inline ' + (mark ? '' : 'fb-inline-block ') + 'fb-inline-' + receiptStateClass(f);
      el.innerHTML = html;
      if (mark) mark.insertAdjacentElement('afterend', el);
      else if (spot.after) {
        var ref = spot.after;
        while (ref.nextElementSibling && ref.nextElementSibling.classList.contains('fb-inline-block')) ref = ref.nextElementSibling;
        ref.insertAdjacentElement('afterend', el);
      } else if (spot.before) spot.before.parentNode.insertBefore(el, spot.before);
      else content.appendChild(el);
    });
  }
  // #content's text with each text node's offset (receipts excluded, so a reply that repeats the quote
  // can't be matched). at(offset) -> the text node holding that offset.
  function textMap(root) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) { return n.parentElement && n.parentElement.closest('.fb-inline, .fb-card-receipt') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT; },
    });
    var nodes = [], raw = '', n;
    while ((n = walker.nextNode())) { nodes.push({ node: n, start: raw.length }); raw += n.nodeValue; }
    return {
      raw: raw,
      at: function (off) {
        var lo = 0, hi = nodes.length - 1, best = -1;
        while (lo <= hi) { var mid = (lo + hi) >> 1; if (nodes[mid].start <= off) { best = mid; lo = mid + 1; } else hi = mid - 1; }
        return best >= 0 ? nodes[best].node : null;
      },
      offsetOf: function (el) { // first text offset inside or after `el`
        for (var i = 0; i < nodes.length; i++) if (el.contains(nodes[i].node) || (el.compareDocumentPosition(nodes[i].node) & Node.DOCUMENT_POSITION_FOLLOWING)) return nodes[i].start;
        return raw.length;
      },
    };
  }
  // The heading named by context.heading and the next heading of the same or a higher level.
  function sectionBounds(heading) {
    var want = String(heading || '').replace(/\s+/g, '');
    if (!want || !content) return null;
    var hs = content.querySelectorAll('h1, h2, h3, h4, h5, h6'), h = null;
    for (var i = 0; i < hs.length; i++) {
      if (!h) { if (headingText(hs[i]).replace(/\s+/g, '') === want) h = hs[i]; continue; }
      if (Number(hs[i].tagName[1]) <= Number(h.tagName[1])) return { h: h, next: hs[i] };
    }
    return h ? { h: h, next: null } : null;
  }
  // Where an unmarked quote's receipt goes: after its block; else (quote no longer found) at the end of
  // the section its context names.
  function quoteSpot(f, tm) {
    var loc = locateQuote(tm.raw, f.quote, f.context);
    var s = loc && tm.at(loc.start), e = loc && tm.at(Math.max(loc.start, loc.end - 1));
    if (s && e && s.parentElement && e.parentElement) {
      var anc = s.parentElement;
      while (anc && anc !== content && !anc.contains(e)) anc = anc.parentElement;
      var blk = (anc && anc !== content && blockFor(anc, content, true)) || blockFor(e.parentElement, content, true);
      if (blk) return { after: blk };
    }
    var sec = sectionBounds(f.context && f.context.heading);
    if (sec) return sec.next ? { before: sec.next } : { append: true };
    return null;
  }
  // Pure: `raw` offsets [start, end) of `needle`, matched whitespace-collapsed, then with all whitespace
  // removed (a table's cells carry no space between them when the HTML has none), from raw offset `from`.
  function findIn(raw, needle, from) {
    raw = String(raw || '');
    for (var pass = 0; pass < 2; pass++) {
      var squeeze = pass === 1, n = String(needle || '').replace(/\s+/g, squeeze ? '' : ' ').trim();
      if (n.length < 2) continue;
      var text = '', map = [], space = false;
      for (var i = 0; i < raw.length; i++) {
        if (/\s/.test(raw[i])) { if (!squeeze && !space) { text += ' '; map.push(i); } space = true; } else { text += raw[i]; map.push(i); space = false; }
      }
      var at = 0;
      while (from && at < map.length && map[at] < from) at++;
      var k = text.indexOf(n, at);
      if (k >= 0) return { start: map[k], end: map[k + n.length - 1] + 1 };
    }
    return null;
  }
  // Pure: where a stored quote sits in `raw`. The quote itself first; then context.after (the quote ended
  // right before it) and context.before (it began right after it), each tried at 40/24/12 characters, since
  // context was cut from #content's text and can begin or end in table-tool chrome ("TableCards⤢ ExpandCopy").
  function locateQuote(raw, quote, context) {
    raw = String(raw || '');
    var hit = findIn(raw, quote);
    if (hit) return { start: hit.start, end: hit.end, via: 'quote' };
    var c = context || {};
    var piece = function (s, tail, from) {
      s = String(s || '').replace(/\s+/g, '');
      if (s.length < 6) return null;
      var lens = [40, 24, 12];
      for (var i = 0; i < lens.length; i++) { var h = findIn(raw, tail ? s.slice(-lens[i]) : s.slice(0, lens[i]), from); if (h) return h; }
      return null;
    };
    var b = piece(c.before, true, 0), a = piece(c.after, false, b ? b.end : 0);
    var i;
    if (a) { for (i = a.start - 1; i > 0 && /\s/.test(raw[i]); i--); return { start: Math.max(0, i), end: Math.max(0, i) + 1, via: 'after' }; }
    if (b) { for (i = b.end; i < raw.length - 1 && /\s/.test(raw[i]); i++); return { start: i, end: i + 1, via: 'before' }; }
    return null;
  }
  // Pure: the block an element belongs to. `forInsert` (a receipt goes AFTER it): a list item gives the
  // outermost list, since a <div> can't sit between <li>s. Otherwise (landing on a change) the item itself.
  // Table parts always give the table's .table-block (or its scroll wrapper), so nothing lands in a cell.
  function blockFor(el, root, forInsert) {
    var GRID_BOX = /(^|\s)(md-compare|md-cards|md-stats|md-tabs|md-steps-block|md-steps|md-question|md-glossary)(\s|$)/;
    var tag = function (e) { return String(e.tagName || '').toUpperCase(); };
    var cls = function (e, re) { return typeof e.className === 'string' && re.test(e.className); };
    var near = function (pred) { for (var e = el; e && e !== root; e = e.parentElement) if (pred(e)) return e; return null; };
    var far = function (pred, from) { var hit = null; for (var e = from || el; e && e !== root; e = e.parentElement) if (pred(e)) hit = e; return hit; };
    if (!el || el === root) return null;
    var box = far(function (e) { return cls(e, GRID_BOX); });
    if (box) return box;
    if (near(function (e) { return /^(TD|TH|TR|THEAD|TBODY|TFOOT|TABLE|CAPTION)$/.test(tag(e)) || cls(e, /(^|\s)table-(wrap|block)(\s|$)/); })) {
      return near(function (e) { return cls(e, /(^|\s)table-block(\s|$)/); }) || near(function (e) { return cls(e, /(^|\s)table-wrap(\s|$)/); }) || near(function (e) { return tag(e) === 'TABLE'; });
    }
    var code = near(function (e) { return tag(e) === 'PRE' || cls(e, /(^|\s)code-block(\s|$)/); });
    if (code) return near(function (e) { return cls(e, /(^|\s)code-block(\s|$)/); }) || code;
    var li = near(function (e) { return tag(e) === 'LI'; });
    var list = far(function (e) { return /^(UL|OL)$/.test(tag(e)); });
    if (li) return forInsert ? (list || li) : li;
    if (list) return list;
    return near(function (e) { return /^(P|BLOCKQUOTE|H[1-6]|DL|DD|DT|FIGURE|FIGCAPTION|DETAILS)$/.test(tag(e)); }) ||
      near(function (e) { return /^(DIV|SECTION|ARTICLE|ASIDE)$/.test(tag(e)); });
  }

  // 2. Under its own question card (the GAP Riley actually hit: a :::question-card answer showed
  // NO ack and NO reply anywhere). `question_key` only ever contains the charset QUESTION_KEY_RE
  // allows server-side (letters, digits, _, -), so it is always safe to interpolate directly into
  // an attribute-value selector -- re-checked here anyway, defensively, rather than trusting that
  // invariant never changes. Appended as the card's last child (after its footer, when the owner
  // has one) -- a block element, not inline, since a card is never running text.
  var SAFE_QUESTION_KEY = /^[A-Za-z0-9_-]{1,100}(-[0-9]+)?$/;
  function clearCardReceipts() {
    if (!content) return;
    var old = content.querySelectorAll('.fb-card-receipt');
    for (var i = 0; i < old.length; i++) old[i].parentNode.removeChild(old[i]);
  }
  function renderCardReceipts(items) {
    clearCardReceipts();
    if (!content) return;
    items.forEach(function (f) {
      if (f.kind !== 'answer' || !f.question_key || !SAFE_QUESTION_KEY.test(f.question_key)) return;
      var html = respondedReceiptHtml(f);
      if (!html) return;
      var card = content.querySelector('.md-question[data-question-key="' + f.question_key + '"]');
      if (!card) return;
      var el = document.createElement('div');
      el.className = 'fb-card-receipt fb-receipt fb-receipt-' + receiptStateClass(f);
      el.setAttribute('data-fb-receipt-id', f.id);
      el.innerHTML = html;
      card.appendChild(el);
    });
  }

  // 3. Under the verdict bar (#vb-receipt, built into verdictBar's own innerHTML above) -- the
  // document-level verdict has exactly one "current" row (the newest, same as renderVerdict()
  // right above this call site), so this is a plain show/hide + content swap, not a list.
  function renderVerdictReceipt(item) {
    var r = $('vb-receipt');
    if (!r) return;
    // The verdict bar is a SIBLING of #content (inserted via content.parentNode.insertBefore,
    // above), never a descendant of it -- unlike the inline-mark and question-card receipts,
    // showing the plain "sent" state here does NOT touch #content.textContent, so it is exempt
    // from the "feedback never changes #content" invariant those two are deliberately held to
    // (respondedReceiptHtml()'s own comment). The full state machine, including "已发送",
    // applies here from the moment the verdict is submitted -- which also matters because the
    // Feedback panel deliberately never lists a verdict row at all (see computeShowVerdict()'s
    // own long-standing comment: the verdict bar IS the UI for a verdict), so this is the verdict's
    // ONLY visible receipt location before it is acked.
    var html = item ? receiptHtml(item) : '';
    if (!html) { r.hidden = true; r.innerHTML = ''; r.className = 'vb-receipt fb-receipt'; return; }
    r.hidden = false;
    r.className = 'vb-receipt fb-receipt fb-receipt-' + receiptStateClass(item);
    r.innerHTML = html;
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
    // Replies summary (2026-12-07 receipts fix): a reply row lives OUTSIDE any .fb-item (its own
    // section above the main list), so it needs its own check before the .fb-item lookup below.
    var replyRow = e.target.closest('.fb-reply-row');
    if (replyRow) {
      var rf = itemsById[replyRow.getAttribute('data-fb-id')];
      if (rf) jumpToItem(rf);
      return;
    }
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
      noteResolved(items);
    } catch (e) { schedulePoll(); /* the panel is optional; still retry on the usual schedule */ }
  }
  // CI fix (2026-12-04): the body of loadFeedback() used to run only after its own fetch
  // resolved -- factored out so applyLocalFeedback()/deleteDraftItem()/editDraftItem() (above)
  // and the answers-changed listener (below) can call it SYNCHRONOUSLY against a locally-patched
  // `cachedItems`, the instant a write this tab just made settles, without waiting for this GET
  // to come back round-trip. loadFeedback() itself (the authoritative GET) still calls this too,
  // and remains the only thing that can ever pick up another device's concurrent write.
  // Replies summary (2026-12-07 receipts fix): every item that has EVER been replied to
  // (`f.reply` truthy -- only ever set by resolveFeedback()'s `reply`), newest reply first. Feeds
  // both the dock pill's own count badge ("回复 N") and the panel's own "Replies" section
  // (jump-to reuses the existing jumpToItem(), the same one a plain annotation row already uses).
  function repliedItems(annotations) {
    return annotations.filter(function (f) { return !!f.reply; })
      .sort(function (a, b) { return new Date(b.replied_at || b.created_at) - new Date(a.replied_at || a.created_at); });
  }
  function renderFeedbackUI(items) {
    itemsById = {};
    items.forEach(function (f) { itemsById[f.id] = f; });
    var annotations = items.filter(function (f) { return f.kind !== 'verdict'; });
    var open = annotations.filter(function (f) { return f.status === 'open'; }).length;
    var summary = labelSummary(annotations);
    // Every item with a reply, including a VERDICT -- `annotations` deliberately excludes
    // verdict-kind rows (the panel's main list is for quote-anchored labels/notes/answers; the
    // verdict bar is its own UI for a verdict, see this file's own long-standing comment on
    // computeShowVerdict()), but a verdict can be replied to too (its own #vb-receipt, above) and
    // the replies SUMMARY -- the badge and the panel's own "Replies" section -- counts every kind.
    var replied = repliedItems(items);
    pill.hidden = items.length === 0;
    pill.textContent = T.fb + (open ? ' · ' + open + ' ' + T.open : ' · ' + annotations.length) + (summary ? ' · ' + summary : '') + (replied.length ? ' · ' + fmt(T.repliesBadge, { n: replied.length }) : '');
    pill.title = pill.textContent;
    pill.classList.toggle('has-open', open > 0);
    syncDockVisibility();
    panelHead.querySelector('.fb-panel-title').textContent = T.annotations + ' ' + items.length;
    var repliesHtml = replied.length ? ('<div class="fb-replies"><div class="fb-replies-head">' + esc(fmt(T.repliesHead, { n: replied.length })) + '</div>' +
      replied.map(function (f) { return '<button type="button" class="fb-reply-row" data-fb-id="' + esc(f.id) + '"><b>' + esc(replyPrefixText()) + '</b>' + esc(f.reply) + '</button>'; }).join('') + '</div>') : '';
    panelBody.innerHTML = repliesHtml + (summary ? '<div class="fb-summary">' + esc(summary) + '</div>' : '') + (annotations.length ? annotations.map(function (f) {
      var isDraft = f.status === 'draft';
      // Every submitted item's own receipt (sent/stuck/ack/resolved) is ALSO shown here, in the
      // panel -- the ONLY place a quote-less note or label (no highlighted passage to attach an
      // inline chip to) ever gets one at all; quote-anchored items and card answers are
      // redundant with their own inline/card receipt, which is fine (the panel is already a full
      // summary of every item's current status, not a second, competing source of truth).
      var receipt = isDraft ? '' : receiptHtml(f);
      return '<div class="fb-item" data-status="' + esc(f.status) + '" data-fb-id="' + esc(f.id) + '"><div class="fb-head"><b>' + esc(itemKindText(f)) + '</b><span class="fb-status">' + esc(statusText(f)) +
        (f.resolved_in ? ' · <a href="/v/' + esc(f.resolved_in) + '">' + esc(T.inVer) + '</a>' : '') + '</span></div>' +
        (f.quote ? '<blockquote>' + esc(f.quote) + '</blockquote>' : '') + (f.note ? '<p>' + esc(f.note) + '</p>' : '') +
        (receipt ? '<div class="fb-receipt fb-receipt-' + receiptStateClass(f) + '">' + receipt + '</div>' : '') +
        (isDraft ? '<div class="fb-item-actions"><button type="button" data-act="edit">' + esc(T.edit) + '</button><button type="button" data-act="delete">' + esc(T.delete) + '</button></div>' +
          '<form class="fb-edit-form" hidden><textarea rows="2" maxlength="2000">' + esc(f.note || '') + '</textarea><div><button type="button" data-act="cancel">' + esc(T.cancel) + '</button><button type="submit" class="primary">' + esc(T.save) + '</button></div></form>' : '') +
        '</div>';
    }).join('') : '<div class="fb-empty">' + esc(T.none) + '</div>');
    highlightAll(annotations);
    renderInlineStatus(annotations);
    renderCardReceipts(annotations);
    // The most recent verdict (items are newest-first) decides the bar's picked state.
    var verdictItem = items.filter(function (f) { return f.kind === 'verdict'; })[0] || null;
    renderVerdict(verdictItem);
    renderVerdictReceipt(verdictItem);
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

  // ---------- Done toast + auto-jump (feedback toast, 2026-12-21, Riley: "做法 1 + 做法 2") ----------
  // On 2026-12-21 a fix landed two minutes after Riley's note, and the only sign on his page was
  // "反馈 · 1 · 回复 1" in the dock. Now an item of this document that resolves gets ONE toast that stays until
  // tapped or closed: "Kit 改好了 · 看新版 →" (with resolved_in) or "Kit 回复了 · 查看" (a reply only).
  // Shown for resolves this page sees live (open on an earlier GET, resolved now), and on page load for
  // ones resolved in the last 24 h that this device has not closed or opened (localStorage, per fb id).
  // A LIVE resolve with resolved_in, page visible, owner not mid-action: a 3 s countdown, then
  // location.assign() to /v/<new>#fb-<id> (so Back returns here). Each item counts down at most once.
  var SEEN_KEY = 'mdshare-fb-seen', SEEN_KEEP_MS = 7 * 864e5, RECENT_MS = 864e5, JUMP_MS = 3000;
  var SAFE_ID = /^[A-Za-z0-9_-]{1,40}$/;
  function seenMap() { try { var m = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}'); return m && typeof m === 'object' ? m : {}; } catch (e) { return {}; } }
  function markSeen(ids) {
    var m = seenMap(), now = Date.now();
    Object.keys(m).forEach(function (k) { if (!(now - m[k] < SEEN_KEEP_MS)) delete m[k]; });
    ids.forEach(function (id) { m[id] = now; });
    var keys = Object.keys(m).sort(function (a, b) { return m[b] - m[a]; });
    keys.slice(300).forEach(function (k) { delete m[k]; });
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(m)); } catch (e) { /* private mode: the toast just shows again */ }
  }
  function stamp(f) { return Date.parse(f.resolved_at || f.replied_at || f.created_at) || 0; }
  function newVersionHref(f) { return '/v/' + f.resolved_in + '#fb-' + f.id; }
  var lastStatus = null; // fb id -> status on the previous applied GET; null until the first one
  var announced = {};    // fb id -> { f, live }: what the toast is about
  var countedDown = {};  // fb ids whose one countdown was used (run, cancelled or skipped as busy)
  var jump = null;       // { ends: ms, or 0 while waiting for the page to be visible }
  var tickTimer = null;
  function toastItems() {
    return Object.keys(announced).map(function (id) { return announced[id].f; }).sort(function (a, b) { return stamp(b) - stamp(a); });
  }
  function newestChange() { return toastItems().filter(function (f) { return !!f.resolved_in; })[0] || null; }
  function noteResolved(items) {
    var first = lastStatus === null, prev = lastStatus || {}, now = Date.now(), seen = seenMap(), armed = false;
    lastStatus = {};
    items.forEach(function (f) { lastStatus[f.id] = f.status; });
    items.forEach(function (f) {
      if (f.status !== 'resolved' || f.source === 'chat' || !SAFE_ID.test(f.id || '') || seen[f.id]) return;
      if (f.resolved_in && !SAFE_ID.test(f.resolved_in)) return;
      var live = !first && !!prev[f.id] && prev[f.id] !== 'resolved';
      if (announced[f.id]) { announced[f.id].f = f; return; }
      if (!live && !(now - stamp(f) < RECENT_MS)) return;
      announced[f.id] = { f: f, live: live };
      if (live && f.resolved_in && !countedDown[f.id]) { countedDown[f.id] = true; armed = true; }
    });
    if (armed && !jump) {
      jump = { ends: 0 };
      if (document.visibilityState === 'visible') { runJump(); return; }
    }
    if (Object.keys(announced).length) renderDoneToast();
  }
  // Mid-action: typing, selecting, unsent drafts, the editor, or a panel/popover open (the toast is
  // hidden under those, mdshare.css), so the page never moves under the owner's hands.
  function ownerBusy() {
    var a = document.activeElement;
    if (a && a !== document.body && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) return true;
    if (!bar.hidden || !panel.hidden || document.body.classList.contains('editing')) return true;
    if (cachedItems.some(function (f) { return f.status === 'draft'; })) return true;
    var sel = window.getSelection && getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount && content && content.contains(sel.getRangeAt(0).commonAncestorContainer)) return true;
    return !!document.querySelector('.popover.open, .restyle-panel.open, #diff-overlay, .vb-note:not([hidden])');
  }
  function runJump() {
    if (!jump) return;
    if (ownerBusy()) { jump = null; renderDoneToast(); return; }
    jump.ends = Date.now() + JUMP_MS;
    renderDoneToast();
    jumpTick();
  }
  function jumpTick() {
    clearTimeout(tickTimer);
    if (!jump || !jump.ends) return;
    if (ownerBusy()) { jump = null; renderDoneToast(); return; }
    var left = Math.ceil((jump.ends - Date.now()) / 1000), f = newestChange();
    if (!f) { jump = null; renderDoneToast(); return; }
    if (left <= 0) {
      jump = null;
      markSeen(Object.keys(announced)); announced = {};
      doneToast.hidden = true; syncToastLift();
      location.assign(newVersionHref(f));
      return;
    }
    var c = doneToast.querySelector('.fbt-count');
    if (c) c.textContent = fmt(T.jumpIn, { n: Math.max(1, left) });
    tickTimer = setTimeout(jumpTick, 200);
  }
  document.addEventListener('visibilitychange', function () {
    if (!jump) return;
    if (document.visibilityState === 'visible') { if (!jump.ends) runJump(); return; }
    if (jump.ends) { jump.ends = 0; clearTimeout(tickTimer); renderDoneToast(); } // paused; restarts at 3 on return
  });
  addEventListener('pageshow', function (e) { if (e.persisted && !jump) renderDoneToast(); });

  var doneToast = document.createElement('div');
  doneToast.className = 'fb-done-toast'; doneToast.id = 'fb-done-toast'; doneToast.hidden = true;
  doneToast.setAttribute('role', 'status');
  document.body.appendChild(doneToast);
  function renderDoneToast() {
    var list = toastItems();
    if (!list.length) { jump = null; doneToast.hidden = true; syncToastLift(); return; }
    var change = newestChange(), changes = list.filter(function (f) { return !!f.resolved_in; }).length;
    var who = D.agentLabel || 'Kit', counting = !!(jump && jump.ends && change);
    var msg = change ? (changes > 1 ? fmt(T.doneMany, { s: who, n: changes }) : fmt(T.doneOne, { s: who }))
      : (list.length > 1 ? fmt(T.repliedMany, { s: who, n: list.length }) : fmt(T.replied, { s: who }));
    var sep = '<span class="fbt-sep" aria-hidden="true"> \u00b7 </span>';
    var html = '<span class="fbt-msg">' + esc(msg) + '</span>' + sep;
    if (counting) html += '<span class="fbt-count">' + esc(fmt(T.jumpIn, { n: Math.max(1, Math.ceil((jump.ends - Date.now()) / 1000)) })) + '</span>' + sep + '<button type="button" class="fbt-act fbt-cancel">' + esc(T.cancel) + '</button>';
    else if (change) html += '<a class="fbt-act fbt-go" href="' + esc(newVersionHref(change)) + '">' + esc(T.viewNewVersion) + '</a>';
    else html += '<button type="button" class="fbt-act fbt-view">' + esc(T.viewReply) + '</button>';
    if (!counting) html += '<button type="button" class="fbt-close" aria-label="' + esc(T.close) + '">\u00d7</button>';
    doneToast.setAttribute('data-state', counting ? 'countdown' : change ? 'done' : 'reply');
    doneToast.innerHTML = html;
    doneToast.hidden = false;
    placeDoneToast();
  }
  doneToast.addEventListener('click', function (e) {
    if (e.target.closest('.fbt-cancel')) { jump = null; clearTimeout(tickTimer); renderDoneToast(); return; } // stay here, keep the sticky toast
    var list = toastItems(), ids = Object.keys(announced);
    markSeen(ids); announced = {}; jump = null; clearTimeout(tickTimer);
    doneToast.hidden = true; syncToastLift();
    if (e.target.closest('.fbt-close')) return;
    var change = list.filter(function (f) { return !!f.resolved_in; })[0];
    if (change) { if (!e.target.closest('.fbt-go')) location.assign(newVersionHref(change)); return; }
    if (list[0]) showReceipt(list[0]);
  });
  // "查看": the reply's own receipt (inline or after its block, its card, the verdict bar); a quote-less
  // note's receipt lives only in the panel, so that opens.
  function showReceipt(f) {
    var el = f.kind === 'verdict' ? $('vb-receipt') : content && content.querySelector('[data-fb-inline-id="' + f.id + '"], [data-fb-receipt-id="' + f.id + '"]');
    if (el && !el.hidden) { pulse(el); return; }
    panel.hidden = false;
    var row = panelBody.querySelector('.fb-item[data-fb-id="' + f.id + '"]');
    if (row) row.scrollIntoView({ block: 'nearest' });
  }
  // Above the dock (CSS); here, clear of the other floating controls: narrowed to the space left of a
  // right-hand pill column (Restyle / reading modes) when that leaves room, else lifted above them.
  function placeDoneToast() {
    var t = doneToast;
    ['left', 'right', 'bottom', 'width', 'transform', 'maxWidth'].forEach(function (p) { t.style[p] = ''; });
    if (t.hidden) { syncToastLift(); return; }
    var box = function (el) {
      if (!el || el.hidden) return null;
      var cs = getComputedStyle(el), r = el.getBoundingClientRect();
      return cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05 || !r.width ? null : r;
    };
    var others = Array.prototype.map.call(document.querySelectorAll('#restyle-pill, #modes-pill, #to-top, .resume-pill'), box).filter(Boolean);
    var hitsOf = function (r) { return others.filter(function (o) { return r.right > o.left && r.left < o.right && r.bottom > o.top && r.top < o.bottom; }); };
    var hits = hitsOf(t.getBoundingClientRect());
    if (hits.length) {
      var vw = document.documentElement.clientWidth, edge = Math.min.apply(null, hits.map(function (o) { return o.left; }));
      if (edge - 20 >= 220) {
        t.style.left = '12px'; t.style.right = Math.ceil(vw - edge + 8) + 'px'; t.style.width = 'auto'; t.style.maxWidth = 'none'; t.style.transform = 'none';
        hits = hitsOf(t.getBoundingClientRect());
      }
      if (hits.length) t.style.bottom = Math.ceil(innerHeight - Math.min.apply(null, hits.map(function (o) { return o.top; })) + 8) + 'px';
    }
    syncToastLift();
  }
  // The transient toast and the "continue reading" pill rise above this one (mdshare.css reads --fbt-h).
  function syncToastLift() {
    document.documentElement.style.setProperty('--fbt-h', doneToast.hidden ? '0px' : Math.ceil(doneToast.getBoundingClientRect().height) + 'px');
  }
  var placeQueued = false;
  function queuePlace() {
    if (doneToast.hidden || placeQueued) return;
    placeQueued = true;
    requestAnimationFrame(function () { placeQueued = false; placeDoneToast(); });
  }
  addEventListener('resize', queuePlace, { passive: true });
  addEventListener('scroll', queuePlace, { passive: true });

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

  // ---------- 4. New version: land on what changed (2026-12-06 PRD; 2026-12-21 feedback toast) ----------
  // Arriving via a resolved item's "看新版 →" (#fb-<id>): the first block this version added or changed
  // against D.parentId's markdown (the same /api/share?id= text and diff() the "What changed" overlay
  // uses), preferring the section the item named (context.heading on the OLD version's feedback row),
  // scrolled clear of the sticky bar and the dock, and pulsed. Until 2026-12-21 this only pulsed that
  // heading, and the added table sat a screen below it on a phone; the heading pulse is now the fallback
  // (parent markdown unavailable, or no changed block found on the page).
  (function jumpToRevisedSection() {
    var m = /^#fb-(fb_[A-Za-z0-9_-]{1,40})$/.exec(location.hash);
    if (!m || !D.parentId || !content) return;
    markSeen([m[1]]); // opened: the old version's done toast stays away for this item
    var get = function (url, json) {
      return fetch(url, { credentials: 'same-origin' }).then(function (r) { return r.ok ? (json ? r.json() : r.text()) : null; }).catch(function () { return null; });
    };
    // after app.js has rendered #content: its DOMContentLoaded listener was registered before this one, so it runs first
    var ready = new Promise(function (res) { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { res(); }); else res(); });
    Promise.all([get('/api/doc?action=feedback&id=' + encodeURIComponent(D.parentId), true), get('/api/share?id=' + encodeURIComponent(D.parentId), false), ready])
      .then(function (res) {
        var item = res[0] && (res[0].items || []).filter(function (f) { return f.id === m[1]; })[0];
        var heading = item && item.context && item.context.heading;
        var target = typeof res[1] === 'string' ? firstChangedBlock(res[1], D.content, heading, diff) : null;
        var el = target && changedElement(target, heading);
        if (el) { landOn(el, m[1]); return; }
        var sec = heading && sectionBounds(heading);
        if (sec) pulse(sec.h);
      })
      .catch(function () { /* best effort only */ });
  })();
  // The rendered block for firstChangedBlock()'s text probes: inside the named section first, then anywhere.
  function changedElement(target, heading) {
    var tm = textMap(content), sec = target.inSection && sectionBounds(heading);
    var ranges = sec ? [{ from: tm.offsetOf(sec.h), to: sec.next ? tm.offsetOf(sec.next) : tm.raw.length }] : [];
    ranges.push({ from: 0, to: tm.raw.length });
    for (var r = 0; r < ranges.length; r++) {
      for (var i = 0; i < target.probes.length; i++) {
        var hit = findIn(tm.raw, target.probes[i], ranges[r].from);
        var node = hit && hit.start < ranges[r].to && tm.at(hit.start);
        var el = node && node.parentElement && blockFor(node.parentElement, content, false);
        if (el) return el;
      }
    }
    return null;
  }
  // Top just under the sticky bar (scroll-padding-top already includes its 16 px gap), a short block
  // centred in the free band but never lower than a quarter of it, bottom above the dock. Reduced motion
  // (or the reader's motion switch): an instant scroll and no animation. Late layout above it (images,
  // diagrams) is followed for 2.5 s, until the reader scrolls or taps.
  function landOn(el, fbId) {
    var calm = (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) || document.documentElement.getAttribute('data-motion') === 'off';
    var place = function (behavior) {
      var pad = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 72;
      var dockTop = mdock.hidden ? innerHeight : mdock.getBoundingClientRect().top;
      var r = el.getBoundingClientRect(), free = dockTop - 16 - pad;
      var extra = r.height <= free ? Math.max(0, Math.min((free - r.height) / 2, free * 0.25)) : 0;
      window.scrollTo({ top: Math.max(0, Math.round(window.scrollY + r.top - pad - extra)), behavior: behavior });
    };
    place(calm ? 'auto' : 'smooth');
    el.setAttribute('data-fb-landed', fbId);
    el.classList.remove('fb-land-pulse'); void el.offsetWidth; el.classList.add('fb-land-pulse');
    setTimeout(function () { el.classList.remove('fb-land-pulse'); }, 2400);
    if (!window.ResizeObserver) return;
    var until = Date.now() + 2500, h0 = content.getBoundingClientRect().height;
    var ro = new ResizeObserver(function () {
      var h = content.getBoundingClientRect().height;
      if (Date.now() > until) { stop(); return; }
      if (Math.abs(h - h0) >= 1) { h0 = h; place('auto'); }
    });
    var stop = function () { ro.disconnect(); ['wheel', 'touchstart', 'keydown', 'pointerdown'].forEach(function (ev) { removeEventListener(ev, stop); }); };
    ['wheel', 'touchstart', 'keydown', 'pointerdown'].forEach(function (ev) { addEventListener(ev, stop, { passive: true }); });
    ro.observe(content);
    setTimeout(stop, 2600);
  }
  // Pure: a Markdown line's visible text (block markers, links, emphasis, tags and pipes dropped).
  function plainText(line) {
    var s = String(line || '');
    if (/^\s*(```|~~~|:::)/.test(s) || /^[\s|:-]+$/.test(s)) return '';
    s = s.replace(/^\s{0,3}(>\s?)+/, '').replace(/^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, '').replace(/^\s{0,3}#{1,6}\s+/, '');
    s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '');
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch === '\\' && /[\\`*_{}[\]()#+.!|>~-]/.test(s[i + 1] || '')) { out += s[++i]; continue; } // an escaped character renders as itself
      if (ch === '*' || ch === '`') continue;
      if ((ch === '_' || ch === '~') && s[i + 1] === ch) { i++; continue; }
      out += ch === '|' ? ' ' : ch;
    }
    return out.replace(/\s+/g, ' ').trim();
  }
  // Pure: the first line after a leading --- frontmatter block (0 when there is none).
  function fmEnd(L) {
    if (!/^---\s*$/.test(L[0] || '')) return 0;
    for (var i = 1; i < L.length; i++) if (/^---\s*$/.test(L[i])) return i + 1;
    return 0;
  }
  // Pure: a Markdown document's blocks as [start, end) line ranges: frontmatter skipped; a fenced code or
  // ::: directive block whole; a heading alone; otherwise a run of non-blank lines (paragraph, list, table).
  function mdBlocks(L) {
    var out = [], i = fmEnd(L), n = L.length;
    var open = /^\s*:::\s*[\w-]/, close = /^\s*:::\s*$/, head = /^\s{0,3}#{1,6}\s/, fence = /^\s*(```|~~~)/;
    while (i < n) {
      if (!/\S/.test(L[i])) { i++; continue; }
      var s = i, f = fence.exec(L[i]);
      if (f) { i++; while (i < n && L[i].trim().indexOf(f[1]) !== 0) i++; i = Math.min(n, i + 1); }
      else if (open.test(L[i])) { var depth = 1; i++; while (i < n && depth > 0) { if (open.test(L[i])) depth++; else if (close.test(L[i])) depth--; i++; } }
      else if (head.test(L[i])) i++;
      else while (i < n && /\S/.test(L[i]) && !head.test(L[i]) && !fence.test(L[i]) && !open.test(L[i])) i++;
      out.push({ start: s, end: i, heading: head.test(L[s]) ? L[s].trim().match(/^#+/)[0].length : 0 });
    }
    return out;
  }
  // Pure: the first block of `newMd` holding an added/changed line (or the spot where lines were removed),
  // inside the section whose heading text is `heading` when it has one, else the first in the document.
  // `probes`: short whitespace-free text runs from its changed lines (then its other lines) to find it on
  // the page. Frontmatter-only and blank-line-only changes are no change.
  function firstChangedBlock(oldMd, newMd, heading, diffFn) {
    var a = lines(oldMd), b = lines(newMd), ops = (diffFn || diff)(a, b), changed = {}, dels = [], i = 0, j = 0, fa = fmEnd(a), fb = fmEnd(b);
    ops.forEach(function (op) {
      if (op[0] === ' ') { i++; j++; } else if (op[0] === '+') { if (j >= fb && /\S/.test(op[1])) changed[j] = true; j++; } else { if (i >= fa && /\S/.test(op[1])) dels.push(j); i++; }
    });
    var blocks = mdBlocks(b), want = String(heading || '').replace(/\s+/g, ''), sec = null;
    var hit = function (bl) {
      for (var x = bl.start; x < bl.end; x++) if (changed[x]) return true;
      return dels.some(function (d) { return d >= bl.start && d < bl.end; });
    };
    dels = dels.map(function (d) { var k = 0; while (k < blocks.length - 1 && blocks[k].end <= d) k++; return blocks.length ? Math.min(Math.max(d, blocks[k].start), blocks[k].end - 1) : d; });
    if (want) {
      for (var k = 0; k < blocks.length && !sec; k++) {
        if (blocks[k].heading && plainText(b[blocks[k].start]).replace(/\s+/g, '') === want) {
          var e = k + 1; while (e < blocks.length && !(blocks[e].heading && blocks[e].heading <= blocks[k].heading)) e++;
          sec = { from: k, to: e };
        }
      }
    }
    var pick = -1, q;
    if (sec) for (q = sec.from; q < sec.to && pick < 0; q++) if (hit(blocks[q])) pick = q;
    var inSection = pick >= 0;
    for (q = 0; q < blocks.length && pick < 0; q++) if (hit(blocks[q])) pick = q;
    if (pick < 0) return null;
    var bl = blocks[pick], order = [], probes = [];
    for (q = bl.start; q < bl.end; q++) if (changed[q]) order.push(q);
    for (q = bl.start; q < bl.end; q++) if (!changed[q]) order.push(q);
    order.forEach(function (x) {
      var t = plainText(b[x]).replace(/\s+/g, '');
      if (t.length >= 4 && probes.indexOf(t.slice(0, 24)) < 0) probes.push(t.slice(0, 24));
    });
    return probes.length ? { start: bl.start, end: bl.end, inSection: inSection, probes: probes.slice(0, 6) } : null;
  }

  // `poll` (e2e instrumentation, 2026-12-06): forces an immediate feedback re-fetch without
  // waiting for schedulePoll()'s own timer -- e2e/run.mjs's live-feedback test calls this
  // instead of waiting out a real 15s interval; production code never calls it directly.
  window.MDShareLoop = { diff: diff, beacon: beacon, poll: loadFeedback };
})();
