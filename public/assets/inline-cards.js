/* public/assets/inline-cards.js — Inline answer cards ("select a passage, get an answer right
 * there", migration 030, 2026-12-07 — Riley approved the design via 4 cards on /v/XAyxIkQ-bV, see
 * projects/mdshare/inline-answers-2026-12-07/flow.zh.md). Loaded on EVERY doc page (owner and
 * public reader alike, api/render.js) — unlike loop.js, which is owner-only. Two independent jobs:
 *
 *  1. Render every embedded card (window.MDShareState.cards, filled server-side by
 *     api/render.js's cardsForFamily() — owner: active + 旧卡片; public reader of a public doc:
 *     active, is_public ones only) right under the passage it answers, by finding the block
 *     element whose text contains the card's own quote — the SAME whitespace-collapsed-substring
 *     technique loop.js's own buildTextMap()/highlightQuote() use to re-find a stored quote in the
 *     live DOM, independently implemented here (loop.js exposes nothing to import) because loop.js
 *     itself never loads on a public reader's page.
 *  2. Owner-only ("Explain here" toolbar row + every card button that writes): gated the exact
 *     same way loop.js gates its own owner-only behaviour, window.MDShareState.authed — never a
 *     separate check, so this file can never drift from loop.js's own gate. Listens for the two
 *     DOM events loop.js's selection toolbar already dispatches (mdshare:selection /
 *     mdshare:selection-hide) instead of re-implementing selection/placement.
 *
 * The model's answer is untrusted text, rendered through the EXACT same marked -> DOMPurify path
 * render.js's own enhance() uses for the document body — never a second sanitizer, never
 * innerHTML on anything that isn't that DOMPurify output. The quote/heading/question are always
 * set with textContent, never innerHTML, and never HTML-parsed in any other way.
 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var D = window.MDShareState || {};
  if (D.view !== 'doc' || !D.id) return;
  var content = $('content');
  if (!content) return;
  var owner = D.authed === true && D.canExplain === true;
  var zh = ((D.content || '').match(/[\u3400-\u9fff]/g) || []).length > 30;
  var T = zh
    ? { example: '举个例子', rephrase: '换个说法', expand: '展开讲', ask: '问一句', askPh: '想问什么？', send: '发送', cancel: '取消', loading: '正在写…', useful: '有用', notRight: '不对', moreSpecific: '再具体点', undo: '撤销', verify: '让 Kit 核实', fold: '写进正文', collapse: '收起', expandCard: '展开', public: '公开', private: '仅自己', builtin: '当场生成', verified: 'Kit 核实过', old: '旧卡片', oldEmpty: '没有旧卡片。', oldHint: '原文已删除，卡片保留在这里。', error: '没写出来：', retry: '重试', sentVerify: '已发给 Kit 核实', sentFold: '已发给 Kit，会写进正文', closeTag: '关闭', 'delete': '删除', deleteConfirm: '永久删除这张卡片？撤销不了。' }
    : { example: 'Example', rephrase: 'Rephrase', expand: 'Expand', ask: 'Ask', askPh: 'What do you want to ask?', send: 'Send', cancel: 'Cancel', loading: 'Writing…', useful: 'Useful', notRight: 'Not right', moreSpecific: 'More specific', undo: 'Undo', verify: 'Ask Kit to verify', fold: 'Fold into body', collapse: 'Collapse', expandCard: 'Expand', public: 'Public', private: 'Only me', builtin: 'Written on the spot', verified: 'Kit verified', old: 'Old cards', oldEmpty: 'No old cards.', oldHint: 'The passage was removed; the card stays here.', error: 'Could not write it: ', retry: 'Retry', sentVerify: 'Sent to Kit to verify', sentFold: 'Sent to Kit to fold into the body', closeTag: 'Close', 'delete': 'Delete', deleteConfirm: 'Delete this card permanently? This cannot be undone.' };
  function toast(m, err) { if (window.MDShareToast) window.MDShareToast(m, err); }
  async function post(action, body) {
    var r = await fetch('/api/doc?action=' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
    var j = r.status === 204 ? {} : await r.json().catch(function () { return {}; });
    if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  }
  // F5 (adversarial review, 2026-12-07, MEDIUM): an answer used to go through the EXACT SAME
  // marked -> DOMPurify pipeline as the document BODY -- byte for byte. That parity is the bug:
  // the body is the owner's own Markdown; the answer is model output steered by whatever the
  // document contains, so raw HTML passed straight through marked and DOMPurify kept `class`,
  // letting a crafted answer fake the "Kit 核实过" badge/buttons, and `<img>`/`![]()` fired a
  // request to any host for every anonymous viewer (an exfil channel once paired with F6's fix,
  // since the rules block can contain up to 3 verbatim reader quotes). An answer now renders
  // through its OWN, ISOLATED `marked.Marked()` instance (never `marked.use()` on the shared
  // global singleton render.js's own enhance() configures -- that would silently change how the
  // DOCUMENT BODY renders too) with HTML tokens escaped to literal text, no images (shown as
  // their alt text only -- "block" per the review's own pick, not "same-origin"), and only
  // http(s) links, each stamped rel="nofollow noopener noreferrer" + target="_blank" by the
  // renderer itself -- then DOMPurify's own ALLOWED_TAGS/ALLOWED_ATTR is the belt-and-suspenders
  // backstop (no `class`/`style`/`id` on ANYTHING, no `<img>`, no heading tags). The "Kit 核实
  // 过" / "当场生成" tag itself is drawn by buildCardSkeleton()/renderCardContent() OUTSIDE this
  // function, as a real DOM element the answer HTML never touches -- so answer content can
  // imitate the WORDS but never the actual trusted badge element.
  var ANSWER_ALLOWED_TAGS = ['p', 'ul', 'ol', 'li', 'strong', 'em', 'code', 'pre', 'a', 'br', 'blockquote'];
  var ANSWER_ALLOWED_ATTR = ['href', 'rel', 'target'];
  function escHtml(s) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  var answerMarkedInstance = null;
  function answerMarked() {
    if (answerMarkedInstance) return answerMarkedInstance;
    if (!window.marked || !window.marked.Marked) return null;
    var m = new window.marked.Marked({ gfm: true, breaks: false });
    m.use({
      renderer: {
        // `text` here is the token's RAW source (never pre-rendered) -- escape it to literal text.
        html: function (html) { return escHtml(html); },
        // Images are blocked outright (never a network request, from any host) -- the alt text
        // (if any) still shows, as plain escaped text, never an <img>.
        image: function (href, title, text) { return escHtml(text || ''); },
        // Only http(s); anything else (javascript:, data:, mailto: steered by the document) is
        // shown as plain text, never a clickable element. `text` is already-rendered inline HTML
        // from this SAME renderer (e.g. nested <strong>/<em>), never re-escaped here.
        link: function (href, title, text) {
          if (!/^https?:\/\//i.test(href || '')) return text;
          return '<a href="' + escHtml(href) + '" rel="nofollow noopener noreferrer" target="_blank">' + text + '</a>';
        },
      },
    });
    answerMarkedInstance = m;
    return answerMarkedInstance;
  }
  function renderAnswerHtml(markdown) {
    var m = answerMarked();
    var html = m ? m.parse(String(markdown || '')) : '';
    if (!html) { var span = document.createElement('span'); span.textContent = markdown || ''; return span.outerHTML; }
    return window.DOMPurify ? DOMPurify.sanitize(html, { ALLOWED_TAGS: ANSWER_ALLOWED_TAGS, ALLOWED_ATTR: ANSWER_ALLOWED_ATTR }) : document.createElement('div').appendChild(document.createTextNode(markdown)).parentNode.innerHTML;
  }

  // ---------- Block-level anchor lookup (independent of loop.js; same whitespace-collapse
  // substring technique, simplified to "which element", not a Range to wrap). ----------
  var BLOCK_SEL = 'p, li, blockquote, h1, h2, h3, h4, h5, h6, td, th, dt, dd, pre, figcaption';
  function collapseWs(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
  // F12 (adversarial review, 2026-12-07): the nearest preceding heading for a block -- the SAME
  // definition loop.js's own selectionInfo() uses when it computes context.heading for a fresh
  // selection (h1-h4 there; h1-h6 here, matching the server's own splitHeadedBlocks()).
  function headingOf(block) {
    var hs = content.querySelectorAll('h1, h2, h3, h4, h5, h6');
    var heading = '';
    for (var i = 0; i < hs.length; i++) {
      if ((hs[i].compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING) || hs[i].contains(block)) heading = headingText(hs[i]);
    }
    return heading;
  }
  // The SAME text loop.js's own headingText() computes for a heading element -- strips the
  // render-time anchor-link icon (render.js appends <a class="anchor">#</a> to every heading)
  // before reading textContent, so this always matches BOTH the server's anchor_heading (read
  // straight from the raw Markdown source, which never has that icon) and the client's own
  // context.heading loop.js already sends on every selection -- independently duplicated here
  // (loop.js exposes nothing to import) rather than risking the two silently drifting apart.
  function headingText(h) {
    var c = h.cloneNode(true);
    var anchors = c.querySelectorAll('.anchor');
    for (var j = 0; j < anchors.length; j++) anchors[j].remove();
    return collapseWs(c.textContent);
  }
  // F12 fix: scoped to the SAME heading the card was anchored under (never cross-heading -- the
  // "DEPLOY-CARD renders under the wrong section" repro) and disambiguated by anchorIndex when
  // the identical heading+quote occurs more than once (the server's own anchorStatus() picks the
  // same occurrence by the same index, api/_lib/inline-cards.js) -- so the client only ever
  // places a card under a block the server would ALSO call "found" there.
  function findAnchorBlock(quote, heading, anchorIndex) {
    var needle = collapseWs(quote);
    if (!needle) return null;
    var targetHeading = collapseWs(heading || '');
    var blocks = content.querySelectorAll(BLOCK_SEL);
    var matches = [];
    for (var i = 0; i < blocks.length; i++) {
      if (headingOf(blocks[i]) === targetHeading && collapseWs(blocks[i].textContent).indexOf(needle) >= 0) matches.push(blocks[i]);
    }
    if (!matches.length) return null;
    var idx = typeof anchorIndex === 'number' && anchorIndex < matches.length ? anchorIndex : matches.length - 1;
    return matches[idx];
  }
  // The last card already anchored under a given block, so a second card on the same passage
  // stacks after the first one, not before it.
  function lastCardAfter(block) {
    var el = block, last = block;
    while (el.nextElementSibling && el.nextElementSibling.classList && el.nextElementSibling.classList.contains('ic-card')) { el = el.nextElementSibling; last = el; }
    return last;
  }

  // ---------- Card DOM ----------
  var cardsById = {}; // id -> {el, data}
  function ce(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function sourceTagText(card) { return card.source === 'agent' ? T.verified : T.builtin; }
  function btn(cls, text, title) {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'ic-btn ' + cls; b.textContent = text;
    if (title) b.title = title;
    return b;
  }
  function buildCardSkeleton(card) {
    var el = ce('div', 'ic-card');
    el.setAttribute('data-ic-id', card.id);
    if (!card.found) el.classList.add('ic-old');
    var head = ce('div', 'ic-head');
    var tag = ce('span', 'ic-tag ' + (card.source === 'agent' ? 'ic-tag-verified' : 'ic-tag-builtin'), sourceTagText(card));
    head.appendChild(tag);
    var collapseBtn = btn('ic-collapse', T.collapse);
    head.appendChild(collapseBtn);
    el.appendChild(head);
    var body = ce('div', 'ic-body');
    if (card.question) { var q = ce('div', 'ic-question'); q.textContent = card.question; body.appendChild(q); }
    var ans = ce('div', 'ic-answer');
    body.appendChild(ans);
    el.appendChild(body);
    var foot = ce('div', 'ic-foot');
    if (owner) {
      var up = btn('ic-vote ic-up', '\uD83D\uDC4D ' + T.useful);
      var down = btn('ic-vote ic-down', '\uD83D\uDC4E ' + T.notRight);
      var more = btn('ic-more', T.moreSpecific);
      var undo = btn('ic-undo', T.undo);
      undo.hidden = !card.previousAnswer;
      var verify = btn('ic-verify', T.verify);
      var fold = btn('ic-fold', T.fold);
      var vis = btn('ic-vis', card.isPublic ? T.public : T.private);
      vis.setAttribute('data-public', card.isPublic ? '1' : '0');
      [up, down, more, undo, verify, fold, vis].forEach(function (b) { foot.appendChild(b); });
    }
    el.appendChild(foot);
    collapseBtn.addEventListener('click', function () {
      var collapsed = body.hidden;
      body.hidden = !collapsed ? true : false;
      collapseBtn.textContent = body.hidden ? T.expandCard : T.collapse;
    });
    // Read the id from the DOM at click time (el.getAttribute('data-ic-id')), never captured in
    // this closure: runExplain() below swaps a placeholder id for the real one once the server
    // answers, by updating the element's attribute -- a closure over `card.id` here would keep
    // firing every button against the never-real placeholder id forever (found via an actual
    // "vote 400 Not found" repro: the card looked right on screen, but every button after the
    // first explain call silently hit a row that doesn't exist).
    if (owner) {
      el.querySelector('.ic-up').addEventListener('click', function () { doVote(el.getAttribute('data-ic-id'), el.querySelector('.ic-up').classList.contains('ic-active') ? null : 'up'); });
      el.querySelector('.ic-down').addEventListener('click', function () { doVote(el.getAttribute('data-ic-id'), el.querySelector('.ic-down').classList.contains('ic-active') ? null : 'down'); });
      el.querySelector('.ic-more').addEventListener('click', function () { doRegenerate(el.getAttribute('data-ic-id')); });
      el.querySelector('.ic-undo').addEventListener('click', function () { doUndo(el.getAttribute('data-ic-id')); });
      el.querySelector('.ic-verify').addEventListener('click', function () { doSimpleOp(el.getAttribute('data-ic-id'), 'verify', T.sentVerify); });
      el.querySelector('.ic-fold').addEventListener('click', function () { doSimpleOp(el.getAttribute('data-ic-id'), 'fold', T.sentFold); });
      el.querySelector('.ic-vis').addEventListener('click', function () { doVisibility(el.getAttribute('data-ic-id'), el.querySelector('.ic-vis').getAttribute('data-public') !== '1'); });
    }
    cardsById[card.id] = { el: el, data: card };
    return el;
  }
  function applyVoteUi(el, vote) {
    var up = el.querySelector('.ic-up'), down = el.querySelector('.ic-down');
    if (up) up.classList.toggle('ic-active', vote === 'up');
    if (down) down.classList.toggle('ic-active', vote === 'down');
  }
  // Signature C (wow restyle preview, 2026-12-08, agent/wow-restyle): once a real answer
  // arrives, its rendered blocks (p/li/etc.) stream in one at a time instead of popping in as a
  // single flat innerHTML swap -- same two-duration/one-stagger tokens (wow.css) as everything
  // else, never a bespoke timing. `opts.stream` is true ONLY for the two live "an answer just
  // arrived" call sites below (runExplain's success path, doRegenerate's success path) -- NEVER
  // for the initial page-load render of an already-answered card (renderInitialCards) or any
  // other mutation (vote/undo/visibility), so opening a document with existing cards never
  // replays this motion for content the reader didn't just ask for.
  function streamAnswerInto(ans, markdown) {
    ans.innerHTML = renderAnswerHtml(markdown);
    var kids = Array.prototype.slice.call(ans.children);
    if (!kids.length || !document.documentElement.classList.contains('motion-ok')) return;
    ans.classList.add('ic-streaming');
    kids.forEach(function (k, i) { k.style.setProperty('--ic-i', i); });
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        kids.forEach(function (k) { k.classList.add('ic-shown'); });
        setTimeout(function () {
          ans.classList.remove('ic-streaming');
          kids.forEach(function (k) { k.classList.remove('ic-shown'); k.style.removeProperty('--ic-i'); });
        }, (kids.length - 1) * 80 + 700 + 60);
      });
    });
  }
  function renderCardContent(el, card, opts) {
    opts = opts || {};
    el.querySelector('.ic-tag').textContent = sourceTagText(card);
    el.querySelector('.ic-tag').className = 'ic-tag ' + (card.source === 'agent' ? 'ic-tag-verified' : 'ic-tag-builtin');
    var ans = el.querySelector('.ic-answer');
    ans.classList.remove('ic-skeleton', 'ic-thinking-wrap');
    if (card.status === 'error') {
      ans.innerHTML = '';
      var errSpan = document.createElement('span'); errSpan.className = 'ic-error-text'; errSpan.textContent = T.error + (card.errorMessage || '');
      ans.appendChild(errSpan);
    } else if (opts.stream) {
      streamAnswerInto(ans, card.answer);
    } else {
      ans.innerHTML = renderAnswerHtml(card.answer);
    }
    applyVoteUi(el, card.vote);
    var vis = el.querySelector('.ic-vis');
    if (vis) { vis.textContent = card.isPublic ? T.public : T.private; vis.setAttribute('data-public', card.isPublic ? '1' : '0'); }
    // F14: the undo button only ever shows while there IS a previous answer to restore (kept
    // in sync here after every mutation -- regenerate sets previousAnswer, undo clears it).
    var undoBtn = el.querySelector('.ic-undo');
    if (undoBtn) undoBtn.hidden = !card.previousAnswer;
    el.classList.toggle('ic-old', card.found === false);
  }
  // Signature C, stage 1: "thinking" (three pulsing dots, wow.css's .ic-thinking), replacing the
  // old plain shimmer skeleton -- the same visual used for the explain/ask row AND regenerate, so
  // every "an answer is coming" moment in the app reads the same way.
  function showLoading(el) {
    var ans = el.querySelector('.ic-answer');
    ans.classList.add('ic-skeleton');
    ans.innerHTML = '';
    var wrap = ce('span', 'ic-thinking');
    wrap.setAttribute('aria-label', T.loading);
    for (var i = 0; i < 3; i++) wrap.appendChild(document.createElement('i'));
    ans.appendChild(wrap);
  }
  // The thin anchor line connecting the card back to the passage it answers (wow.css's
  // .ic-anchor-line, absolutely positioned inside #content -- see #content{position:relative} in
  // wow.css). Drawn as soon as the card is placed (so it is visible through the whole "thinking"
  // stage too, not only once the answer streams in); re-drawing (e.g. a regenerate on the same
  // card) replaces the previous line rather than stacking a second one.
  function drawAnchor(block, cardEl) {
    if (!content || !block || !cardEl) return;
    if (cardEl._icAnchorLine && cardEl._icAnchorLine.parentNode) cardEl._icAnchorLine.parentNode.removeChild(cardEl._icAnchorLine);
    var cRect = content.getBoundingClientRect();
    var bRect = block.getBoundingClientRect();
    var top = Math.max(0, Math.round(bRect.bottom - cRect.top));
    var height = Math.max(10, Math.round(cardEl.getBoundingClientRect().top - cRect.top - top));
    var line = document.createElement('i');
    line.className = 'ic-anchor-line';
    line.style.top = top + 'px';
    line.style.height = height + 'px';
    content.appendChild(line);
    cardEl.classList.add('ic-has-anchor');
    cardEl._icAnchorLine = line;
    requestAnimationFrame(function () { requestAnimationFrame(function () { line.classList.add('wow-in'); }); });
    return line;
  }
  function insertCard(card, afterEl) {
    var el = buildCardSkeleton(card);
    afterEl.insertAdjacentElement('afterend', el);
    return el;
  }

  // ---------- 旧卡片 panel (merged into loop.js's own bottom dock when present, per the
  // established "one bottom dock" convention — mdshare.css's R3 dock comment) ----------
  function buildOldPanel(oldCards) {
    if (!oldCards.length) return;
    var pill = document.createElement('button');
    pill.type = 'button'; pill.className = 'ic-old-pill'; pill.textContent = T.old + ' (' + oldCards.length + ')';
    var panel = document.createElement('div');
    panel.className = 'ic-old-panel'; panel.hidden = true; panel.setAttribute('role', 'dialog');
    var head = document.createElement('div'); head.className = 'ic-old-head';
    var title = ce('b', null, T.old);
    var closeBtn = btn('ic-old-close', '\u00d7', T.closeTag);
    head.appendChild(title); head.appendChild(closeBtn);
    panel.appendChild(head);
    var body = document.createElement('div'); body.className = 'ic-old-body';
    var hint = ce('div', 'ic-old-hint', T.oldHint);
    body.appendChild(hint);
    // F1 (adversarial review, 2026-12-07): the 旧卡片 panel used to be read-only (quote + answer
    // only) -- the owner had no way to unpublish a stale card (if it had been made public before
    // going old) or remove it outright. Each item now gets its own 公开/仅自己 toggle and a
    // delete (×) button, same mutation functions (doVisibility/doDelete) the active cards use.
    oldCards.forEach(function (card) {
      var item = ce('div', 'ic-old-item');
      item.setAttribute('data-ic-id', card.id);
      var q = ce('div', 'ic-old-quote', '\u201c' + card.quote + '\u201d');
      var a = document.createElement('div'); a.className = 'ic-old-answer'; a.innerHTML = renderAnswerHtml(card.answer);
      item.appendChild(q); item.appendChild(a);
      var foot = ce('div', 'ic-old-foot');
      var vis = btn('ic-vis', card.isPublic ? T.public : T.private);
      vis.setAttribute('data-public', card.isPublic ? '1' : '0');
      var del = btn('ic-old-delete', T['delete']);
      foot.appendChild(vis); foot.appendChild(del);
      item.appendChild(foot);
      vis.addEventListener('click', function () { doVisibility(item.getAttribute('data-ic-id'), vis.getAttribute('data-public') !== '1', function (isPublic) { vis.textContent = isPublic ? T.public : T.private; vis.setAttribute('data-public', isPublic ? '1' : '0'); }); });
      del.addEventListener('click', function () {
        if (!window.confirm(T.deleteConfirm)) return;
        doDelete(item.getAttribute('data-ic-id'), function () {
          item.remove();
          var remaining = body.querySelectorAll('.ic-old-item').length;
          pill.textContent = T.old + ' (' + remaining + ')';
          if (!remaining) { panel.hidden = true; pill.remove(); if (window.MDShareDock && window.MDShareDock.refresh) window.MDShareDock.refresh(); }
        });
      });
      body.appendChild(item);
    });
    panel.appendChild(body);
    pill.addEventListener('click', function () { panel.hidden = !panel.hidden; });
    closeBtn.addEventListener('click', function () { panel.hidden = true; });
    document.body.appendChild(panel);
    var dockMid = window.MDShareDock && window.MDShareDock.mid ? window.MDShareDock.mid() : null;
    if (dockMid) dockMid.appendChild(pill); else document.body.appendChild(pill);
    if (window.MDShareDock && window.MDShareDock.refresh) window.MDShareDock.refresh();
  }

  // ---------- Mutations (owner only) ----------
  function withCard(id, fn) { var c = cardsById[id]; if (c) fn(c.el, c.data); }
  async function doVote(id, vote) {
    withCard(id, function (el) { applyVoteUi(el, vote); });
    try {
      var r = await post('inlinecard', { id: id, op: 'vote', value: vote });
      withCard(id, function (el, data) { data.vote = r.card.vote; applyVoteUi(el, data.vote); });
    } catch (e) { toast(e.message, true); }
  }
  async function doVisibility(id, makePublic, onOk) {
    try {
      var r = await post('inlinecard', { id: id, op: 'visibility', value: makePublic });
      withCard(id, function (el, data) { data.isPublic = r.card.isPublic; renderCardContent(el, data); });
      // F1: the 旧卡片 panel's own items are never added to cardsById (they have no active DOM
      // card to re-render through renderCardContent) -- `onOk` lets that panel update its own
      // small toggle button directly, without this function needing to know about two UI shapes.
      if (typeof onOk === 'function') onOk(r.card.isPublic);
    } catch (e) { toast(e.message, true); }
  }
  // F1 (adversarial review, 2026-12-07): delete an inline card outright -- only ever called from
  // the 旧卡片 panel (active cards have no delete button; visibility is enough for them).
  async function doDelete(id, onOk) {
    try {
      await post('inlinecard', { id: id, op: 'delete' });
      if (typeof onOk === 'function') onOk();
    } catch (e) { toast(e.message, true); }
  }
  async function doSimpleOp(id, op, successMsg) {
    try {
      // F7 (adversarial review, 2026-12-07): docId tells the server which version of this
      // document the page is actually open to right now, so verify/fold file their feedback
      // against the LIVE version being read -- never the card's stale creation-time version
      // (api/_lib/inline-cards.js resolveLiveFamilyDoc()).
      await post('inlinecard', { id: id, op: op, docId: D.id });
      toast(successMsg);
    } catch (e) { toast(e.message, true); }
  }
  async function doRegenerate(id) {
    withCard(id, function (el, data) {
      showLoading(el);
      var block = findAnchorBlock(data.quote, data.heading, data.anchorIndex);
      if (block) drawAnchor(block, el);
    });
    try {
      var r = await post('inlinecard', { id: id, op: 'regenerate', docId: D.id });
      withCard(id, function (el, data) { Object.assign(data, r.card); renderCardContent(el, data, { stream: true }); });
    } catch (e) {
      withCard(id, function (el, data) { data.status = 'error'; data.errorMessage = e.message; renderCardContent(el, data); });
    }
  }
  // F14 (adversarial review, 2026-12-07): undo the most recent regenerate/agent-verify -- one
  // level, server-enforced (api/_lib/inline-cards.js undoCard()).
  async function doUndo(id) {
    try {
      var r = await post('inlinecard', { id: id, op: 'undo' });
      withCard(id, function (el, data) { Object.assign(data, r.card); renderCardContent(el, data); });
    } catch (e) { toast(e.message, true); }
  }

  // ---------- Initial render: every embedded card, owner + public alike. Deferred to
  // DOMContentLoaded (same idiom app.js's boot()/reading-modes.js's init() already use): this
  // script is loaded LAST, but app.js's own render()/enhance() pass (which turns the stored
  // Markdown into the real #content DOM this file anchors against) is ITSELF deferred the exact
  // same way when the parser reaches these bottom-of-body <script> tags before the document
  // finishes parsing -- running this synchronously at top level found zero anchors on every
  // reload (confirmed: #content was still unenhanced at that point). ----------
  function renderInitialCards() {
    var cards = D.cards || { active: [], old: [] };
    (cards.active || []).forEach(function (card) {
      var block = findAnchorBlock(card.quote, card.heading, card.anchorIndex);
      if (!block) return; // couldn't re-find the passage in THIS rendered DOM; the panel below still has it if the server called it "old"
      insertCard(card, lastCardAfter(block));
      renderCardContent(cardsById[card.id].el, card);
    });
    if (owner) buildOldPanel(cards.old || []);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', renderInitialCards); else renderInitialCards();

  // ---------- Owner-only: the "Explain here" selection-toolbar row ----------
  if (!owner) return;
  var EXPLAIN_KINDS = ['example', 'rephrase', 'expand', 'ask'];
  var bar = document.createElement('div');
  bar.className = 'ic-bar'; bar.hidden = true; bar.setAttribute('role', 'toolbar');
  var mainRow = document.createElement('div'); mainRow.className = 'ic-bar-row';
  EXPLAIN_KINDS.forEach(function (k) {
    var b = btn('ic-explain-btn', T[k]);
    b.setAttribute('data-kind', k);
    mainRow.appendChild(b);
  });
  bar.appendChild(mainRow);
  var askRow = document.createElement('form'); askRow.className = 'ic-ask-row'; askRow.hidden = true;
  var askInput = document.createElement('textarea'); askInput.rows = 2; askInput.maxLength = 500; askInput.placeholder = T.askPh;
  var askActions = document.createElement('div');
  var askCancel = btn('ic-ask-cancel', T.cancel);
  var askSend = document.createElement('button'); askSend.type = 'submit'; askSend.className = 'ic-btn primary'; askSend.textContent = T.send;
  askActions.appendChild(askCancel); askActions.appendChild(askSend);
  askRow.appendChild(askInput); askRow.appendChild(askActions);
  bar.appendChild(askRow);
  document.body.appendChild(bar);

  var pending = null;
  function placeBar() {
    bar.hidden = false;
    var ref = $('fb-bar');
    var refRect = ref && !ref.hidden ? ref.getBoundingClientRect() : (pending ? pending.rect : null);
    if (!refRect) { bar.hidden = true; return; }
    var w = bar.offsetWidth, h = bar.offsetHeight;
    var left = Math.max(8, Math.min(innerWidth - w - 8, refRect.left));
    var top = refRect.bottom + 8;
    if (top + h > innerHeight - 8) top = refRect.top - h - 8;
    bar.style.left = Math.round(left) + 'px';
    bar.style.top = Math.round(Math.max(8, Math.min(innerHeight - h - 8, top))) + 'px';
  }
  function hideExplainBar() { bar.hidden = true; askRow.hidden = true; mainRow.hidden = false; }
  document.addEventListener('mdshare:selection', function (e) { pending = e.detail; placeBar(); });
  document.addEventListener('mdshare:selection-hide', function () { pending = null; hideExplainBar(); });
  addEventListener('resize', function () { if (!bar.hidden) placeBar(); }, { passive: true });

  async function runExplain(kind, question) {
    if (!pending) return;
    var quote = pending.quote, heading = pending.context && pending.context.heading;
    var block = findAnchorBlock(quote, heading);
    hideExplainBar();
    var sel = getSelection(); if (sel) sel.removeAllRanges();
    var placeholderCard = { id: 'pending-' + Date.now(), quote: quote, heading: heading, kind: kind, question: question || null, answer: '', source: 'builtin', status: 'ok', vote: null, isPublic: false, found: true };
    var el = block ? insertCard(placeholderCard, lastCardAfter(block)) : null;
    if (el) { showLoading(el); drawAnchor(block, el); }
    try {
      var r = await post('explain', { id: D.id, quote: quote, heading: heading, kind: kind, question: question });
      if (el) {
        el.setAttribute('data-ic-id', r.card.id);
        delete cardsById[placeholderCard.id];
        cardsById[r.card.id] = { el: el, data: r.card };
        renderCardContent(el, r.card, { stream: true });
      }
    } catch (e) {
      if (el) {
        cardsById[placeholderCard.id].data.status = 'error';
        cardsById[placeholderCard.id].data.errorMessage = e.message;
        renderCardContent(el, cardsById[placeholderCard.id].data);
      } else {
        toast(T.error + e.message, true);
      }
    }
  }
  mainRow.addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var kind = b.getAttribute('data-kind');
    if (!kind) return;
    if (kind === 'ask') { mainRow.hidden = true; askRow.hidden = false; placeBar(); askInput.focus(); return; }
    runExplain(kind, null);
  });
  askCancel.addEventListener('click', function () { askRow.hidden = true; mainRow.hidden = false; placeBar(); });
  askRow.addEventListener('submit', function (e) {
    e.preventDefault();
    var q = askInput.value.trim();
    if (!q) return;
    askInput.value = '';
    runExplain('ask', q);
  });
}());
