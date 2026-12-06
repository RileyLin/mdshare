/* mdshare question-card interactivity (owner pages only; api/render.js loads this only when the
 * owner views a document, exactly like loop.js). The static, read-only card markup (prompt,
 * choices, Recommended tag, Pros/Cons, the Other\u2026 row and the note/Skip footer) is built for
 * EVERY viewer by public/assets/render.js's enhance() -> buildQuestionCards(); this file adds,
 * for the owner only:
 *   1. Tap-to-answer: a tap selects (radio/checkbox), a small "pop" + navigator.vibrate(10).
 *   2. Plannotator-compatible answer shape (docs/third-party/plannotator.md): {choice?, choices?,
 *      text?, other?, note?, skipped?} -- "Other\u2026" is its own row at the end of the choice
 *      list with an inline text field; "add a note"/"Skip" are a small footer, mirroring
 *      mdshare's OWN existing note-chip pattern (loop.js's "\u2026" chip) rather than a new widget.
 *   3. Persistence, server-authoritative: localStorage is an OFFLINE CACHE (applied immediately
 *      on load so the UI never flashes empty), then GET /api/doc?action=feedback&id=<doc> fetches
 *      this document's stored 'answer' rows (agent/labels-r1's server contract -- FEEDBACK_KINDS
 *      includes 'answer', migration 025 adds question_key/answer) and OVERWRITES the local cache
 *      for every question_key the server already has -- the server wins on any conflict, exactly
 *      like loop.js's own loadFeedback() is the source of truth for highlights/verdict state.
 *      Every answer change still POSTs the storage contract
 *        POST /api/doc?action=feedback {id, kind:'answer', question_key, answer:{...}, quote}
 *      best-effort: a failure is logged once and otherwise ignored (localStorage already has it,
 *      and the next load's GET will reconcile once the write does succeed).
 *   4. The document-level "N/M 已回答"/"N/M answered" pill (unaffected by note/Skip -- only a
 *      real pick/Other/free-text answer counts, matching Plannotator's own isQuestionAnswered()).
 * Non-owners/signed-out readers never load this file, so they get the static card from render.js
 * with no inputs, no pill and no answer -- "read-only, no answer controls, no answers" is simply
 * what happens when this script never runs, not a separate code path to keep in sync.
 *
 * Deferred to DOMContentLoaded (the same gate reading-modes.js uses): this script tag sits near
 * the end of <body>, which runs before app.js's own `boot()` (also DOMContentLoaded-gated, and
 * added to the queue first since app.js parses earlier) has called renderDoc() and actually
 * populated #content with the cards -- scanning for `.md-question` any earlier always finds zero.
 * After the FIRST bind, this file also listens for app.js's shared `mdshare:content-rerendered`
 * event (the SAME one loop.js listens for -- one hook, not two) so an owner's edit-save, which
 * replaces #content's innerHTML wholesale and wipes every checked input, gets its cards rebuilt
 * from the merged (server+local) answers again, not left looking unanswered until a reload.
 */
