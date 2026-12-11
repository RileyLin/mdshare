/* mdshare "blocks" library, phase 1 (2026-12-08, projects/mdshare/blocks-2026-12-08) — native
 * custom elements for the 3 showcase blocks (:::scrolly, :::stat, :::before-after). React is
 * explicitly NOT used here (Riley's approval: no React rewrite; a future COMPLEX block may use
 * React only as an island inside its own custom element — none of these 3 need it).
 *
 * SAME ENGINE, NO DUPLICATE SANITIZER: public/assets/render.js's enhance() calls
 * `window.MDShareBlocks.build(root)` right after buildDirectives() runs — at that point `root`'s
 * entire subtree has ALREADY been through DOMPurify once (render.js's own toHtml()). Every
 * function below only MOVES or WRAPS existing DOM nodes (appendChild/insertBefore/replaceWith) —
 * never `.innerHTML = someString` with anything derived from document content. A value that IS
 * rendered as text (a stat's count-up frames, a before-after position) is always written with
 * `.textContent` or a numeric CSS custom property, never `.innerHTML`.
 *
 * Lazy hydration: one shared IntersectionObserver (`io` below) hydrates a block the first time it
 * nears the viewport, and pauses/resumes its own per-block work (a step tracker, a drag listener
 * doesn't need pausing, a count-up loop already finishes once) as it leaves/re-enters.
 *
 * Motion: reads the LIVE document state every time (never cached at module load) so a reader's
 * mid-session Aa-panel change is picked up by any block that hasn't hydrated yet:
 *   - `html.motion-ok` absent (reader's Motion switch is off, or prefers-reduced-motion, or no
 *     IntersectionObserver) -> no entrance animation, no count-up, final values shown instantly.
 *   - `html.motion-ok` present, `html[data-motion-level="calm"]` -> shorter/simpler choreography.
 *   - `html.motion-ok` present, no data-motion-level (the default, "lively") -> full choreography.
 * This is INDEPENDENT of render.js's own generic top-level reveal (.rv/.rv-group), which still
 * applies to these blocks too, since each one stays a normal child of #content.
 */
