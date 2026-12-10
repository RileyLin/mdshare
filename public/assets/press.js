/* public/assets/press.js — the "press" skin's own behaviour (press-2026-12-09, round 2
 * press-2026-12-09b): per-document JACKET cover + cover-art colour derivation + a quiet
 * scroll/hover tilt on the jacket panel. A standalone file (CLAUDE.md "Where things are" / the
 * brief: "keep the press work in its own files"), called from exactly ONE new line in
 * public/assets/app.js's applySkinResolved() and otherwise touching no other skin's code.
 * No-ops completely for every skin except 'press'.
 *
 * Structure: skins.js's generic build() already wraps every skin's h1+meta(+deck) into one
 * `.doc-cover` div (public/assets/skins.js, unchanged by this file). This file ADDS structural
 * moves on top, same convention as skins.js itself ("only moves already-sanitised element nodes,
 * never creates or edits a text node"): if the very next sibling after `.doc-cover` is a `<p>`
 * whose ONLY child is a single `<img>` (an author convention: "put one cover image right after
 * the title"), that `<img>` is moved into `.doc-cover`, wrapped in a new `.press-jacket` div
 * (round 2: a plain element this file creates, same posture as its own `.press-byline` below --
 * holds the visible cover art as an actual JACKET PANEL, CSS grid-positioned beside the title
 * column, never full-bleed behind the text; see skins-press.css's cover-section header comment
 * for why), and the now-empty wrapping `<p>` is removed (it held nothing readable). A document
 * with no such leading image keeps the plain fallback palette (api/_lib/skins.js's
 * DEFAULTS.press) — never a broken image, never a crash, and no empty jacket-shaped hole in the
 * grid (skins-press.css's `.doc-cover:not(:has(.press-jacket))` single-column fallback).
 *
 * Colour (press-2026-12-09/research/measurements.md §4): once the cover image is in the DOM, a
 * small offscreen <canvas> samples its average colour client-side (no upload, no server round
 * trip — "computed client-side from the image with a canvas" per the brief) and
 * deriveFromAverage() below turns that into a contrast-checked --press-bg/--press-accent pair,
 * written as inline custom properties on :root exactly the way skins.js's own applyTokens()
 * writes a Restyle skin's colours — same technique, independent implementation (this file has no
 * server import; duplicating the small contrast-math helpers, same posture skins.js's own client
 * half already has relative to its server half, is deliberate, not an oversight). Round 2 adds
 * `deriveCoverInkForBg()`: since the title/meta/deck/byline now sit on the flat --press-bg tint
 * (never on the photo itself — that's the whole point of the jacket redesign), the ink colour for
 * that text is explicitly checked against --bg, not just inferred from the raw photo average
 * (deriveCoverInk() below, kept as-is/still independently tested) the way round 1 had to when
 * text sat directly on the image.
 *
 * Motion (§6): the reference site tilts its covers via WebGL, not CSS — not reproducible or even
 * reliably measurable here (see measurements.md's own "Known gaps"). This reproduces the FEELING
 * with a plain CSS 3D transform on the `.press-jacket` panel (round 2: scoped to the jacket
 * alone, not the whole cover -- the text column stays still; see skins-press.css), driven by
 * scroll position (every skin's cover) and pointer position (desktop, hover-capable only) — but
 * ONLY ever starts listening when `html.motion-ok` is already true at the moment a document's
 * cover is built; it is reevaluated every time sync() runs (skin switch, live Aa menu change), so
 * turning Motion off or triggering prefers-reduced-motion mid-session tears the listeners down on
 * the very next sync(), and no transform is ever written once motion is off — the jacket is
 * simply static.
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
    // Round 2 fix: the bias used to be picked by `luminance(bg) < 0.5 ? white : black` -- but the
    // actual luminance where white/black give EQUAL contrast (the WCAG ratio formula's own
    // +0.05 offset) is around 0.179, not 0.5. Every pre-existing call site only ever targeted a
    // fixed, clearly-light (~0.86) or clearly-dark (~0.02) surface, so the wrong cutoff never
    // showed a wrong answer there -- but deriveCoverInkForBg (round 2) checks against a
    // dynamically-derived --press-bg that can land anywhere, including medium grays in the
    // 0.18-0.5 range the old cutoff gets backwards (it picked white for a bg where black is
    // actually the far-better choice). Picking whichever of white/black objectively contrasts
    // more is correct for every luminance, not just the two extremes.
    var bias = contrastRatio('#ffffff', bg) >= contrastRatio('#000000', bg) ? '#ffffff' : '#000000';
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

  // Round 2: title/meta/deck/byline now sit on the flat --press-bg tint (deriveFromAverage's own
  // `bg` above), never directly on the photo -- the jacket redesign's whole point. deriveCoverInk
  // picks a candidate against the raw photo average (kept unchanged, still independently tested
  // above); this wraps it with one explicit ensureContrast floor against the ACTUAL surface that
  // text now sits on, so the two can never drift apart (bg is a blend toward a light paper, which
  // in practice only ever makes deriveCoverInk's own choice contrast MORE, not less -- but this
  // makes that guarantee explicit and provable instead of relying on that happening to hold).
  //
  // Tried (and reverted) also flooring against the fixed static --paper here, to satisfy a
  // shared cross-skin e2e check that reads a skin's meta-line colour against `document.body`'s
  // background: for an extreme near-black cover average, bg lands around luminance 0.16 (needs a
  // LIGHT ink to clear 4.5:1 -- black itself only reaches ~4.1:1 there) while the static light
  // --paper sits at luminance 0.86 (needs a DARK ink) -- no single colour clears both floors at
  // once, so chaining a second ensureContrast() call there didn't produce a safer colour, it
  // produced one that satisfied paper by sacrificing bg down to a near-1:1 pair (proven by a unit
  // test before reverting it). bg is what the reader ACTUALLY sees behind this text; that check's
  // own `document.body`-background assumption is the thing that doesn't hold for press (every
  // other skin's cover has no background of its own, so body IS the right proxy there) -- fixed
  // on the e2e side instead (e2e/run.mjs's contrast helper), not here.
  function deriveCoverInkForBg(rgb, isDarkTheme) {
    var ink = deriveCoverInk(rgb);
    var bg = deriveFromAverage(rgb, isDarkTheme).bg;
    return ensureContrast(ink, bg, 4.5);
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
    // Round 2: the tilt target is the `.press-jacket` wrapper, not the whole `.doc-cover` --
    // only the jacket panel tilts now, the text column beside/below it stays put (see
    // skins-press.css's cover-section header comment). Falls back to `.doc-cover` if, somehow,
    // no jacket wrapper is present (defensive only -- sync() below always wraps art before
    // calling this; kept so a future caller shape change degrades gracefully, not silently).
    var jacket = artEl.closest('.press-jacket') || artEl.closest('.doc-cover');
    var ticking = false;
    function onScroll() {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () {
        ticking = false;
        var r = jacket.getBoundingClientRect();
        var vh = window.innerHeight || document.documentElement.clientHeight;
        // -1 (cover far below viewport) .. 0 (centred) .. 1 (scrolled well past) -- clamped so
        // the tilt never exceeds a few degrees even on a very tall page.
        var p = Math.max(-1, Math.min(1, (vh / 2 - (r.top + r.height / 2)) / vh));
        d.style.setProperty('--press-tilt-x', (p * -3.5).toFixed(2) + 'deg');
        d.style.setProperty('--press-tilt-s', (1 + Math.min(0.06, Math.abs(p) * 0.04)).toFixed(3));
      });
    }
    function onMove(e) {
      var r = jacket.getBoundingClientRect();
      var px = (e.clientX - r.left) / r.width - 0.5, py = (e.clientY - r.top) / r.height - 0.5;
      d.style.setProperty('--press-tilt-y', (px * 5).toFixed(2) + 'deg');
      d.style.setProperty('--press-tilt-x', (py * -5).toFixed(2) + 'deg');
    }
    function onLeave() { onScroll(); }
    addEventListener('scroll', onScroll, { passive: true });
    var hoverCapable = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    if (hoverCapable && jacket) {
      jacket.addEventListener('mousemove', onMove);
      jacket.addEventListener('mouseleave', onLeave);
    }
    onScroll();
    state.listeners = [
      function () { removeEventListener('scroll', onScroll); },
      function () { if (jacket) { jacket.removeEventListener('mousemove', onMove); jacket.removeEventListener('mouseleave', onLeave); } },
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
    var ink = deriveCoverInkForBg(rgb, isDark); // round 2: checked against --bg, text's real surface now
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
    // Round 2: unwrap the `.press-jacket` div this file added (move the <img> back out as a
    // direct child of `.doc-cover`, same shape round 1 always left it in) before any OTHER
    // skin's own dissolveCover()/rebuild runs on this DOM -- leaves no press-only wrapper behind
    // for a skin that doesn't know about it.
    var jacket = cover && cover.querySelector(':scope > .press-jacket');
    if (jacket) {
      var img = jacket.querySelector('img.cover-art');
      if (img) cover.insertBefore(img, jacket);
      jacket.remove();
    }
    state.coverImg = null; state.artEl = null;
  }

  // Called from app.js's applySkinResolved() on every render + every live skin switch. A no-op
  // (after tearing down anything a PREVIOUS press session left) for every skin except 'press'.
  function sync(skin, contentEl) {
    if (skin !== 'press' || !contentEl) { teardown(); return; }
    var cover = contentEl.querySelector(':scope > .doc-cover');
    if (!cover) return;
    ensureByline(cover);

    // Promote the leading image-only paragraph into the jacket's cover art, once (idempotent:
    // if a `.press-jacket` already wraps a `.cover-art` inside this exact cover, do nothing
    // further structurally). Round 2: the <img> now lives inside a new `.press-jacket` wrapper
    // (skins-press.css's grid-positioned, shadowed jacket panel), not as a bare direct child.
    var jacket = cover.querySelector(':scope > .press-jacket');
    var art = jacket ? jacket.querySelector('img.cover-art') : null;
    if (!art) {
      var found = findLeadingCoverImg(contentEl);
      if (found) {
        found.img.classList.add('cover-art');
        found.img.removeAttribute('width'); found.img.removeAttribute('height');
        jacket = document.createElement('div');
        jacket.className = 'press-jacket';
        jacket.appendChild(found.img);
        cover.insertBefore(jacket, cover.firstChild);
        found.p.remove();
        art = found.img;
      }
    }
    state.artEl = art || null;

    if (art) {
      var applyUrl = function () {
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
    deriveFromAverage: deriveFromAverage, deriveCoverInk: deriveCoverInk, deriveCoverInkForBg: deriveCoverInkForBg,
    isSafeCoverUrl: isSafeCoverUrl, contrastRatio: contrastRatio,
  };
})();