(function () {
  'use strict';
  function init() {
    var $ = function (id) { return document.getElementById(id); };
    var D = window.MDShareState || {};
    if (D.view !== 'doc' || !D.authed || !D.id) return;
    var content = $('content');
    if (!content) return;
    var zh = ((D.content || '').match(/[\u3400-\u9fff]/g) || []).length > 30;
    var T = zh
      ? { answered: '\u5df2\u56de\u7b54', pillDone: '\u5168\u90e8\u5df2\u56de\u7b54', skip: '\u8df3\u8fc7', unskip: '\u53d6\u6d88\u8df3\u8fc7', tooMany: '\u6700\u591a\u53ef\u9009 %d \u9879', postFail: '\u6ca1\u4fdd\u5b58\u5230\u670d\u52a1\u5668\uff08\u5df2\u5728\u672c\u673a\u4fdd\u5b58\uff09\uff1a', useRec: '\u7528\u8fd9\u4e2a', statusOpen: '\u5f85\u56de\u7b54', statusAnswered: '\u5df2\u56de\u7b54', acceptAll: '\u5168\u90e8\u63a5\u53d7\u63a8\u8350 (%d)' }
      : { answered: 'answered', pillDone: 'All answered', skip: 'Skip', unskip: 'Unskip', tooMany: 'You can pick at most %d', postFail: 'Not saved to the server (kept on this device): ', useRec: 'Use this', statusOpen: 'Open', statusAnswered: 'Answered', acceptAll: 'Accept all recommended (%d)' };
    // L3 (review fix, 2026-12-03): must match MAX_ANSWER_CHOICES, api/_lib/activity.js -- the
    // server already refuses an 11th pick (400), which used to be silent (one console.warn) and
    // left the extra pick stranded in localStorage until the next server-wins reload reverted it.
    // Pinned equal by tests/question-answer-caps.test.mjs (reads both source files as text).
    var MAX_ANSWER_CHOICES = 10;

    var STORE_KEY = 'mdshare:qanswer:' + D.id;
    function loadLocal() {
      try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch (e) { return {}; }
    }
    function saveLocal(all) {
      try { localStorage.setItem(STORE_KEY, JSON.stringify(all)); } catch (e) { /* private mode / quota */ }
    }
    // { [questionKey]: { choice?, choices?, text?, other?, note?, skipped?, answeredAt } } --
    // loaded from localStorage immediately (job 3 above), then reconciled against the server
    // once loadServerAnswers() resolves (server wins; see the module header).
    var answers = loadLocal();

    var postedWarned = false;
    // H2 (adversarial review fix, 2026-12-03): every in-flight answer POST is tracked here so
    // loop.js's submitAll() (the dock's primary action) can wait for all of them to settle
    // before it tells the server to submit -- otherwise "全部接受推荐" followed by an immediate
    // tap on 发给 Kit could POST submit:true while one answer write was still on the wire, and
    // that one answer would be left behind as a draft (the review's H2, scenario 2). Exposed via
    // window.MDShareQuestionCards.flush() (set in bindCards() below) rather than a bare global,
    // so there is exactly one shared coordination surface for this file, same precedent as
    // window.MDShareDock (loop.js) for the dock.
    var pendingWrites = [];
    function trackWrite(p) {
      pendingWrites.push(p);
      var untrack = function () { var i = pendingWrites.indexOf(p); if (i !== -1) pendingWrites.splice(i, 1); };
      p.then(untrack, untrack);
      return p;
    }
    function flushPendingWrites() { return Promise.all(pendingWrites); }
    // H2 (adversarial review fix, 2026-12-03): RETURNS its fetch promise -- persist() below now
    // dispatches `mdshare:answers-changed` only after this write settles, and submitAll() (the
    // dock's primary action, loop.js) awaits every pending one before it POSTs `{submit:true}`.
    // Before this fix the event fired synchronously, right after the fetch STARTED: loop.js's
    // loadFeedback() GET then raced the POST and usually read the server before the draft
    // existed, so the submit bar/dock's own "has a draft" check saw 0 and never showed a submit
    // control at all -- deterministic, silent, and the core promise of the whole feature (see
    // the review's H2 for the exact repro numbers).
    function postAnswer(key, prompt, answerBody, intent) {
      return fetch('/api/doc?action=feedback', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        // R3 (2026-12-03, submit flow): every answer saves as a DRAFT -- nothing is lost as the
        // owner taps through cards, but it is not "sent to Kit" until the submit bar's own
        // request (POST {submit:true, doc}, loop.js) flips every draft of this doc to open.
        // `intent` (dynamic document endings, 2026-12-06): the card's own declared Intent
        // (data-question-intent, set by render.js from the block's `Intent:` line, already
        // normalized to one of the fixed ids there) -- re-validated server-side, never trusted
        // (api/_lib/activity.js's validateAnswer()); omitted entirely becomes 'other' there too.
        body: JSON.stringify({ id: D.id, kind: 'answer', question_key: key, answer: answerBody, quote: prompt, draft: true, intent: intent }),
      }).then(function (r) {
        if (!r.ok) {
          // L3 (review fix, 2026-12-03): surface a failed POST to the owner -- it used to be a
          // single silent console.warn, so a refused write (e.g. an 11th multi-choice pick,
          // before the client-side cap above existed) looked identical to a successful one until
          // the next server-wins reload quietly reverted it.
          if (window.MDShareToast) window.MDShareToast(T.postFail + 'HTTP ' + r.status, true);
          if (!postedWarned) { postedWarned = true; console.warn('mdshare: question-card answer POST failed (localStorage already has it): HTTP ' + r.status); }
        }
        return r;
      }).catch(function () { /* best effort; localStorage already has it */ });
    }

    // The server's current answer rows for this document, newest first (listFeedback()'s own
    // order) -- the first row per question_key is the one that wins, matching how loop.js's
    // loadFeedback() already picks "the most recent verdict (items are newest-first)".
    function loadServerAnswers() {
      return fetch('/api/doc?action=feedback&id=' + encodeURIComponent(D.id), { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) {
          if (!data) return null;
          var byKey = {};
          (data.items || []).forEach(function (f) {
            if (f.kind !== 'answer' || !f.question_key || byKey[f.question_key]) return;
            byKey[f.question_key] = f.answer && typeof f.answer === 'object' ? f.answer : {};
          });
          return byKey;
        })
        .catch(function () { return null; }); // offline/unavailable: localStorage stays authoritative
    }

    function cards() { return Array.prototype.slice.call(content.querySelectorAll('.md-question')); }

    // R3 dock (2026-12-03): the one shared mount point loop.js builds (#mdock-mid) -- falls back
    // to document.body if loop.js somehow hasn't run yet (defensive only; on every real owner
    // page loop.js runs first, api/_lib/ui.js's own script order). Keeps this element's id/class
    // (#qc-pill/.qc-pill) unchanged, only its parent moves.
    function dockMid() { return (window.MDShareDock && window.MDShareDock.mid && window.MDShareDock.mid()) || document.body; }
    // Dock single-row fix (screenshot review, 2026-12-03): at <=480px (the SAME breakpoint
    // mdshare.css's own .mdock media query already hides .submit-count at), the dock's own 4
    // pieces (#fb-pill, #qc-pill, #qc-accept-all, #submit-bar's button) no longer fit on one row
    // with their full desktop labels -- '发给 Kit (N)' (the primary action, and the actual
    // reported symptom) dropped to a second row at both 360 and 390px. Fixed by shortening the
    // two MIDDLE labels (never the fb-pill summary or the primary submit button, both left
    // untouched) rather than letting anything truncate with an ellipsis: #qc-pill drops its own
    // '已回答'/'answered' suffix (the bare 'N/M' count is still unambiguous next to the question
    // cards it summarises) and #qc-accept-all becomes an icon + count (the task's own suggested
    // alternative to shortening text further) -- both keep the FULL phrase in `title` (hover) and
    // `aria-label` (#qc-accept-all) for anyone who wants it. Checked live: 108-117px (fb-pill) +
    // ~45px (qc-pill) + ~60px (qc-accept-all) + 92px (submit button) + the dock's own gaps/padding
    // fits inside the ~362-366px available at both nominal 360 and 390 (with an isMobile-emulation
    // floor around 386px real CSS px, ship-with-checks' own documented quirk for this exact page)
    // -- e2e `dock-layout`'s own new 'single row at >=360px' assertion pins this.
    function narrowDock() { try { return matchMedia('(max-width: 480px)').matches; } catch (e) { return false; } }
    function updatePill() {
      var all = cards();
      if (!all.length) return;
      var answeredCount = all.filter(function (c) { return c.classList.contains('mq-answered'); }).length;
      var pill = $('qc-pill');
      if (!pill) {
        pill = document.createElement('div');
        pill.id = 'qc-pill'; pill.className = 'qc-pill'; pill.setAttribute('role', 'status'); pill.setAttribute('aria-live', 'polite');
        dockMid().appendChild(pill);
      }
      var full = answeredCount + '/' + all.length + ' ' + T.answered;
      pill.textContent = narrowDock() ? (answeredCount + '/' + all.length) : full;
      pill.title = answeredCount === all.length ? T.pillDone : full;
      pill.classList.toggle('qc-all-done', answeredCount === all.length);
      updateAcceptAllPill(all);
      if (window.MDShareDock && window.MDShareDock.refresh) window.MDShareDock.refresh();
    }
    // The dock's own width depends on the viewport, not just this script's update cycle -- a
    // resize/orientation change can cross the 480px line with no answer/accept-all change to
    // trigger updatePill() otherwise (loop.js's own syncDockHeight() already listens for resize
    // for the same reason, a separate concern).
    addEventListener('resize', function () { if (cards().length) updatePill(); }, { passive: true });

    // "全部接受推荐 (N)" (Plannotator-grade polish, 2026-12-03): Riley answered 14 recommended
    // choices one by one in 60 seconds by hand; this does every still-unanswered card that HAS a
    // recommendation in one tap. Only counts cards that are both unanswered AND have a
    // `.mq-accept-rec` button (render.js only renders one when the block actually carries a
    // recommendation) -- hidden entirely once there is nothing left to accept.
    function acceptableCards(all) {
      return (all || cards()).filter(function (c) {
        return !c.classList.contains('mq-answered') && c.querySelector('.mq-accept-rec');
      });
    }
    function updateAcceptAllPill(all) {
      var n = acceptableCards(all).length;
      var pill = $('qc-accept-all');
      if (!n) { if (pill) pill.hidden = true; return; }
      if (!pill) {
        pill = document.createElement('button');
        pill.id = 'qc-accept-all'; pill.type = 'button'; pill.className = 'qc-accept-all';
        pill.addEventListener('click', acceptAllRecommended);
        dockMid().appendChild(pill);
      }
      pill.hidden = false;
      var fullAccept = T.acceptAll.replace('%d', String(n));
      // Dock single-row fix (screenshot review, 2026-12-03): the task's own suggested
      // alternative to shortening text further -- an icon + count on narrow phones, where this
      // pill's full label was the single biggest contributor to the dock wrapping to a second
      // row (112px of the ~424px four-piece total at 390px). `title`/`aria-label` always carry
      // the full phrase, so nothing is lost for a screen reader or a hover.
      pill.textContent = narrowDock() ? ('\u2713 ' + n) : fullAccept;
      pill.title = fullAccept;
      pill.setAttribute('aria-label', fullAccept);
    }
    function acceptAllRecommended() {
      acceptableCards().forEach(function (card) { acceptRecommended(card); });
    }
    // The single acceptance path a tap on one card's own "接受推荐" pill AND the document-level
    // "全部接受推荐" button both funnel through -- picks the recommended choice (or fills the
    // suggested free text) exactly as if the owner had tapped it themselves, then persists like
    // any other edit (still a DRAFT; the final submit is never skipped).
    function acceptRecommended(card) {
      var btn = card.querySelector('.mq-accept-rec');
      if (!btn) return;
      var key = card.getAttribute('data-question-key');
      var kind = card.getAttribute('data-question-kind');
      var prompt = (card.querySelector('.mq-prompt') || {}).textContent || '';
      var recText = btn.getAttribute('data-rec-text');
      var recChoice = btn.getAttribute('data-rec-choice');
      if (kind === 'text') {
        var ta = card.querySelector('.mq-freetext');
        if (ta && recText != null) ta.value = recText;
        persist(card, key, prompt);
        return;
      }
      if (recChoice == null) return;
      var row = null;
      card.querySelectorAll('.mq-choice').forEach(function (r) {
        var input = r.querySelector('.mq-input');
        if (input && !input.classList.contains('mq-other-input') && input.value === recChoice) row = r;
      });
      if (!row) return;
      pop(row);
      card.querySelectorAll('.mq-choice').forEach(function (r) {
        var input = r.querySelector('.mq-input');
        if (input) { input.checked = (r === row); r.classList.toggle('mq-picked', r === row); }
      });
      persist(card, key, prompt);
    }

    function markAnswered(card, has) {
      card.classList.toggle('mq-answered', has);
      var chip = card.querySelector('.mq-status-chip');
      if (chip) {
        chip.textContent = has ? T.statusAnswered : T.statusOpen;
        chip.classList.toggle('mq-status-answered', has);
      }
    }

    // A real answer: a pick, "Other\u2026" text, or free text -- never a note or Skip alone
    // (Plannotator's own isQuestionAnswered(); keeps the "N/M answered" pill's meaning unchanged).
    function hasAnswerContent(a) {
      return !!(a && (a.choice || (a.choices && a.choices.length) || (a.text && String(a.text).trim()) || (a.other && String(a.other).trim())));
    }

    function syncFooter(card, key) {
      var a = answers[key] || {};
      var noteBtn = card.querySelector('.mq-note-btn');
      if (noteBtn) noteBtn.classList.toggle('mq-has-note', !!(a.note && String(a.note).trim()));
      var skipBtn = card.querySelector('.mq-skip-btn');
      if (skipBtn) {
        skipBtn.classList.toggle('mq-picked', !!a.skipped);
        skipBtn.textContent = a.skipped ? T.unskip : T.skip;
      }
      card.classList.toggle('mq-skipped', !!a.skipped);
    }

    // Reflects answers[key] onto the card's DOM: checked inputs, the Other\u2026 field, the
    // free-text value, and the note/Skip footer state. Called on first bind AND after the
    // server reconciliation / a shared re-scan (job 3/\"shared hook\" above).
    function applyAnswer(card, key) {
      var a = answers[key] || {};
      var kind = card.getAttribute('data-question-kind');
      if (kind === 'text') {
        var ta = card.querySelector('.mq-freetext');
        if (ta) ta.value = typeof a.text === 'string' ? a.text : '';
      } else {
        var picked = a.choices || (a.choice != null ? [a.choice] : []);
        card.querySelectorAll('.mq-choice').forEach(function (row) {
          var input = row.querySelector('.mq-input');
          if (!input || input.classList.contains('mq-other-input')) return;
          var on = picked.indexOf(input.value) !== -1;
          input.checked = on;
          row.classList.toggle('mq-picked', on);
        });
        var otherInput = card.querySelector('.mq-other-input');
        var otherText = card.querySelector('.mq-other-text');
        var hasOther = typeof a.other === 'string' && a.other.trim();
        if (otherInput) {
          otherInput.checked = !!hasOther;
          var otherRow = otherInput.closest('.mq-choice');
          if (otherRow) otherRow.classList.toggle('mq-picked', !!hasOther);
        }
        if (otherText) { otherText.disabled = !hasOther; otherText.value = hasOther ? a.other : ''; }
      }
      markAnswered(card, hasAnswerContent(a));
      syncFooter(card, key);
    }

    // Rebuilds answers[key] from the card's LIVE DOM (picks, Other\u2026 text, free text) plus
    // whatever note/skipped answers[key] already carries (those two have no choice/text input of
    // their own to read back from) -- one function, so every mutation path (a choice tap, typing
    // in Other\u2026, typing free text, saving a note, toggling Skip) ends up at the exact same
    // object shape, posted and saved the same way.
    function composeAnswer(card, key) {
      var kind = card.getAttribute('data-question-kind');
      var a = {};
      if (kind === 'text') {
        var ta = card.querySelector('.mq-freetext');
        var text = ta ? ta.value : '';
        if (text && text.trim()) a.text = text;
      } else {
        var normal = []; var otherOn = false;
        card.querySelectorAll('.mq-input').forEach(function (input) {
          if (!input.checked) return;
          if (input.classList.contains('mq-other-input')) otherOn = true; else normal.push(input.value);
        });
        if (kind === 'multi') { if (normal.length) a.choices = normal; } else if (normal[0]) a.choice = normal[0];
        if (otherOn) {
          var ot = card.querySelector('.mq-other-text');
          var otv = ot ? ot.value : '';
          if (otv && otv.trim()) a.other = otv;
        }
      }
      var prev = answers[key] || {};
      if (prev.note && String(prev.note).trim()) a.note = prev.note;
      if (prev.skipped) a.skipped = true;
      return a;
    }

    // The single write path every mutation funnels through: recompute from the DOM, decide
    // whether there's anything worth keeping (a pick/Other/text, a note, or Skip -- Plannotator's
    // own isQuestionAnswerEmpty()), save it (or drop it), refresh the UI, and best-effort POST.
    // M2 (review fix, 2026-12-03): clearing an answer (un-ticking a choice, deleting free text or
    // a note, un-skipping) must reach the server too, not just this browser's localStorage --
    // otherwise the server-wins reload (loadServerAnswers() below) resurrects the old answer on
    // every OTHER device, undoing the owner's last action. `hadPrev` is true only when there was
    // something to clear in the first place, so an already-empty question never posts a pointless
    // tombstone row.
    function persist(card, key, prompt) {
      var hadPrev = Object.prototype.hasOwnProperty.call(answers, key);
      var a = composeAnswer(card, key);
      var keep = hasAnswerContent(a) || !!a.note || !!a.skipped;
      if (keep) { a.answeredAt = new Date().toISOString(); answers[key] = a; } else { delete answers[key]; }
      markAnswered(card, hasAnswerContent(a));
      syncFooter(card, key);
      saveLocal(answers);
      updatePill();
      var intent = card.getAttribute('data-question-intent') || 'other';
      var write = keep ? postAnswer(key, prompt, a, intent) : (hadPrev ? postAnswer(key, prompt, { cleared: true }, intent) : null);
      // H2 (adversarial review fix, 2026-12-03): dispatch `mdshare:answers-changed` only AFTER
      // the write settles, not synchronously right after the fetch starts. Before this fix
      // loop.js's own listener (loadFeedback(), a GET) raced this POST and almost always read
      // the server before the draft existed, so the submit bar never appeared for the page's
      // FIRST action being a card answer -- deterministic (20/20 trials in the review) and
      // silent, since localStorage already had the answer and the card itself looked "answered".
      // `trackWrite()` also lets loop.js's submitAll() (via window.MDShareQuestionCards.flush())
      // wait for this exact write before it submits (H2's second effect).
      if (write) { trackWrite(write).then(function () { document.dispatchEvent(new CustomEvent('mdshare:answers-changed', { detail: { questionKey: key, keep: keep } })); }); return; }
      // R3 (2026-12-03, submit flow): tells loop.js's submit bar/pill/panel to re-check the
      // server -- an answer draft never otherwise goes through loop.js's own write path at all.
      document.dispatchEvent(new CustomEvent('mdshare:answers-changed', { detail: { questionKey: key, keep: keep } }));
    }

    function pop(row) {
      row.classList.remove('mq-pop');
      // Force a reflow so re-adding the class restarts the animation on a fast double-tap.
      void row.offsetWidth;
      row.classList.add('mq-pop');
      if (navigator.vibrate) { try { navigator.vibrate(10); } catch (e) { /* unsupported */ } }
    }

    function syncOtherField(card) {
      var otherInput = card.querySelector('.mq-other-input');
      var otherText = card.querySelector('.mq-other-text');
      if (!otherInput || !otherText) return;
      otherText.disabled = !otherInput.checked;
      if (otherInput.checked) otherText.focus();
    }

    var debounceTimers = {};
    function debounced(key, fn) {
      clearTimeout(debounceTimers[key]);
      debounceTimers[key] = setTimeout(fn, 500);
    }

    // One bind pass per card: applies the current merged answer to the DOM and wires every
    // control. Safe to call again on the SAME (fresh, re-rendered) card after a shared re-scan --
    // event listeners attach to the new DOM nodes render.js just created, never to stale ones.
    function bindCard(card) {
      var key = card.getAttribute('data-question-key');
      var kind = card.getAttribute('data-question-kind');
      var prompt = (card.querySelector('.mq-prompt') || {}).textContent || '';
      if (!key) return;
      applyAnswer(card, key);

      // L4 (review fix, 2026-12-03): the "Use this" button on a rendered Recommended: suggestion
      // (render.js's questionSuggested()) -- fills the free-text answer (kind 'text') or picks
      // Other... with the suggested text (choice kinds), then persists like any other edit. For
      // choice kinds this sets the text FIRST, then ticks Other... through its own real 'change'
      // event (the SAME path a manual tap takes, so syncOtherField()'s enable/focus and the
      // MAX_ANSWER_CHOICES check above both still run) -- persisting directly only when Other...
      // was already picked (ticking an already-checked box fires no change event to catch).
      var suggestedUse = card.querySelector('.mq-suggested-use');
      if (suggestedUse) {
        suggestedUse.addEventListener('click', function () {
          var text = suggestedUse.getAttribute('data-suggested-text') || '';
          if (kind === 'text') {
            var sta = card.querySelector('.mq-freetext');
            if (sta) sta.value = text;
            persist(card, key, prompt);
            return;
          }
          var oInput = card.querySelector('.mq-other-input');
          var oText = card.querySelector('.mq-other-text');
          if (oText) { oText.disabled = false; oText.value = text; }
          if (oInput && !oInput.checked) { oInput.checked = true; oInput.dispatchEvent(new Event('change', { bubbles: true })); }
          else persist(card, key, prompt);
        });
      }

      // "接受推荐" (Accept recommended, 2026-12-03): one tap = pick the recommended choice (or
      // fill the suggested free text) and persist, same as acceptAllRecommended() above but for
      // just this one card.
      var acceptBtn = card.querySelector('.mq-accept-rec');
      if (acceptBtn) acceptBtn.addEventListener('click', function () { acceptRecommended(card); });

      if (kind === 'text') {
        var ta = card.querySelector('.mq-freetext');
        if (ta) ta.addEventListener('input', function () { debounced(key, function () { persist(card, key, prompt); }); });
      } else {
        var choicesBox = card.querySelector('.mq-choices');
        if (choicesBox) {
          choicesBox.addEventListener('click', function (e) {
            var row = e.target.closest('.mq-choice');
            if (row && !e.target.closest('.mq-other-text')) pop(row);
          });
          choicesBox.addEventListener('change', function (e) {
            if (!e.target.classList || !e.target.classList.contains('mq-input')) return;
            // L3 (review fix, 2026-12-03): cap ticking in the UI at the SAME MAX_ANSWER_CHOICES
            // the server enforces -- an 11th pick used to be silently refused server-side (400,
            // one console.warn) and then reverted on the next server-wins reload, with no signal
            // to the owner in between.
            if (kind === 'multi' && e.target.checked) {
              var checkedCount = 0;
              card.querySelectorAll('.mq-input').forEach(function (input) { if (input.checked) checkedCount++; });
              if (checkedCount > MAX_ANSWER_CHOICES) {
                e.target.checked = false;
                if (window.MDShareToast) window.MDShareToast(T.tooMany.replace('%d', String(MAX_ANSWER_CHOICES)), true);
                return;
              }
            }
            syncOtherField(card);
            card.querySelectorAll('.mq-choice').forEach(function (row) {
              var input = row.querySelector('.mq-input');
              row.classList.toggle('mq-picked', !!(input && input.checked));
            });
            persist(card, key, prompt);
          });
        }
        var otherText = card.querySelector('.mq-other-text');
        if (otherText) otherText.addEventListener('input', function () { debounced(key + ':other', function () { persist(card, key, prompt); }); });
      }

      // "Add a note" / Skip (job 2 above): the only two affordances every kind shares.
      var noteBtn = card.querySelector('.mq-note-btn');
      var noteForm = card.querySelector('.mq-note-form');
      if (noteBtn && noteForm) {
        noteBtn.addEventListener('click', function () {
          noteForm.hidden = !noteForm.hidden;
          if (!noteForm.hidden) {
            var ta2 = noteForm.querySelector('textarea');
            ta2.value = (answers[key] && answers[key].note) || '';
            ta2.focus();
          }
        });
        noteForm.addEventListener('click', function (e) { if (e.target.closest('[data-act="cancel"]')) noteForm.hidden = true; });
        noteForm.addEventListener('submit', function (e) {
          e.preventDefault();
          var v = noteForm.querySelector('textarea').value;
          var a = Object.assign({}, answers[key] || {});
          if (v && v.trim()) a.note = v; else delete a.note;
          answers[key] = a;
          noteForm.hidden = true;
          persist(card, key, prompt);
        });
      }
      var skipBtn = card.querySelector('.mq-skip-btn');
      if (skipBtn) {
        skipBtn.addEventListener('click', function () {
          var a = Object.assign({}, answers[key] || {});
          a.skipped = !a.skipped;
          answers[key] = a;
          persist(card, key, prompt);
        });
      }
    }

    // The shared re-scan entry point (bound once at first load, re-run after the server GET
    // resolves, and again on every `mdshare:content-rerendered` -- the SAME hook loop.js uses).
    function bindCards() {
      cards().forEach(bindCard);
      updatePill();
      window.MDShareQuestionCards = { answers: answers, flush: flushPendingWrites };
    }

    bindCards(); // immediate: localStorage only, so the UI never flashes empty while the GET runs

    loadServerAnswers().then(function (serverAnswers) {
      if (!serverAnswers) return;
      var changed = false;
      Object.keys(serverAnswers).forEach(function (key) {
        answers[key] = serverAnswers[key]; // server wins on any key it has an opinion about
        changed = true;
      });
      if (!changed) return;
      saveLocal(answers);
      cards().forEach(function (card) {
        var key = card.getAttribute('data-question-key');
        if (key) applyAnswer(card, key);
      });
      updatePill();
      document.dispatchEvent(new CustomEvent('mdshare:answers-changed'));
    });

    // L2 (adversarial review fix, 2026-12-03): loop.js's Annotations panel offers delete/edit on
    // an answer draft too (same as any other draft kind) -- without this, deleting one left the
    // card permanently "已回答" with nothing left to send (the server row was gone but THIS
    // file's own `answers`/localStorage copy, and the DOM it drives, never heard about it), and
    // editing one's note through the panel got silently erased by this file's own next edit
    // (upsertAnswerFeedback's PATCH always resends `note: row.note`, null for an answer -- see
    // activity.js's editDraftFeedback comment, the OTHER half of this same fix). loop.js fires
    // this event right after a successful panel delete/edit of an answer-kind item; `deleted`
    // clears the WHOLE answer (matching what the server just did -- the row is gone, not just its
    // note), an edit only replaces `note` (matching editDraftFeedback's own `answer.note` write).
    document.addEventListener('mdshare:answer-row-synced', function (e) {
      var d = (e && e.detail) || {};
      var key = d.questionKey;
      if (!key) return;
      if (d.deleted) {
        delete answers[key];
      } else {
        var a = Object.assign({}, answers[key] || {});
        if (d.note) a.note = d.note; else delete a.note;
        answers[key] = a;
      }
      saveLocal(answers);
      var card = cards().filter(function (c) { return c.getAttribute('data-question-key') === key; })[0];
      if (card) applyAnswer(card, key);
      updatePill();
    });

    // One shared event, not a second per-script mechanism (see app.js rerender() and loop.js's
    // own listener for the same event): an owner edit-save just replaced #content's innerHTML,
    // so every card is a brand-new DOM node with no listeners yet.
    document.addEventListener('mdshare:content-rerendered', bindCards);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
}());
