/* mdshare question-card interactivity (owner pages only; api/render.js loads this only when the
 * owner views a document, exactly like loop.js). The static, read-only card markup (prompt,
 * choices, Recommended tag, Pros/Cons) is built for EVERY viewer by public/assets/render.js's
 * enhance() -> buildQuestionCards(); this file adds, for the owner only:
 *   1. Tap-to-answer: a tap selects (radio/checkbox), a small "pop" + navigator.vibrate(10).
 *   2. Persistence: the answer survives reload on this browser (localStorage), and best-effort
 *      round-trips through the storage contract the task brief defines:
 *        POST /api/doc?action=feedback {id, kind:'answer', question_key, answer:{...}, quote}
 *      Today's server (api/_lib/activity.js FEEDBACK_KINDS) has no 'answer' kind yet -- that
 *      migration + server acceptance is agent/labels-r1's (see REPORT.md). The POST is always
 *      attempted (so it starts working the moment labels-r1 merges, with no client change) but
 *      never blocks the UI: a failure is logged once and otherwise ignored. localStorage is the
 *      source of truth for "persists on reload" until that migration lands.
 *   3. The document-level "N/M 已回答"/"N/M answered" pill.
 * Non-owners/signed-out readers never load this file, so they get the static card from render.js
 * with no inputs, no pill and no answer -- "read-only, no answer controls, no answers" is simply
 * what happens when this script never runs, not a separate code path to keep in sync.
 *
 * Deferred to DOMContentLoaded (the same gate reading-modes.js uses): this script tag sits near
 * the end of <body>, which runs before app.js's own `boot()` (also DOMContentLoaded-gated, and
 * added to the queue first since app.js parses earlier) has called renderDoc() and actually
 * populated #content with the cards -- scanning for `.md-question` any earlier always finds zero.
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
      ? { answered: '已回答', pillDone: '全部已回答' }
      : { answered: 'answered', pillDone: 'All answered' };

    var STORE_KEY = 'mdshare:qanswer:' + D.id;
    function loadLocal() {
      try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch (e) { return {}; }
    }
    function saveLocal(all) {
      try { localStorage.setItem(STORE_KEY, JSON.stringify(all)); } catch (e) { /* private mode / quota */ }
    }
    var answers = loadLocal(); // { [questionKey]: { choice?, choices?, text?, answeredAt } }

    var postedWarned = false;
    function postAnswer(key, prompt, answerBody) {
      fetch('/api/doc?action=feedback', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ id: D.id, kind: 'answer', question_key: key, answer: answerBody, quote: prompt }),
      }).then(function (r) {
        if (!r.ok && !postedWarned) {
          postedWarned = true;
          // Expected until agent/labels-r1 ships the 'answer' kind + question_key column; see
          // REPORT.md. localStorage already holds the answer, so the UI is unaffected.
          console.warn('mdshare: question-card answer not yet accepted by the server (needs agent/labels-r1): HTTP ' + r.status);
        }
      }).catch(function () { /* best effort; localStorage already has it */ });
    }

    function cards() { return Array.prototype.slice.call(content.querySelectorAll('.md-question')); }

    function updatePill() {
      var all = cards();
      if (!all.length) return;
      var answeredCount = all.filter(function (c) { return c.classList.contains('mq-answered'); }).length;
      var pill = $('qc-pill');
      if (!pill) {
        pill = document.createElement('div');
        pill.id = 'qc-pill'; pill.className = 'qc-pill'; pill.setAttribute('role', 'status'); pill.setAttribute('aria-live', 'polite');
        document.body.appendChild(pill);
      }
      pill.textContent = answeredCount + '/' + all.length + ' ' + T.answered;
      pill.classList.toggle('qc-all-done', answeredCount === all.length);
      pill.title = answeredCount === all.length ? T.pillDone : '';
    }

    function markAnswered(card, has) {
      card.classList.toggle('mq-answered', has);
    }

    function applyAnswer(card, key) {
      var a = answers[key];
      var kind = card.getAttribute('data-question-kind');
      if (kind === 'text') {
        var ta = card.querySelector('.mq-freetext');
        if (ta && a && typeof a.text === 'string') ta.value = a.text;
        markAnswered(card, !!(a && a.text && a.text.trim()));
        return;
      }
      var picked = a ? (a.choices || (a.choice != null ? [a.choice] : [])) : [];
      var any = false;
      card.querySelectorAll('.mq-choice').forEach(function (row) {
        var input = row.querySelector('.mq-input');
        if (!input) return;
        var on = picked.indexOf(input.value) !== -1;
        input.checked = on;
        row.classList.toggle('mq-picked', on);
        if (on) any = true;
      });
      markAnswered(card, any);
    }

    function selectedChoices(card) {
      return card.querySelectorAll('.mq-input:checked');
    }

    function onChoiceChange(card, key, prompt) {
      var kind = card.getAttribute('data-question-kind');
      var inputs = selectedChoices(card);
      card.querySelectorAll('.mq-choice').forEach(function (row) {
        var input = row.querySelector('.mq-input');
        row.classList.toggle('mq-picked', !!(input && input.checked));
      });
      var body;
      if (kind === 'multi') {
        var choices = Array.prototype.map.call(inputs, function (i) { return i.value; });
        answers[key] = { choices: choices, answeredAt: new Date().toISOString() };
        body = { choices: choices };
      } else {
        var one = inputs[0] ? inputs[0].value : null;
        answers[key] = one ? { choice: one, answeredAt: new Date().toISOString() } : {};
        body = one ? { choice: one } : {};
      }
      markAnswered(card, inputs.length > 0);
      saveLocal(answers);
      updatePill();
      postAnswer(key, prompt, body);
    }

    var textTimers = {};
    function onTextInput(card, key, prompt) {
      var ta = card.querySelector('.mq-freetext');
      clearTimeout(textTimers[key]);
      textTimers[key] = setTimeout(function () {
        var text = ta.value;
        answers[key] = text.trim() ? { text: text, answeredAt: new Date().toISOString() } : {};
        markAnswered(card, !!text.trim());
        saveLocal(answers);
        updatePill();
        if (text.trim()) postAnswer(key, prompt, { text: text });
      }, 500);
    }

    function pop(row) {
      row.classList.remove('mq-pop');
      // Force a reflow so re-adding the class restarts the animation on a fast double-tap.
      void row.offsetWidth;
      row.classList.add('mq-pop');
      if (navigator.vibrate) { try { navigator.vibrate(10); } catch (e) { /* unsupported */ } }
    }

    cards().forEach(function (card) {
      var key = card.getAttribute('data-question-key');
      var kind = card.getAttribute('data-question-kind');
      var prompt = (card.querySelector('.mq-prompt') || {}).textContent || '';
      if (!key) return;
      applyAnswer(card, key);
      if (kind === 'text') {
        var ta = card.querySelector('.mq-freetext');
        if (ta) ta.addEventListener('input', function () { onTextInput(card, key, prompt); });
        return;
      }
      var choicesBox = card.querySelector('.mq-choices');
      if (!choicesBox) return;
      choicesBox.addEventListener('click', function (e) {
        var row = e.target.closest('.mq-choice');
        if (row) pop(row);
      });
      choicesBox.addEventListener('change', function (e) {
        if (e.target.classList && e.target.classList.contains('mq-input')) onChoiceChange(card, key, prompt);
      });
    });
    updatePill();

    window.MDShareQuestionCards = { answers: answers };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
}());
