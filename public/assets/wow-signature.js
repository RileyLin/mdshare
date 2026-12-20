/* public/assets/wow-signature.js — Signature A, "the opening choreography" (wow restyle preview,
 * 2026-12-08, agent/wow-restyle, NOT merged/shipped). Riley's brief (wow2-2026-12-08/wow2.zh.md):
 * the big title rises line by line, then the summary fades in, then the top reading-progress
 * bar draws left-to-right once — about 1.2s total, once per document open.
 *
 * Optional-global hook, same pattern as window.MDShareBlocks/MDShareMotion/mermaidRun: app.js's
 * afterRender() calls `if (window.MDShareWow) window.MDShareWow.openCeremony(c);` once, right
 * after the skin/motion/toc passes, when #content's real DOM (doc-cover, h1, the first prose
 * blocks) is already built and stable.
 *
 * Progressive enhancement, by construction, not by a reduced-motion special case bolted on
 * after: every CSS rule this reaches for (wow.css) only hides a word/summary/bar segment when
 * `<html>` has the `wow-armed` class — a class THIS function adds, and only after checking
 * motion is allowed. If motion is off/reduced, or this script never runs, or throws before
 * reaching that line, `wow-armed` is never added and the page is the plain, fully visible
 * h1/summary/progress-bar it always was — nothing downstream of this file can make reader text
 * disappear. A `forceReveal()` safety timer (2.6s) is still armed the moment any hiding starts,
 * so even a bug *after* that line cannot leave the title permanently invisible.
 */
