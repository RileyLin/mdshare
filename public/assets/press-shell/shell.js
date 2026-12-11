/* public/assets/press-shell/shell.js — the press reading SHELL (press-full-2026-12-10, P1, opt-in).
 *
 * docs/ARCHITECTURE.md: the shell owns the page frame (top bar, title marquee, the painted stage
 * with the 3D book, shelf <-> book transitions, bracket-label chrome); the READER (render.js +
 * blocks.js + loop/question-cards/inline-cards) still owns everything inside #content and is never
 * edited or reached into here. The shell only (a) adds its own elements around the reader,
 * (b) moves the reader's existing top-level frame (header, .doc-layout) into its column, and
 * (c) sets design tokens (skins-press-shell.css) that blocks already read.
 *
 * No-op unless the <head> boot (api/_lib/press-shell.js shellBootFn) set
 * <html data-shell="press">. WebGL (./scene.mjs + vendored three.js) is a dynamic import that
 * only runs when WebGL2 works AND motion is allowed (prefers-reduced-motion and the Aa "Motion off"
 * switch both collapse to the flat fallback: the same procedural covers as plain DOM images).
 */
(function () {
  'use strict';
  var d = document.documentElement;
  if (d.getAttribute('data-shell') !== 'press') return;
  var PAGE = d.getAttribute('data-shell-page');

  // ---------- Backdrops: two sets (paintings/README.md, paintings/CREDITS.md). ----------
  // `ink` (the default): 10 Chinese + Japanese landscapes. `oil`: the earlier 20 European/American oils (Art Institute of Chicago,
  // CC0), kept as the alternative, chosen with Aa → Style → "Press · oils" (localStorage.mds_ps_set='oil', which the inline
  // loader turns into <html data-ps-set="oil"> so the grey-blue paper + navy accent come with it).
  // Every one is an Open Access / CC0 work: Cleveland Museum of Art (CMA) or The Metropolitan Museum
  // of Art (Met); `museum`, `id` (the museum's own object id), `source` (its object page) and
  // `licence` are checked by tests/press-shell.test.mjs. Screens and scrolls are cropped to the picture.
  var CMA = 'CC0 1.0 — Cleveland Museum of Art Open Access (public domain)';
  var AIC = 'CC0 1.0 — Art Institute of Chicago Open Access (public domain)';
  var MET = 'CC0 1.0 — The Metropolitan Museum of Art Open Access (public domain)';
  var INK = [
    { slug: "kano-misty-pines", title: "Landscape", artist: "Kano Motonobu", date: "16th century", museum: "The Met", id: "45070", source: "https://www.metmuseum.org/art/collection/search/45070", licence: MET },
    { slug: "li-anzhong-misty-grove", title: "Cottages in a Misty Grove in Autumn", artist: "Li Anzhong", date: "1117", museum: "Cleveland Museum of Art", id: "139830", source: "https://clevelandart.org/art/1963.588", licence: CMA },
    { slug: "mei-qing-river", title: "Landscapes in Various Styles after Old Masters", artist: "Mei Qing", date: "1690", museum: "Cleveland Museum of Art", id: "137211", source: "https://clevelandart.org/art/1962.157.8", licence: CMA },
    { slug: "ma-lin-flying-geese", title: "Landscape with Flying Geese", artist: "Ma Lin", date: "mid-1200s", museum: "Cleveland Museum of Art", id: "129861", source: "https://clevelandart.org/art/1952.285", licence: CMA },
    { slug: "kuncan-spring", title: "Spring Landscape", artist: "Kuncan", date: "1666", museum: "Cleveland Museum of Art", id: "142642", source: "https://clevelandart.org/art/1966.367", licence: CMA },
    { slug: "shokei-xiaoxiang", title: "View of Xiao Xiang", artist: "Kenkō Shōkei", date: "c. 1478–1506", museum: "Cleveland Museum of Art", id: "159741", source: "https://clevelandart.org/art/1997.113", licence: CMA },
    { slug: "tanyu-four-seasons", title: "The Four Seasons", artist: "Kano Tan’yū", date: "1668", museum: "Cleveland Museum of Art", id: "156809", source: "https://clevelandart.org/art/1992.394.1", licence: CMA },
    { slug: "snow-moon-screen", title: "Chinese Landscape", artist: "Unknown artist", date: "1500s", museum: "Cleveland Museum of Art", id: "140324", source: "https://clevelandart.org/art/1964.279.2", licence: CMA },
    { slug: "soga-mountain", title: "Mountain Landscape", artist: "Soga Shōhaku", date: "c. 1761–63", museum: "The Met", id: "49079", source: "https://www.metmuseum.org/art/collection/search/49079", licence: MET },
    { slug: "matabei-misty-cove", title: "Coastal Landscape", artist: "Iwasa Matabei", date: "1573–1615", museum: "Cleveland Museum of Art", id: "86104", source: "https://clevelandart.org/art/2015.507", licence: CMA }
  ];
  var OIL = [
    { slug: "keith-landscape", title: "Landscape Painting", artist: "William Keith", date: "1868-1900", museum: "Art Institute of Chicago", id: "269223", source: "https://www.artic.edu/artworks/269223", licence: AIC },
    { slug: "cole-niagara", title: "Distant View of Niagara Falls", artist: "Thomas Cole", date: "1830", museum: "Art Institute of Chicago", id: "90048", source: "https://www.artic.edu/artworks/90048", licence: AIC },
    { slug: "inness-marine", title: "A Marine", artist: "George Inness", date: "c. 1874–75", museum: "Art Institute of Chicago", id: "68792", source: "https://www.artic.edu/artworks/68792", licence: AIC },
    { slug: "velde-pastoral", title: "Pastoral Landscape with Ruins", artist: "Adriaen van de Velde", date: "1664", museum: "Art Institute of Chicago", id: "863", source: "https://www.artic.edu/artworks/863", licence: AIC },
    { slug: "inness-summer-shower", title: "After a Summer Shower", artist: "George Inness", date: "1894", museum: "Art Institute of Chicago", id: "64715", source: "https://www.artic.edu/artworks/64715", licence: AIC },
    { slug: "inness-catskills", title: "Catskill Mountains", artist: "George Inness", date: "1870", museum: "Art Institute of Chicago", id: "68388", source: "https://www.artic.edu/artworks/68388", licence: AIC },
    { slug: "cazin-landscape", title: "Landscape", artist: "Jean Charles Cazin", date: "c. 1895", museum: "Art Institute of Chicago", id: "874", source: "https://www.artic.edu/artworks/874", licence: AIC },
    { slug: "lorrain-delphi", title: "View of Delphi with a Procession", artist: "Claude Lorrain", date: "1673", museum: "Art Institute of Chicago", id: "43145", source: "https://www.artic.edu/artworks/43145", licence: AIC },
    { slug: "inness-old-mill", title: "The Old Mill", artist: "George Inness", date: "1849", museum: "Art Institute of Chicago", id: "30701", source: "https://www.artic.edu/artworks/30701", licence: AIC },
    { slug: "inness-heron", title: "The Home of the Heron", artist: "George Inness", date: "1893", museum: "Art Institute of Chicago", id: "64724", source: "https://www.artic.edu/artworks/64724", licence: AIC },
    { slug: "church-cotopaxi", title: "View of Cotopaxi", artist: "Frederic Edwin Church", date: "1857", museum: "Art Institute of Chicago", id: "76571", source: "https://www.artic.edu/artworks/76571", licence: AIC },
    { slug: "heade-york-harbor", title: "York Harbor, Coast of Maine", artist: "Martin Johnson Heade", date: "1877", museum: "Art Institute of Chicago", id: "152747", source: "https://www.artic.edu/artworks/152747", licence: AIC },
    { slug: "bradford-labrador", title: "The Coast of Labrador", artist: "William Bradford", date: "1866", museum: "Art Institute of Chicago", id: "100489", source: "https://www.artic.edu/artworks/100489", licence: AIC },
    { slug: "rousseau-landscape", title: "Landscape", artist: "Théodore Rousseau", date: "c. 1850", museum: "Art Institute of Chicago", id: "893", source: "https://www.artic.edu/artworks/893", licence: AIC },
    { slug: "rousseau-springtime", title: "Springtime", artist: "Théodore Rousseau", date: "c. 1860", museum: "Art Institute of Chicago", id: "894", source: "https://www.artic.edu/artworks/894", licence: AIC },
    { slug: "hobbema-watermill", title: "The Watermill with the Great Red Roof", artist: "Meindert Hobbema", date: "c. 1665", museum: "Art Institute of Chicago", id: "869", source: "https://www.artic.edu/artworks/869", licence: AIC },
    { slug: "troyon-normandy", title: "Pasture in Normandy", artist: "Constant Troyon", date: "1852", museum: "Art Institute of Chicago", id: "897", source: "https://www.artic.edu/artworks/897", licence: AIC },
    { slug: "gifford-catskills-mist", title: "Mist Rising at Sunset in the Catskills", artist: "Sanford Robinson Gifford", date: "c. 1861", museum: "Art Institute of Chicago", id: "71971", source: "https://www.artic.edu/artworks/71971", licence: AIC },
    { slug: "whistler-nocturne", title: "Nocturne: Blue and Gold—Southampton Water", artist: "James McNeill Whistler", date: "1872", museum: "Art Institute of Chicago", id: "56905", source: "https://www.artic.edu/artworks/56905", licence: AIC },
    { slug: "monet-wheatstacks", title: "Stacks of Wheat (End of Summer)", artist: "Claude Monet", date: "1890–91", museum: "Art Institute of Chicago", id: "64818", source: "https://www.artic.edu/artworks/64818", licence: AIC }
  ];
  var SET = d.getAttribute('data-ps-set') === 'oil' ? 'oil' : 'ink';
  var PAINTINGS = SET === 'oil' ? OIL : INK, ALL_PAINTINGS = INK.concat(OIL);
  // Page tints: warm paper tones (ink) / peach -> pale blue (oil). base = the shell's paper.
  var TINTS = SET === 'oil'
    ? ['#f3e2d6', '#f1e6dc', '#ede7df', '#e8e8e2', '#e4e8ea', '#e2e9f0', '#e6e5ee', '#efe3e3']
    : ['#f1e4d4', '#efe5d5', '#ede5d8', '#ebe5da', '#e9e4da', '#efe3d6', '#eee2d4', '#f0e5da'];
  // Jacket colours for the procedural cover: [background, ink, foil]. The 6th is terracotta (ink) / plum (oil).
  var JACKETS = [
    ['#1f2a44', '#efe8d8', '#d9cba6'], ['#5b2a26', '#f2e6d6', '#e0c08c'], ['#24402f', '#ece6d4', '#cfc39a'],
    ['#c9a24a', '#1d1b17', '#2b2620'], ['#3b3f4a', '#ece8de', '#c9c2b0'],
    SET === 'oil' ? ['#4a3350', '#f1e7e4', '#dcc3c9'] : ['#b4532a', '#f7ece0', '#f1cfb0'],
    ['#2f5560', '#eaece4', '#c7d3cc'], ['#d8d2c4', '#1f1d1a', '#3a352c'],
  ];
  var BASE_TINT = SET === 'oil' ? '#e2e9f0' : '#efe9dd';

  // Same hash as public/assets/shelf.js so a document's identity is stable across shells.
  function hash(s) { var h = 0; s = String(s || ''); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); }
  function paintingFor(id, backdrop) {
    if (backdrop) for (var i = 0; i < ALL_PAINTINGS.length; i++) if (ALL_PAINTINGS[i].slug === backdrop) return ALL_PAINTINGS[i]; // a document's own pick works in either set
    return PAINTINGS[hash(id) % PAINTINGS.length];
  }
  function tintFor(id) { return TINTS[hash(id + ':tint') % TINTS.length]; }
  function jacketFor(id) { return JACKETS[hash(id) % JACKETS.length]; }
  function isMobile() { return window.innerWidth < 760; }
  function paintSrc(p) { return '/assets/press-shell/paintings/' + p.slug + '-' + (isMobile() ? '800' : '1600') + '.webp'; }
  function isCjk(s) { return /[\u3400-\u9fff\uf900-\ufaff]/.test(String(s || '')); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function motionAllowed() {
    if (d.getAttribute('data-motion') === 'off') return false;
    try { if (localStorage.getItem('mdshare-motion') === 'off') return false; } catch (e) { /* private mode */ }
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  function webgl2() {
    if (window.MDS_PRESS_NOGL) return false; // test hook (e2e: the NoWebGL fallback)
    try { var c = document.createElement('canvas'); var g = c.getContext('webgl2'); if (!g) return false; var x = g.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); return true; } catch (e) { return false; }
  }
  var MODE = motionAllowed() && webgl2() ? 'gl' : 'flat';
  d.setAttribute('data-shell-mode', MODE);

  // ---------- Procedural cover (deterministic, free): title-dominant jacket + a foil motif. ----------
  var FONTS_READY = null;
  function fontsReady(titles) {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    if (!FONTS_READY) FONTS_READY = Promise.all([
      document.fonts.load('italic 400 64px "Press Display"'), document.fonts.load('400 16px "Press Mono"'), document.fonts.load('500 16px "Press Mono"'),
    ]).catch(function () {});
    var cjk = (titles || []).filter(isCjk).join('').slice(0, 2000);
    return Promise.all([FONTS_READY, cjk ? document.fonts.load('600 48px "Noto Serif SC Display"', cjk).catch(function () {}) : null]);
  }
  // Units: one CJK character, or one Latin word, or whitespace. Closing punctuation never starts
  // a line (kinsoku): it stays on the previous line even if that line runs slightly long.
  var CJK_CH = '\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef';
  var UNIT_RE = new RegExp('[' + CJK_CH + ']|[^\\s' + CJK_CH + ']+|\\s+', 'g');
  var NO_START = /^[，。：；！？、）」』》〉,.:;!?)\]]/;
  function wrapLines(ctx, text, maxW) {
    var lines = [], line = '';
    var units = String(text).match(UNIT_RE) || [];
    for (var i = 0; i < units.length; i++) {
      var t = line + units[i];
      if (ctx.measureText(t).width > maxW && line.trim() && !NO_START.test(units[i])) { lines.push(line.trim()); line = units[i].trim() ? units[i] : ''; } else line = t;
    }
    if (line.trim()) lines.push(line.trim());
    return lines;
  }
  function fitTitle(ctx, title, maxW, maxH, cjk, startPx, minPx) {
    for (var px = startPx; px >= minPx; px -= 4) {
      ctx.font = cjk ? '600 ' + px + 'px "Noto Serif SC Display", "Noto Serif SC", serif' : 'italic 400 ' + px + 'px "Press Display", "Instrument Serif", Georgia, serif';
      var lines = wrapLines(ctx, title, maxW, cjk);
      if (lines.length * px * 1.08 <= maxH) return { px: px, lines: lines };
    }
    var l = wrapLines(ctx, title, maxW, cjk), keep = Math.max(1, Math.floor(maxH / (minPx * 1.08)));
    if (l.length > keep) { l = l.slice(0, keep); l[keep - 1] = l[keep - 1].replace(/.$/, '…'); }
    return { px: minPx, lines: l };
  }
  // Returns {front, mask, spine}: canvases. `mask` (R channel) marks the foil areas the WebGL
  // shader makes iridescent; the flat fallback just shows `front`.
  function drawCover(book, img) {
    var W = 512, H = 768, j = jacketFor(book.id), cjk = isCjk(book.title), h = hash(book.id);
    var front = document.createElement('canvas'); front.width = W; front.height = H;
    var mask = document.createElement('canvas'); mask.width = W / 2; mask.height = H / 2;
    var c = front.getContext('2d'), m = mask.getContext('2d');
    m.fillStyle = '#000'; m.fillRect(0, 0, W / 2, H / 2); m.scale(0.5, 0.5); m.fillStyle = '#fff'; m.strokeStyle = '#fff';
    var g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, j[0]); g.addColorStop(1, shade(j[0], -0.12));
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    var top = 64, titleBottom = H - 150;
    if (img) {
      var ih = Math.round(H * 0.6), r = Math.max((W - 48) / img.naturalWidth, ih / img.naturalHeight);
      c.save(); c.beginPath(); c.rect(24, 24, W - 48, ih); c.clip();
      c.drawImage(img, 24 + (W - 48 - img.naturalWidth * r) / 2, 24 + (ih - img.naturalHeight * r) / 2, img.naturalWidth * r, img.naturalHeight * r);
      c.restore(); top = ih + 56; titleBottom = H - 92;
    } else {
      motif(c, m, h % 4, j[2], W, H);
    }
    // frame
    c.strokeStyle = j[2]; c.globalAlpha = 0.55; c.lineWidth = 1.5; c.strokeRect(18, 18, W - 36, H - 36); c.globalAlpha = 1;
    m.lineWidth = 1.5; m.strokeRect(18, 18, W - 36, H - 36);
    // labels
    c.fillStyle = j[1]; c.font = '500 15px "Press Mono", "IBM Plex Mono", monospace'; c.textBaseline = 'alphabetic';
    var label = (book.topic || 'mdshare').slice(0, 26);
    if (!img) { c.fillText('¶ ' + label, 40, 54); }
    c.textAlign = 'right'; if (!img) c.fillText(book.lang === 'zh' ? '中' : (book.lang === 'en' ? 'EN' : ''), W - 40, 54); c.textAlign = 'left';
    // title
    var t = fitTitle(c, book.title || 'Untitled', W - 92, titleBottom - top - (img ? 0 : 40), cjk, img ? 44 : (cjk ? 58 : 76), cjk ? 26 : 30);
    var y = img ? top : top + 40 + t.px;
    if (img) y += t.px * 0.86;
    c.fillStyle = img ? j[1] : j[2]; m.font = c.font;
    for (var i = 0; i < t.lines.length; i++) {
      c.fillText(t.lines[i], 44, y + i * t.px * 1.08);
      if (!img) m.fillText(t.lines[i], 44, y + i * t.px * 1.08);
    }
    c.fillStyle = j[1]; c.font = '400 13px "Press Mono", "IBM Plex Mono", monospace'; c.textAlign = 'center';
    c.fillText('+ MDSHARE +', W / 2, H - 40); c.textAlign = 'left';
    // spine
    var spine = document.createElement('canvas'); spine.width = 64; spine.height = H;
    var s = spine.getContext('2d'); s.fillStyle = shade(j[0], -0.06); s.fillRect(0, 0, 64, H);
    s.save(); s.translate(40, 40); s.rotate(Math.PI / 2); s.fillStyle = j[2];
    s.font = cjk ? '600 24px "Noto Serif SC Display", serif' : 'italic 400 28px "Press Display", Georgia, serif';
    var st = book.title || 'Untitled'; while (s.measureText(st).width > H - 130 && st.length > 4) st = st.slice(0, -2);
    if (st !== (book.title || 'Untitled')) st += '…';
    s.fillText(st, 0, 0); s.restore();
    s.fillStyle = j[2]; s.beginPath(); s.arc(32, H - 40, 7, 0, Math.PI * 2); s.fill();
    return { front: front, mask: mask, spine: spine, jacket: j };
  }
  function shade(hex, k) {
    var n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    var f = function (v) { return Math.max(0, Math.min(255, Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k))); };
    return '#' + ((1 << 24) + (f(r) << 16) + (f(g) << 8) + f(b)).toString(16).slice(1);
  }
  function motif(c, m, kind, foil, W, H) {
    c.save(); c.strokeStyle = foil; c.fillStyle = foil; c.lineWidth = 2; c.globalAlpha = 0.9;
    var cx = W / 2, cy = H * 0.7;
    if (kind === 0) { // sun disc + rings
      for (var r = 30; r <= 120; r += 18) { c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.stroke(); m.beginPath(); m.arc(cx, cy, r, 0, Math.PI * 2); m.stroke(); }
    } else if (kind === 1) { // ruled horizon
      for (var i = 0; i < 9; i++) { var y = H * 0.56 + i * 16, w = 60 + i * 38; c.fillRect(cx - w / 2, y, w, 2); m.fillRect(cx - w / 2, y, w, 2); }
    } else if (kind === 2) { // dot grid
      for (var gx = 0; gx < 9; gx++) for (var gy = 0; gy < 6; gy++) { var x = 76 + gx * 45, yy = H * 0.55 + gy * 28; c.beginPath(); c.arc(x, yy, 3, 0, 7); c.fill(); m.beginPath(); m.arc(x, yy, 3, 0, 7); m.fill(); }
    } else { // arch
      c.lineWidth = 3; m.lineWidth = 3;
      for (var k = 0; k < 4; k++) { var rr = 140 - k * 30; c.beginPath(); c.arc(cx, H - 120, rr, Math.PI, 0); c.stroke(); m.beginPath(); m.arc(cx, H - 120, rr, Math.PI, 0); m.stroke(); }
    }
    c.restore();
  }
  function loadCoverImage(src) {
    return new Promise(function (resolve) {
      if (!src) return resolve(null);
      var im = new Image(); im.decoding = 'async';
      if (/^https?:/.test(src)) im.crossOrigin = 'anonymous'; // a non-CORS host fails -> procedural cover, never a tainted canvas
      im.onload = function () { resolve(im.naturalWidth > 8 ? im : null); }; im.onerror = function () { resolve(null); };
      im.src = src;
    });
  }
  function coverFor(book) {
    if (!book._cover) book._cover = loadCoverImage(book.cover).then(function (img) { return fontsReady([book.title]).then(function () { return drawCover(book, img); }); });
    return book._cover;
  }

  // ---------- Shared frame: top bar + title marquee + painted stage ----------
  function bar(right) {
    var b = el('div', 'ps-bar'); b.id = 'ps-bar';
    var w = el('a', 'ps-wordmark', 'MDSHARE'); w.href = PAGE === 'shelf' || window.MDShareState && window.MDShareState.authed ? '/shelf' : '/';
    b.appendChild(w); var r = el('div', 'ps-bar-right'); (right || []).forEach(function (x) { r.appendChild(x); }); b.appendChild(r);
    return b;
  }
  // Margin-note label: mono sentence-case text; the terracotta pilcrow is CSS (.ps-label::before), so the text stays clean for screen readers and tests.
  function label(text, href) { var a = el(href ? 'a' : 'span', 'ps-label', text); if (href) a.href = href; return a; }
  function stage() {
    var s = el('div', 'ps-stage'); s.id = 'ps-stage';
    var p = el('div', 'ps-paint'); p.setAttribute('aria-hidden', 'true');
    var a = el('img', 'ps-paint-img is-on'); a.alt = ''; a.decoding = 'async';
    var b = el('img', 'ps-paint-img'); b.alt = ''; b.decoding = 'async';
    p.appendChild(a); p.appendChild(b); s.appendChild(p);
    var cv = el('canvas', 'ps-canvas'); cv.setAttribute('aria-hidden', 'true'); s.appendChild(cv);
    var credit = el('a', 'ps-credit'); credit.target = '_blank'; credit.rel = 'noopener'; s.appendChild(credit);
    return { root: s, imgs: [a, b], canvas: cv, credit: credit, cur: 0, slug: '' };
  }
  function setPainting(st, p) {
    if (st.slug === p.slug) return;
    st.slug = p.slug;
    var next = st.imgs[1 - st.cur], prev = st.imgs[st.cur];
    var show = function () { next.classList.add('is-on'); prev.classList.remove('is-on'); st.cur = 1 - st.cur; };
    next.onload = show; next.src = paintSrc(p);
    if (next.complete && next.naturalWidth) show();
    st.credit.textContent = p.artist + ', ' + p.title + ' (' + p.date + ')' + (isMobile() ? '' : ' · ' + p.museum) + ' · CC0';
    st.credit.href = p.source; st.credit.title = p.licence;
  }
  // CJK titles wrap by phrase (BudouX, app.js) so the phone title band never breaks inside a word.
  function phrase(t) {
    var go = function () { if (window.MDSharePhrase && t && t.isConnected) window.MDSharePhrase.wrap(t); };
    if (window.MDSharePhrase) go(); else window.addEventListener('DOMContentLoaded', go, { once: true });
  }
  // The floating 阅读模式 / 换个读法 pills fold into the ⋯ menu (press-default sweep): the shell's
  // chrome is the bar + column head, so nothing floats over the text. Same features, same code
  // paths: each item just presses the (hidden) pill.
  function foldPills() {
    var pop = document.getElementById('more-pop'); if (!pop) return;
    d.classList.add('ps-folded');
    var sep = pop.querySelector('.menu-sep');
    [['modes-pill', '🧭', 'Reading modes'], ['restyle-pill', '✨', 'Restyle']].forEach(function (x) {
      var b = el('button', 'menu-item ps-fold'); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.setAttribute('data-for', x[0]); b.hidden = true;
      b.appendChild(el('span', 'ic', x[1])); b.appendChild(el('span', 'ps-fold-t', x[2]));
      b.addEventListener('click', function (e) {
        var pill = document.getElementById(x[0]); if (!pill) return;
        e.stopPropagation(); // the pill's own outside-click closer must not see this click
        if (window.MDSharePop) window.MDSharePop.close();
        pill.click();
      });
      pop.insertBefore(b, sep || null);
    });
    var more = document.getElementById('btn-more');
    if (more) more.addEventListener('click', function () {
      Array.prototype.forEach.call(pop.querySelectorAll('.ps-fold'), function (b) {
        var pill = document.getElementById(b.getAttribute('data-for')), t = pill && pill.querySelector('.t');
        b.hidden = !pill;
        if (t && t.textContent.trim()) b.querySelector('.ps-fold-t').textContent = t.textContent.trim(); // the pill's own (localised) label
      });
    });
  }
  function marquee(books, onPick) {
    var wrap = el('nav', 'ps-marquee'); wrap.setAttribute('aria-label', 'Library');
    var track = el('div', 'ps-mq-track');
    books.forEach(function (bk, i) {
      var a = el('a', 'ps-mq-item'); a.href = '/v/' + encodeURIComponent(bk.id); a.setAttribute('data-i', String(i));
      var t = el('span', 'ps-mq-title', bk.title || 'Untitled'); if (bk.lang) t.lang = bk.lang; a.appendChild(t);
      if (bk.topic) a.appendChild(el('sup', 'ps-mq-sup', '(' + bk.topic + ')'));
      a.addEventListener('click', function (e) { if (onPick && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); onPick(i); } });
      track.appendChild(a);
    });
    wrap.appendChild(track);
    return { root: wrap, track: track, items: track.children };
  }

  // ---------- Handoff between pages (the same book flies shelf <-> book) ----------
  var HKEY = 'mds_press_handoff';
  function setHandoff(o) { try { sessionStorage.setItem(HKEY, JSON.stringify(Object.assign({ t: Date.now() }, o))); } catch (e) { /* private mode */ } }
  function takeHandoff() {
    try { var o = JSON.parse(sessionStorage.getItem(HKEY) || 'null'); sessionStorage.removeItem(HKEY); return o && Date.now() - o.t < 8000 ? o : null; } catch (e) { return null; }
  }
  var SRC_V = (document.currentScript && /[?&]v=([\w-]+)/.exec(document.currentScript.src) || [])[1] || '1';
  function loadScene() { return import('/assets/press-shell/scene.mjs?v=' + SRC_V); }

  // ---------- Shelf ----------
  function api(url) { return fetch(url, { credentials: 'same-origin' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }); }
  function booksFrom(data) {
    var seen = {}, out = [], covers = data.covers || {};
    function add(docs, section, topic) {
      (docs || []).forEach(function (x) {
        if (!x || !x.id || seen[x.id]) return; seen[x.id] = 1;
        var c = covers[x.id] || {};
        out.push({ id: x.id, title: x.title || 'Untitled', lang: x.lang || '', created_at: x.created_at, section: section, topic: topic || '', chars: c.chars || 4000, cover: c.cover || '', backdrop: c.backdrop || '' });
      });
    }
    add((data.recent || []).slice(0, 8), 'Recent', '');
    (data.shelves || []).forEach(function (s) { add(s.docs, s.label, s.label); });
    add((data.recent || []).slice(8), 'Recent', '');
    return out;
  }

  // ---------- List view (press-own-2026-12-11): the shelf's other face, same data, same look ----------
  // Same sources, filters and endpoints as the classic shelf (public/assets/shelf.js): `shelf`
  // (+ covers=1 for length), `topics`, and `search` with topic / source / date filters. No new sort.
  var ORIGIN_RE = /^agent:([A-Za-z0-9_-]+):(cron|telegram|subagent|main)(?::(.+))?$/;
  function parseOriginJob(origin) { // mirrors shelf.js parseOriginJob (source filter keys + labels)
    var m = origin && ORIGIN_RE.exec(origin);
    if (!m) return { job: origin ? 'other' : null, label: origin ? origin : 'No source' };
    var source = m[2], detail = m[3], job = source + (detail ? ':' + detail : '');
    return { job: job, label: source === 'cron' ? 'Cron · ' + (detail || '') : source === 'telegram' ? 'Telegram' : source === 'subagent' ? 'Subagent · ' + (detail || '') : 'Main chat' };
  }
  function readMins(chars, lang) { return Math.max(1, Math.round((chars || 0) / (lang === 'zh' ? 400 : 1250))); } // same 400 CJK chars / 220 words per minute as the doc page
  function rowMeta(r) {
    var zh = r.lang === 'zh', parts = [];
    if (r.created_at) {
      var dt = new Date(r.created_at), cy = dt.getFullYear() !== new Date().getFullYear();
      parts.push(dt.toLocaleDateString(zh ? 'zh-CN' : undefined, { month: 'short', day: 'numeric', year: cy ? 'numeric' : undefined }));
    }
    if (r.chars) parts.push(zh ? readMins(r.chars, 'zh') + ' 分钟' : readMins(r.chars, r.lang) + ' min read');
    if (r.maxScroll != null) parts.push(Math.round(r.maxScroll) + '% read');
    if (r.topic) parts.push(r.topic);
    return parts.join(' · ');
  }
  function viewChoice() {
    var q = ''; try { q = new URL(location.href).searchParams.get('view') || ''; } catch (e) { /* old browser */ }
    if (q === 'list' || q === 'shelf') return q;
    try { var s = localStorage.getItem('mds_shelf_view'); if (s === 'list' || s === 'shelf') return s; } catch (e) { /* private mode */ }
    return 'shelf';
  }
  function saveView(v) {
    try { localStorage.setItem('mds_shelf_view', v); } catch (e) { /* private mode */ }
    try { history.replaceState(history.state, '', v === 'list' ? '/shelf?view=list' : '/shelf'); } catch (e) { /* sandboxed */ }
  }
  function fillSnippet(host, text, q) {
    var lower = text.toLowerCase(), needle = q.toLowerCase(), at = 0, i;
    while (needle && (i = lower.indexOf(needle, at)) >= 0) {
      if (i > at) host.appendChild(document.createTextNode(text.slice(at, i)));
      var m = document.createElement('mark'); m.textContent = text.slice(i, i + needle.length); host.appendChild(m);
      at = i + needle.length;
    }
    if (at < text.length) host.appendChild(document.createTextNode(text.slice(at)));
  }
  // Builds the list DOM once; `api` returns {root, show(id), current(), setData(data), count}.
  function buildList(onOpen) {
    var root = el('section', 'ps-list'); root.id = 'ps-list'; root.setAttribute('aria-labelledby', 'ps-list-h');
    var h1 = el('h1', 'ps-sr', 'Library'); h1.id = 'ps-list-h'; root.appendChild(h1);
    var form = el('form', 'ps-tools'); form.setAttribute('role', 'search'); form.addEventListener('submit', function (e) { e.preventDefault(); run(); });
    var qrow = el('div', 'ps-qrow');
    var ql = el('label', 'ps-label ps-qlabel', 'Search'); ql.setAttribute('for', 'ps-q');
    var q = el('input', 'ps-q'); q.id = 'ps-q'; q.type = 'search'; q.placeholder = 'Search your library'; q.autocomplete = 'off'; q.setAttribute('enterkeyhint', 'search');
    var fbtn = el('button', 'ps-label ps-fbtn', 'Filters'); fbtn.type = 'button'; fbtn.setAttribute('aria-expanded', 'false'); fbtn.setAttribute('aria-controls', 'ps-filters');
    qrow.appendChild(ql); qrow.appendChild(q); qrow.appendChild(fbtn); form.appendChild(qrow);
    var fp = el('div', 'ps-filters'); fp.id = 'ps-filters'; fp.hidden = true;
    function field(text, input) { var l = el('label', 'ps-field'); l.appendChild(el('span', 'ps-label', text)); l.appendChild(input); fp.appendChild(l); return input; }
    var selTopic = field('Topic', el('select', 'ps-sel')); selTopic.appendChild(new Option('All topics', ''));
    var selSrc = field('Source', el('select', 'ps-sel')); selSrc.appendChild(new Option('Any source', ''));
    var from = field('From', el('input', 'ps-date')); from.type = 'date';
    var to = field('To', el('input', 'ps-date')); to.type = 'date';
    var clear = el('button', 'ps-label ps-fclear', 'Clear'); clear.type = 'button'; fp.appendChild(clear);
    form.appendChild(fp); root.appendChild(form);
    var status = el('p', 'ps-list-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); root.appendChild(status);
    var body = el('div', 'ps-list-body'); root.appendChild(body);

    var data = null, topicsLoaded = false, seq = 0, timer = 0, curId = '';
    var topicOf = {}; // doc id -> topic label (only docs that sit on a shelf)
    fbtn.addEventListener('click', function () { var open = fp.hidden; fp.hidden = !open; fbtn.setAttribute('aria-expanded', String(open)); });
    clear.addEventListener('click', function () { selTopic.value = ''; selSrc.value = ''; from.value = ''; to.value = ''; run(); });
    [selTopic, selSrc, from, to].forEach(function (x) { x.addEventListener('change', run); });
    q.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(run, 250); });
    q.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && q.value) { e.preventDefault(); q.value = ''; run(); }
      else if (e.key === 'ArrowDown') { var r0 = body.querySelector('.ps-row'); if (r0) { e.preventDefault(); r0.focus(); } }
    });

    function rowEl(r) {
      var li = el('li', 'ps-row-item'), a = el('a', 'ps-row'); a.href = '/v/' + encodeURIComponent(r.id); a.setAttribute('data-id', r.id);
      var t = el('span', 'ps-row-title', r.title || 'Untitled'); if (r.lang) t.lang = r.lang; a.appendChild(t);
      var m = rowMeta(r); if (m) a.appendChild(el('span', 'ps-row-meta', m));
      if (r.snippet != null) { var sn = el('span', 'ps-row-snip'); fillSnippet(sn, r.snippet, r.q || ''); a.appendChild(sn); }
      a.addEventListener('focus', function () { curId = r.id; });
      a.addEventListener('click', function (e) { if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) onOpen(r.id); });
      li.appendChild(a); return li;
    }
    function section(title, count, rows, href) {
      var sec = el('section', 'ps-sec'); var h = el('h2', 'ps-label ps-sec-h'); h.appendChild(document.createTextNode(title));
      if (count != null) h.appendChild(el('span', 'ps-sec-n', ' · ' + count));
      if (href) { var o = el('a', 'ps-sec-open', 'Open shelf →'); o.href = href; h.appendChild(o); }
      sec.appendChild(h);
      var ol = el('ol', 'ps-rows'); rows.forEach(function (r) { ol.appendChild(rowEl(r)); }); sec.appendChild(ol); return sec;
    }
    function keep(r) {
      if (selSrc.value && parseOriginJob(r.origin).job !== selSrc.value) return false;
      var day = r.created_at ? String(r.created_at).slice(0, 10) : '';
      if (from.value && day < from.value) return false;
      if (to.value && day > to.value) return false;
      return true;
    }
    function norm(x, extra) {
      var c = (data.covers || {})[x.id] || {};
      return Object.assign({ id: x.id, title: x.title, lang: x.lang || '', created_at: x.created_at, origin: x.origin, chars: c.chars || 0, topic: topicOf[x.id] || '' }, extra || {});
    }
    function filtered() { return !!(selTopic.value || selSrc.value || from.value || to.value); }
    function renderBrowse() {
      body.textContent = ''; var shown = 0;
      var frag = document.createDocumentFragment();
      if (!selTopic.value && data.continueReading && data.continueReading.length) {
        var cr = data.continueReading.map(function (x) { return norm(x, { maxScroll: x.maxScroll }); }).filter(keep);
        if (cr.length) { frag.appendChild(section('Continue reading', null, cr)); shown += cr.length; }
      }
      var recent = (data.recent || []).map(function (x) { return norm(x); }).filter(keep);
      if (!selTopic.value && recent.length) { frag.appendChild(section('Recent', null, recent)); shown += recent.length; }
      (data.shelves || []).forEach(function (s) {
        if (selTopic.value && s.slug !== selTopic.value) return;
        var rows = (s.docs || []).map(function (x) { return norm(x, { topic: s.label }); }).filter(keep);
        if (rows.length) { frag.appendChild(section(s.label, s.count, rows, '/topic/' + encodeURIComponent(s.slug))); shown += rows.length; }
      });
      var total = data.totalDocs || 0;
      body.appendChild(frag);
      if (!shown) status.textContent = filtered() ? 'No documents match these filters.' : 'Nothing published yet.';
      else status.textContent = filtered() ? shown + (shown === 1 ? ' document' : ' documents') + ' (filtered)' : (total || shown) + ' documents';
      markCurrent();
    }
    function run() {
      var query = q.value.trim(), my = ++seq;
      if (!data) return;
      if (!query) { renderBrowse(); return; }
      var qs = 'q=' + encodeURIComponent(query) + '&limit=30';
      if (selTopic.value) qs += '&topic=' + encodeURIComponent(selTopic.value);
      if (selSrc.value) qs += '&agent=' + encodeURIComponent(selSrc.value);
      if (from.value) qs += '&date_from=' + encodeURIComponent(from.value);
      if (to.value) qs += '&date_to=' + encodeURIComponent(to.value);
      status.textContent = 'Searching…';
      api('/api/doc?action=search&' + qs).then(function (res) {
        if (my !== seq) return;
        var results = res.results || [], sem = results.filter(function (x) { return x.semantic; }).length, exact = results.length - sem;
        body.textContent = '';
        if (results.length) body.appendChild(section('Results', null, results.map(function (x) { return { id: x.id, title: x.title, lang: x.lang || '', created_at: x.created_at, snippet: x.snippet || '', q: query }; })));
        status.textContent = results.length
          ? (exact ? exact + (exact === 1 ? ' result' : ' results') : '0 exact matches') + (sem ? ', ' + sem + ' more by meaning' : '') + (res.filtered ? ' (filtered)' : '')
          : 'No matches for “' + query + '”' + (res.filtered ? ' with these filters' : '');
      }).catch(function (e) { if (my === seq) status.textContent = 'Search failed: ' + e.message; });
    }
    function markCurrent() {
      var rows = body.querySelectorAll('.ps-row');
      Array.prototype.forEach.call(rows, function (a) { var on = !!curId && a.getAttribute('data-id') === curId; a.classList.toggle('is-current', on); if (on) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
    }
    function rowFor(id) { var rows = body.querySelectorAll('.ps-row'); for (var i = 0; i < rows.length; i++) if (rows[i].getAttribute('data-id') === id) return rows[i]; return null; }
    function loadTopics() {
      if (topicsLoaded) return; topicsLoaded = true;
      api('/api/doc?action=topics').then(function (r) {
        (r.topics || []).forEach(function (t) { selTopic.appendChild(new Option(t.label + ' (' + t.count + ')', t.slug)); });
      }).catch(function () { topicsLoaded = false; });
    }
    root.addEventListener('keydown', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('.ps-row') : null;
      if (!a || e.metaKey || e.ctrlKey || e.altKey) return;
      var rows = Array.prototype.slice.call(body.querySelectorAll('.ps-row')), i = rows.indexOf(a);
      if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); if (rows[i + 1]) rows[i + 1].focus(); }
      else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); if (i > 0) rows[i - 1].focus(); else q.focus(); }
      else if (e.key === 'Home') { e.preventDefault(); rows[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); rows[rows.length - 1].focus(); }
    });
    return {
      root: root, search: q,
      setData: function (d0) {
        data = d0; topicOf = {};
        (d0.shelves || []).forEach(function (s) { (s.docs || []).forEach(function (x) { if (!topicOf[x.id]) topicOf[x.id] = s.label; }); });
        var seen = {}; selSrc.length = 1;
        (d0.recent || []).concat(d0.continueReading || []).forEach(function (x) { var j = parseOriginJob(x.origin); if (j.job && !seen[j.job]) { seen[j.job] = 1; selSrc.appendChild(new Option(j.label, j.job)); } });
        run();
      },
      activate: loadTopics,
      // The row the reader is at: the last one they focused or were put on, while it is still on screen;
      // otherwise (they scrolled away) the row nearest the middle of the screen.
      current: function () {
        var cur = curId && rowFor(curId);
        if (cur) { var cr = cur.getBoundingClientRect(); if (cr.bottom > 0 && cr.top < window.innerHeight) return curId; }
        var rows = body.querySelectorAll('.ps-row'), mid = window.innerHeight / 2, best = '', bd = 1e9;
        for (var i = 0; i < rows.length; i++) { var r = rows[i].getBoundingClientRect(); var dd = Math.abs(r.top + r.height / 2 - mid); if (dd < bd) { bd = dd; best = rows[i].getAttribute('data-id'); } }
        return best || curId;
      },
      show: function (id) { // scroll to a doc's row (centred) and mark it as the place
        curId = id || curId; markCurrent();
        var a = curId && rowFor(curId); if (!a) return false;
        var r = a.getBoundingClientRect(); window.scrollTo(0, Math.max(0, window.scrollY + r.top - (window.innerHeight / 2 - r.height / 2)));
        return true;
      },
    };
  }

  function initShelf() {
    var main = document.getElementById('shelf'); if (main) main.setAttribute('aria-hidden', 'true');
    var st = stage(), handoff = takeHandoff();
    var view = viewChoice();
    d.setAttribute('data-ps-view', view);
    var count = label('Library'); count.classList.add('ps-count');
    var vt = el('span', 'ps-views'); vt.setAttribute('role', 'group'); vt.setAttribute('aria-label', 'View');
    var bShelf = el('button', 'ps-label ps-vbtn', 'Shelf'), bList = el('button', 'ps-label ps-vbtn', 'List');
    bShelf.type = 'button'; bList.type = 'button'; vt.appendChild(bShelf); vt.appendChild(bList);
    var classic = label('Classic', '/shelf?shell=default'); classic.classList.add('ps-classic'); classic.title = 'Switch to the classic look (it is remembered; Aa → Style brings Press back)';
    var root = el('div', 'ps-shelf'); root.id = 'ps-shelf';
    root.appendChild(bar([count, vt, classic]));
    var strip = el('div', 'ps-strip'), sec = el('span', 'ps-label ps-section', 'Recent');
    strip.appendChild(sec); root.appendChild(strip); root.appendChild(st.root);
    var caption = el('div', 'ps-caption'); var capT = el('span', 'ps-cap-title', ''); var open = el('a', 'ps-label ps-open', 'Enter to open');
    caption.appendChild(el('span', 'ps-cap-mark', '¶')); caption.appendChild(capT); caption.appendChild(open); st.root.appendChild(caption);
    var spacer = el('div', 'ps-scroll'); root.appendChild(spacer);
    var list = buildList(function (id) { setHandoff({ id: id, from: 'list' }); });
    root.appendChild(list.root);
    document.body.insertBefore(root, document.body.firstChild);
    document.body.classList.add('ps-ready');

    var books = [], cur = -1, scene = null, step = isMobile() ? 90 : 120, opening = false, mq = null, itemX = null, stageStarted = false, ready = false;
    function setViewButtons() {
      bShelf.setAttribute('aria-pressed', String(view === 'shelf')); bList.setAttribute('aria-pressed', String(view === 'list'));
      d.setAttribute('data-ps-view', view);
    }
    setViewButtons();
    function indexOf(id) { for (var k = 0; k < books.length; k++) if (books[k].id === id) return k; return -1; }
    function setView(v, opts) {
      if (v === view && !(opts && opts.force)) return;
      var from = view, leaving = ready && from === 'list' ? list.current() : ''; // read the list's place while it is still laid out
      view = v; setViewButtons(); saveView(v);
      if (!ready) return;
      if (v === 'list') {
        list.activate(); list.show(cur >= 0 && books[cur] ? books[cur].id : '');
      } else {
        var i = leaving ? indexOf(leaving) : -1;
        startStage();
        itemX = null;
        if (i >= 0) { cur = -1; window.scrollTo(0, i * step); setFocus(i); placeMarquee(i); }
        else { window.scrollTo(0, Math.max(0, cur) * step); placeMarquee(Math.max(0, cur)); }
        if (scene) scene.wake();
      }
    }
    bShelf.addEventListener('click', function () { setView('shelf'); });
    bList.addEventListener('click', function () { setView('list'); });

    // Marquee position follows the damped focus scalar: transform only, no DOM rebuild.
    function measure() { itemX = []; for (var i = 0; i < mq.items.length; i++) itemX.push(mq.items[i].offsetLeft + mq.items[i].offsetWidth / 2); }
    function placeMarquee(f) {
      if (!mq) return;
      if (!itemX) measure();
      var i0 = Math.max(0, Math.min(itemX.length - 1, Math.floor(f))), i1 = Math.min(itemX.length - 1, i0 + 1), t = f - i0;
      var x = itemX[i0] + (itemX[i1] - itemX[i0]) * t;
      mq.track.style.transform = 'translate3d(' + (mq.root.clientWidth / 2 - x).toFixed(1) + 'px,0,0)';
    }
    function setFocus(i) {
      if (i === cur || !mq) return;
      if (cur >= 0 && mq.items[cur]) { mq.items[cur].classList.remove('is-focus'); mq.items[cur].removeAttribute('aria-current'); }
      cur = i; var bk = books[i];
      mq.items[i].classList.add('is-focus'); mq.items[i].setAttribute('aria-current', 'true');
      capT.textContent = bk.title; if (bk.lang) capT.lang = bk.lang; else capT.removeAttribute('lang');
      open.href = '/v/' + encodeURIComponent(bk.id);
      sec.textContent = bk.section === 'Recent' ? 'Recent' : 'Topic · ' + bk.section;
      setPainting(st, paintingFor(bk.id, bk.backdrop));
    }
    function goTo(i) { window.scrollTo({ top: i * step, behavior: MODE === 'gl' ? 'smooth' : 'auto' }); if (MODE !== 'gl') { setFocus(i); placeMarquee(i); } }
    function openBook(i) {
      if (opening) return; opening = true;
      var bk = books[i];
      setHandoff({ id: bk.id, from: 'shelf' });
      var go = function () { location.href = '/v/' + encodeURIComponent(bk.id); };
      if (scene) { d.classList.add('ps-flying'); scene.flyOut(i, bookStageRect(bk.title)).then(go, go); } else go();
    }
    // Everything the shelf *view* needs beyond the shared data: the 3D (or flat) stage. Built once, the first time the shelf is shown.
    function startStage() {
      if (stageStarted || !books.length) return; stageStarted = true;
      var focus = Math.max(0, cur);
      if (MODE === 'flat') {
        var flat = el('div', 'ps-flat'); st.root.insertBefore(flat, caption);
        books.forEach(function (bk, i) {
          var a = el('a', 'ps-flat-book'); a.href = '/v/' + encodeURIComponent(bk.id); a.setAttribute('aria-label', bk.title);
          a.addEventListener('focus', function () { setFocus(i); placeMarquee(i); });
          flat.appendChild(a);
          coverFor(bk).then(function (cv) { var im = el('img'); im.alt = ''; a.style.setProperty('--ps-spine', shade(cv.jacket[0], -0.1)); im.width = 256; im.height = 384; im.src = cv.front.toDataURL('image/jpeg', 0.86); a.appendChild(im); });
        });
        return;
      }
      loadScene().then(function (S) {
        scene = S.mountShelf({
          canvas: st.canvas, books: books, coverFor: coverFor, start: focus, mobile: isMobile(),
          handoff: handoff && handoff.from === 'book' && books[focus] && handoff.id === books[focus].id ? (handoff.rect || bookStageRect(books[focus].title)) : null,
          target: function () { return window.scrollY / step; },
          onFrame: function (f) { if (view !== 'shelf') return; placeMarquee(f); var i = Math.round(f); if (i !== cur) setFocus(i); },
          onPick: function (i) { if (i === cur) openBook(i); else goTo(i); },
        });
        window.addEventListener('scroll', function () { if (view === 'shelf') scene.wake(); }, { passive: true });
      }).catch(function (e) { stageStarted = true; d.setAttribute('data-shell-mode', 'flat'); if (window.MDShareReportError) window.MDShareReportError(e); });
    }

    api('/api/doc?action=shelf&covers=1').then(function (data) {
      books = booksFrom(data);
      var total = data.totalDocs || books.length;
      count.textContent = 'Library · ' + total;
      list.setData(data);
      if (!books.length) { capT.textContent = 'Nothing published yet.'; open.hidden = true; ready = true; if (view === 'list') list.activate(); return; }
      var focus = 0;
      if (handoff && handoff.id) { var hi = indexOf(handoff.id); if (hi >= 0) focus = hi; }
      mq = marquee(books, function (i) { if (view !== 'shelf') return; if (i === cur) openBook(i); else goTo(i); });
      strip.appendChild(mq.root);
      window.addEventListener('keydown', function (e) {
        if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
        if (view === 'list') {
          if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); list.search.focus(); }
          else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && document.activeElement === document.body) { var rows = list.root.querySelectorAll('.ps-row'); if (rows.length) { e.preventDefault(); rows[e.key === 'ArrowDown' ? 0 : rows.length - 1].focus(); } }
          return;
        }
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); goTo(Math.min(books.length - 1, cur + 1)); }
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); goTo(Math.max(0, cur - 1)); }
        else if (e.key === 'Enter' && document.activeElement === document.body) { e.preventDefault(); openBook(cur); }
      });
      open.addEventListener('click', function (e) { e.preventDefault(); openBook(cur); });
      spacer.style.height = 'calc(100vh + ' + ((books.length - 1) * step) + 'px)';
      function relayout() { itemX = null; step = isMobile() ? 90 : 120; spacer.style.height = 'calc(100vh + ' + ((books.length - 1) * step) + 'px)'; if (view === 'shelf') placeMarquee(scene ? scene.focus() : cur); }
      window.addEventListener('resize', relayout);
      if (MODE === 'flat') window.addEventListener('scroll', function () { if (view !== 'shelf') return; var i = Math.max(0, Math.min(books.length - 1, Math.round(window.scrollY / step))); setFocus(i); placeMarquee(i); }, { passive: true });
      ready = true;
      if (view === 'list') {
        cur = -1; setFocus(focus); // painting + caption ready for when the reader flips to the shelf
        list.activate();
        if (handoff && handoff.id) list.show(handoff.id);
      } else {
        setFocus(focus); placeMarquee(focus);
        if (focus) window.scrollTo(0, focus * step);
        startStage();
      }
    }).catch(function () { capT.textContent = 'Could not load your library.'; open.hidden = true; list.root.querySelector('.ps-list-status').textContent = 'Could not load your library.'; });
  }
  // Where the book page's stage will be (same CSS: skins-press-shell.css, the stacked book page), in
