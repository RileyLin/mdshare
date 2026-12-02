/* public/assets/reading-modes.js — Reading modes (layer 4, 2026-12-01): 概念图 (concept map) and
 * 考考我 (quiz) INSIDE the reader, not share artifacts (owner decision — see
 * projects/mdshare/reading-modes-2026-12-01/REPORT.md). Loaded after app.js/skins.js/restyle.js on
 * every reader page (/v/:id), owner and reader alike (api/render.js). Data comes from
 * window.MDShareState.structure, embedded server-side by api/render.js's structureForPage() for
 * ANY visible viewer — this file never fetches the structure itself, only ever POSTs
 * ?action=structuregenerate / ?action=quizresult, and only when MDShareState.canGenerateModes is
 * true (the owner). Every dynamic node is built with createElement/textContent/style.setProperty,
 * never innerHTML/outerHTML/insertAdjacentHTML (invariant "reading-modes-no-raw-html", the same
 * shape "restyle-no-raw-html" already proved for restyle.js/skins.js) — a model answer reaches
 * the DOM only as plain text, same discipline as api/_lib/structure.js's validateStructure().
 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var D = window.MDShareState || {};
  var motionOk = function () { return document.documentElement.classList.contains('motion-ok'); };

  function zhPage() {
    var c = $('content');
    return !!((c && c.classList.contains('cjk')) || D.lang === 'zh');
  }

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

  function strings(zh) {
    return {
      pill: zh ? '阅读模式' : 'Reading modes',
      normal: zh ? '正常阅读' : 'Normal reading',
      graph: zh ? '概念图' : 'Concept map',
      quiz: zh ? '考考我' : 'Quiz me',
      generating: zh ? '正在读文档、整理概念…' : 'Reading the document, mapping concepts…',
      pullTab: zh ? '概念图 · 上滑查看' : 'Concept map · pull up',
      stale: zh ? '文档已更新，图可能不是最新' : 'The document changed since this was made',
      placeholder: zh ? '一句话描述你想要的测验，比如"帮我出 5 道面试会问的题"…' : 'One sentence, e.g. "ask me 5 interview-style questions"…',
      reshape: zh ? '重新生成' : 'Reshape',
      backToSource: zh ? '← 回到原文' : '← Back to source',
      done: zh ? '测验完成' : 'Quiz complete',
      rereadLabel: zh ? '建议重读：' : 'Worth rereading:',
      noWeak: zh ? '全对，不用重读。' : 'All correct — nothing to reread.',
      quota: zh ? '今天生成次数用完了，明天再试试' : "You've used today's generations — try again tomorrow",
      timeout: zh ? '模型响应太慢，再试一次？' : 'The model timed out — try again?',
      offline: zh ? '暂时连不上提取模型' : 'Could not reach the extraction model right now',
      modelErr: zh ? '出了点问题，再试一次？' : 'Something went wrong — try again?',
      empty: zh ? '这篇文档还没有生成概念图/测验' : "This document's concept map/quiz hasn't been generated yet",
    };
  }

  // ---------- API ----------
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

  // ---------- Scroll + highlight a heading (both modes) ----------
  function flashHeading(id) {
    var h = document.getElementById(id);
    if (!h) return null;
    h.classList.remove('rm-current-flash');
    // Re-trigger the CSS animation even if the same heading was just flashed.
    void h.offsetWidth;
    h.classList.add('rm-current-flash');
    setTimeout(function () { h.classList.remove('rm-current-flash'); }, 1700);
    return h;
  }
  function scrollToAnchor(id, after) {
    var h = document.getElementById(id);
    if (!h) { if (after) after(); return; }
    h.scrollIntoView({ behavior: motionOk() ? 'smooth' : 'auto', block: 'start' });
    setTimeout(function () { flashHeading(id); if (after) after(); }, motionOk() ? 420 : 0);
  }

  // ======================================================================
  // Pill + menu
  // ======================================================================
  var pill, menu, built = false, S, mode = null, generating = false;

  function build() {
    if (built || !$('content')) return;
    var hasStructure = D.structure && ((D.structure.concepts && D.structure.concepts.length) || (D.structure.quiz && D.structure.quiz.length));
    if (!hasStructure && !D.canGenerateModes) return; // nothing to read, viewer can't generate: no pill at all
    built = true;
    S = strings(zhPage());

    pill = ce('button', { type: 'button', className: 'modes-pill', id: 'modes-pill', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-controls': 'modes-menu' }, [
      ce('span', { className: 'ic', 'aria-hidden': 'true', text: '🧭' }),
      ce('span', { className: 't', text: S.pill }),
    ]);
    document.body.appendChild(pill);

    menu = ce('div', { className: 'modes-menu', id: 'modes-menu', role: 'menu' });
    document.body.appendChild(menu);
    renderMenu();

    pill.addEventListener('click', function () { if (menu.classList.contains('show')) closeMenu(); else openMenu(); });
    document.addEventListener('click', function (e) {
      if (!menu.classList.contains('show')) return;
      if (menu.contains(e.target) || pill.contains(e.target)) return;
      closeMenu();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && menu.classList.contains('show')) closeMenu(); });
  }

  function renderMenu() {
    while (menu.firstChild) menu.removeChild(menu.firstChild);
    var item = function (key, icon, label) {
      var b = ce('button', { type: 'button', role: 'menuitem' }, [ce('span', { className: 'ic', 'aria-hidden': 'true', text: icon }), ce('span', { text: label })]);
      if (mode === key || (key === null && mode === null)) b.setAttribute('aria-current', 'true');
      b.addEventListener('click', function () { closeMenu(); chooseMode(key); });
      return b;
    };
    menu.appendChild(item(null, '📍', S.normal));
    menu.appendChild(ce('div', { className: 'sep' }));
    menu.appendChild(item('graph', '🧠', S.graph));
    menu.appendChild(item('quiz', '📝', S.quiz));
    pill.setAttribute('data-active', mode || '');
  }

  function openMenu() { menu.classList.add('show'); pill.setAttribute('aria-expanded', 'true'); renderMenu(); }
  function closeMenu() { menu.classList.remove('show'); pill.setAttribute('aria-expanded', 'false'); }

  function chooseMode(key) {
    if (key === mode) return;
    if (key === null) { setMode(null); return; }
    var hasData = D.structure && ((key === 'graph' ? D.structure.concepts : D.structure.quiz) || []).length;
    if (hasData) { setMode(key); return; }
    if (!D.canGenerateModes || generating) return;
    generating = true;
    pill.querySelector('.t').textContent = S.generating;
    api('structuregenerate', { method: 'POST', body: { id: D.id } }).then(function (r) {
      generating = false;
      pill.querySelector('.t').textContent = S.pill;
      if (!r.ok) { announceError(r); return; }
      D.structure = r.body;
      setMode(key);
    }, function () { generating = false; pill.querySelector('.t').textContent = S.pill; });
  }

  function announceError(r) {
    var msg = S.modelErr;
    if (r.status === 429) msg = S.quota;
    else if (r.body && r.body.kind === 'timeout') msg = S.timeout;
    else if (r.body && r.body.kind === 'offline') msg = S.offline;
    if (window.MDShareToast) window.MDShareToast(msg, true, null);
  }

  function setMode(next) {
    if (mode === 'graph') exitGraphMode();
    if (mode === 'quiz') exitQuizMode();
    mode = next;
    document.documentElement.setAttribute('data-reading-mode', mode || 'none');
    if (!mode) document.documentElement.removeAttribute('data-reading-mode');
    if (mode === 'graph') enterGraphMode();
    if (mode === 'quiz') enterQuizMode();
  }

  // ======================================================================
  // Concept graph mode
  // ======================================================================
  var graphPanel = null, graphSeq = 0, spyObserver = null, flyingClones = [];

  function docHeadings() {
    // Same elements the TOC spies on (app.js buildToc()): h2/h3 with a real id, outside the
    // label-only blocks (compare/cards/tabs/callouts/summary/steps).
    var c = $('content');
    if (!c) return [];
    return Array.prototype.filter.call(c.querySelectorAll('h2[id], h3[id]'), function (h) {
      return !h.closest('.md-compare, .md-cards, .md-tabs, .md-callout, .md-summary, .md-steps-block');
    });
  }

  function clearFlying() {
    flyingClones.forEach(function (c) { if (c.anim) c.anim.cancel(); if (c.el.isConnected) c.el.remove(); });
    flyingClones = [];
  }

  function layoutGraph(concepts, panelW, panelH) {
    var root = { x: panelW / 2, y: Math.min(120, panelH * 0.22) };
    var top = concepts.filter(function (c) { return !c.parent; });
    var positions = {};
    var n = Math.max(1, top.length);
    var ringY = root.y + Math.max(130, panelH * 0.26);
    top.forEach(function (c, i) {
      var spread = Math.min(panelW - 60, 280);
      var x = n === 1 ? panelW / 2 : panelW / 2 - spread / 2 + (spread * i) / (n - 1);
      positions[c.id] = { x: x, y: ringY };
    });
    concepts.filter(function (c) { return c.parent; }).forEach(function (c) {
      var kids = concepts.filter(function (x) { return x.parent === c.parent; });
      var idx = kids.indexOf(c);
      var p = positions[c.parent] || root;
      var angle = (-50 + (idx * 100) / Math.max(1, kids.length - 1)) * (Math.PI / 180);
      var r = 86;
      positions[c.id] = { x: p.x + Math.cos(angle) * r, y: p.y + Math.sin(angle) * r + 40 };
    });
    return { root: root, positions: positions };
  }

  function enterGraphMode() {
    var seq = ++graphSeq;
    var concepts = (D.structure && D.structure.concepts) || [];
    var zh = zhPage();
    // FIRST: capture the on-screen rects of every heading that has a matching concept, before any
    // layout change (FLIP). Skipped entirely under reduced motion.
    var startRects = {};
    if (motionOk()) {
      docHeadings().forEach(function (h) {
        var r = h.getBoundingClientRect();
        if (r.top > -40 && r.top < innerHeight - 40) startRects[h.id] = { rect: r, text: h.textContent.replace(/^#/, '').trim() };
      });
    }

    var layout = document.querySelector('.doc-layout');
    graphPanel = ce('aside', { className: 'rm-graph-panel', id: 'rm-graph-panel', 'aria-label': zh ? '概念图' : 'Concept map' });
    var pullTab = ce('div', { className: 'rm-pull-tab' }, [ce('span', { text: S.pullTab })]);
    pullTab.addEventListener('click', function () { graphPanel.classList.toggle('pulled-up'); });
    var head = ce('div', { className: 'rm-graph-head' }, [ce('span', { text: zh ? '概念图' : 'Concept map' })]);
    if (D.structure && D.structure.stale) head.appendChild(ce('span', { className: 'rm-stale', text: ' · ' + S.stale }));
    var stage = ce('div', { className: 'rm-stage', id: 'rm-stage' });
    graphPanel.appendChild(pullTab);
    graphPanel.appendChild(head);
    graphPanel.appendChild(stage);
    layout.appendChild(graphPanel);
    if (innerWidth < 980) requestAnimationFrame(function () { graphPanel.classList.add('pulled-up'); });

    // LAST (next frame, after the grid has reflowed): build nodes at their real positions.
    requestAnimationFrame(function () {
      if (seq !== graphSeq) return;
      var w = stage.clientWidth, h = stage.clientHeight;
      var built = buildGraph(stage, concepts, w, h, zh);
      if (!motionOk()) { built.nodes.forEach(function (n) { n.el.classList.add('ready'); }); return; }
      requestAnimationFrame(function () { if (seq === graphSeq) flyIn(built.nodes, startRects, seq); });
    });

    startSpy();
  }

  function buildGraph(stage, concepts, w, h, zh) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'rm-links');
    stage.appendChild(svg);
    var layout = layoutGraph(concepts, w, h);
    var nodes = [];
    var rootEl = ce('div', { className: 'rm-node root', id: 'rm-n-root', tabindex: '-1' }, [ce('div', { className: 'bub', text: (D.title || '').slice(0, 24) })]);
    rootEl.style.left = layout.root.x + 'px'; rootEl.style.top = layout.root.y + 'px';
    stage.appendChild(rootEl);
    nodes.push({ el: rootEl, x: layout.root.x, y: layout.root.y, id: null, anchor: null });
    concepts.forEach(function (c) {
      var pos = layout.positions[c.id] || layout.root;
      var el = ce('div', { className: 'rm-node' + (c.parent ? ' child' : ''), id: 'rm-n-' + c.id, tabindex: '0', role: 'button', 'aria-label': c.label }, [ce('div', { className: 'bub', text: c.label })]);
      el.style.left = pos.x + 'px'; el.style.top = pos.y + 'px';
      el.addEventListener('click', function () { nodeClicked(c); });
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); nodeClicked(c); } });
      stage.appendChild(el);
      nodes.push({ el: el, x: pos.x, y: pos.y, id: c.id, anchor: c.anchor, parent: c.parent });
    });
    drawLinks(svg, layout, concepts);
    return { nodes: nodes, svg: svg, layout: layout };
  }

  function drawLinks(svg, layout, concepts) {
    var html = [];
    function curve(a, b) { var mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 - 16; return 'M' + a.x + ',' + a.y + ' Q' + mx + ',' + my + ' ' + b.x + ',' + b.y; }
    concepts.forEach(function (c) {
      var p = c.parent ? layout.positions[c.parent] : layout.root;
      var me = layout.positions[c.id];
      if (p && me) html.push(curve(p, me));
    });
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    html.forEach(function (d) {
      var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    });
  }

  function nodeClicked(c) {
    if (!c.anchor) return;
    if (innerWidth < 980 && graphPanel) graphPanel.classList.remove('pulled-up');
    scrollToAnchor(c.anchor);
  }

  // The flying-clone choreography (lead: the heading text; support: the real graph node fading
  // in). transform/opacity only; interruption-safe via `seq`; skipped entirely under reduced
  // motion (callers never reach this function unless motionOk() was true when they captured
  // startRects, and every clone/animation is cancellable through clearFlying()).
  function flyIn(nodes, startRects, seq) {
    clearFlying();
    var delay = 0;
    nodes.forEach(function (n) {
      if (!n.anchor || !startRects[n.anchor]) { n.el.classList.add('ready'); return; }
      var start = startRects[n.anchor].rect;
      var clone = ce('span', { className: 'rm-flying', text: startRects[n.anchor].text });
      clone.style.left = start.left + 'px'; clone.style.top = start.top + 'px'; clone.style.width = start.width + 'px';
      document.body.appendChild(clone);
      var endRect = n.el.getBoundingClientRect();
      var dx = endRect.left + endRect.width / 2 - (start.left + start.width / 2);
      var dy = endRect.top + endRect.height / 2 - (start.top + start.height / 2);
      var scale = Math.max(.4, Math.min(1, endRect.width / start.width));
      var anim = clone.animate(
        [{ transform: 'translate(0,0) scale(1)', opacity: 1 }, { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + scale + ')', opacity: 0 }],
        { duration: 520, delay: delay, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' }
      );
      flyingClones.push({ el: clone, anim: anim });
      anim.onfinish = function () { if (seq === graphSeq && clone.isConnected) clone.remove(); };
      setTimeout(function () { if (seq === graphSeq) n.el.classList.add('ready'); }, delay + 260);
      delay = Math.min(delay + 30, 240); // a small, capped stagger — a deliberate one-off mode
                                          // transition, not a frequently-reopened menu/switcher.
    });
  }

  function startSpy() {
    if (spyObserver) spyObserver.disconnect();
    var heads = docHeadings();
    if (!heads.length) return;
    spyObserver = new IntersectionObserver(function () {
      var current = null;
      for (var i = 0; i < heads.length; i++) { if (heads[i].getBoundingClientRect().top < 160) current = heads[i].id; }
      if (!current && heads[0]) current = heads[0].id;
      Array.prototype.forEach.call(document.querySelectorAll('.rm-node.child, .rm-node:not(.root):not(.child)'), function (el) {
        var concept = ((D.structure && D.structure.concepts) || []).find(function (c) { return 'rm-n-' + c.id === el.id; });
        el.classList.toggle('current', !!(concept && concept.anchor === current));
      });
    }, { rootMargin: '-80px 0px -60% 0px' });
    heads.forEach(function (h) { spyObserver.observe(h); });
  }

  function exitGraphMode() {
    graphSeq++;
    clearFlying();
    if (spyObserver) { spyObserver.disconnect(); spyObserver = null; }
    if (graphPanel && graphPanel.isConnected) graphPanel.remove();
    graphPanel = null;
  }

  // ======================================================================
  // Quiz mode
  // ======================================================================
  var quizState = null; // { cards: [{el, q, answered, correct}], progressEl }

  // Insertion point for a question anchored at heading `id`: the element right before the NEXT
  // heading (h2/h3) after it, or the end of #content when it's the last section / the anchor is
  // unknown (those land in a trailing "general" group at the very end).
  function sectionEndNode(headingEl) {
    var c = $('content');
    var n = headingEl ? headingEl.nextElementSibling : null;
    var last = headingEl;
    while (n && !/^H[23]$/.test(n.tagName)) { last = n; n = n.nextElementSibling; }
    return last || c.lastElementChild;
  }

  function buildQuizCard(q, idx, zh) {
    var card = ce('div', { className: 'rm-quiz-card', id: 'rm-quiz-' + idx, 'data-idx': String(idx) });
    var tag = ce('div', { className: 'rm-q-tag' }, [ce('span', { className: 'pill', text: zh ? '考考我' : 'Quiz' }), ce('span', { text: zh ? ('第 ' + (idx + 1) + ' 题') : ('Question ' + (idx + 1)) })]);
    var h4 = ce('h4', { text: q.q });
    card.appendChild(tag); card.appendChild(h4);
    var optsWrap = ce('div', { className: 'rm-opts' });
    var exp = ce('div', { className: 'rm-exp', text: q.explanation });
    var back = ce('button', { type: 'button', className: 'rm-back', text: S.backToSource });
    back.addEventListener('click', function () { if (q.anchor) scrollToAnchor(q.anchor); });
    var answered = false;
    q.options.forEach(function (opt, oi) {
      var btn = ce('button', { type: 'button', className: 'opt', text: opt });
      btn.addEventListener('click', function () {
        if (answered) return;
        answered = true;
        Array.prototype.forEach.call(optsWrap.children, function (b2, oi2) {
          b2.disabled = true;
          if (oi2 === q.correct) b2.classList.add('correct');
          else if (oi2 === oi) b2.classList.add('wrong');
        });
        exp.classList.add('show');
        var isCorrect = oi === q.correct;
        if (!isCorrect) back.classList.add('show');
        recordAnswer(idx, isCorrect, q.anchor);
      });
      optsWrap.appendChild(btn);
    });
    card.appendChild(optsWrap); card.appendChild(exp); card.appendChild(back);
    return card;
  }

  function recordAnswer(idx, correct, anchor) {
    if (!quizState) return;
    var c = quizState.cards[idx];
    c.answered = true; c.correct = correct; c.anchor = anchor;
    updateProgress();
    if (quizState.cards.every(function (x) { return x.answered; })) finishQuiz();
  }

  function updateProgress() {
    if (!quizState) return;
    Array.prototype.forEach.call(quizState.progressEl.querySelectorAll('.dots i'), function (dot, i) {
      var c = quizState.cards[i];
      dot.className = c.answered ? (c.correct ? 'done' : 'wrong') : '';
    });
    var answered = quizState.cards.filter(function (c) { return c.answered; }).length;
    quizState.progressEl.querySelector('.rm-count').textContent = answered + '/' + quizState.cards.length;
  }

  function finishQuiz() {
    var score = quizState.cards.filter(function (c) { return c.correct; }).length;
    var total = quizState.cards.length;
    var weak = quizState.cards.filter(function (c) { return !c.correct && c.anchor; });
    var seenAnchors = {};
    var done = ce('div', { className: 'rm-quiz-done', id: 'rm-quiz-done' });
    done.appendChild(ce('div', { className: 'big', text: score + '/' + total }));
    done.appendChild(ce('p', { text: S.done }));
    var list = ce('div', { className: 'rm-reread' });
    if (!weak.length) {
      list.appendChild(ce('span', { text: S.noWeak }));
    } else {
      weak.forEach(function (c) {
        if (seenAnchors[c.anchor]) return;
        seenAnchors[c.anchor] = true;
        var h = document.getElementById(c.anchor);
        var label = h ? h.textContent.replace(/^#/, '').trim() : c.anchor;
        var a = ce('a', { href: '#' + c.anchor, text: label });
        a.addEventListener('click', function (e) { e.preventDefault(); scrollToAnchor(c.anchor); });
        list.appendChild(a);
      });
    }
    done.appendChild(list);
    quizState.container.appendChild(done);
    if (motionOk()) requestAnimationFrame(function () { requestAnimationFrame(function () { done.classList.add('in'); }); });
    else done.classList.add('in');
    if (D.canGenerateModes) {
      api('quizresult', { method: 'POST', body: { id: D.id, score: score, total: total, prompt: D.structure.hasPrompt ? (quizState.lastPrompt || null) : null, answers: quizState.cards.map(function (c) { return { anchor: c.anchor, correct: !!c.correct }; }) } });
    }
  }

  function buildComposer(zh) {
    var wrap = ce('div', { className: 'rm-composer', id: 'rm-composer' });
    var input = ce('input', { type: 'text', maxlength: '160', placeholder: S.placeholder, 'aria-label': S.placeholder });
    var btn = ce('button', { type: 'button', text: S.reshape });
    var status = ce('span', { className: 'rm-status' });
    wrap.appendChild(input); wrap.appendChild(btn); wrap.appendChild(status);
    btn.addEventListener('click', function () {
      var prompt = input.value.trim();
      btn.disabled = true; status.className = 'rm-status'; status.textContent = S.generating;
      api('structuregenerate', { method: 'POST', body: { id: D.id, prompt: prompt || undefined } }).then(function (r) {
        btn.disabled = false;
        if (!r.ok) { status.className = 'rm-error'; status.textContent = (r.body && r.body.error) || S.modelErr; announceError(r); return; }
        status.textContent = '';
        D.structure = r.body;
        rebuildQuiz(prompt);
      }, function () { btn.disabled = false; status.className = 'rm-error'; status.textContent = S.offline; });
    });
    return wrap;
  }

  function rebuildQuiz(prompt) {
    exitQuizMode();
    enterQuizMode(prompt);
  }

  function enterQuizMode(lastPrompt) {
    var zh = zhPage();
    var quiz = (D.structure && D.structure.quiz) || [];
    var container = $('content');
    var cards = quiz.map(function (q, idx) {
      var headingEl = q.anchor ? document.getElementById(q.anchor) : null;
      return { q: q, idx: idx, insertAfter: headingEl ? sectionEndNode(headingEl) : container.lastElementChild, answered: false, correct: false, anchor: null };
    });
    var progress = ce('div', { className: 'rm-quiz-progress', id: 'rm-quiz-progress' }, [
      ce('span', { text: zh ? '测验' : 'Quiz' }),
      ce('div', { className: 'dots' }, cards.map(function () { return ce('i'); })),
      ce('span', { className: 'rm-count', text: '0/' + cards.length }),
    ]);
    container.insertBefore(progress, container.firstChild);
    if (D.canGenerateModes) container.insertBefore(buildComposer(zh), progress.nextSibling);

    var elements = [];
    var lastAt = new Map(); // original insertion point -> most recently inserted card, so two
                            // questions anchored to the SAME heading land in generation order
                            // instead of each being inserted right after the heading and reversing.
    cards.forEach(function (c) {
      var el = buildQuizCard(c.q, c.idx, zh);
      elements.push(el);
      var ref = c.insertAfter;
      var after = ref ? (lastAt.get(ref) || ref) : null;
      if (after && after.parentNode === container) after.parentNode.insertBefore(el, after.nextSibling);
      else container.appendChild(el);
      if (ref) lastAt.set(ref, el);
    });
    quizState = { cards: cards, progressEl: progress, container: container, elements: elements, lastPrompt: lastPrompt };
    if (motionOk()) {
      elements.forEach(function (el, i) { setTimeout(function () { el.classList.add('in'); }, Math.min(i * 40, 320)); });
    } else {
      elements.forEach(function (el) { el.classList.add('in'); });
    }
  }

  function exitQuizMode() {
    if (!quizState) return;
    quizState.elements.forEach(function (el) { if (el.isConnected) el.remove(); });
    if (quizState.progressEl.isConnected) quizState.progressEl.remove();
    var composer = $('rm-composer'); if (composer && composer.isConnected) composer.remove();
    var done = $('rm-quiz-done'); if (done && done.isConnected) done.remove();
    quizState = null;
  }

  function init() { build(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