(function () {
  'use strict';
  var played = false;

  function motionOn() { return document.documentElement.classList.contains('motion-ok'); }

  // Wrap every word of `node`'s text content in its own `<span class="wow-word">`, recursing
  // into child elements (so a heading with inline <code>/<em> still gets every word wrapped) but
  // skipping the render.js-appended `.anchor` permalink icon -- that is decoration, never a real
  // word, and wrapping it would give it its own (meaningless) line-stagger slot. CJK runs have no
  // whitespace to split on, so each CJK/Kana/Hangul codepoint becomes its own atom -- the browser
  // already has a break opportunity between any two such characters, so turning them into
  // individual `inline-block` spans (needed so `transform` actually applies -- CSS Transforms
  // excludes plain non-replaced `inline` boxes) offers the exact same break points `text-wrap:
  // balance` already saw before this ran, so the title's line breaks do not move. (An earlier
  // version left an unbroken CJK run as ONE span -- a single atomic box with zero internal break
  // opportunities -- which measurably shifted a balanced two-line Chinese title's second line the
  // moment JS ran; caught by the e2e CLS assertion, `wow-signature-a`.) Latin text stays
  // word-level, same reasoning (a word is already one unbreakable unit either way). Whitespace
  // stays as plain text nodes between the spans, so word spacing/kerning is otherwise
  // pixel-identical to before this runs (the same technique SplitType/Splitting.js use).
  var TOKEN_RE = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7a3]|[^\s\u3400-\u9fff\u3040-\u30ff\uac00-\ud7a3]+|\s+/g;
  // R2 (2026-12-08, wow-restyle fix #1 follow-up): the SAME kinsoku rule app.js's
  // glueKinsoku() enforces for BudouX's phrase spans -- CJK "cannot start a line"
  // punctuation (\uff0c\u3002\uff1a\uff1b\uff01\uff1f\u3001\uff09\u300d\u300f) must never be its
  // own, independently-breakable atom. Found in dev (real motion, not reduced-motion -- the e2e
  // kinsoku check uses reducedMotion:'reduce', so it never exercised this path): once this
  // function's own per-CHARACTER span-wrapping runs (needed so `transform` can apply to each
  // CJK glyph individually), every adjacent pair of single-character `inline-block` spans is
  // ONCE AGAIN independently breakable at the browser's discretion -- the exact break
  // opportunity `word-break: keep-all`/BudouX's phrase-merge had already closed off reopens,
  // because keep-all's guarantee is about a run of PLAIN CHARACTERS, not about the boundary
  // between two atomic inline-block boxes. Reproduced live: the Trainium title's own "：" landed
  // back at the start of line 2 the moment signature A's real (non-reduced) motion ran. Fixed
  // the same way as app.js: a forbidden leading character is appended to the PREVIOUS span's
  // text instead of getting its own span, so the two characters share one atomic box again.
  var LEADING_FORBIDDEN_RE = /^[\uff0c\u3002\uff1a\uff1b\uff01\uff1f\u3001\uff09\u300d\u300f\u300b\u3009\u3011\u3015\uff5d\u201d\u2019\u2026]+/;
  // Visual fit (2026-12-20): the mirror rule, same reasoning. An OPENING bracket/quote must never end a line: it is carried onto the
  // atom after it, so the two share one box (between two inline-block atoms the browser may break whatever the characters are).
  var TRAILING_FORBIDDEN_RE = /[\uff08\u300c\u300e\u300a\u3008\u3010\u3014\uff5b\u201c\u2018]+$/;
  function wrapWords(node) {
    var out = [];
    var kids = Array.prototype.slice.call(node.childNodes);
    for (var i = 0; i < kids.length; i++) {
      var child = kids[i];
      if (child.nodeType === 3) {
        var text = child.nodeValue;
        if (!text || !/\S/.test(text)) continue;
        var frag = document.createDocumentFragment();
        var parts = text.match(TOKEN_RE) || [], carry = '';
        for (var p = 0; p < parts.length; p++) {
          var part = carry + parts[p];
          carry = '';
          if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(part)); continue; }
          var lead = LEADING_FORBIDDEN_RE.exec(part);
          if (lead && out.length) {
            out[out.length - 1].textContent += lead[0];
            part = part.slice(lead[0].length);
            if (!part) continue;
          }
          var trail = TRAILING_FORBIDDEN_RE.exec(part);
          if (trail && p < parts.length - 1 && !/^\s/.test(parts[p + 1])) { carry = trail[0]; part = part.slice(0, part.length - trail[0].length); if (!part) continue; }
          var span = document.createElement('span');
          span.className = 'wow-word';
          span.textContent = part;
          frag.appendChild(span);
          out.push(span);
        }
        node.replaceChild(frag, child);
      } else if (child.nodeType === 1) {
        if (child.classList && child.classList.contains('anchor')) continue;
        out = out.concat(wrapWords(child));
      }
    }
    return out;
  }

  // Groups word spans by their rendered line (rounded `top`, since a real line's words all share
  // one `top` to the pixel once wrapped in non-layout-affecting inline-block spans). Returns a
  // lookup function plus the distinct line count, so the caller can both assign each word its own
  // stagger delay and know how long the whole title takes to settle.
  function groupByLine(words) {
    var tops = [];
    for (var i = 0; i < words.length; i++) {
      var t = Math.round(words[i].getBoundingClientRect().top);
      if (tops.indexOf(t) === -1) tops.push(t);
    }
    tops.sort(function (a, b) { return a - b; });
    return {
      count: tops.length || 1,
      indexOf: function (w) {
        var t = Math.round(w.getBoundingClientRect().top);
        var idx = tops.indexOf(t);
        return idx < 0 ? 0 : idx;
      },
    };
  }

  function openCeremony(root) {
    if (played || !root) return;
    if (!motionOn()) return; // off / prefers-reduced-motion: do nothing, plain page stands.
    var h1 = root.querySelector(':scope > .doc-cover h1') || root.querySelector('h1');
    if (!h1 || h1.getAttribute('data-wow-done')) return;
    played = true;
    h1.setAttribute('data-wow-done', '1');
    var html = document.documentElement;
    var safety = null;
    var drawEl = null;
    function cleanupDraw() { if (drawEl && drawEl.parentNode) drawEl.parentNode.removeChild(drawEl); drawEl = null; }
    function forceReveal(words, summary, toc) {
      if (safety) { clearTimeout(safety); safety = null; }
      for (var i = 0; i < words.length; i++) words[i].classList.add('wow-in');
      if (summary) summary.classList.add('wow-in');
      if (toc) toc.classList.add('wow-in');
      if (drawEl) drawEl.classList.add('wow-in');
      setTimeout(cleanupDraw, 60);
    }
    // Wait for the real display webfont (Newsreader / the self-hosted "Noto Serif SC Display"
    // CJK head) to finish loading before measuring/animating anything. Both use `font-display:
    // swap`, so without this a mid-sequence font swap would reflow the very title this sequence
    // is mid-animating -- a visible jank AND a real, measured layout shift (caught by the e2e CLS
    // assertion, `wow-signature-a`). `document.fonts.ready` resolves once already-matched faces
    // have finished loading; a 1.2s timeout is the fallback for engines/situations where it never
    // settles (never block the choreography forever on a font that's slow or never arrives).
    var fontsReady = (window.document.fonts && window.document.fonts.ready) || Promise.resolve();
    Promise.race([fontsReady, new Promise(function (res) { setTimeout(res, 1200); })]).then(runSequence, runSequence);
    function runSequence() {
    try {
      var words = wrapWords(h1);
      if (!words.length) return;
      var lines = groupByLine(words);
      var MAX_LINE = 4; // a 5th+ line (very long titles) shares the 4th line's delay — never a
                         // multi-second wait just because a title happens to wrap a lot.
      for (var i = 0; i < words.length; i++) {
        var line = Math.min(lines.indexOf(words[i]), MAX_LINE);
        words[i].style.setProperty('--wow-d', (line * 80) + 'ms');
      }
      // The summary: the auto summary card if the doc has one, else the cover's own lead
      // paragraph ("deck"), else the first real paragraph — whichever exists first, never both.
      var summary = root.querySelector('.md-summary')
        || root.querySelector('.doc-cover .ed-deck')
        || root.querySelector('.doc-cover + p')
        || root.querySelector('h1 + p');
      if (summary) summary.classList.add('wow-summary-target');
      // R2 (2026-12-08, wow-restyle fix #4): the left contents rail is part of the SAME opening
      // choreography now -- it was the one piece of page chrome that still "popped in" fully
      // formed the instant the title did, which is exactly why the critic read it as "documentation
      // UI pasted into an essay" (jarring next to a title/summary that visibly settle). Fades in
      // with the bar draw (barStart below), same --dur-reveal/--ease tokens, same progressive-
      // enhancement guarantee (only ever hidden once `wow-armed` is actually set).
      var toc = document.getElementById('toc');
      if (toc && !toc.hidden) toc.classList.add('wow-toc-target');
      var bar = document.querySelector('.progress');
      // `<ins>`, not `<i>`: `.progress i { transform: scaleX(var(--p,0)) }` (mdshare.css's own
      // scroll-driven bar) already targets every `i` inside `.progress` — using a different tag
      // keeps this one-shot draw overlay from ever matching that unrelated rule by accident.
      if (bar) { drawEl = document.createElement('ins'); drawEl.className = 'wow-bar-draw'; bar.appendChild(drawEl); }
      var lineCount = Math.min(lines.count, MAX_LINE + 1);
      // R2 (2026-12-08, wow-restyle fix #7): tightened from 350ms/350ms to 200ms/200ms -- the
      // brief asks for "about 1.2s" total; R1 measured ~1.4-1.6s because these two gaps were each
      // 350ms. Rather than invent a third duration (the house rule stays exactly two: --dur-ui/
      // --dur-reveal), this only shrinks the SCHEDULING gap between stages -- every stage still
      // transitions over the one 700ms --dur-reveal. For a typical 1-2 line title: summaryStart
      // 200-280ms, barStart 400-480ms, total settle (barStart + 700ms) ~1.1-1.2s. A long (4+ line)
      // title still runs a bit past that on purpose (MAX_LINE already caps it from running away).
      var summaryStart = (lineCount - 1) * 80 + 200;
      var barStart = summaryStart + 200;
      if (summary) summary.style.transitionDelay = summaryStart + 'ms';
      if (toc) toc.style.transitionDelay = barStart + 'ms';
      safety = setTimeout(function () { forceReveal(words, summary, toc); }, 2600);
      // Double rAF: the first frame commits the hidden (`wow-armed`) state painted below, the
      // second starts the actual transition — without this the browser can coalesce both class
      // changes into one style recalc and skip the transition entirely (no visible choreography,
      // words just appear already-settled).
      requestAnimationFrame(function () {
        html.classList.add('wow-armed');
        requestAnimationFrame(function () {
          for (var j = 0; j < words.length; j++) words[j].classList.add('wow-in');
          if (summary) summary.classList.add('wow-in');
          if (toc) toc.classList.add('wow-in');
          setTimeout(function () { if (drawEl) drawEl.classList.add('wow-in'); }, barStart);
          setTimeout(function () { clearTimeout(safety); safety = null; setTimeout(cleanupDraw, 760); }, barStart + 60);
        });
      });
    } catch (e) {
      // Never leave the title stuck invisible because of a bug here — drop straight to the
      // fully-revealed state and remove the one-shot draw overlay if it was ever added.
      forceReveal(h1.querySelectorAll('.wow-word'), root.querySelector('.wow-summary-target'), document.querySelector('.wow-toc-target'));
    }
    } // end runSequence
  }

  window.MDShareWow = { openCeremony: openCeremony };
}());