// viewport px. Phones and laptops share the order bar -> title band -> stage; the band's height
// depends on how the title wraps, so it is estimated from the title (the flight only needs to land
// close; the real rect is handed back when you leave a book page).
  function bookStageRect(title) {
    var vw = window.innerWidth, vh = window.innerHeight, barH = 44, pad = 10;
    if (isMobile()) return { x: pad, y: barH + 104, w: vw - pad * 2, h: Math.round(vh * 0.56) };
    var t = String(title || ''), cjk = isCjk(t);
    var px = cjk ? Math.max(30, Math.min(46, vw * 0.031)) : Math.max(40, Math.min(64, vw * 0.042));
    var lineW = Math.min(vw - 40, px * (cjk ? 26 : 24));
    var lines = Math.max(1, Math.min(3, Math.ceil((t.length * px * (cjk ? 1 : 0.5)) / lineW)));
    var strip = 14 + 13 + 14 + Math.round(lines * px * (cjk ? 1.28 : 1.04)) + 26 + 1;
    return { x: pad, y: barH + strip + 10, w: vw - pad * 2, h: Math.round(Math.max(360, Math.min(600, vh * 0.56))) };
  }

  // ---------- Book page ----------
  function initBook() {
    var D = window.MDShareState || {};
    var md = String(D.content || '');
    var fm = /^---[ \t]*\r?\n([\s\S]{0,600}?)\r?\n---/.exec(md), meta = {};
    if (fm) fm[1].split(/\r?\n/).forEach(function (l) { var kv = /^\s*([a-zA-Z]+)\s*:\s*([\w-]+)\s*$/.exec(l); if (kv) meta[kv[1]] = kv[2]; });
    var body = fm ? md.slice(fm[0].length) : md;
    var book = {
      id: D.id || 'doc', title: D.title || (document.title || '').replace(/ — mdshare$/, ''), lang: D.lang || (isCjk(D.title) ? 'zh' : ''),
      chars: body.length, topic: '', cover: meta.cover ? '/api/media/' + meta.cover : '', // explicit `cover:` only (topics.js docCoverInfo)
      backdrop: meta.backdrop || '',
    };
    var owner = !!D.authed, handoff = takeHandoff();
    if (handoff && handoff.id !== book.id) handoff = null;
    var p = paintingFor(book.id, book.backdrop);
    d.style.setProperty('--ps-tint', tintFor(book.id));
    d.setAttribute('data-ps-cover', book.cover ? 'art' : 'procedural');
    var st = stage();
    var right = [];
    if (!owner) right.push(label('Shared document'));
    var strip = el('div', 'ps-strip');
    strip.appendChild(label(owner ? 'Library' : 'mdshare'));
    var mqHost = el('nav', 'ps-marquee'); mqHost.setAttribute('aria-label', 'Library');
    var single = el('div', 'ps-mq-track'), a0 = el('span', 'ps-mq-item is-focus'), t0 = el('span', 'ps-mq-title', book.title);
    if (book.lang) t0.lang = book.lang;
    var cjkTitle = book.lang === 'zh' || isCjk(book.title);
    if (cjkTitle) t0.setAttribute('data-ps-cjk', ''); // laptop title sizing (skins-press-shell.css); phones read :lang
    a0.appendChild(t0); single.appendChild(a0); mqHost.appendChild(single); strip.appendChild(mqHost);
    mqHost.setAttribute('data-ps-title', '');
    var grid = el('div', 'ps-book'); grid.id = 'ps-book';
    var col = el('div', 'ps-col');
    var head = el('div', 'ps-col-head');
    if (owner) {
      var esc = el('a', 'ps-label ps-esc', isMobile() ? '← Shelf' : '← Esc to shelf'); esc.href = '/shelf';
      esc.addEventListener('click', function (e) { if (!e.metaKey && !e.ctrlKey) { e.preventDefault(); back(); } });
      head.appendChild(esc);
    }
    var by = D.agentLabel ? String(D.agentLabel) : 'mdshare';
    head.appendChild(el('p', 'ps-kicker', 'Document · ' + by.slice(0, 24)));
    col.appendChild(head);
    var hdr = document.querySelector('.app-header'), layout = document.querySelector('.doc-layout');
    if (hdr) col.insertBefore(hdr, head);
    if (layout) col.appendChild(layout);
    grid.appendChild(st.root); grid.appendChild(col);
    if (book.lang === 'zh' || (!book.lang && isCjk(book.title))) col.lang = 'zh'; // CJK: no synthetic italic (:lang(zh) rules)
    d.style.setProperty('--ps-byline', JSON.stringify('by ' + by));
    var caption = el('div', 'ps-caption'); caption.appendChild(el('span', 'ps-cap-mark', '¶')); var ct = el('span', 'ps-cap-title', book.title); if (book.lang) ct.lang = book.lang; caption.appendChild(ct); st.root.appendChild(caption);
    var flat = el('div', 'ps-flat ps-flat-one'); st.root.insertBefore(flat, caption);
    var root = document.createDocumentFragment();
    root.appendChild(bar(right)); root.appendChild(strip); root.appendChild(grid);
    var progress = document.querySelector('.progress');
    document.body.insertBefore(root, progress ? progress.nextSibling : document.body.firstChild);
    document.body.classList.add('ps-ready');
    phrase(t0);
    foldPills();
    setPainting(st, p);
    if (handoff) d.classList.add('ps-arrived');

    var scene = null;
    // The flat book shows at once (also the WebGL book's stand-in until its first frame).
    coverFor(book).then(function (cv) {
      var img = el('img', 'ps-flat-cover'); img.alt = ''; img.width = 256; img.height = 384; img.style.setProperty('--ps-spine', shade(cv.jacket[0], -0.1)); img.src = cv.front.toDataURL('image/jpeg', 0.88); flat.appendChild(img);
    });
    if (MODE === 'gl') {
      loadScene().then(function (S) {
        scene = S.mountBook({
          canvas: st.canvas, book: book, coverFor: coverFor, mobile: isMobile(), arrived: !!handoff,
          scroll: function () { var h = document.documentElement.scrollHeight - window.innerHeight; return h > 0 ? window.scrollY / h : 0; },
          onFirstFrame: function () { d.classList.add('ps-gl-live'); },
        });
        window.addEventListener('scroll', function () { scene.wake(); }, { passive: true });
      }).catch(function (e) { d.setAttribute('data-shell-mode', 'flat'); if (window.MDShareReportError) window.MDShareReportError(e); });
    }
    function back() {
      // Hand the shelf the stage's real position so the book flies back from where it is drawn
      // (only while the stage is on screen; scrolled away, the shelf uses its estimate).
      var sr = st.root.getBoundingClientRect(), rect = sr.bottom > 40 && sr.top < window.innerHeight - 40 ? { x: Math.round(sr.left), y: Math.round(sr.top), w: Math.round(sr.width), h: Math.round(sr.height) } : null;
      setHandoff({ id: book.id, from: 'book', rect: rect });
      var go = function () { location.href = '/shelf'; };
      // The fly-out is drawn on the stage's canvas, and the render loop sleeps while the stage is
      // off-screen; since the stage scrolls away on every width, only animate when it is in view,
      // otherwise the promise would never settle and Escape / "to shelf" would do nothing.
      if (scene && rect) { d.classList.add('ps-leaving'); scene.flyOut().then(go, go); } else go();
    }
    if (owner) {
      document.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        var t = e.target; if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
        // Capture phase: this runs BEFORE a popover/menu's own Escape closer, so an Escape that
        // closes something is never also read as "back to the shelf".
        if (document.querySelector('.popover.open, .popover[open], dialog[open], .editor.open, #fb-bar:not([hidden]), .modes-menu.show, .rm-panel, #restyle-panel:not([hidden])')) return;
        back();
      }, true);
      // The library marquee (same titles as the shelf), fetched after the page is idle. Only the
      // focused title shows on the book page (phones since 2026-12-10, every width since
      // 2026-12-16); the fetched item keeps the phone title Riley approved, so this stays.
      var idle = window.requestIdleCallback || function (f) { return setTimeout(f, 600); };
      idle(function () {
        api('/api/doc?action=shelf').then(function (data) {
          var books = booksFrom(data); var me = -1;
          for (var i = 0; i < books.length; i++) if (books[i].id === book.id) me = i;
          if (me < 0) { books.unshift(book); me = 0; }
          var mq = marquee(books, null);
          mq.items[me].classList.add('is-focus'); mq.items[me].setAttribute('aria-current', 'page');
          var mt = mq.items[me].querySelector('.ps-mq-title'); if (cjkTitle) mt.setAttribute('data-ps-cjk', '');
          strip.replaceChild(mq.root, mqHost); mq.root.setAttribute('data-ps-title', ''); phrase(mt);
          var it = mq.items[me]; mq.track.style.transform = 'translate3d(' + (mq.root.clientWidth / 2 - (it.offsetLeft + it.offsetWidth / 2)).toFixed(1) + 'px,0,0)';
        }).catch(function () { /* keep the single-title strip */ });
      });
    }
  }

  window.MDSPress = { PAINTINGS: PAINTINGS, TINTS: TINTS, JACKETS: JACKETS, hash: hash, paintingFor: paintingFor, tintFor: tintFor, drawCover: drawCover, mode: MODE, BASE_TINT: BASE_TINT };
  if (PAGE === 'shelf') initShelf();
  else if (PAGE === 'doc') initBook();
})();
