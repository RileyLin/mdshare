/* public/assets/skins.js — structural chrome for skins (public/guide.md "Page settings" -> `skin`).
 *
 * This is the one place a skin is allowed to touch the DOM, and it is deliberately boring: it only
 * MOVES already-sanitised element nodes (never creates or edits a text node) or inserts EMPTY /
 * aria-hidden decorative nodes outside #content, or adds a class to an existing node. Nothing here
 * is "document-controlled": every node moved is one render.js already produced from the sanitised
 * HTML (DOMPurify ran first), and nothing in here ever runs anything the document supplies (no
 * eval, no innerHTML from doc content, no script constructed from it).
 *
 * Only `studio` and `editorial` need any #content restructuring at all (a hero/cover band, and for
 * studio, full-bleed section bands) — `warm` and `terminal` never touch #content's structure, so
 * every existing assumption elsewhere in the app (CSS selectors like `.prose > p`, e2e checks like
 * `#content > p`) keeps working for them unchanged. `build(c, skin)` is called from app.js's
 * `applySkin()` — both at render time AND every time a reader changes the Aa-menu skin live, so it
 * always FIRST DISSOLVES whatever wrapping currently exists (a cheap no-op if there is none) and
 * THEN re-wraps only what the target skin actually needs. That two-step "flatten, then rebuild"
 * is what makes it safe to call repeatedly and in any order.
 */
