/* public/assets/press.js — the "press" skin's own behaviour (press-2026-12-09): per-document
 * full-bleed cover + cover-art colour derivation + a quiet scroll/hover tilt on the cover. A
 * standalone file (CLAUDE.md "Where things are" / the brief: "keep the press work in its own
 * files"), called from exactly ONE new line in public/assets/app.js's applySkinResolved() and
 * otherwise touching no other skin's code. No-ops completely for every skin except 'press'.
 *
 * Structure: skins.js's generic build() already wraps every skin's h1+meta(+deck) into one
 * `.doc-cover` div (public/assets/skins.js, unchanged by this file). This file ADDS exactly one
 * more structural move, same convention as skins.js itself ("only moves already-sanitised
 * element nodes, never creates or edits a text node"): if the very next sibling after
 * `.doc-cover` is a `<p>` whose ONLY child is a single `<img>` (an author convention: "put one
 * cover image right after the title"), that `<img>` is moved into `.doc-cover` as the full-bleed
 * cover art and the now-empty wrapping `<p>` is removed (it held nothing readable). A document
 * with no such leading image keeps the plain fallback palette (api/_lib/skins.js's
 * DEFAULTS.press) — never a broken image, never a crash.
 *
 * Colour (press-2026-12-09/research/measurements.md §4): once the cover image is in the DOM, a
 * small offscreen <canvas> samples its average colour client-side (no upload, no server round
 * trip — "computed client-side from the image with a canvas" per the brief) and
 * deriveFromAverage() below turns that into a contrast-checked --press-bg/--press-accent pair,
 * written as inline custom properties on :root exactly the way skins.js's own applyTokens()
 * writes a Restyle skin's colours — same technique, independent implementation (this file has no
 * server import; duplicating the small contrast-math helpers, same posture skins.js's own client
 * half already has relative to its server half, is deliberate, not an oversight).
 *
 * Motion (§6): the reference site tilts its covers via WebGL, not CSS — not reproducible or even
 * reliably measurable here (see measurements.md's own "Known gaps"). This reproduces the FEELING
 * with a plain CSS 3D transform on a `.cover-art` <img>, driven by scroll position (every skin's
 * cover) and pointer position (desktop, hover-capable only) — but ONLY ever starts listening when
 * `html.motion-ok` is already true at the moment a document's cover is built; it is reevaluated
 * every time sync() runs (skin switch, live Aa menu change), so turning Motion off or triggering
 * prefers-reduced-motion mid-session tears the listeners down on the very next sync(), and no
 * transform is ever written once motion is off — the cover is simply static.
 */
