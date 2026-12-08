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
  function wrapWords(node) {
    var out = [];
    var kids = Array.prototype.slice.call(node.childNodes);
    for (var i = 0; i < kids.length; i++) {
      var child = kids[i];
      if (child.nodeType === 3) {
        var text = child.nodeValue;
        if (!text || !/\S/.test(text)) continue;
        var frag = document.createDocumentFragment();
        var parts = text.match(TOKEN_RE) || [];
        for (var p = 0; p < parts.length; p++) {
          var part = parts[p];
          if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(part)); continue; }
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
    function forceReveal(words, summary) {
      if (safety) { clearTimeout(safety); safety = null; }
      for (var i = 0; i < words.length; i++) words[i].classList.add('wow-in');
      if (summary) summary.classList.add('wow-in');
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
      var bar = document.querySelector('.progress');
      // `<ins>`, not `<i>`: `.progress i { transform: scaleX(var(--p,0)) }` (mdshare.css's own
      // scroll-driven bar) already targets every `i` inside `.progress` — using a different tag
      // keeps this one-shot draw overlay from ever matching that unrelated rule by accident.
      if (bar) { drawEl = document.createElement('ins'); drawEl.className = 'wow-bar-draw'; bar.appendChild(drawEl); }
      var lineCount = Math.min(lines.count, MAX_LINE + 1);
      var summaryStart = (lineCount - 1) * 80 + 350;
      var barStart = summaryStart + 350;
      if (summary) summary.style.transitionDelay = summaryStart + 'ms';
      safety = setTimeout(function () { forceReveal(words, summary); }, 2600);
      // Double rAF: the first frame commits the hidden (`wow-armed`) state painted below, the
      // second starts the actual transition — without this the browser can coalesce both class
      // changes into one style recalc and skip the transition entirely (no visible choreography,
      // words just appear already-settled).
      requestAnimationFrame(function () {
        html.classList.add('wow-armed');
        requestAnimationFrame(function () {
          for (var j = 0; j < words.length; j++) words[j].classList.add('wow-in');
          if (summary) summary.classList.add('wow-in');
          setTimeout(function () { if (drawEl) drawEl.classList.add('wow-in'); }, barStart);
          setTimeout(function () { clearTimeout(safety); safety = null; setTimeout(cleanupDraw, 760); }, barStart + 60);
        });
      });
    } catch (e) {
      // Never leave the title stuck invisible because of a bug here — drop straight to the
      // fully-revealed state and remove the one-shot draw overlay if it was ever added.
      forceReveal(h1.querySelectorAll('.wow-word'), root.querySelector('.wow-summary-target'));
    }
    } // end runSequence
  }

  window.MDShareWow = { openCeremony: openCeremony };
}());