(function () {
  'use strict';

  var NEEDS = { studio: { cover: true, sections: true }, editorial: { cover: true, sections: false } };

  // ---------- .doc-cover: h1 + the meta line + (if present) the lead paragraph as a "deck" ----------
  // DOM order never changes relative to today's (h1, then meta): a skin that wants the kicker
  // above the title (editorial) does that with CSS `order` inside a flex `.doc-cover`, never by
  // moving text.
  function buildCover(c) {
    var h1 = c.firstElementChild;
    if (!h1 || h1.tagName !== 'H1') return null;
    var meta = h1.nextElementSibling && h1.nextElementSibling.id === 'doc-meta' ? h1.nextElementSibling : null;
    var mob = meta && meta.nextElementSibling && meta.nextElementSibling.id === 'toc-mobile' ? meta.nextElementSibling : null;
    var afterChrome = mob ? mob.nextElementSibling : (meta ? meta.nextElementSibling : h1.nextElementSibling);
    var deck = afterChrome && afterChrome.tagName === 'P' ? afterChrome : null;
    var cover = document.createElement('div');
    cover.className = 'doc-cover';
    c.insertBefore(cover, h1);
    cover.appendChild(h1);
    if (meta) cover.appendChild(meta);
    var mesh = document.createElement('div');
    mesh.className = 'hero-mesh';
    mesh.setAttribute('aria-hidden', 'true');
    cover.appendChild(mesh);
    if (deck) { deck.classList.add('ed-deck'); cover.appendChild(deck); }
    return cover;
  }
  function dissolveCover(c) {
    var cover = c.querySelector(':scope > .doc-cover');
    if (!cover) return;
    var deck = cover.querySelector('.ed-deck');
    if (deck) deck.classList.remove('ed-deck');
    var mesh = cover.querySelector('.hero-mesh');
    if (mesh) mesh.remove();
    while (cover.firstChild) c.insertBefore(cover.firstChild, cover);
    cover.remove();
  }

  // ---------- .doc-section (studio only): one wrapper per "##" run ----------
  // A section directive (recap, glossary) already replaced its own `##` + body with ONE top-level
  // `<section>` node (render.js), so it rides along inside whichever group it lands in — it
  // doesn't start a new one, which only matters for the band colouring (cosmetic).
  function buildSections(c, cover) {
    var kids = Array.prototype.slice.call(c.children);
    var start = cover ? kids.indexOf(cover) + 1 : 0;
    var groups = [], cur = null;
    for (var i = start; i < kids.length; i++) {
      var node = kids[i];
      if (node.tagName === 'H2') { cur = { nodes: [node] }; groups.push(cur); }
      else if (cur) cur.nodes.push(node);
    }
    groups.forEach(function (g, gi) {
      var sec = document.createElement('section');
      sec.className = 'doc-section ' + (gi % 2 ? 'even' : 'odd');
      c.insertBefore(sec, g.nodes[0]);
      g.nodes.forEach(function (n) { sec.appendChild(n); });
    });
  }
  function dissolveSections(c) {
    var secs = Array.prototype.slice.call(c.querySelectorAll(':scope > .doc-section'));
    secs.forEach(function (sec) {
      while (sec.firstChild) c.insertBefore(sec.firstChild, sec);
      sec.remove();
    });
  }

  // ---------- The last paragraph, wherever it actually is: terminal's blinking cursor target. ----
  // A class, not a new text node — added to/removed from at most one existing <p> per call.
  function markLastParagraph(c) {
    var marked = c.querySelectorAll('.doc-last-p');
    Array.prototype.forEach.call(marked, function (p) { p.classList.remove('doc-last-p'); });
    var ps = c.querySelectorAll('p');
    if (ps.length) ps[ps.length - 1].classList.add('doc-last-p');
  }

  // ---------- terminal's status line: filename · reading % · word count, outside #content ----------
  // Lives beside .app-header, not inside #content, so a Markdown edit re-render never needs to
  // rebuild it — only its text updates. Inert (display:none, mdshare.css) for every skin except
  // terminal; the scroll listener is a cheap no-op check for every other skin, same pattern as
  // every other scroll-driven chrome on this page (app.js's progress bar, resume-spot tracker).
  var statusEl = null;
  function ensureStatus() {
    if (statusEl) return statusEl;
    var header = document.querySelector('.app-header');
    if (!header || !header.parentNode) return null;
    statusEl = document.createElement('div');
    statusEl.className = 'doc-status';
    statusEl.id = 'doc-status';
    statusEl.setAttribute('aria-hidden', 'true');
    statusEl.innerHTML = '<span class="ds-file"></span><span class="ds-sep">\u00b7</span><span class="ds-pct">0%</span><span class="ds-sep">\u00b7</span><span class="ds-words"></span>';
    header.parentNode.insertBefore(statusEl, header.nextSibling);
    return statusEl;
  }
  function wordCount(c) {
    var txt = (c.textContent || '');
    var cjk = (txt.match(/[\u3400-\u9fff]/g) || []).length;
    var latin = (txt.replace(/[\u3400-\u9fff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
    return cjk + latin;
  }
  function updateStatus(c) {
    var el = ensureStatus(); if (!el) return;
    var title = (window.MDShareState && window.MDShareState.title) || document.title.replace(/\s*\u2014\s*mdshare$/, '');
    var slug = String(title || 'untitled').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'untitled';
    el.querySelector('.ds-file').textContent = '~/' + slug + '.md';
    el.querySelector('.ds-words').textContent = wordCount(c) + ' words';
  }
  var statusTick = false;
  function updatePercent() {
    statusTick = false;
    if (document.documentElement.getAttribute('data-skin') !== 'terminal' || !statusEl) return;
    var max = document.documentElement.scrollHeight - innerHeight;
    var p = max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 0;
    var pctEl = statusEl.querySelector('.ds-pct');
    if (pctEl) pctEl.textContent = Math.round(p * 100) + '%';
  }
  addEventListener('scroll', function () {
    if (document.documentElement.getAttribute('data-skin') !== 'terminal') return;
    if (!statusTick) { statusTick = true; requestAnimationFrame(updatePercent); }
  }, { passive: true });

  // Called from app.js's applySkin(), both at render time and on every live Aa-menu change.
  function build(c, skin) {
    if (!c) return;
    dissolveSections(c);
    dissolveCover(c);
    var need = NEEDS[skin] || {};
    var cover = need.cover ? buildCover(c) : null;
    if (need.sections) buildSections(c, cover);
    markLastParagraph(c);
    updateStatus(c);
    updatePercent();
  }

  window.MDShareSkins = { build: build };
})();