(function () {
  'use strict';

  // ---------- Pure colour math (deliberately duplicated from api/_lib/skins.js's own
  // contrastRatio()/mix()/ensureContrast() — same formula, independent client-side
  // implementation; see file header) ----------
  function hexToRgb(hex) {
    var n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgbToHex(rgb) {
    function h(v) { v = Math.round(Math.min(255, Math.max(0, v))); var s = v.toString(16); return s.length < 2 ? '0' + s : s; }
    return '#' + h(rgb[0]) + h(rgb[1]) + h(rgb[2]);
  }
  function luminance(hex) {
    function f(u) { u /= 255; return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4); }
    var rgb = hexToRgb(hex);
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
  }
  function contrastRatio(a, b) {
    var la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  function mix(a, b, pctB) {
    var ra = hexToRgb(a), rb = hexToRgb(b);
    return rgbToHex([ra[0] + (rb[0] - ra[0]) * pctB, ra[1] + (rb[1] - ra[1]) * pctB, ra[2] + (rb[2] - ra[2]) * pctB]);
  }
  function ensureContrast(hex, bg, min) {
    if (contrastRatio(hex, bg) >= min) return hex;
    var bias = luminance(bg) < 0.5 ? '#ffffff' : '#000000';
    for (var step = 1; step <= 20; step++) {
      var candidate = mix(hex, bias, step / 20);
      if (contrastRatio(candidate, bg) >= min) return candidate;
    }
    return bias;
  }

  // The skin's own STATIC paper/card pair per theme (public/assets/skins-press.css's own
  // :root[data-skin="press"] blocks, duplicated here on purpose — same "kept in lockstep by
  // comment, safe to drift" posture api/_lib/skins.js's own FONT_STACKS comment already uses: a
  // mismatch here just means a derived accent is checked against a slightly-off reference and
  // picked a little more conservatively, never a broken or unsafe page).
  var SURFACES = {
    light: { paper: '#f3efe4', card: '#fffdf8' },
    dark: { paper: '#17130f', card: '#221b14' },
  };

  // Exported so tests/press.test.mjs can call it directly with a plain {r,g,b} object — no
  // canvas, no DOM, no image decode needed to prove the contrast math itself.
  function deriveFromAverage(rgb, isDarkTheme) {
    var avg = rgbToHex([rgb.r, rgb.g, rgb.b]);
    var surf = isDarkTheme ? SURFACES.dark : SURFACES.light;
    // Background: a clear but gentle tint toward the cover's own average hue, never the raw
    // average itself (measurements.md §4: even the most literal real case, Prince of Persia,
    // still reads as a deliberate flat paper field, not a photograph-coloured page).
    var bg = mix(avg, surf.paper, 0.45);
    var bg2 = mix(avg, surf.paper, 0.6);
    // Accent: the cover's own hue, pushed just far enough to read on BOTH the plain paper and
    // the white-ish card every block sits on (the two real backgrounds this token is ever used
    // against outside the cover photo itself — skins-press.css's h2::before/drop-cap/term-pop/
    // md-label all sit on --card or --paper, not --press-bg).
    var accent = ensureContrast(ensureContrast(avg, surf.paper, 4.5), surf.card, 4.5);
    var accentInk = ensureContrast(accent, surf.paper, 6.5);
    return { bg: bg, bg2: bg2, accent: accent, accentInk: accentInk };
  }

  // The cover photo's own on-image text (the title/meta sit directly on it, behind a scrim —
  // skins-press.css's .doc-cover gradient) — light or dark cream/ink, whichever the raw average
  // contrasts with better, checked against the raw average itself (a reasonable proxy for "the
  // darkest part of the scrimmed photo", since the scrim itself only ever darkens toward --bg).
  function deriveCoverInk(rgb) {
    var avg = rgbToHex([rgb.r, rgb.g, rgb.b]);
    var light = '#f3efe4', dark = '#1b1712';
    var useLight = luminance(avg) < 0.52;
    var base = useLight ? light : dark;
    var other = useLight ? dark : light;
    return contrastRatio(base, avg) >= contrastRatio(other, avg) ? base : other;
  }

  // Only ever a same-origin upload path, a data: image, or an https URL -- the exact set a
  // sanitised <img src> in this app's own rendered content can actually have (DOMPurify already
  // ran). Written through style.setProperty (CSSOM value parsing, not a stylesheet text append),
  // so this can never "escape" into arbitrary CSS even without this check -- the check is
  // defence in depth, same posture skins.js's own SAFE_HEX/SAFE_FONT_STACKS checks have for a
  // value that is already safe-by-construction one layer down. The length cap is generous (not
  // the few hundred chars a plain upload URL needs) because a `data:image/...;base64,` SOURCE
  // IMAGE -- the one real-world case this is for, confirmed against a real ~16KB JPEG cover --
  // is itself tens of thousands of characters once base64-encoded; it only needs to reject an
  // absurd/pathological length, not a realistic embedded image.
  var SAFE_COVER_URL = /^(?:https?:\/\/|\/|data:image\/)[^"'\\\s]*$/;
  function isSafeCoverUrl(url) {
    return typeof url === 'string' && url.length > 0 && url.length < 8000000 && SAFE_COVER_URL.test(url);
  }

  function motionOk() { return document.documentElement.classList.contains('motion-ok'); }

  // ---------- DOM: find + promote the leading cover image (see file header). skins.js's own
  // buildCover() already treats the FIRST <p> right after h1/meta as "the deck" and moves it
  // INSIDE .doc-cover as .ed-deck -- an image-only paragraph right after the title lands there
  // too (confirmed empirically: a leading `![cover](media:id)` paragraph is rendered as
  // `.doc-cover > p.ed-deck > img`), so that is the first place this looks; a plain sibling
  // after `.doc-cover` (e.g. no #doc-meta at all) is the fallback for any other structural
  // shape. ----------
  function findLeadingCoverImg(contentEl) {
    var cover = contentEl.querySelector(':scope > .doc-cover');
    var candidates = [];
    if (cover) {
      candidates.push(cover.querySelector(':scope > .ed-deck'));
      candidates.push(cover.nextElementSibling);
    } else {
      candidates.push(contentEl.firstElementChild);
    }
    for (var i = 0; i < candidates.length; i++) {
      var p = candidates[i];
      if (!p || p.tagName !== 'P') continue;
      var kids = Array.prototype.filter.call(p.childNodes, function (n) { return !(n.nodeType === 3 && !n.textContent.trim()); });
      if (kids.length === 1 && kids[0].nodeType === 1 && kids[0].tagName === 'IMG') return { p: p, img: kids[0] };
    }
    return null;
  }

  var state = { coverImg: null, artEl: null, listeners: null };

  function teardownMotion() {
    if (state.listeners) {
      state.listeners.forEach(function (off) { off(); });
      state.listeners = null;
    }
    var d = document.documentElement;
    d.style.removeProperty('--press-tilt-x');
    d.style.removeProperty('--press-tilt-y');
    d.style.removeProperty('--press-tilt-s');
  }

  function setupMotion(artEl) {
    teardownMotion();
    if (!motionOk() || !artEl) return;
    var d = document.documentElement;
    var ticking = false;
    function onScroll() {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () {
        ticking = false;
        var r = artEl.closest('.doc-cover').getBoundingClientRect();
        var vh = window.innerHeight || document.documentElement.clientHeight;
        // -1 (cover far below viewport) .. 0 (centred) .. 1 (scrolled well past) -- clamped so
        // the tilt never exceeds a few degrees even on a very tall page.
        var p = Math.max(-1, Math.min(1, (vh / 2 - (r.top + r.height / 2)) / vh));
        d.style.setProperty('--press-tilt-x', (p * -3.5).toFixed(2) + 'deg');
        d.style.setProperty('--press-tilt-s', (1 + Math.min(0.06, Math.abs(p) * 0.04)).toFixed(3));
      });
    }
    function onMove(e) {
      var r = artEl.getBoundingClientRect();
      var px = (e.clientX - r.left) / r.width - 0.5, py = (e.clientY - r.top) / r.height - 0.5;
      d.style.setProperty('--press-tilt-y', (px * 5).toFixed(2) + 'deg');
      d.style.setProperty('--press-tilt-x', (py * -5).toFixed(2) + 'deg');
    }
    function onLeave() { onScroll(); }
    addEventListener('scroll', onScroll, { passive: true });
    var cover = artEl.closest('.doc-cover');
    var hoverCapable = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    if (hoverCapable && cover) {
      cover.addEventListener('mousemove', onMove);
      cover.addEventListener('mouseleave', onLeave);
    }
    onScroll();
    state.listeners = [
      function () { removeEventListener('scroll', onScroll); },
      function () { if (cover) { cover.removeEventListener('mousemove', onMove); cover.removeEventListener('mouseleave', onLeave); } },
    ];
  }

  // ---------- Canvas sampling (not unit-testable without a browser; kept thin on purpose so the
  // actual colour MATH above is the part proven by tests/press.test.mjs) ----------
  function sampleAverageRgb(imgEl) {
    try {
      var w = 24, h = 16;
      var c = document.createElement('canvas'); c.width = w; c.height = h;
      var g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(imgEl, 0, 0, w, h);
      var data = g.getImageData(0, 0, w, h).data;
      var r = 0, gg = 0, b = 0, n = 0;
      for (var i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 8) continue; // fully transparent pixel: not part of the cover's own colour
        r += data[i]; gg += data[i + 1]; b += data[i + 2]; n++;
      }
      if (!n) return null;
      return { r: r / n, g: gg / n, b: b / n };
    } catch (e) {
      return null; // tainted canvas (cross-origin) or any other decode failure: fall back quietly
    }
  }

  function applyCoverColours(rgb) {
    var d = document.documentElement;
    var isDark = d.getAttribute('data-theme') === 'dark';
    var t = deriveFromAverage(rgb, isDark);
    var ink = deriveCoverInk(rgb);
    d.style.setProperty('--press-bg', t.bg);
    d.style.setProperty('--press-bg-2', t.bg2);
    d.style.setProperty('--press-accent', t.accent);
    d.style.setProperty('--press-accent-ink', t.accentInk);
    d.style.setProperty('--press-cover-ink', ink);
    d.style.setProperty('--press-cover-ink-soft', ink === '#f3efe4' ? 'rgba(243,239,228,.82)' : 'rgba(27,23,18,.78)');
  }

  function resetColours() {
    var d = document.documentElement;
    ['--press-bg', '--press-bg-2', '--press-accent', '--press-accent-ink', '--press-cover-ink', '--press-cover-ink-soft', '--press-cover-url'].forEach(function (k) { d.style.removeProperty(k); });
  }

  // ---------- The byline: "by <author/agent>" under the deck, built the same way skins.js's own
  // decorative nodes are (one plain element, textContent only, never innerHTML) — reads the same
  // doc-meta text app.js already has (window.MDShareState.meta), never document content. ----------
  function ensureByline(cover) {
    var existing = cover.querySelector('.press-byline');
    if (existing) return existing;
    var state = window.MDShareState || {};
    var who = (state.meta && (state.meta.author || state.meta.origin)) || state.origin || null;
    if (!who || typeof who !== 'string') return null;
    var el = document.createElement('p');
    el.className = 'press-byline';
    el.textContent = who.length > 80 ? who.slice(0, 80) : who;
    cover.appendChild(el);
    return el;
  }

  function teardown() {
    teardownMotion();
    resetColours();
    var cover = document.querySelector('#content > .doc-cover');
    var byline = cover && cover.querySelector('.press-byline');
    if (byline) byline.remove();
    state.coverImg = null; state.artEl = null;
  }

  // Called from app.js's applySkinResolved() on every render + every live skin switch. A no-op
  // (after tearing down anything a PREVIOUS press session left) for every skin except 'press'.
  function sync(skin, contentEl) {
    if (skin !== 'press' || !contentEl) { teardown(); return; }
    var cover = contentEl.querySelector(':scope > .doc-cover');
    if (!cover) return;
    ensureByline(cover);

    // Promote the leading image-only paragraph into the cover art, once (idempotent: if
    // state.artEl is already inside this exact cover, do nothing further structurally).
    var art = cover.querySelector(':scope > img.cover-art');
    if (!art) {
      var found = findLeadingCoverImg(contentEl);
      if (found) {
        found.img.classList.add('cover-art');
        found.img.removeAttribute('width'); found.img.removeAttribute('height');
        cover.insertBefore(found.img, cover.firstChild);
        found.p.remove();
        art = found.img;
      }
    }
    state.artEl = art || null;

    if (art) {
      var applyUrl = function () {
        if (isSafeCoverUrl(art.currentSrc || art.src)) {
          document.documentElement.style.setProperty('--press-cover-url', 'url("' + (art.currentSrc || art.src) + '")');
        }
        var rgb = sampleAverageRgb(art);
        if (rgb) applyCoverColours(rgb);
      };
      if (art.complete && art.naturalWidth > 0) applyUrl();
      else art.addEventListener('load', applyUrl, { once: true });
    } else {
      resetColours();
    }
    setupMotion(art);
  }

  window.MDSharePress = {
    sync: sync, teardown: teardown,
    // Exposed for tests/press.test.mjs (pure functions, no DOM needed):
    deriveFromAverage: deriveFromAverage, deriveCoverInk: deriveCoverInk, isSafeCoverUrl: isSafeCoverUrl,
    contrastRatio: contrastRatio,
  };
})();