(function () {
  'use strict';

  function motionOk() {
    return document.documentElement.classList.contains('motion-ok');
  }
  function motionCalm() {
    return document.documentElement.getAttribute('data-motion-level') === 'calm';
  }
  // 0 = off/no-motion (instant), 1 = calm (quick, no overshoot), 2 = lively (full choreography).
  function motionTier() {
    if (!motionOk()) return 0;
    return motionCalm() ? 1 : 2;
  }

  // ---------- shared lazy-hydration registry ----------
  // A block element gets exactly one hydrate() call (the first time it nears the viewport) and
  // any number of pause()/resume() calls after that as it leaves/re-enters. Without
  // IntersectionObserver support at all, every block hydrates immediately and is simply never
  // paused — degrading to "always on" rather than never working.
  var io = null;
  function registry() {
    if (io || !('IntersectionObserver' in window)) return io;
    io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        var el = entry.target;
        if (entry.isIntersecting) {
          if (!el.__mdsHydrated) { el.__mdsHydrated = true; if (typeof el.hydrate === 'function') el.hydrate(); }
          else if (typeof el.resume === 'function') el.resume();
        } else if (el.__mdsHydrated && typeof el.pause === 'function') {
          el.pause();
        }
      });
    }, { rootMargin: '200px 0px' });
    return io;
  }
  function registerLazy(el) {
    var reg = registry();
    if (reg) { reg.observe(el); return; }
    el.__mdsHydrated = true;
    if (typeof el.hydrate === 'function') el.hydrate();
  }
  function unregisterLazy(el) {
    if (io) io.unobserve(el);
  }

  // Groups a directive box's children into sections, one per H2–H4 heading (or one leading,
  // heading-less section) — the SAME grouping public/assets/render.js's own splitBySubheads()
  // uses for :::compare/:::cards/:::tabs, re-derived here (not shared: render.js's copy is a
  // private closure with no export) so :::scrolly/:::before-after need no new markdown-level
  // parsing of their own.
  function splitSections(box) {
    var sections = [], cur = null;
    Array.prototype.forEach.call(box.childNodes, function (c) {
      if (c.nodeType === 1 && /^H[2-4]$/.test(c.tagName)) {
        cur = { title: c.textContent.trim(), head: c, nodes: [] };
        sections.push(cur);
      } else if (c.nodeType === 1 || (c.nodeType === 3 && c.textContent.trim())) {
        if (!cur) { cur = { title: '', head: null, nodes: [] }; sections.push(cur); }
        cur.nodes.push(c);
      }
    });
    return sections;
  }

  // ======================================================================
  // :::scrolly — a sticky media/diagram pane with steps that scroll past.
  // ======================================================================
  function defineScrolly() {
    if (customElements.get('mdshare-scrolly')) return;
    customElements.define('mdshare-scrolly', class extends HTMLElement {
      connectedCallback() { registerLazy(this); }
      disconnectedCallback() { this.pause(); unregisterLazy(this); }
      hydrate() {
        var steps = Array.prototype.slice.call(this.querySelectorAll(':scope > .mds-steps > .mds-step'));
        var layers = Array.prototype.slice.call(this.querySelectorAll(':scope > .mds-sticky > .mds-media'));
        var indItems = Array.prototype.slice.call(this.querySelectorAll(':scope > .mds-sticky > .mds-step-ind > i'));
        if (!steps.length) return;
        var active = -1;
        var setActive = function (i) {
          if (i === active) return;
          active = i;
          steps.forEach(function (s, j) { s.classList.toggle('is-active', j === i); });
          indItems.forEach(function (el, j) { el.classList.toggle('on', j === i); });
          // Layer 0 is the lead/default media; layer k (1..N) is step (k-1)'s OWN image, when it
          // has one. The step a reader is on shows its own image if it has one, otherwise
          // whichever image is still the most recently shown one (an earlier step's own image, or
          // the lead) stays visible — never an empty box just because THIS step didn't supply a
          // new picture.
          var want = 0;
          for (var k = i + 1; k >= 1; k--) { if (layers[k] && layers[k].children.length) { want = k; break; } }
          layers.forEach(function (l, j) { l.classList.toggle('is-shown', j === want); });
        };
        setActive(0);
        this.__stepIO = new IntersectionObserver(function (entries) {
          var best = null, bestDist = Infinity;
          entries.forEach(function (e) {
            if (!e.isIntersecting) return;
            var dist = Math.abs(e.boundingClientRect.top + e.boundingClientRect.height / 2 - (window.innerHeight || 0) / 2);
            if (dist < bestDist) { bestDist = dist; best = e.target; }
          });
          if (best) setActive(steps.indexOf(best));
        }, { rootMargin: '-40% 0px -40% 0px', threshold: 0 });
        steps.forEach(function (s) { this.__stepIO.observe(s); }, this);
      }
      pause() { if (this.__stepIO) this.__stepIO.disconnect(); }
      resume() { this.hydrate(); }
    });
  }

  function buildMediaLayer(nodes) {
    var layer = document.createElement('div');
    layer.className = 'mds-media';
    nodes.forEach(function (n) { layer.appendChild(n); });
    return layer;
  }

  // A step "owns" an image when its first real node is a lone <img> or a <p> that contains
  // nothing but an <img> — that node is MOVED (not cloned) into its own sticky media layer, so it
  // never shows twice.
  function extractStepImage(sec) {
    for (var i = 0; i < sec.nodes.length; i++) {
      var n = sec.nodes[i];
      if (n.nodeType !== 1) continue;
      if (n.tagName === 'IMG') { sec.nodes.splice(i, 1); return n; }
      if (n.tagName === 'P' && n.children.length === 1 && n.firstElementChild.tagName === 'IMG') {
        var img = n.firstElementChild;
        sec.nodes.splice(i, 1);
        return img;
      }
    }
    return null;
  }

  function upgradeScrolly(box) {
    var sections = splitSections(box);
    var lead = (sections.length && !sections[0].title) ? sections.shift() : null;
    // Malformed (fewer than 2 real steps): leave the box exactly as render.js's generic
    // unhandled-directive path already left it — a plain, fully readable div. Never a blank or
    // half-built custom element.
    if (sections.length < 2) return;
    var el = document.createElement('mdshare-scrolly');
    var arg = box.getAttribute('data-arg');
    if (arg) el.setAttribute('data-arg', arg);
    var sticky = document.createElement('div');
    sticky.className = 'mds-sticky';
    sticky.setAttribute('aria-hidden', 'true');
    sticky.appendChild(buildMediaLayer(lead ? lead.nodes : []));
    var list = document.createElement('ol');
    list.className = 'mds-steps';
    sections.forEach(function (sec) {
      var img = extractStepImage(sec);
      sticky.appendChild(buildMediaLayer(img ? [img] : []));
      var li = document.createElement('li');
      li.className = 'mds-step';
      if (sec.head) { sec.head.classList.add('mds-step-title'); li.appendChild(sec.head); }
      sec.nodes.forEach(function (n) { li.appendChild(n); });
      list.appendChild(li);
    });
    // Step indicator (fix #3): "1 / N" per step, separated by a middle dot, the current one
    // highlighted by setActive() above -- built with textContent only (sec.title is never
    // trusted as markup), aria-hidden since steps.length/active are already readable through the
    // ordinary DOM the `ol.mds-steps`/`.is-active` already exposes to assistive tech.
    var ind = document.createElement('div');
    ind.className = 'mds-step-ind';
    ind.setAttribute('aria-hidden', 'true');
    sections.forEach(function (sec, i) {
      if (i) { var sep = document.createElement('s'); sep.textContent = '\u00b7'; ind.appendChild(sep); }
      var item = document.createElement('i');
      item.textContent = (i + 1) + '/' + sections.length;
      ind.appendChild(item);
    });
    sticky.appendChild(ind);
    el.appendChild(sticky);
    el.appendChild(list);
    box.replaceWith(el);
  }

  // ======================================================================
  // :::stat — big numbers that count up when scrolled into view.
  // ======================================================================
  // Same "value (comma?) (decimals?) + prefix/suffix" shape render.js's own :::stats countUp()
  // parses — re-derived (not shared, same reasoning as splitSections above) since blocks.js is a
  // deliberately separate layer with its own custom element and its own, longer/showier timing.
  function countableValue(text) {
    var m = /^(\D*?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(\D*)$/.exec(text);
    if (!m || /[A-Za-z]$/.test(m[1])) return null;
    var target = parseFloat(m[2].replace(/,/g, '') + (m[3] || ''));
    if (!(target > 0)) return null;
    return { pre: m[1], post: m[4], target: target, decimals: m[3] ? m[3].length - 1 : 0, comma: m[2].indexOf(',') > -1 };
  }
  function formatCounted(c, x) {
    var s = x.toFixed(c.decimals);
    if (c.comma) { var p = s.split('.'); p[0] = p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ','); s = p.join('.'); }
    return c.pre + s + c.post;
  }
  var STAT_MS = { 1: 420, 2: 1000 }; // tier -> animation duration; tier 0 (off) never animates.
  function countUpOnce(counterEl) {
    if (counterEl.__counted) return;
    counterEl.__counted = true;
    var text = counterEl.textContent, c = countableValue(text), tier = motionTier();
    if (!c || tier === 0) return; // not a clean single number, or motion is off: leave the final text as-is.
    var ms = STAT_MS[tier], t0 = null;
    function step(ts) {
      if (t0 === null) t0 = ts;
      var k = Math.min(1, (ts - t0) / ms);
      counterEl.textContent = formatCounted(c, c.target * (1 - Math.pow(1 - k, 3)));
      if (k < 1) requestAnimationFrame(step);
      else counterEl.textContent = text; // end exactly on the author's original text.
    }
    counterEl.textContent = formatCounted(c, 0);
    requestAnimationFrame(step);
  }

  function defineStatRow() {
    if (customElements.get('mdshare-stat-row')) return;
    customElements.define('mdshare-stat-row', class extends HTMLElement {
      connectedCallback() { registerLazy(this); }
      disconnectedCallback() { unregisterLazy(this); }
      hydrate() {
        var counters = Array.prototype.slice.call(this.querySelectorAll(':scope > .mds-stat > .mds-value > .mds-count'));
        counters.forEach(countUpOnce);
      }
      // A count-up runs once and finishes on its own; nothing to pause while off-screen, and
      // re-entering never re-triggers it (matches the existing :::stats count-up's own
      // "data-counted" one-shot rule).
      pause() {}
      resume() {}
    });
  }

  function upgradeStat(box) {
    var raws = Array.prototype.slice.call(box.querySelectorAll(':scope > .md-stat-raw'));
    if (!raws.length) return;
    var el = document.createElement('mdshare-stat-row');
    var arg = box.getAttribute('data-arg');
    if (arg) el.setAttribute('data-arg', arg);
    raws.forEach(function (raw, i) {
      var item = document.createElement('div');
      item.className = 'mds-stat';
      if (raw.classList.contains('up')) item.classList.add('up');
      else if (raw.classList.contains('down')) item.classList.add('down');
      else if (raw.classList.contains('accent')) item.classList.add('accent');
      item.style.setProperty('--mds-i', String(i));
      var valueEl = raw.querySelector('.md-stat-value');
      var labelEl = raw.querySelector('.md-stat-label');
      var deltaEl = raw.querySelector('.md-stat-delta');
      var sourceEl = raw.querySelector('.md-stat-source');
      var v = document.createElement('div');
      v.className = 'mds-value';
      var count = document.createElement('span');
      count.className = 'mds-count';
      count.textContent = valueEl ? valueEl.textContent : raw.textContent.trim();
      v.appendChild(count);
      if (deltaEl) { deltaEl.className = 'mds-delta'; v.appendChild(deltaEl); }
      item.appendChild(v);
      if (labelEl) { labelEl.className = 'mds-label'; item.appendChild(labelEl); }
      if (sourceEl) { sourceEl.className = 'mds-source'; item.appendChild(sourceEl); }
      el.appendChild(item);
    });
    box.replaceWith(el);
  }

  // ======================================================================
  // :::before-after — a draggable divider comparing two panes.
  // ======================================================================
  function clampPct(x) { return Math.max(0, Math.min(100, x)); }

  function defineBeforeAfter() {
    if (customElements.get('mdshare-before-after')) return;
    customElements.define('mdshare-before-after', class extends HTMLElement {
      connectedCallback() { registerLazy(this); }
      disconnectedCallback() { unregisterLazy(this); }
      hydrate() {
        var el = this, handle = el.querySelector(':scope > .mds-ba-handle');
        if (!handle) return;
        var set = function (pct) {
          pct = clampPct(pct);
          el.style.setProperty('--mds-ba-pos', pct + '%');
          handle.setAttribute('aria-valuenow', String(Math.round(pct)));
        };
        set(parseFloat(el.getAttribute('data-start')) || 50);
        var dragging = false;
        function posFromClientX(clientX) {
          var r = el.getBoundingClientRect();
          return ((clientX - r.left) / (r.width || 1)) * 100;
        }
        function onMove(e) {
          if (!dragging) return;
          var x = 'touches' in e ? e.touches[0].clientX : e.clientX;
          set(posFromClientX(x));
          e.preventDefault();
        }
        function onUp() {
          dragging = false;
          document.removeEventListener('pointermove', onMove);
          document.removeEventListener('pointerup', onUp);
        }
        handle.addEventListener('pointerdown', function (e) {
          dragging = true;
          handle.focus();
          document.addEventListener('pointermove', onMove);
          document.addEventListener('pointerup', onUp);
          e.preventDefault();
        });
        el.addEventListener('pointerdown', function (e) {
          if (e.target === handle) return;
          set(posFromClientX(e.clientX));
        });
        handle.addEventListener('keydown', function (e) {
          var cur = parseFloat(getComputedStyle(el).getPropertyValue('--mds-ba-pos')) || 50;
          if (e.key === 'ArrowLeft') { set(cur - 5); e.preventDefault(); }
          else if (e.key === 'ArrowRight') { set(cur + 5); e.preventDefault(); }
          else if (e.key === 'Home') { set(0); e.preventDefault(); }
          else if (e.key === 'End') { set(100); e.preventDefault(); }
        });
        el.__mdsBaSet = set;
      }
      pause() {}
      resume() {}
    });
  }

  function upgradeBeforeAfter(box) {
    var sections = splitSections(box);
    // Malformed (not exactly 2 titled sections): leave the readable plain div in place.
    if (sections.length !== 2 || !sections[0].title || !sections[1].title) return;
    var el = document.createElement('mdshare-before-after');
    el.setAttribute('data-start', '50');
    var paneA = document.createElement('div'); paneA.className = 'mds-ba-pane mds-ba-a';
    var labelA = document.createElement('div'); labelA.className = 'mds-ba-label mds-ba-label-a'; labelA.textContent = sections[0].title;
    var bodyA = document.createElement('div'); bodyA.className = 'mds-ba-body';
    sections[0].nodes.forEach(function (n) { bodyA.appendChild(n); });
    paneA.appendChild(labelA); paneA.appendChild(bodyA);

    var paneB = document.createElement('div'); paneB.className = 'mds-ba-pane mds-ba-b';
    var labelB = document.createElement('div'); labelB.className = 'mds-ba-label mds-ba-label-b'; labelB.textContent = sections[1].title;
    var bodyB = document.createElement('div'); bodyB.className = 'mds-ba-body';
    sections[1].nodes.forEach(function (n) { bodyB.appendChild(n); });
    paneB.appendChild(labelB); paneB.appendChild(bodyB);

    var handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'mds-ba-handle';
    handle.setAttribute('role', 'slider');
    handle.setAttribute('aria-label', sections[0].title + ' / ' + sections[1].title);
    handle.setAttribute('aria-valuemin', '0');
    handle.setAttribute('aria-valuemax', '100');
    handle.setAttribute('aria-valuenow', '50');
    handle.innerHTML = '<span aria-hidden="true">↔</span>';

    el.appendChild(paneA);
    el.appendChild(paneB);
    el.appendChild(handle);
    box.replaceWith(el);
  }

  // ======================================================================
  // :::gallery — a responsive grid of images with a tap-to-enlarge lightbox.
  // ======================================================================
  // render.js's generic directive handling already left this box as plain, fully-sanitized
  // markdown (one or more `![caption](media:<id>)` images, each already rewritten to a real
  // `/api/media/<id>` <img> by render.js's own image() renderer override) — this just REGROUPS
  // the existing <img> nodes (alt text becomes the caption) into a grid + an overlay viewer.
  function defineGallery() {
    if (customElements.get('mdshare-gallery')) return;
    customElements.define('mdshare-gallery', class extends HTMLElement {
      connectedCallback() { registerLazy(this); }
      disconnectedCallback() { unregisterLazy(this); this.closeLightbox(); }
      hydrate() { /* a grid of <img> needs no hydration work of its own; lazy-loading is the
                    browser's native loading="lazy" on each <img>, already set by render.js. */ }
      pause() {}
      resume() {}
      openLightbox(index) {
        var items = this.__items;
        if (!items || !items.length) return;
        index = ((index % items.length) + items.length) % items.length;
        this.__index = index;
        if (this.__box) { this.__updateLightbox(); return; }
        var self = this;
        var box = document.createElement('div');
        box.className = 'mds-gallery-lightbox';
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-modal', 'true');
        box.setAttribute('aria-label', 'Image viewer');
        var img = document.createElement('img');
        var cap = document.createElement('div');
        cap.className = 'mds-gallery-lb-caption';
        var prev = document.createElement('button');
        prev.type = 'button'; prev.className = 'mds-gallery-lb-nav mds-gallery-lb-prev'; prev.setAttribute('aria-label', 'Previous image'); prev.innerHTML = '<span aria-hidden="true">‹</span>';
        var next = document.createElement('button');
        next.type = 'button'; next.className = 'mds-gallery-lb-nav mds-gallery-lb-next'; next.setAttribute('aria-label', 'Next image'); next.innerHTML = '<span aria-hidden="true">›</span>';
        var close = document.createElement('button');
        close.type = 'button'; close.className = 'mds-gallery-lb-close'; close.setAttribute('aria-label', 'Close'); close.innerHTML = '<span aria-hidden="true">×</span>';
        var figure = document.createElement('div');
        figure.className = 'mds-gallery-lb-figure';
        figure.appendChild(img);
        figure.appendChild(cap);
        box.appendChild(close);
        box.appendChild(prev);
        box.appendChild(figure);
        box.appendChild(next);
        prev.addEventListener('click', function () { self.openLightbox(self.__index - 1); });
        next.addEventListener('click', function () { self.openLightbox(self.__index + 1); });
        close.addEventListener('click', function () { self.closeLightbox(); });
        box.addEventListener('click', function (e) { if (e.target === box) self.closeLightbox(); });
        this.__onKey = function (e) {
          if (e.key === 'Escape') self.closeLightbox();
          else if (e.key === 'ArrowLeft') self.openLightbox(self.__index - 1);
          else if (e.key === 'ArrowRight') self.openLightbox(self.__index + 1);
        };
        document.addEventListener('keydown', this.__onKey);
        // Swipe (touch only): a horizontal drag past a small threshold moves to the next/previous
        // image; a mostly-vertical drag is left alone so the page can still scroll/dismiss.
        var touchStartX = null, touchStartY = null;
        figure.addEventListener('touchstart', function (e) { if (e.touches.length === 1) { touchStartX = e.touches[0].clientX; touchStartY = e.touches[0].clientY; } }, { passive: true });
        figure.addEventListener('touchend', function (e) {
          if (touchStartX === null) return;
          var t = e.changedTouches[0];
          var dx = t.clientX - touchStartX, dy = t.clientY - touchStartY;
          touchStartX = null;
          if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) self.openLightbox(self.__index + (dx < 0 ? 1 : -1));
        }, { passive: true });
        document.body.appendChild(box);
        this.__box = box; this.__img = img; this.__cap = cap;
        this.__prevFocus = document.activeElement;
        this.__updateLightbox();
        close.focus();
      }
      __updateLightbox() {
        var item = this.__items[this.__index];
        this.__img.src = item.src;
        this.__img.alt = item.alt || '';
        this.__cap.textContent = item.alt || '';
        this.__cap.hidden = !item.alt;
      }
      closeLightbox() {
        if (!this.__box) return;
        this.__box.remove();
        this.__box = null;
        if (this.__onKey) { document.removeEventListener('keydown', this.__onKey); this.__onKey = null; }
        if (this.__prevFocus && typeof this.__prevFocus.focus === 'function') this.__prevFocus.focus();
      }
    });
  }

  function upgradeGallery(box) {
    var imgs = Array.prototype.slice.call(box.querySelectorAll('img'));
    if (!imgs.length) return; // malformed (no images at all): leave the plain readable box in place
    var el = document.createElement('mdshare-gallery');
    var items = imgs.map(function (img) { return { src: img.getAttribute('src'), alt: img.getAttribute('alt') || '' }; });
    el.__items = items;
    imgs.forEach(function (img, i) {
      var fig = document.createElement('figure');
      fig.className = 'mds-gallery-item';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mds-gallery-thumb';
      btn.setAttribute('aria-label', (items[i].alt || 'Image ' + (i + 1)) + ' — open larger');
      // The ORIGINAL <img> node is reused (moved, not cloned) so its already-verified src/alt and
      // the browser's own decode/cache for it carry over untouched.
      btn.appendChild(img);
      btn.addEventListener('click', function () { el.openLightbox(i); });
      btn.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.openLightbox(i); } });
      fig.appendChild(btn);
      if (items[i].alt) {
        var figcap = document.createElement('figcaption');
        figcap.className = 'mds-gallery-caption';
        figcap.textContent = items[i].alt;
        fig.appendChild(figcap);
      }
      el.appendChild(fig);
    });
    box.replaceWith(el);
  }

  // ======================================================================
  // :::video — controls/poster/playsinline, reduced-motion-gated autoplay.
  // ======================================================================
  function defineVideo() {
    if (customElements.get('mdshare-video')) return;
    customElements.define('mdshare-video', class extends HTMLElement {
      connectedCallback() { registerLazy(this); }
      disconnectedCallback() { unregisterLazy(this); }
      hydrate() {
        var video = this.querySelector(':scope > video');
        if (!video) return;
        var wantsAutoplay = this.getAttribute('data-flags') === 'autoplay' || (this.getAttribute('data-flags') || '').indexOf('autoplay') !== -1;
        // Reduced motion (OS setting) or the reader's own Motion switch off both win over an
        // author's `autoplay` flag — same precedent as every other auto-playing choreography in
        // this app (blocks.js's own module comment at the top of this file).
        var reduceOk = motionOk() && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (wantsAutoplay && reduceOk) {
          video.muted = true;
          video.loop = true;
          video.autoplay = true;
          video.play().catch(function () { /* autoplay can still be blocked by the browser; controls stay visible either way */ });
        }
      }
      pause() { var v = this.querySelector(':scope > video'); if (v && !v.paused && v.autoplay) v.pause(); }
      resume() { var v = this.querySelector(':scope > video'); if (v && v.autoplay && v.paused) v.play().catch(function () {}); }
    });
  }

  function upgradeVideo(box) {
    var mediaId = box.getAttribute('data-media');
    if (!mediaId) return; // malformed (no recognised media:<id> line): leave the plain readable box in place
    var el = document.createElement('mdshare-video');
    var flags = box.getAttribute('data-flags');
    if (flags) el.setAttribute('data-flags', flags);
    var video = document.createElement('video');
    video.setAttribute('src', '/api/media/' + mediaId);
    video.setAttribute('controls', '');
    video.setAttribute('playsinline', '');
    video.setAttribute('preload', 'metadata'); // shows a real first frame without a separate generated poster image
    var posterId = box.getAttribute('data-poster');
    if (posterId && /^[A-Za-z0-9_-]{1,64}$/.test(posterId)) video.setAttribute('poster', '/api/media/' + posterId); // optional `poster=<media id>` flag
    var caption = box.querySelector('.md-video-caption-raw');
    if (caption) {
      var capId = 'mds-video-cap-' + Math.random().toString(36).slice(2, 9);
      caption.id = capId;
      video.setAttribute('aria-describedby', capId);
    }
    el.appendChild(video);
    if (caption) {
      caption.classList.remove('md-video-caption-raw');
      caption.classList.add('mds-video-caption');
      el.appendChild(caption);
    }
    box.replaceWith(el);
  }


  // ======================================================================
  // :::motion — an animated explainer the READER'S browser plays (motion-block-2026-12-10).
  // The Remotion Player island (public/vendor/motion-island-N.js, ~200 KB gzip) is fetched ONLY
  // here, the first time a :::motion block nears the viewport: pages without the block never
  // request it. The island parses the block's text with the same strict builders as
  // `mdshare-cli video`, reads the live design tokens, plays muted while visible, pauses
  // offscreen, and shows the final frame when motion is off / reduced. render.js already put
  // the caption (real text) and the raw data (<pre>, the no-JS fallback) in the box.
  // ======================================================================
  var MOTION_ISLAND_SRC = '/vendor/motion-island-1.js';
  var motionIslandLoading = null;
  function loadMotionIsland() {
    if (window.MDShareMotionIsland) return Promise.resolve(true);
    if (!motionIslandLoading) {
      motionIslandLoading = new Promise(function (resolve) {
        var s = document.createElement('script');
        s.src = MOTION_ISLAND_SRC;
        s.onload = function () { resolve(!!window.MDShareMotionIsland); };
        s.onerror = function () { resolve(false); };
        document.head.appendChild(s);
      });
    }
    return motionIslandLoading;
  }
  function motionFail(el, why) {
    el.setAttribute('data-state', 'error');
    var mount = el.querySelector(':scope > .mds-motion-mount');
    if (!mount) return;
    while (mount.firstChild) mount.removeChild(mount.firstChild);
    var box = document.createElement('div');
    box.className = 'mds-motion-fallback';
    box.setAttribute('role', 'note');
    var p = document.createElement('p');
    var strong = document.createElement('strong');
    strong.textContent = 'This animation could not be drawn here.';
    p.appendChild(strong);
    p.appendChild(document.createTextNode(why));
    box.appendChild(p);
    if (el.__motionBody) {
      var pre = document.createElement('pre'), code = document.createElement('code');
      code.textContent = el.__motionBody; pre.appendChild(code); box.appendChild(pre);
    }
    mount.appendChild(box);
  }
  function defineMotion() {
    if (customElements.get('mdshare-motion')) return;
    customElements.define('mdshare-motion', class extends HTMLElement {
      connectedCallback() { registerLazy(this); }
      disconnectedCallback() {
        unregisterLazy(this);
        if (this.__motion) { try { this.__motion.unmount(); } catch (e) { /* already gone */ } this.__motion = null; }
      }
      hydrate() {
        var el = this;
        var t0 = performance.now();
        el.setAttribute('data-state', 'loading');
        loadMotionIsland().then(function (ok) {
          if (!el.isConnected) return;
          if (!ok) { motionFail(el, 'The animation player could not be loaded.'); return; }
          var mount = el.querySelector(':scope > .mds-motion-mount');
          if (!mount) return;
          while (mount.firstChild) mount.removeChild(mount.firstChild);
          try {
            el.__motion = window.MDShareMotionIsland.mount(el, mount, { template: el.getAttribute('data-template'), body: el.__motionBody || '', t0: t0 });
          } catch (e) { motionFail(el, 'The animation player failed to start.'); }
        });
      }
      pause() { /* the island pauses itself offscreen (its own 35% visibility observer) */ }
      resume() { /* see pause() */ }
    });
  }

  function upgradeMotion(box, root) {
    var template = box.getAttribute('data-template');
    var pre = box.querySelector(':scope > pre.md-motion-src');
    if (!template || !pre) return; // unknown template: leave the plain, readable box (its own message + the data)
    var body = pre.textContent;
    var from = box.getAttribute('data-from');
    if (from) {
      // `from=mermaid[:N]`: use the document's own N-th ```mermaid block as the flow's data.
      var srcs = [];
      var scope = (root && root.querySelectorAll) ? root : document;
      Array.prototype.forEach.call(scope.querySelectorAll('pre > code.language-mermaid, div.mermaid[data-src]'), function (n) {
        srcs.push(n.tagName === 'CODE' ? n.textContent : (n.getAttribute('data-src') || ''));
      });
      body = srcs[parseInt(from, 10) - 1] || '';
      if (!body) body = '# no ```mermaid block number ' + from + ' in this document';
    }
    var el = document.createElement('mdshare-motion');
    el.setAttribute('data-template', template);
    el.setAttribute('role', 'group');
    el.__motionBody = body;
    var caption = box.querySelector('.md-motion-caption-raw');
    el.setAttribute('aria-label', 'Animated explainer' + (caption && caption.textContent.trim() ? ': ' + caption.textContent.trim().slice(0, 140) : ' (' + template + ')'));
    var mount = document.createElement('div');
    mount.className = 'mds-motion-mount';
    // Until the player is ready (or if it never loads): the data as readable text, never a blank box.
    var ph = document.createElement('pre'); ph.className = 'mds-motion-src'; var phc = document.createElement('code'); phc.textContent = body; ph.appendChild(phc);
    mount.appendChild(ph);
    el.appendChild(mount);
    // The foot row: the caption (real text, like a figure caption) + a slot for the playback control (the island portals into .mds-motion-ctl).
    var foot = document.createElement('div');
    foot.className = 'mds-motion-foot';
    if (caption) {
      var capId = 'mds-motion-cap-' + Math.random().toString(36).slice(2, 9);
      caption.id = capId;
      caption.classList.remove('md-motion-caption-raw');
      caption.classList.add('mds-motion-caption');
      el.setAttribute('aria-describedby', capId);
      foot.appendChild(caption);
    }
    var ctl = document.createElement('div');
    ctl.className = 'mds-motion-ctl';
    foot.appendChild(ctl);
    el.appendChild(foot);
    box.replaceWith(el);
  }

  // ---------- entry point render.js's enhance() calls ----------
  function build(root) {
    defineScrolly();
    defineStatRow();
    defineBeforeAfter();
    defineGallery();
    defineVideo();
    defineMotion();
    if (!root || !root.querySelectorAll) return;
    Array.prototype.slice.call(root.querySelectorAll('.md-dir[data-dir="scrolly"]')).forEach(upgradeScrolly);
    Array.prototype.slice.call(root.querySelectorAll('.md-dir[data-dir="stat"]')).forEach(upgradeStat);
    Array.prototype.slice.call(root.querySelectorAll('.md-dir[data-dir="before-after"]')).forEach(upgradeBeforeAfter);
    Array.prototype.slice.call(root.querySelectorAll('.md-dir[data-dir="gallery"]')).forEach(upgradeGallery);
    Array.prototype.slice.call(root.querySelectorAll('.md-dir[data-dir="video"]')).forEach(upgradeVideo);
    Array.prototype.slice.call(root.querySelectorAll('.md-dir[data-dir="motion"]')).forEach(function (box) { upgradeMotion(box, root); });
  }

  window.MDShareBlocks = { build: build };
}());
