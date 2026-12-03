/* public/assets/reading-modes.js — Reading modes inside the reader (layer 4, 2026-12-01; v2 pass
 * 2026-12-01: 概念图 (concept map) redesign + new 时间线 (timeline)), not share artifacts (owner
 * decision — see projects/mdshare/reading-modes-2026-12-01/REPORT.md and its v2 section). Loaded
 * after app.js/skins.js/restyle.js on every reader page (/v/:id), owner and reader alike
 * (api/render.js). Data comes from window.MDShareState.structure, embedded server-side by
 * api/render.js's structureForPage() for ANY visible viewer — this file never fetches the
 * structure itself, only ever POSTs ?action=structuregenerate / ?action=quizresult, and only when
 * MDShareState.canGenerateModes is true (the owner). Every dynamic node is built with
 * createElement/textContent/style.setProperty, never innerHTML/outerHTML/insertAdjacentHTML
 * (invariant "reading-modes-no-raw-html") — a model answer reaches the DOM only as plain text,
 * same discipline as api/_lib/structure.js's validateStructure().
 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var D = window.MDShareState || {};
  var motionOk = function () { return document.documentElement.classList.contains('motion-ok'); };
  var isMobile = function () { return innerWidth < 980; };
  // A node's "hover" is only trusted as real if an ACTUAL mousemove accompanies it. Browsers can
  // re-dispatch mouseenter purely from a scroll-triggered hit-test recompute with no device
  // movement at all (confirmed by measurement: zero mousemove events around it) — found by
  // screenshot evidence, reproduced: entering 概念图 mode from the bottom-right menu/pill leaves
  // the pointer resting exactly where a node can end up (the panel occupies that same screen
  // region), and the very next article scroll fired a real mouseenter there, popping an
  // unrequested quote preview the reader never hovered for. A flag cleared by the NEXT mousemove
  // does not work either: per browser event order, mouseenter fires BEFORE the mousemove for the
  // very same physical movement step, so a genuine hover's own arrival mousemove always comes too
  // late to have cleared anything yet. Instead: on mouseenter, wait one tick and only show the
  // preview if the move counter actually advanced during that tick AND the pointer is still over
  // this node — true for every real hover (its own mousemove lands within the same tick), false
  // for a hit-test-only re-dispatch (no mousemove ever follows it).
  var moveCount = 0;
  addEventListener('mousemove', function () { moveCount++; }, { passive: true });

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
      timeline: zh ? '时间线' : 'Timeline',
      generating: zh ? '正在读文档、整理概念…' : 'Reading the document, mapping concepts…',
      expand: zh ? '全屏查看' : 'Full screen',
      back: zh ? '← 返回正文' : '← Back to text',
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
      noTimeline: zh ? '这篇文章还没有时间线结构' : "This article doesn't have a timeline structure",
      tryGraph: zh ? '试试概念图 →' : 'Try concept map →',
      preview: zh ? '预览原句' : 'Preview source sentence',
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

  // ---------- Scroll + highlight a heading (every mode) ----------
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

  // Shared article headings: same elements the TOC/spy watch (app.js buildToc()): h2/h3 with a
  // real id, outside label-only blocks (compare/cards/tabs/callouts/summary/steps).
  function docHeadings() {
    var c = $('content');
    if (!c) return [];
    return Array.prototype.filter.call(c.querySelectorAll('h2[id], h3[id]'), function (h) {
      return !h.closest('.md-compare, .md-cards, .md-tabs, .md-callout, .md-summary, .md-steps-block');
    });
  }

  // F6 (adversarial review 2026-12-02): api/_lib/structure.js's `anchor` string (a slug it
  // computes itself from the raw Markdown) does not reliably match the id THIS page actually
  // gave the same heading (render.js's headings() slugs h1-h4 together over the rendered DOM
  // text; the server only ever slugged h2/h3 over the raw text) — duplicate headings, an h1/h4
  // mixed in among h2/h3, and a heading containing a link or bold markup can all shift or change
  // the string the server computed. The server now also ships `anchorIndex`: a plain, already
  // range-checked position into the SAME ordered list (h2/h3, document order) it built that
  // string from. Resolving by position here — counting this page's OWN h2/h3 headings via
  // docHeadings(), the exact ordered list the TOC/spy already treat as canonical — can never
  // disagree with what the browser actually rendered, because it never recomputes a slug at all.
  // Run once per structure load (see the 3 call sites below), so every existing reader of
  // `.anchor` (node click, flyIn, the current-section pulse/read-progress ring, timeline click/
  // marker, quiz back-to-source/scroll/quizresult) keeps working completely unchanged — they all
  // just see the corrected id already in place.
  //
  // Back-compat: a row cached before this fix has no `anchorIndex` key at all on its concepts/
  // quiz/events (`typeof item.anchorIndex === 'number'` is false for `undefined`), so this
  // leaves `item.anchor` exactly as it was — the existing (sometimes wrong) string — rather than
  // touching it; those old cached rows keep behaving exactly as they did before this fix, per
  // spec, not retroactively repaired.
  function resolveAnchors(structure) {
    if (!structure) return structure;
    var heads = docHeadings();
    function fix(list) {
      (list || []).forEach(function (item) {
        if (item && typeof item.anchorIndex === 'number' && item.anchorIndex >= 0 && item.anchorIndex < heads.length) {
          item.anchor = heads[item.anchorIndex].id;
        }
      });
    }
    fix(structure.concepts);
    fix(structure.quiz);
    fix(structure.events);
    return structure;
  }

  // A single shared "current heading while scrolling" signal, used by BOTH the concept graph
  // (pulses the matching node) and the timeline (moves the position marker) — one
  // IntersectionObserver, one source of truth, instead of two competing spies.
  var spyObserver = null, currentAnchor = null, currentListeners = [];
  function onCurrentChange(fn) { currentListeners.push(fn); if (currentAnchor) fn(currentAnchor); }
  function startSpy() {
    if (spyObserver) spyObserver.disconnect();
    var heads = docHeadings();
    if (!heads.length) return;
    spyObserver = new IntersectionObserver(function () {
      var current = null;
      for (var i = 0; i < heads.length; i++) { if (heads[i].getBoundingClientRect().top < 160) current = heads[i].id; }
      if (!current && heads[0]) current = heads[0].id;
      if (current === currentAnchor) return;
      currentAnchor = current;
      currentListeners.forEach(function (fn) { fn(current); });
    }, { rootMargin: '-80px 0px -60% 0px' });
    heads.forEach(function (h) { spyObserver.observe(h); });
  }
  function stopSpy() {
    if (spyObserver) { spyObserver.disconnect(); spyObserver = null; }
    currentAnchor = null;
    currentListeners = [];
  }

  // Per-section "how much of this section have I scrolled past" — the mini progress ring on each
  // concept-graph node. 0 at the heading's own top, 1 once the NEXT heading (or #content's own
  // end) has reached the viewport's read line. Recomputed on scroll via rAF, never more than once
  // per frame.
  var readListeners = [];
  function onReadProgress(fn) { readListeners.push(fn); }
  var readRaf = null;
  function updateReadProgress() {
    if (readRaf) return;
    readRaf = requestAnimationFrame(function () {
      readRaf = null;
      var heads = docHeadings();
      if (!heads.length) { readListeners.forEach(function (fn) { fn({}); }); return; }
      var line = 160;
      var progress = {};
      for (var i = 0; i < heads.length; i++) {
        var top = heads[i].getBoundingClientRect().top;
        var nextTop = i + 1 < heads.length ? heads[i + 1].getBoundingClientRect().top : top + Math.max(400, document.getElementById('content').scrollHeight / heads.length);
        var span = Math.max(1, nextTop - top);
        var p = (line - top) / span;
        progress[heads[i].id] = Math.max(0, Math.min(1, p));
      }
      readListeners.forEach(function (fn) { fn(progress); });
    });
  }
  var readScrollBound = false;
  function ensureReadScroll() {
    if (readScrollBound) return;
    readScrollBound = true;
    addEventListener('scroll', updateReadProgress, { passive: true });
    addEventListener('resize', updateReadProgress);
  }

  // ======================================================================
  // Pill + menu
  // ======================================================================
  var pill, menu, built = false, S, mode = null, generating = false;

  function hasEvents() { return !!(D.structure && D.structure.events && D.structure.events.length); }
  // "the mode menu only offers [时间线] when events exist": once a structure IS cached, this is a
  // hard yes/no (events.length). Before any generation has ever happened, the owner still gets
  // the entry (same first-open-generates affordance 概念图/考考我 already have) because there is
  // no way yet to know whether this document has a timeline — chooseMode()'s own result (possibly
  // an empty-events generation) decides whether it stays offered after that.
  function timelineOffered() {
    if (D.structure) return hasEvents();
    return !!D.canGenerateModes;
  }

  function build() {
    if (built || !$('content')) return;
    resolveAnchors(D.structure); // F6: fix up anchors from a cached row before anything reads them
    var hasStructure = D.structure && ((D.structure.concepts && D.structure.concepts.length) || (D.structure.quiz && D.structure.quiz.length) || hasEvents());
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
    if (timelineOffered()) menu.appendChild(item('timeline', '🕒', S.timeline));
    pill.setAttribute('data-active', mode || '');
  }

  function openMenu() { menu.classList.add('show'); pill.setAttribute('aria-expanded', 'true'); renderMenu(); }
  function closeMenu() { menu.classList.remove('show'); pill.setAttribute('aria-expanded', 'false'); }

  function hasDataFor(key) {
    if (!D.structure) return false;
    if (key === 'graph') return (D.structure.concepts || []).length > 0;
    if (key === 'quiz') return (D.structure.quiz || []).length > 0;
    if (key === 'timeline') return true; // even an empty timeline has a (known) answer to show
    return false;
  }

  function chooseMode(key) {
    if (key === mode) return;
    if (key === null) { setMode(null); return; }
    if (hasDataFor(key)) { setMode(key); return; }
    if (!D.canGenerateModes || generating) return;
    generating = true;
    pill.querySelector('.t').textContent = S.generating;
    api('structuregenerate', { method: 'POST', body: { id: D.id } }).then(function (r) {
      generating = false;
      pill.querySelector('.t').textContent = S.pill;
      if (!r.ok) { announceError(r); return; }
      D.structure = r.body;
      resolveAnchors(D.structure); // F6: fix up anchors from this fresh generation before setMode reads them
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
    if (mode === 'timeline') exitTimelineMode();
    mode = next;
    document.documentElement.setAttribute('data-reading-mode', mode || 'none');
    if (!mode) document.documentElement.removeAttribute('data-reading-mode');
    if (mode === 'graph') enterGraphMode();
    if (mode === 'quiz') enterQuizMode();
    if (mode === 'timeline') enterTimelineMode();
  }

  // ======================================================================
  // Shared full-height panel scaffold (concept graph + timeline). Desktop: a sticky column using
  // the full viewport height, grid-column 3 (see reading-modes.css — the real bug this build's
  // first version found: the article's own `grid-column: 2` rule from mdshare.css keeps applying
  // unless the mode's media query re-asserts it, so BOTH columns need an explicit assignment, not
  // just the parent's grid-template-columns). Phone: a collapsed "peek" bar by default; tapping it
  // (or the expand control) opens a REAL full-screen takeover — not only a pull-up sheet — with a
  // smooth transform-only transition back to the peeked state when the reader taps "back" or taps
  // a node/event (which also scrolls + highlights the real paragraph).
  // ======================================================================
  // v3c follow-up (2026-12-02, owner review of graph-wide-1280-v3b.png): on desktop the
  // floating #modes-pill (阅读模式) and #restyle-pill (✨ 换个读法, restyle.js) are permanently
  // parked bottom-right next to this panel -- unlike the mobile `.fullscreen` takeover (which the
  // CSS above simply hides both pills during, since that view has its own ← back control to get
  // out with), there is no such escape on desktop, so the pill stack was drawn straight on top of
  // whichever node/label happened to land in that corner (the owner's exact finding: the 差异化
  // child bubble and 技术's "架构和性能的取舍" gist, both clipped under the pills). A CSS-only
  // reserve (padding/margin on `.rm-panel-body`, or shrinking `.rm-panel` itself) was tried first
  // and does not actually work here: on first open (no scroll yet) `.rm-panel`'s own `position:
  // sticky` has not engaged, so the panel sits in NORMAL flow below the app's own (non-sticky)
  // header, and a bushy tree's `stage.style.minHeight` escape hatch (layoutGraph's own "accept
  // the overflow" fallback) can still place a node inside any fixed-pixel band reserved via CSS
  // alone, regardless of how that band is carved out -- confirmed directly against the WIDE/DEEP
  // e2e fixtures below, not assumed. Measuring the REAL gap between the panel body's own current
  // on-screen top and the nearest visible pill's own on-screen top, right after the panel mounts
  // (and again on resize/scroll, since that gap changes once `position: sticky` actually engages)
  // is the only thing that stays correct regardless of scroll position, viewport height, or which
  // pills happen to be visible -- exactly the "no node ever covered, at any viewport height" the
  // owner asked for, not just "not covered in the one state this was eyeballed in".
  function visiblePillTops() {
    return ['modes-pill', 'restyle-pill'].map($).filter(function (el) {
      if (!el) return false;
      var cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getBoundingClientRect().width > 0;
    }).map(function (el) { return el.getBoundingClientRect().top; });
  }
  function reserveBottomForPills(bodyEl) {
    if (!bodyEl || !bodyEl.isConnected) return;
    if (isMobile()) { bodyEl.style.maxHeight = ''; return; } // the mobile takeover hides both pills outright (CSS above) -- nothing to reserve for
    var tops = visiblePillTops();
    if (!tops.length) { bodyEl.style.maxHeight = ''; return; } // neither pill on screen (e.g. print, or a future state) -- no reserve needed
    var bodyTop = bodyEl.getBoundingClientRect().top;
    var safe = Math.min.apply(null, tops) - 16 - bodyTop; // 16px breathing room beyond the nearest pill's own top edge
    bodyEl.style.maxHeight = Math.max(200, safe) + 'px'; // a real floor, not a negative/zero height, if the viewport is ever absurdly short
  }
  var pillReserveBound = false;
  function ensurePillReserve() {
    if (pillReserveBound) return;
    pillReserveBound = true;
    // v3d (2026-12-02): reserveBottomForPills' own clamp isn't static -- `.rm-panel`'s
    // `position: sticky` engages/disengages as the reader scrolls, and the window itself can be
    // resized, both changing how much room `.rm-panel-body` actually has. Re-running the concept
    // map's fit-to-panel step (applyGraphFit) right after every recompute keeps the graph correct
    // at the CURRENT clamp, not just the one in effect when the panel first mounted.
    var recompute = function () {
      if (!panelHandle) return;
      reserveBottomForPills(panelHandle.body);
      if (mode === 'graph' && graphStage && graphInner && graphLayout) applyGraphFit(graphStage, graphInner, graphLayout, panelHandle.body.clientHeight);
    };
    addEventListener('resize', recompute);
    addEventListener('scroll', recompute, { passive: true });
  }

  function buildPanel(kind, title, zh) {
    var panel = ce('aside', { className: 'rm-panel rm-panel-' + kind, id: 'rm-panel', 'aria-label': title });
    var expandBtn = ce('button', { type: 'button', className: 'rm-expand', 'aria-label': S.expand }, [ce('span', { 'aria-hidden': 'true', text: '⤢' })]);
    var backBtn = ce('button', { type: 'button', className: 'rm-back-btn', 'aria-label': S.back }, [ce('span', { 'aria-hidden': 'true', text: '←' }), ce('span', { text: S.back })]);
    var head = ce('div', { className: 'rm-panel-head' }, [
      ce('span', { className: 'rm-panel-title', text: title }),
      expandBtn,
    ]);
    var peek = ce('div', { className: 'rm-peek' }, [ce('span', { className: 'rm-peek-grab', 'aria-hidden': 'true' }), ce('span', { className: 'rm-peek-label', text: title })]);
    var body = ce('div', { className: 'rm-panel-body', id: 'rm-panel-body' });
    panel.appendChild(backBtn);
    panel.appendChild(head);
    panel.appendChild(peek);
    panel.appendChild(body);
    var openFullscreen = function () { panel.classList.add('fullscreen'); };
    var closeFullscreen = function () { panel.classList.remove('fullscreen'); };
    expandBtn.addEventListener('click', openFullscreen);
    peek.addEventListener('click', openFullscreen);
    backBtn.addEventListener('click', closeFullscreen);
    if (isMobile() && motionOk()) requestAnimationFrame(function () { panel.classList.add('mounted'); });
    else panel.classList.add('mounted');
    return { panel: panel, body: body, openFullscreen: openFullscreen, closeFullscreen: closeFullscreen };
  }

  // After navigating to a real anchor from inside the mobile full-screen takeover, close the
  // takeover too (so the reader actually SEES the paragraph they tapped for) — a smooth
  // transition back, not a second manual step.
  function navigateFromPanel(panelHandle, anchor) {
    if (!anchor) return;
    if (isMobile() && panelHandle && panelHandle.panel.classList.contains('fullscreen')) {
      panelHandle.closeFullscreen();
      setTimeout(function () { scrollToAnchor(anchor); }, motionOk() ? 260 : 0);
    } else {
      scrollToAnchor(anchor);
    }
  }

  // ======================================================================
  // Concept graph mode (v2: full-height stage, larger two-line nodes, typographic hierarchy,
  // curved labelled relation lines, gentle settle physics, current-section pulse, hover/tap quote
  // preview, a mini read-progress ring per node).
  // ======================================================================
  var panelHandle = null, graphSeq = 0, flyingClones = [];
  // v3d follow-up (2026-12-02): the fit-to-panel step (`applyGraphFit` below) needs to be able
  // to re-run on resize/scroll (reserveBottomForPills' own clamp changes as `.rm-panel`'s own
  // `position: sticky` engages/disengages -- see that function's header), without rebuilding the
  // whole graph from scratch each time. These three hold exactly the state that re-run needs:
  // the two stage elements (`graphStage`, the outer one the panel body actually scrolls, the
  // thing `applyGraphFit` resizes/scales) and `graphInner` (the one holding the actual nodes at
  // their natural, never-rescaled coordinates), plus `graphLayout` (layoutGraph's own return
  // value: `acrossExtent`, `root`, `topDown`, `rootExtent`).
  var graphStage = null, graphInner = null, graphLayout = null;

  function clearFlying() {
    flyingClones.forEach(function (c) { if (c.anim) c.anim.cancel(); if (c.el.isConnected) c.el.remove(); });
    flyingClones = [];
  }

  // v3 layout fix (2026-12-02): deterministic tidy tree, Reingold-Tilford style — replaces the v2
  // zig-zag/band layout, which the owner's blind review correctly called scattered (root
  // top-centre, a top concept flung to the far bottom-left, children of another concept squeezed
  // against the panel's right edge, relation labels overlapping nodes). See REPORT.md's "v3
  // layout fix" section for the full before/after reasoning. The core idea:
  //
  //   - DEPTH (root -> concept -> child; only ever 2-3 levels, so needs little room) goes on
  //     whichever stage axis is naturally SHORT.
  //   - BREADTH (siblings; a document can have many top concepts, or several children per
  //     concept, so needs real room) goes on whichever axis is naturally LONG.
  //
  // This panel is `min(30vw, 440px)` wide and full-viewport tall on desktop, and full device
  // width but full device height in the phone takeover — narrow-but-tall at every size this
  // feature is ever rendered at (confirmed against 1280px, 390px and the phone full-screen map).
  // That resolves to a LEFT-TO-RIGHT tree (depth along x in 2-3 narrow columns, siblings stacked
  // along y where there's real room) rather than literally reading top-down depth-first — a
  // deliberate, disclosed adaptation of the brief's "top-down on narrow panels" suggestion to this
  // panel's actual geometry, not a literal top-down tree (which would need either banned
  // horizontal scroll or crushing every leaf into one shared row to fit a 6-top-concept document
  // in ~400px of width). `topDown` below is still a real, tested branch for the inverse case (a
  // panel wider than it is tall), so the function degrades sensibly if that geometry ever changes.
  //
  // Positions are computed bottom-up (classic RT): each node's own "size" along the breadth axis
  // is the sum of its children's sizes (or a fixed slot if it's a leaf), so a parent is centred
  // over its own children and different top-level concepts' subtrees never share breadth-axis
  // space with each other — this is what GUARANTEES no two nodes ever overlap, by construction,
  // not by after-the-fact checking.
  // Flat-star grid (2026-12-02, Riley's real doc NR3YjbN19O: 7 concepts, ALL top-level,
  // NONE with children -- the document root plus 7 leaves in one column). The tidy-tree
  // algorithm below (layoutGraph) places every top-level concept in exactly ONE shared column
  // (breadth along the vertical axis only) because it was built for a PARENT-CHILD hierarchy --
  // depth columns exist to show nesting, and with zero nesting there is only ever one column to
  // put things in, no matter how many siblings there are. That is the actual cause of both the
  // owner's findings: the single populated column sits noticeably right-of-centre inside the
  // panel's full width (nothing else ever occupies the left/right edges a hierarchy's OTHER
  // depth columns would have), and a genuine flat list -- unlike a real hierarchy, which fans
  // out across both a width and a height budget -- has nowhere to put extra siblings except
  // taller (every one of them squeezed through the SAME breadth-axis budget), which is exactly
  // where the shrink-to-zero-gap fallback and a tight viewport can turn into real overlap. A
  // flat list of independent ideas has no nesting to show at all, so reusing the parent/child
  // columns for it both wastes the panel's own width (see above) and fights its height instead
  // of using it -- wrapping into a small grid (2 columns up to 8 leaves, 3 beyond) is a more
  // honest visual match for "these are independent, not a chain" and spends BOTH panel
  // dimensions instead of only one. Kept as its own dedicated function (not a parameter bolted
  // onto the tree algorithm) because it needs none of the recursive measure/place machinery --
  // every node here is a direct, equal sibling of every other, by definition.
  function layoutFlatGrid(topConcepts, w, h) {
    var N = topConcepts.length;
    // Same per-node footprint as a real `.child`/leaf bubble (reading-modes.css) -- every node
    // in a pure flat star IS a leaf (no children, by this function's own entry condition), so it
    // gets the SAME role-based sizing buildGraph()'s class assignment now gives it; see that
    // function's own comment for why role (leaf vs branch), not structural depth, decides a
    // node's visual size everywhere in this file.
    var EXTENT_LEAF = 80, SIB_GAP_LEAF = 12, HALF_LEAF = 55, HALF_ROOT = 46;
    var topDown = w > h * 1.15; // matches layoutGraph's own (effectively dead) fallback.
    var alongSize = topDown ? h : w;
    var acrossSize = topDown ? w : h;

    // Along axis (depth: root, then one or more leaf columns side by side). No relation label
    // is ever drawn on a root->top-level edge (drawLinks: `c.parent ? (...) : ''`), so the gap
    // only has to clear the two bubbles themselves, not a label's own clamp margin too.
    var marginLeft = HALF_ROOT + 10, marginRight = HALF_LEAF + 10;
    var gapRootToCol = HALF_ROOT + HALF_LEAF + 30;
    var colGap = HALF_LEAF * 2 + 24;
    var usableAlong = Math.max(1, alongSize - marginLeft - marginRight);
    // v3e fix (found by THIS pass's own e2e mutation, not eyeballed): a document's desired
    // column count (2 up to 8 leaves, 3 beyond -- enough to keep any one column's own height
    // reasonable) must never exceed what the panel's actual WIDTH can fit at each column's own
    // FIXED bubble width (`HALF_LEAF*2`) -- that width, unlike the flexible margin padded onto
    // it, must never shrink below what two adjacent leaf bubbles need or they overlap (exactly
    // the defect a naive proportional shrink of the whole gap produced on the 390px phone
    // full-screen map: shrinking `colGap` by the SAME floor the tree algorithm uses for its own,
    // much roomier `GAP1`/`GAP2` margins pushed it below `HALF_LEAF*2`, the hard minimum, which
    // is real overlap, not a close call). Picking `cols` so it ALWAYS fits at full, unshrunk
    // spacing removes the need for any shrink at all here -- a narrow enough panel (390px) just
    // falls back to fewer columns instead of ever compressing a fixed-width bubble.
    var desiredCols = N <= 8 ? 2 : 3;
    var maxColsByWidth = 1 + Math.max(0, Math.floor((usableAlong - gapRootToCol) / colGap));
    var cols = Math.max(1, Math.min(desiredCols, maxColsByWidth));
    var rows = Math.ceil(N / cols);
    var depthSpan = gapRootToCol + (cols - 1) * colGap; // <= usableAlong by construction (floor above)
    var depthOffset = marginLeft + Math.max(0, (usableAlong - depthSpan) / 2);

    // Across axis (breadth: rows within a column) -- the exact same "shrink gaps to zero, then
    // accept the overflow" fallback layoutGraph's own tree algorithm uses, just over a single
    // column's row count instead of a recursive subtree size (there is no subtree here).
    var marginAcross = 30;
    var usableAcross = Math.max(1, acrossSize - marginAcross * 2);
    var fullColHeight = rows * EXTENT_LEAF + Math.max(0, rows - 1) * SIB_GAP_LEAF;
    var extentOnlyColHeight = rows * EXTENT_LEAF;
    var sumGaps = Math.max(0, fullColHeight - extentOnlyColHeight);
    var gapScale = 1, colHeight = fullColHeight;
    if (fullColHeight > usableAcross) {
      if (sumGaps > 0) {
        gapScale = Math.max(0, (sumGaps - (fullColHeight - usableAcross)) / sumGaps);
        colHeight = rows * EXTENT_LEAF + Math.max(0, rows - 1) * SIB_GAP_LEAF * gapScale;
      } else colHeight = extentOnlyColHeight;
    }
    var acrossOffset = marginAcross + Math.max(0, (usableAcross - colHeight) / 2);

    var positions = {};
    topConcepts.forEach(function (c, i) {
      var col = i % cols, row = Math.floor(i / cols);
      var along = depthOffset + gapRootToCol + col * colGap;
      var across = acrossOffset + row * (EXTENT_LEAF + SIB_GAP_LEAF * gapScale) + EXTENT_LEAF / 2;
      positions[c.id] = topDown ? { x: across, y: along } : { x: along, y: across };
    });

    // Root centred over the FIRST column's own vertical span (every column starts at the same
    // `acrossOffset` top; the first column is always the tallest or tied-tallest since rows are
    // filled row-major) -- the same "root centred over its children" guarantee the tree algorithm
    // gives, re-checked below as a real e2e assertion via each node's own `data-toplevel`
    // attribute (every node here IS top-level, by this function's own entry condition).
    var rootAcross = acrossOffset + colHeight / 2;
    var rootPos = topDown ? { x: rootAcross, y: depthOffset } : { x: depthOffset, y: rootAcross };
    var acrossExtent = acrossOffset + colHeight + marginAcross;
    return { root: rootPos, positions: positions, topDown: topDown, acrossExtent: acrossExtent, half: [HALF_ROOT, HALF_LEAF, HALF_LEAF], rootExtent: 92 };
  }

  function layoutGraph(concepts, w, h) {
    var byId = {};
    concepts.forEach(function (c) { byId[c.id] = c; });
    var kidsOf = {};
    concepts.forEach(function (c) { if (c.parent) (kidsOf[c.parent] = kidsOf[c.parent] || []).push(c); });
    var topConcepts = concepts.filter(function (c) { return !c.parent; });

    // Pure flat star: every concept is top-level AND none has any children at all -- no
    // hierarchy whatsoever to lay out (Riley's real doc NR3YjbN19O's exact shape). Delegate to
    // the dedicated grid layout above once there are enough leaves that a single column would
    // otherwise need real compression (3 or fewer -- the pre-existing "flat" fixture's own shape
    // -- already reads fine as one column and is kept exactly as before, zero regression risk).
    if (concepts.length > 3 && topConcepts.length === concepts.length) {
      return layoutFlatGrid(topConcepts, w, h);
    }

    function makeNode(c) {
      return { id: c ? c.id : null, kids: (c ? (kidsOf[c.id] || []) : topConcepts).map(makeNode) };
    }
    var tree = makeNode(null);

    // How much room (along the BREADTH axis) a node needs, and how much air to leave between
    // siblings, by depth (0 = root, 1 = top concept, 2 = its children). Matched to the node
    // bubble sizes in reading-modes.css (root/plain/child), with enough gap that two sibling
    // bubbles — and the relation label sitting between a parent and ONE of its children — never
    // touch (the exact defect in the v2 layout this replaces). Bigger than a single-line pill
    // would need because reading-modes.css's gist line is a 2-line clamp, not a single truncated
    // line (this layout trades width, scarce, for height, plentiful — see that file's comment).
    // EXTENT is the real, FIXED pixel footprint of a node along the breadth axis (measured from
    // reading-modes.css: label line + a 2-line gist clamp + the flex gap between them + padding
    // + border, per node type, with a few px of rendering-variance buffer) — never scaled down,
    // because the bubble itself never shrinks on screen; only the WHITESPACE between siblings
    // (SIB_GAP) is allowed to shrink when space is tight (see the gap-only compression below).
    // Conflating the two (v3's own first draft: a single uniform `scale` applied to both) was a
    // real bug this pass found and fixed: a scale applied to a FIXED-size bubble's slot shrinks
    // the slot without shrinking the bubble, which is exactly node overlap — caught by this
    // layout's own e2e overlap assertions on the "wide" fixture (6 sections x 2-3 children),
    // not by eyeballing a screenshot; the "flat" and "deep" fixtures never had enough siblings at
    // once to hit the floor and expose it.
    //
    // v3b (2026-12-02): bumped from [92, 76, 66] to cover a real rendering quirk this pass found
    // (not by eyeballing a screenshot -- by the "wide" fixture's own e2e overlap assertion): a
    // `-webkit-line-clamp` box's own shrink-to-fit width-finding algorithm does NOT simply widen
    // to fit a short label on one line even when max-width allows it -- it can pick a narrower
    // "balanced" width that forces a short 4-character title (e.g. 竞争格局) onto 2 lines anyway,
    // whenever that still satisfies the clamp. That means ANY node can land at its mathematical
    // worst-case height (title AND gist both wrapped to their full 2-line clamp) regardless of
    // how short its actual text is, not only a genuinely long title -- so the budget below is the
    // worst case computed directly from reading-modes.css's own numbers (padding + border + a
    // 2-line label + the flex gap + a 2-line gist, per node type), with a small rendering-variance
    // buffer on top, not the smaller heights this pass's own short test strings happened to render.
    // v3e (2026-12-02, flat-layout bug fix): EXTENT is now indexed by ROLE (root / leaf), not
    // structural depth. `measure()`'s own leaf branch below is the ONLY caller -- a node with
    // children always derives its size from the sum of ITS children instead (the `else` branch)
    // -- so this table never needs a "branch" entry at all; a branch's own visual width still
    // comes from HALF[1]/CSS `.rm-node .bub` unchanged. The bug this fixes: a depth-1 concept
    // with NO children (a flat top-level leaf -- any fixture with 4-800 of these previously hit
    // this table's old `EXTENT[1]=94` branch-sized slot while buildGraph() below still rendered
    // it with the PLAIN/branch CSS class -- the real mismatch, not a wrong constant: a childless
    // top-level concept is visually and functionally a LEAF (same role as an actual child
    // elsewhere in the tree), it was only ever classed as "plain" because the old CSS-class
    // check used `c.parent` (whether THIS node has a parent) instead of "does this node have any
    // children" -- see buildGraph()'s own comment for the matching class-assignment fix. Once
    // every leaf (whatever its depth) gets the SAME role-based CSS class and the SAME sizing
    // budget here, the two can never disagree again, by construction, not by re-tuning numbers.
    var EXTENT = [92, 80]; // [0]=root (rootExtent below), [1]=leaf (any node with no children)
    var SIB_GAP = [0, 24, 12];
    function leafExtent(d) { return d === 0 ? EXTENT[0] : EXTENT[1]; }
    function gapAt(d) { return (SIB_GAP[Math.min(d, SIB_GAP.length - 1)]) * gapScale; }
    var gapScale = 1;

    function measure(n, d) {
      if (!n.kids.length) { n._size = leafExtent(d); return n._size; }
      var gap = gapAt(d + 1), total = 0;
      n.kids.forEach(function (k, i) { if (i) total += gap; total += measure(k, d + 1); });
      n._size = Math.max(total, leafExtent(d));
      return n._size;
    }
    function place(n, d, start) {
      if (!n.kids.length) { n.across = start + n._size / 2; return; }
      var gap = gapAt(d + 1), cursor = start;
      n.kids.forEach(function (k, i) { if (i) cursor += gap; place(k, d + 1, cursor); cursor += k._size; });
      n.across = (n.kids[0].across + n.kids[n.kids.length - 1].across) / 2;
    }

    var topDown = w > h * 1.15; // see comment above: not exercised by any panel this feature
                                 // actually renders today, kept as a real (not dead) fallback.
    var alongSize = topDown ? h : w;
    var acrossSize = topDown ? w : h;
    var marginAcross = 30;
    var usableAcross = Math.max(1, acrossSize - marginAcross * 2);

    // Measure once at full gaps, once at zero gaps (the fixed-extent-only floor this tree can
    // never go below without actually overlapping), then only ever shrink the GAP portion to fit
    // — down to 0 if it must — rather than scaling extents. If even zero gaps don't fit, accept
    // the overflow: the breadth axis is the one this panel can scroll (see buildGraph's
    // `acrossExtent`/`stage.style.minHeight`) on every panel this feature actually renders at
    // (narrow-but-tall; see `topDown` above) — a tall scrollable graph beats either overlapping
    // nodes or silently clipping the last few off the bottom.
    gapScale = 1; measure(tree, 0); var fullSize = tree._size;
    gapScale = 0; measure(tree, 0); var extentOnlySize = tree._size;
    var sumGaps = Math.max(0, fullSize - extentOnlySize);
    var finalSize = fullSize;
    gapScale = 1;
    if (fullSize > usableAcross) {
      if (sumGaps > 0) {
        gapScale = Math.max(0, (sumGaps - (fullSize - usableAcross)) / sumGaps);
        measure(tree, 0);
        finalSize = tree._size;
      } else {
        finalSize = extentOnlySize; // nothing left to shrink; already minimal
      }
    }
    place(tree, 0, 0);
    var acrossOffset = marginAcross + Math.max(0, (usableAcross - finalSize) / 2);

    // Depth-column OUTER half-widths. The whole codebase resets `box-sizing: border-box`
    // (mdshare.css), so a bubble's CSS `max-width` IS its outer half-width × 2 directly — no
    // padding/border addition needed (an earlier draft of this pass added them anyway, which only
    // over-reserved margin/gap space; harmless there, but it also fed the wrong, too-generous
    // numbers into the relation-label placement below, which is what actually caused a label to
    // clip a node by a sub-pixel amount on the "flat" fixture — found by this file's own e2e
    // overlap assertions, not by eyeballing a screenshot). Keep in sync with reading-modes.css's
    // `.rm-node .bub` / `.root .bub` / `.child .bub` max-width values ÷ 2, exactly.
    //
    // v3b (2026-12-02): depth 2 ("child"/leaf) widened from 28 to 55 (half of CSS's new 110px
    // max-width) -- the owner-review fix for leaf titles clipped to 2 CJK characters + …
    // (reading-modes.css's `.child .bub` comment has the full before/after). Depth 1
    // ("plain"/concept) stays at its original 37: widening it too (this pass's first draft) made
    // the TOTAL depth span exceed the panel's width, which engaged GAP1/GAP2's "shrink the gap"
    // fallback -- fine for node-vs-node overlap (nodes don't overlap, by construction), but that
    // fallback was never built to also preserve the relation-label clamp's OWN margin, so a label
    // started clipping a node instead (found by this file's own "no relation label overlaps a
    // node" e2e assertion, not a screenshot). Only widening HALF[2] keeps the unshrunk depth span
    // (margins + GAP1 + GAP2, all below) comfortably under every real panel width this feature
    // renders at (1280px's narrow ~383px stage and the 390px phone full-screen map alike), so the
    // shrink path never engages at all -- verified directly, not assumed.
    var HALF = [46, 37, 55];
    var hasKids = concepts.some(function (c) { return c.parent; });
    var maxDepth = !concepts.length ? 0 : (hasKids ? 2 : 1);
    // v3e (2026-12-02): the RIGHTMOST column is always populated exclusively by LEAVES (depth-2
    // nodes are always leaves in this 2-level schema; depth-1 IS the rightmost column only when
    // `maxDepth===1`, meaning no concept anywhere has a child, so every depth-1 node there is
    // ALSO a leaf -- see `measure()`'s own role-based sizing above) -- so the right margin only
    // ever needs to clear a leaf-sized bubble, never the (now dead for this purpose) per-depth
    // lookup `HALF[maxDepth]` used to give (HALF[1]=37 when maxDepth was 1 -- 18px too narrow
    // for the leaf-styled 55px-half bubble actually rendered there once buildGraph() classes it
    // by role instead of by `c.parent`, which is the other half of this fix).
    var marginLeft = HALF[0] + 10;
    var marginRight = HALF[2] + 10;
    // Column-to-column spacing: half-width of each side's node + half-width of the other + a
    // fixed allowance comfortably wider than any real relation label (2-4 CJK characters at
    // 10.5px, e.g. "是一种"/"支撑") PLUS its own clamp margin below, so the label sitting in this
    // gap never has to crowd a node even when it isn't perfectly centred.
    // v3e: GAP1's own "concept-side" half-width must match whatever role the depth-1 column
    // actually renders as -- a BRANCH (HALF[1]) only when a deeper depth-2 column exists at all
    // (`maxDepth>=2`, so SOME depth-1 node has a child); otherwise depth-1 IS the terminal leaf
    // column (see marginRight's own comment just above) and needs the wider HALF[2] budget. A
    // mixed depth-1 column (MIXED fixture: a childless concept alongside concepts that DO have
    // children, so maxDepth===2 but one depth-1 node still renders at the wider leaf width) stays
    // safe under the branch-sized GAP1 here too: the existing +40 relation-label buffer below
    // (40px) already exceeds the 18px gap between HALF[1] and HALF[2], confirmed directly against
    // the MIXED fixture's own e2e overlap assertions below, not assumed.
    var depth1Half = maxDepth >= 2 ? HALF[1] : HALF[2];
    var GAP1 = HALF[0] + depth1Half + 40; // root -> concept
    var GAP2 = HALF[1] + HALF[2] + 40; // concept -> child (depth-1 side here is ALWAYS a branch:
                                        // only a node with children ever reaches a depth-2 column
                                        // at all, so HALF[1] -- the branch width -- stays correct
                                        // unconditionally, unlike GAP1 above).
    var depthSpan = maxDepth >= 2 ? GAP1 + GAP2 : (maxDepth >= 1 ? GAP1 : 0);
    var usableAlong = Math.max(1, alongSize - marginLeft - marginRight);
    // Clamped down proportionally (never below a floor that would start crowding bubbles) if the
    // panel is narrower than the comfortable sum of both gaps — "fitted ... into the panel", not
    // fixed-and-overflowing. In practice (350-440px panels, the sizes above) this floor is never
    // actually hit; kept as a real safety net, not a guess.
    if (depthSpan > usableAlong) {
      var shrink = Math.max(0.72, usableAlong / depthSpan);
      GAP1 *= shrink; GAP2 *= shrink;
    }
    var depthOffset = marginLeft + Math.max(0, (usableAlong - (maxDepth >= 2 ? GAP1 + GAP2 : maxDepth >= 1 ? GAP1 : 0)) / 2);
    function gapToDepth(d) { return d <= 1 ? GAP1 : GAP2; }

    var positions = {}, rootPos = { x: 0, y: 0 };
    (function assign(n, d, alongAcc) {
      var along = depthOffset + alongAcc;
      var across = acrossOffset + n.across;
      var pos = topDown ? { x: across, y: along } : { x: along, y: across };
      if (d === 0) rootPos = pos; else positions[n.id] = pos;
      n.kids.forEach(function (k) { assign(k, d + 1, alongAcc + gapToDepth(d + 1)); });
    })(tree, 0, 0);

    // How much room along the BREADTH axis the settled tree actually needs, symmetric margins
    // included — used by buildGraph() to grow the stage's scrollable axis (never the
    // non-scrollable one; see the gap-only-compression comment above) instead of silently
    // clipping an unusually bushy document's extra siblings off the bottom.
    var acrossExtent = acrossOffset + finalSize + marginAcross;

    return { root: rootPos, positions: positions, topDown: topDown, acrossExtent: acrossExtent, half: HALF, rootExtent: EXTENT[0] };
  }

  // v3d fit-to-panel (2026-12-02, owner review of graph-wide-1280-v3c.png): layoutGraph's own
  // breadth-axis compression above (shrink SIB_GAP to 0, then accept the overflow) guarantees no
  // OVERLAP, but it does nothing about VISIBILITY once `reserveBottomForPills` (v3c) clamps
  // `.rm-panel-body`'s own height for the floating pills -- a document bushy enough to overflow
  // ends up with its ROOT (centred, by construction, over the MIDPOINT of its own top-level
  // children -- see `place()` above) sitting whatever position that midpoint lands at in the
  // tree's full, uncompressed extent, which for a wide document can be well past the clamped
  // body's own bottom edge on first open, no scroll having happened yet -- the owner's exact
  // finding (root bottom-left, its last line clipped by the panel's own bottom edge).
  //
  // This runs the actual fit: it leaves layoutGraph's own node positions (and therefore the
  // overlap guarantee) completely untouched, and instead scales the whole already-laid-out tree
  // as ONE rigid unit via a single CSS `transform: scale()` on `graphInner` -- a wrapper INSIDE
  // `graphStage` that holds the real nodes/links at their natural, uncompressed coordinates.
  // `graphStage` itself (the element `.rm-panel-body`'s `overflow-y: auto` actually scrolls) gets
  // its own `min-height` set to the SCALED size, not the natural one, specifically so the body's
  // scrollable area matches what's visually there -- a naive `transform` on the scrolled element
  // itself would shrink the painted content without shrinking the LAYOUT box the scroll
  // container reserves for it (CSS transforms are paint-time only), leaving a large dead scroll
  // gap below a now-tiny tree; splitting outer (sized, scrolled) from inner (positioned, scaled)
  // avoids that.
  //
  // Scale picks the largest value that makes the WHOLE tree fit (never above 1 -- this never
  // enlarges a tree that already fits), floored at `MIN_GRAPH_SCALE` so text never shrinks past
  // readability. If even that floor still leaves the ROOT ITSELF below the visible body (a
  // document whose top-level breadth is lopsided enough that the midpoint sits unusually far
  // down), the floor is overridden -- shrinking further, below `MIN_GRAPH_SCALE` if genuinely
  // required -- because root visibility is the hard requirement here, not a preference; the rest
  // of the tree remaining a scroll away is fine (every node is still reachable by construction:
  // `graphStage`'s own min-height always covers the full scaled extent).
  var MIN_GRAPH_SCALE = 0.72; // matches layoutGraph's own along-axis shrink floor above, for the
                              // same reason: a readable lower bound, not a guess.
  function applyGraphFit(stage, inner, layout, availH) {
    if (!stage || !inner || !layout || !availH) return;
    var acrossExtent = layout.acrossExtent;
    if (layout.topDown || !acrossExtent || acrossExtent <= availH) {
      // Fits at natural scale (or the dead `topDown` branch -- see layoutGraph's own comment on
      // why no real panel this feature renders at ever takes that path): no shrink needed; undo
      // any transform/min-height a PREVIOUS, taller state left behind (e.g. the pill reserve
      // shrank then grew back on resize) so the stage falls back to its own natural CSS sizing.
      inner.style.transform = '';
      inner.style.transformOrigin = '';
      stage.style.minHeight = '';
      return;
    }
    var scale = Math.max(MIN_GRAPH_SCALE, Math.min(1, availH / acrossExtent));
    var rootAcrossEnd = layout.root.y + (layout.rootExtent || 92);
    if (rootAcrossEnd * scale > availH) scale = Math.min(scale, Math.max(0.01, availH / rootAcrossEnd));
    inner.style.transformOrigin = 'top left';
    inner.style.transform = 'scale(' + scale + ')';
    stage.style.minHeight = (acrossExtent * scale) + 'px';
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
    panelHandle = buildPanel('graph', zh ? '概念图' : 'Concept map', zh);
    var panel = panelHandle.panel;
    panel.id = 'rm-graph-panel';
    if (D.structure && D.structure.stale) panel.querySelector('.rm-panel-head').appendChild(ce('span', { className: 'rm-stale', text: ' · ' + S.stale }));
    var stage = ce('div', { className: 'rm-stage', id: 'rm-stage' });
    panelHandle.body.appendChild(stage);
    layout.appendChild(panel);
    reserveBottomForPills(panelHandle.body);
    ensurePillReserve();

    // LAST (next frame, after the grid has reflowed): build nodes at their real positions.
    requestAnimationFrame(function () {
      if (seq !== graphSeq) return;
      var w = stage.clientWidth, h = stage.clientHeight;
      var built = buildGraph(stage, concepts, w, h, zh);
      graphStage = stage; graphInner = built.inner; graphLayout = built.layout;
      if (!motionOk()) { built.nodes.forEach(function (n) { n.el.classList.add('ready'); }); return; }
      requestAnimationFrame(function () { if (seq === graphSeq) flyIn(built.nodes, startRects, seq); });
    });

    startSpy();
    ensureReadScroll();
    onCurrentChange(updateCurrentNode);
    onReadProgress(updateReadRings);
    updateReadProgress();
  }

  function buildGraph(stage, concepts, w, h, zh) {
    // v3d (2026-12-02): nodes/links go into `inner`, not `stage`, directly — see applyGraphFit's
    // own header for why the fit-to-panel scale has to land on an inner wrapper (natural-size,
    // scaled via CSS transform) rather than on `stage` itself (the thing `.rm-panel-body` actually
    // scrolls, which needs its own min-height set to the SCALED size, not the natural one).
    var inner = ce('div', { className: 'rm-stage-inner', id: 'rm-stage-inner' });
    inner.style.position = 'relative';
    inner.style.width = w + 'px';
    inner.style.height = Math.max(h, 1) + 'px';
    stage.appendChild(inner);
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'rm-links');
    inner.appendChild(svg);
    var layout = layoutGraph(concepts, w, h);
    // An unusually bushy document can need more room along the breadth axis than the panel's
    // current viewport gives it — grow the stage (and let the panel body scroll) rather than
    // either overlapping nodes or silently clipping the last few off the bottom. Only ever the
    // scrollable axis (see layoutGraph's minScale comment) — never the width, so this can never
    // introduce the one thing this layout must not produce: horizontal scroll.
    if (!layout.topDown && layout.acrossExtent > h) inner.style.height = layout.acrossExtent + 'px';
    // v3e (2026-12-02, flat-layout bug fix): a concept's own CSS/sizing ROLE is now "does it
    // have any children" (a real leaf, however deep), not "does it have a parent" (a structural
    // depth check) -- a childless TOP-LEVEL concept (Riley's real doc NR3YjbN19O: 7 concepts, all
    // top-level, none with children) is visually and functionally a leaf exactly like an actual
    // child elsewhere in the tree, and layoutGraph()'s own `measure()` now sizes it that way too
    // (see that function's comment) -- classing it as "plain"/branch here while sizing it as a
    // leaf there was the mismatch that made it squeeze into a too-narrow slot and, with enough
    // siblings or a short panel, actually overlap. A node WITH children (any depth) still gets
    // the bigger "plain" branch look -- unchanged for every existing hierarchical fixture.
    var hasChildMap = {};
    concepts.forEach(function (c) { if (c.parent) hasChildMap[c.parent] = true; });
    var nodes = [];
    var rootEl = ce('div', { className: 'rm-node root', id: 'rm-n-root', tabindex: '-1' }, [
      ce('div', { className: 'bub' }, [ce('div', { className: 'label', text: (D.title || '').slice(0, 28) })]),
    ]);
    rootEl.style.left = layout.root.x + 'px'; rootEl.style.top = layout.root.y + 'px';
    inner.appendChild(rootEl);
    nodes.push({ el: rootEl, x: layout.root.x, y: layout.root.y, id: null, anchor: null });
    concepts.forEach(function (c) {
      var pos = layout.positions[c.id] || layout.root;
      var isLeaf = !hasChildMap[c.id];
      var kids = [ce('div', { className: 'label', text: c.label })];
      if (c.summary) kids.push(ce('div', { className: 'gist', text: c.summary }));
      var ring = ce('div', { className: 'rm-ring', 'aria-hidden': 'true' });
      var bub = ce('div', { className: 'bub' }, kids);
      var el = ce('div', { className: 'rm-node' + (isLeaf ? ' child' : ''), id: 'rm-n-' + c.id, tabindex: '0', role: 'button', 'aria-label': c.label + (c.summary ? ('. ' + c.summary) : '') }, [bub, ring]);
      // `data-toplevel`: whether this concept has no PARENT (independent of its own leaf/branch
      // CSS class above) -- e2e's own root-centring check (conceptMapFit, e2e/run.mjs) needs this
      // to find "the direct children of the root" now that a childless top-level concept and an
      // actual nested child can share the exact same `.child` CSS class.
      el.setAttribute('data-toplevel', c.parent ? '0' : '1');
      if (c.quote) {
        var infoBtn = ce('button', { type: 'button', className: 'rm-info', 'aria-label': S.preview, text: '“' });
        infoBtn.addEventListener('click', function (e) { e.stopPropagation(); toggleQuote(el, c.quote); });
        bub.appendChild(infoBtn);
        var stillHovering = false;
        el.addEventListener('mouseenter', function () {
          stillHovering = true;
          var countAtEnter = moveCount;
          // Next frame: a real hover's own arrival mousemove has landed by then (it always fires
          // right after mouseenter for the same physical movement, per browser event order); a
          // scroll-triggered re-dispatch never gets one. requestAnimationFrame, not setTimeout(0)
          // — this is sequencing after a known, specific browser dispatch order, not papering over
          // an unknown one. mouseleave may have already cleared stillHovering by then.
          requestAnimationFrame(function () { if (stillHovering && moveCount > countAtEnter) showQuote(el, c.quote); });
        });
        el.addEventListener('mouseleave', function () { stillHovering = false; hideQuote(el); });
      }
      el.style.left = pos.x + 'px'; el.style.top = pos.y + 'px';
      el.addEventListener('click', function () { nodeClicked(c); });
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); nodeClicked(c); } });
      inner.appendChild(el);
      nodes.push({ el: el, x: pos.x, y: pos.y, id: c.id, anchor: c.anchor, parent: c.parent });
    });
    drawLinks(svg, layout, concepts, zh);
    // The actual fit-to-panel step: `h` here is the panel body's height AT THIS EXACT MOMENT
    // (measured in enterGraphMode right after reserveBottomForPills' own clamp ran, so it's
    // already the real, pill-reserved height, not the panel's full un-clamped one) — see
    // applyGraphFit's own header for the scale/root-visibility rules.
    applyGraphFit(stage, inner, layout, h);
    return { nodes: nodes, svg: svg, layout: layout, inner: inner };
  }

  // Relation labels sit at the MIDPOINT of each edge, inside the gap between two depth columns
  // (never inside either node's own column span, by construction of layoutGraph's GAP1/GAP2) —
  // the v2 bug this replaces fixed the label a flat 24px above the child, which clipped under the
  // parent's own bubble once bubbles grew a second line. The DEPTH-axis coordinate is explicitly
  // clamped to stay outside both real node edges (reading-modes.js's own `layout.half`, exactly
  // in sync with reading-modes.css's bubble widths) before any collision nudging — a plain
  // centre-of-two-centres midpoint isn't enough on its own when the two nodes have different
  // half-widths (root vs. concept, or concept vs. child): the label's OWN half-width can still
  // poke past whichever side has less clearance, which is exactly the sub-pixel overlap this
  // pass's own e2e assertions caught on the "flat" fixture, not a screenshot. A small running
  // tally of already-placed label boxes then gives cheap collision avoidance on the BREADTH axis
  // only: a genuinely close pair of relation labels (e.g. two children of the same concept, only
  // `SIB_GAP[2]` apart) nudges apart until clear, instead of the v2 bug's second failure mode
  // (labels overlapping one another, not just a node).
  function drawLinks(svg, layout, concepts, zh) {
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    var defaultRelation = zh ? '包含' : 'includes';
    var HALF = layout.half || [46, 37, 55];
    var placedLabels = [];
    function placeLabel(alongVal, acrossVal, textLen, alongLo, alongHi) {
      var lw = textLen * 12 + 10, lh = 16;
      // The clamp bounds passed in are the real node EDGES (plus a small pad) — the label's own
      // half-width still has to fit inside them too, or a short clamp-to-edge still lets the
      // label's far side poke past the edge (the exact sub-pixel overlap this pass's e2e
      // assertions caught before this fix: clamping the label's CENTRE to the edge is not the
      // same as clamping its BOX to the edge).
      var lo = alongLo + lw / 2, hi = alongHi - lw / 2;
      var alongClamped = lo <= hi ? Math.min(Math.max(alongVal, lo), hi) : (alongLo + alongHi) / 2;
      var x = layout.topDown ? acrossVal : alongClamped;
      var y = layout.topDown ? alongClamped : acrossVal;
      for (var tries = 0; tries < 10; tries++) {
        var collide = placedLabels.some(function (b) {
          return Math.abs(b.x - x) < (b.w + lw) / 2 + 4 && Math.abs(b.y - y) < (b.h + lh) / 2 + 4;
        });
        if (!collide) break;
        y += layout.topDown ? 0 : 15;
        x += layout.topDown ? 15 : 0;
      }
      placedLabels.push({ x: x, y: y, w: lw, h: lh });
      return { x: x, y: y };
    }
    concepts.forEach(function (c) {
      var p = c.parent ? layout.positions[c.parent] : layout.root;
      var me = layout.positions[c.id];
      if (!p || !me) return;
      var mx = (p.x + me.x) / 2, my = (p.y + me.y) / 2 - 14;
      var d = 'M' + p.x + ',' + p.y + ' Q' + mx + ',' + my + ' ' + me.x + ',' + me.y;
      var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      path.setAttribute('class', 'rm-link' + (c.parent ? '' : ' rm-link-root'));
      svg.appendChild(path);
      var label = c.parent ? (c.relation || defaultRelation) : '';
      if (label) {
        var pDepth = c.parent ? 1 : 0, meDepth = c.parent ? 2 : 1;
        var alongP = layout.topDown ? p.y : p.x, alongMe = layout.topDown ? me.y : me.x;
        var acrossMid = layout.topDown ? (p.x + me.x) / 2 : (p.y + me.y) / 2;
        var nearIsP = alongP <= alongMe;
        var alongLo = Math.min(alongP, alongMe) + HALF[nearIsP ? pDepth : meDepth] + 6;
        var alongHi = Math.max(alongP, alongMe) - HALF[nearIsP ? meDepth : pDepth] - 6;
        var at = placeLabel((alongP + alongMe) / 2, acrossMid, label.length, alongLo, alongHi);
        var text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        text.setAttribute('x', String(at.x)); text.setAttribute('y', String(at.y));
        text.setAttribute('class', 'rm-link-label'); text.setAttribute('text-anchor', 'middle');

        text.textContent = label;
        svg.appendChild(text);
      }
    });
  }

  function nodeClicked(c) {
    if (!c.anchor) return;
    navigateFromPanel(panelHandle, c.anchor);
  }

  // The flying-clone choreography (lead: the heading text; support: the real graph node settling
  // in with a gentle overshoot — "physics", not a flat appear). transform/opacity only;
  // interruption-safe via `seq`; skipped entirely under reduced motion.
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

  function updateCurrentNode(anchor) {
    if (mode !== 'graph') return;
    Array.prototype.forEach.call(document.querySelectorAll('.rm-node.child, .rm-node:not(.root):not(.child)'), function (el) {
      var concept = ((D.structure && D.structure.concepts) || []).find(function (c) { return 'rm-n-' + c.id === el.id; });
      el.classList.toggle('current', !!(concept && concept.anchor === anchor));
    });
  }
  function updateReadRings(progress) {
    if (mode !== 'graph') return;
    ((D.structure && D.structure.concepts) || []).forEach(function (c) {
      var el = $('rm-n-' + c.id);
      if (!el) return;
      var ring = el.querySelector('.rm-ring');
      if (!ring) return;
      var p = c.anchor && progress[c.anchor] !== undefined ? progress[c.anchor] : 0;
      ring.style.setProperty('--read', String(p));
    });
  }

  // Hover/tap preview of the source sentence a concept was drawn from — desktop hover shows it
  // directly; the explicit ⓘ affordance lets touch (no hover) toggle it without triggering the
  // node's own navigate-on-tap behaviour (stopPropagation above).
  var quoteTip = null;
  function showQuote(nodeEl, text) {
    hideQuote();
    quoteTip = ce('div', { className: 'rm-quote-tip', role: 'tooltip' }, [ce('span', { text: text })]);
    nodeEl.appendChild(quoteTip);
    requestAnimationFrame(function () { if (quoteTip) quoteTip.classList.add('show'); });
  }
  function hideQuote() { if (quoteTip && quoteTip.isConnected) quoteTip.remove(); quoteTip = null; }
  function toggleQuote(nodeEl, text) {
    if (quoteTip && quoteTip.parentNode === nodeEl) { hideQuote(); return; }
    showQuote(nodeEl, text);
  }

  function exitGraphMode() {
    graphSeq++;
    clearFlying();
    hideQuote();
    stopSpy();
    readListeners = [];
    if (panelHandle && panelHandle.panel.isConnected) panelHandle.panel.remove();
    panelHandle = null;
    graphStage = null; graphInner = null; graphLayout = null;
  }

  // ======================================================================
  // Timeline mode (新增, v2 pass): dated/phased events from the SAME cached structure
  // (schema v2, api/_lib/structure.js). A vertical rail (reads well at both 390 and 1280 — a
  // horizontal-scrub timeline was considered for desktop but a tall full-height panel is already
  // vertical by construction, and a second axis would fight the panel's own scroll). Tapping an
  // event scrolls + highlights its real anchor; a marker tracks the CURRENT reading position
  // (the same shared spy the concept graph uses) by moving to whichever event's anchor is at or
  // before the current heading. Documents with no real chronological/phase structure show a
  // graceful empty state instead of an empty rail.
  // ======================================================================
  var timelineEls = [];

  function enterTimelineMode() {
    var zh = zhPage();
    var events = (D.structure && D.structure.events) || [];
    var layout = document.querySelector('.doc-layout');
    panelHandle = buildPanel('timeline', zh ? '时间线' : 'Timeline', zh);
    var panel = panelHandle.panel;
    panel.id = 'rm-timeline-panel';
    layout.appendChild(panel);
    reserveBottomForPills(panelHandle.body);
    ensurePillReserve();

    if (!events.length) {
      var empty = ce('div', { className: 'rm-tl-empty' }, [
        ce('div', { className: 'ic', 'aria-hidden': 'true', text: '🕒' }),
        ce('p', { text: S.noTimeline }),
      ]);
      var tryBtn = ce('button', { type: 'button', className: 'rm-tl-try', text: S.tryGraph });
      tryBtn.addEventListener('click', function () { chooseMode('graph'); });
      empty.appendChild(tryBtn);
      panelHandle.body.appendChild(empty);
      return;
    }

    var rail = ce('div', { className: 'rm-tl-rail', id: 'rm-tl-rail' });
    var track = ce('div', { className: 'rm-tl-track' });
    var marker = ce('div', { className: 'rm-tl-marker', id: 'rm-tl-marker' });
    rail.appendChild(track);
    rail.appendChild(marker);
    timelineEls = [];
    events.forEach(function (e, i) {
      var dot = ce('div', { className: 'rm-tl-dot' });
      var card = ce('div', { className: 'rm-tl-card' }, [
        ce('div', { className: 'rm-tl-date', text: e.date || '' }),
        ce('div', { className: 'rm-tl-title', text: e.title }),
        ce('div', { className: 'rm-tl-gist', text: e.gist || '' }),
      ]);
      var item = ce('div', { className: 'rm-tl-event' + (e.anchor ? '' : ' no-anchor'), tabindex: e.anchor ? '0' : '-1', role: e.anchor ? 'button' : undefined, 'data-i': String(i) }, [dot, card]);
      if (e.anchor) {
        item.addEventListener('click', function () { navigateFromPanel(panelHandle, e.anchor); });
        item.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); navigateFromPanel(panelHandle, e.anchor); } });
      }
      rail.appendChild(item);
      timelineEls.push({ el: item, anchor: e.anchor });
    });
    panelHandle.body.appendChild(rail);

    if (motionOk()) {
      timelineEls.forEach(function (t, i) { setTimeout(function () { t.el.classList.add('in'); }, Math.min(i * 40, 320)); });
    } else {
      timelineEls.forEach(function (t) { t.el.classList.add('in'); });
    }

    startSpy();
    onCurrentChange(updateTimelineMarker);
    requestAnimationFrame(function () {
      sizeTrackToContent(track);
      updateTimelineMarker(currentAnchor);
    });
    if (!timelineResizeBound) {
      timelineResizeBound = true;
      addEventListener('resize', function () { if (mode === 'timeline') sizeTrackToContent($('rm-tl-rail') && $('rm-tl-rail').querySelector('.rm-tl-track')); });
    }
  }

  // The rail container is as tall as the panel (full viewport height on desktop) so a short
  // event list -- the common case, most documents have 2-5 events -- left the track's CSS
  // `bottom: 32px` running the line all the way down into empty space below the last card
  // (design-critic rank2-timeline.json: "the line continues into empty space, making the layout
  // feel unfinished"). Pin the track's actual length to the real last dot's centre instead of
  // the container's own height.
  var timelineResizeBound = false;
  function sizeTrackToContent(track) {
    if (!track || !timelineEls.length) return;
    var lastDot = timelineEls[timelineEls.length - 1].el.querySelector('.rm-tl-dot');
    if (!lastDot) return;
    var railTop = track.parentElement.getBoundingClientRect().top;
    var dotCenter = lastDot.getBoundingClientRect().top + lastDot.offsetHeight / 2 - railTop;
    track.style.bottom = 'auto';
    track.style.height = Math.max(0, dotCenter - 24) + 'px';
  }

  function updateTimelineMarker(anchor) {
    if (mode !== 'timeline' || !timelineEls.length) return;
    var marker = $('rm-tl-marker');
    var rail = $('rm-tl-rail');
    if (!marker || !rail) return;
    // The last event whose own anchor is at-or-before the current heading in document order;
    // falls back to the first event so the marker always has somewhere to sit.
    var target = timelineEls[0].el;
    var matched = false;
    for (var i = 0; i < timelineEls.length; i++) {
      Array.prototype.forEach.call([timelineEls[i].el], function (el) { el.classList.remove('current'); });
      if (timelineEls[i].anchor === anchor) { target = timelineEls[i].el; matched = true; }
    }
    if (!matched && anchor) {
      // The current section has no event of its own: keep the marker at the closest earlier one
      // by comparing each event's anchor position in the document rather than jumping to the top.
      var heads = docHeadings().map(function (h) { return h.id; });
      var curIdx = heads.indexOf(anchor);
      var best = -1;
      timelineEls.forEach(function (t) {
        if (!t.anchor) return;
        var idx = heads.indexOf(t.anchor);
        if (idx >= 0 && idx <= curIdx && idx > best) { best = idx; target = t.el; }
      });
    }
    target.classList.add('current');
    var y = target.offsetTop + target.offsetHeight / 2 - rail.offsetTop;
    marker.style.transform = 'translateY(' + y + 'px)';
  }

  function exitTimelineMode() {
    stopSpy();
    timelineEls = [];
    if (panelHandle && panelHandle.panel.isConnected) panelHandle.panel.remove();
    panelHandle = null;
  }

  // ======================================================================
  // Quiz mode (unchanged in the v2 pass)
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
        resolveAnchors(D.structure); // F6: fix up anchors from this reshape before rebuildQuiz reads them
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
