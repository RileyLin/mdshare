// e2e/visual-fit.mjs — "visual fit" guard (Riley, 2026-12-20). On his iPhone one long inline-code token in a numbered step widened the
// whole page, so iOS Safari zoomed it out (the top bar stopped at 75% of the screen, the dock and the ↑ button floated over the text).
//
// A synthetic fixture (e2e/fixtures/visual-fit.md: numbered steps with nested bullets, long inline code and URLs, a note box, a wide
// image, a captioned wide table, a long code line, a long heading token, two question cards) is opened as the OWNER (the dock only
// exists for the owner) at 360 and 390 (touch phone) and 1280 (desktop), light and dark, and asserts, per page:
//   1. the page does not scroll sideways: documentElement.scrollWidth <= clientWidth, and the layout width is the configured width.
//      NOT `scrollWidth - innerWidth`: under isMobile emulation Chromium widens innerWidth to the content (508 here), so that
//      difference is always 0 and can never see this bug.
//   2. every text run's right edge is inside the article column (+1 px), outside the boxes that scroll sideways on purpose;
//   3. on a phone tables, code blocks and images sit inside the column; on a laptop inside the viewport;
//   4. at three scroll offsets (top, a jump from the contents to a middle heading, the end): the sticky bar is opaque, full width and
//      on top; the heading lands about 16 px below it; the last text is clear of the dock by at least the dock's height; the dock and the ↑ button
//      cover no text and each other.
//   5. (phone) the Aa panel opens inside the screen and above the dock; a toast rests above the dock and not on the heading; no stray `*` is left in the
//      text (an italic deck holding bold next to CJK punctuation); headings keep punctuation off the wrong line edge, never cut a Latin word and never widen the
//      page at nine widths from 288 to 416.
// Runner for the `visual-fit` entry in features.json; run.mjs passes its helpers in `h`. Budget: <= 60 s in total (CI's e2e job has ~1 min of headroom).
// Set VISUAL_FIT_SHOTS=<dir> to also save one screenshot per case (the fixture is synthetic, so these are safe to share).

import fs from 'node:fs';
import path from 'node:path';

const FIXTURE = fs.readFileSync(new URL('./fixtures/visual-fit.md', import.meta.url), 'utf8');
const themeScript = () => ([t]) => { try { localStorage.setItem('mdshare-theme', t); } catch { /* opaque origin */ } };

// ---- in-page probes (serialised with .toString() by Playwright) ----

// 1-3: page-level overflow, text runs vs the article column, wide blocks vs the column. Boxes that scroll or clip on purpose are skipped for text runs.
const fitProbe = (phone) => {
  const de = document.documentElement;
  const content = document.getElementById('content');
  const col = content.getBoundingClientRect();
  // On a laptop a wide table (and its Copy/Expand tools) may grow into the free space beside the column on purpose (placeTable()); it is checked
  // as a block below. On a phone nothing may leave the column.
  const SCROLLERS = '.table-wrap, pre, .mermaid, .diagram-scroll, .md-tabbar, .anchor' + (phone ? '' : ', .table-block');
  const w = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const rg = document.createRange();
  let runs = 0, worst = -1e9, worstAt = '';
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (!/\S/.test(n.nodeValue)) continue;
    const p = n.parentElement;
    if (!p || p.closest(SCROLLERS)) continue;
    rg.selectNodeContents(n);
    for (const b of rg.getClientRects()) {
      if (b.width < 1 || b.height < 1) continue;
      runs++;
      if (b.right - col.right > worst) { worst = b.right - col.right; worstAt = `${p.tagName.toLowerCase()}.${String(p.className).slice(0, 24)} "${n.nodeValue.trim().slice(0, 24)}"`; }
    }
  }
  const blocks = [...content.querySelectorAll('.table-block, .table-wrap, .code-block, pre, img, svg:not([aria-hidden]), mdshare-gallery, mdshare-scrolly, .mermaid, .md-callout, ol.md-steps, .md-question')]
    .map((e) => ({ tag: e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.split(/\s+/)[0] : ''), right: e.getBoundingClientRect().right, width: e.getBoundingClientRect().width }))
    .filter((b) => b.width > 0);
  const blockOut = blocks.reduce((a, b) => (b.right > a.right ? b : a), { right: -1e9, tag: '' });
  return {
    stars: (content.innerText.match(/\*/g) || []).length,
    scrollWidth: de.scrollWidth, clientWidth: de.clientWidth, innerWidth,
    colRight: Math.round(col.right * 10) / 10, runs, worstOver: Math.round(worst * 10) / 10, worstAt,
    nBlocks: blocks.length, blockOutRight: Math.round(blockOut.right * 10) / 10, blockOutTag: blockOut.tag,
    kinds: { steps: !!content.querySelector('ol.md-steps'), note: !!content.querySelector('.md-callout'), table: !!content.querySelector('.table-wrap'), code: !!content.querySelector('.code-block pre'), q: content.querySelectorAll('.md-question').length, img: !!content.querySelector('img'), cap: !!content.querySelector('.table-block.has-caption'), h4: !!content.querySelector('h4.md-sub') },
  };
};

// 4: the sticky bar, the dock, the ↑ button and every visible text run, in viewport coordinates.
const chromeProbe = () => {
  const box = (el) => { if (!el) return null; const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); if (el.hidden || cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0 || r.height === 0) return null; return { l: r.left, t: r.top, r: r.right, b: r.bottom, op: parseFloat(cs.opacity), bg: cs.backgroundColor }; };
  const bar = box(document.querySelector('.ps-bar')), dock = box(document.getElementById('mdock')), up = box(document.getElementById('to-top')), dockUp = box(document.getElementById('dock-up'));
  const upShown = !!up && up.op > 0.5 && document.getElementById('to-top').classList.contains('show');
  const floats = ['#to-top', '#restyle-pill', '#modes-pill', '#resume-pill'].map((s) => box(document.querySelector(s))).filter((b) => b && b.op > 0.05);
  const hit = (b, f) => !!f && b.right > f.l && b.left < f.r && b.bottom > f.t && b.top < f.b;
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const rg = document.createRange();
  const over = { bar: 0, dock: 0, up: 0, float: 0 };
  let lastBottom = -1e9, runs = 0;
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (!/\S/.test(n.nodeValue)) continue;
    const p = n.parentElement;
    if (!p || p.closest('.ps-bar, #mdock, #to-top, .toast, script, style, noscript, .anchor, [hidden]')) continue;
    const cs = getComputedStyle(p);
    if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) === 0) continue;
    rg.selectNodeContents(n);
    for (const b of rg.getClientRects()) {
      if (b.width < 1 || b.height < 1) continue;
      runs++;
      if (b.bottom > lastBottom && b.top < innerHeight + 5000) lastBottom = b.bottom;
      if (b.bottom < 0 || b.top > innerHeight) continue;
      if (hit(b, bar)) over.bar++;
      if (hit(b, dock)) over.dock++;
      if (upShown && hit(b, up)) over.up++;
      if (floats.some((f) => hit(b, f))) over.float++;
    }
  }
  const rectHit = (a, b) => !!a && !!b && a.r > b.l && a.l < b.r && a.b > b.t && a.t < b.b;
  const barPts = bar ? [0.06, 0.3, 0.5, 0.75, 0.94].map((f) => document.elementFromPoint(bar.l + (bar.r - bar.l) * f, (bar.t + bar.b) / 2)) : [];
  return {
    bar: bar && { l: Math.round(bar.l), r: Math.round(bar.r), t: Math.round(bar.t), b: Math.round(bar.b), bg: bar.bg },
    barOnTop: barPts.length > 0 && barPts.every((e) => e && !!e.closest('.ps-bar')),
    dock: dock && { t: Math.round(dock.t), b: Math.round(dock.b), h: Math.round(dock.b - dock.t) }, upShown, up: up && { l: Math.round(up.l), t: Math.round(up.t), r: Math.round(up.r), b: Math.round(up.b) },
    dockUp: dockUp && { l: Math.round(dockUp.l), t: Math.round(dockUp.t), r: Math.round(dockUp.r), b: Math.round(dockUp.b) }, nFloats: floats.length,
    upOverDock: upShown && rectHit(up, dock), over, runs, lastBottom: Math.round(lastBottom * 10) / 10,
    scrollY: Math.round(scrollY), maxY: document.documentElement.scrollHeight - innerHeight, vh: innerHeight, vw: document.documentElement.clientWidth,
  };
};

// Heading line edges: the lines of every heading (cover title, marquee title, #content h1-h4), flagged when a line starts with closing punctuation,
// ends with an opening bracket, or a Latin word is cut across two lines.
const edgeProbe = () => {
  const CLOSE = '，。：；？！、）」』》〉】〕｝”’…', OPEN = '（「『《〈【〔｛“‘';
  const bad = [];
  for (const el of document.querySelectorAll('.doc-cover h1, .ps-mq-title, #content h1, #content h2, #content h3, #content h4.md-sub')) {
    const r = el.getBoundingClientRect(); if (r.width === 0) continue;
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), rg = document.createRange(), lines = []; let cur = null, pend = false;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.parentElement.closest('.anchor')) continue;
      for (let i = 0; i < n.nodeValue.length; i++) {
        const ch = n.nodeValue[i];
        if (/\s/.test(ch)) { pend = true; if (cur) cur.s += ' '; continue; }
        rg.setStart(n, i); rg.setEnd(n, i + 1);
        const b = rg.getClientRects()[0]; if (!b || b.width === 0) continue;
        if (!cur || b.top > cur.top + b.height * 0.5) { cur = { top: b.top, s: '', afterSpace: pend }; lines.push(cur); }
        cur.s += ch; pend = false;
      }
    }
    lines.forEach((l, i) => {
      const t = l.s.trim(); if (!t) return;
      if (i > 0 && CLOSE.includes(t[0])) bad.push(`line ${i + 1} starts with ${t[0]}`);
      const next = lines[i + 1];
      if (next && OPEN.includes(t[t.length - 1])) bad.push(`line ${i + 1} ends with ${t[t.length - 1]}`);
      // a word of 15+ characters is longer than the line itself at these widths and must break somewhere; only shorter ones are 'cut'
      const lr = (/[A-Za-z0-9_]*$/.exec(t) || [''])[0].length, rr = (/^[A-Za-z0-9_]*/.exec(next ? next.s.trim() : '') || [''])[0].length;
      if (next && /[A-Za-z0-9]$/.test(t) && /^[A-Za-z0-9]/.test(next.s.trim()) && !next.afterSpace && lr + rr < 15) bad.push(`word cut: ${t.slice(-5)} | ${next.s.trim().slice(0, 5)}`);
    });
  }
  return { bad, scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth };
};

const alpha = (bg) => { const m = /^rgba?\(([^)]+)\)$/.exec(bg || ''); if (!m) return 0; const p = m[1].split(/[ ,/]+/).filter(Boolean); return p.length > 3 ? parseFloat(p[3]) : 1; };

async function settleScroll(page) {
  let last = -1, same = 0;
  for (let i = 0; i < 30 && same < 3; i++) { const y = await page.evaluate(() => scrollY); same = y === last ? same + 1 : 0; last = y; await page.waitForTimeout(40); }
}

export async function runVisualFit(ctx, ok, h) {
  const shots = process.env.VISUAL_FIT_SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });

  // Its own client address: creates are limited to 50 an hour per address, and by this point in a full run the loopback address has used them up (the full run found this).
  const seeded = await h.seedPaste(ctx.serverUrl, FIXTURE, { cookie: ctx.ownerCookie, keep: true, forwardedFor: '10.98.7.1' });
  ok(!!seeded.id, 'seed: the synthetic fixture document exists (owner, kept)');

  const cases = [];
  for (const theme of ['light', 'dark']) for (const [w, hgt] of [[360, 780], [390, 844], [1280, 800]]) cases.push({ theme, w, hgt, phone: w < 760 });

  for (const c of cases) {
    const tag = `${c.theme} ${c.w}`;
    await h.withContext(ctx, async (context) => {
      await context.addInitScript(themeScript(), [c.theme]);
      const page = await h.openOwner(ctx, context, `/v/${seeded.id}`);
      await h.waitRendered(page);
      await page.waitForSelector('#mdock:not([hidden])', { timeout: 6000 }); // the answer dock exists once the question cards register
      await page.waitForSelector('.md-question', { timeout: 6000 });
      await page.evaluate(() => (document.fonts ? document.fonts.ready : null));
      await page.waitForTimeout(500);

      // ---------- 1-3: fit ----------
      const f = await page.evaluate(fitProbe, c.phone);
      ok(f.kinds.steps && f.kinds.note && f.kinds.table && f.kinds.code && f.kinds.q === 2 && f.kinds.img && f.kinds.cap && f.kinds.h4, `${tag}: the fixture rendered every structure it exists to test (${JSON.stringify(f.kinds)})`);
      ok(f.scrollWidth <= f.clientWidth, `${tag}: the page does not scroll sideways (scrollWidth ${f.scrollWidth} <= clientWidth ${f.clientWidth})`);
      ok(f.stars === 0, `${tag}: no stray literal * in the text (${f.stars}): an italic deck holding bold next to CJK punctuation used to leave two`);
      ok(f.clientWidth === c.w, `${tag}: the layout width is the configured width (clientWidth ${f.clientWidth}, innerWidth ${f.innerWidth}, expected ${c.w}): the emulation did not widen itself to fit the content`);
      ok(f.runs >= 80 && f.worstOver <= 1, `${tag}: all ${f.runs} text runs end inside the article column (worst ${f.worstOver} px past its right edge at ${f.colRight}; ${f.worstAt})`);
      ok(f.nBlocks >= 8 && f.blockOutRight <= (c.phone ? f.colRight + 1 : f.clientWidth), `${tag}: ${f.nBlocks} wide blocks (tables, code, images, cards, steps, note) stay ${c.phone ? 'inside the column' : 'inside the window'} (furthest ${f.blockOutTag} ends at ${f.blockOutRight}, column ${f.colRight})`);

      // ---------- 4a: the top ----------
      await page.evaluate(() => scrollTo(0, 0));
      await settleScroll(page);
      const top = await page.evaluate(chromeProbe);
      ok(top.bar && alpha(top.bar.bg) === 1, `${tag} top: the sticky bar is opaque (${top.bar && top.bar.bg})`);
      ok(top.bar && top.bar.l >= 0 && top.bar.r <= top.vw && top.bar.r - top.bar.l >= top.vw - 24, `${tag} top: the sticky bar spans the window (${top.bar && top.bar.l}..${top.bar && top.bar.r} of ${top.vw})`);
      ok(top.barOnTop && top.over.bar === 0, `${tag} top: the bar is on top of what is under it and covers no text (${top.over.bar} text runs under it)`);
      if (shots) await page.screenshot({ path: path.join(shots, `visual-fit-${c.theme}-${c.w}-top.png`) });

      // ---------- layout change: nothing floats over the text at rest; on a phone the text uses the whole column; a step's marker column is 40-46 px ----------
      let floatOver = 0, floatDrawn = 0;
      for (const fy of [0.25, 0.5, 0.75]) {
        await page.evaluate((f) => scrollTo(0, Math.round((document.documentElement.scrollHeight - innerHeight) * f)), fy);
        await settleScroll(page);
        const rest = await page.evaluate(chromeProbe);
        floatOver += rest.over.float; floatDrawn += rest.nFloats;
      }
      ok(floatOver === 0 && floatDrawn === 0, `${tag}: at three resting offsets no floating control (↑, Restyle, Reading modes) is drawn over the text (${floatDrawn} drawn, ${floatOver} text runs under them)`);
      if (c.phone) {
        await page.evaluate(() => scrollTo(0, 0));
        const full = await page.evaluate(() => {
          const col = document.getElementById('content').getBoundingClientRect();
          const ps = [...document.querySelectorAll('#content > p, #content > ul, #content > ol:not(.md-steps), #content > blockquote')].filter((e) => e.getBoundingClientRect().width > 0);
          const li = document.querySelector('#content ol.md-steps > li'); const lb = li.getBoundingClientRect();
          const rg = document.createRange(); const w = document.createTreeWalker(li, NodeFilter.SHOW_TEXT); let tn = null; for (let n = w.nextNode(); n; n = w.nextNode()) if (/\S/.test(n.nodeValue)) { tn = n; break; }
          rg.selectNodeContents(tn);
          return { lane: Math.round(col.right - Math.max(...ps.map((e) => e.getBoundingClientRect().right))), n: ps.length, gutter: Math.round(rg.getClientRects()[0].left - lb.left) };
        });
        ok(full.n >= 5 && full.lane <= 2, `${tag}: the text runs to the right edge of the column, no 50 px lane for a floating arrow (${full.lane} px short, ${full.n} blocks)`);
        ok(full.gutter >= 36 && full.gutter <= 47, `${tag}: a step's marker column is about 40 px (${full.gutter} px)`);
      }

      // ---------- 4b: a jump from the contents to a middle heading ----------
      const target = await page.evaluate(() => {
        const hs = [...document.querySelectorAll('#content h2')].filter((e) => e.id);
        const t = hs[Math.min(2, hs.length - 1)];
        return t ? { id: t.id } : null;
      });
      ok(!!target, `${tag}: the fixture has a middle heading with an id to jump to`);
      let clicked = false;
      if (target) {
        try {
          if (c.phone) await page.click('.toc-mobile summary', { timeout: 4000 }); // the collapsed contents on a phone
          await page.locator(`${c.phone ? '.toc-mobile' : '.toc'} a[href="#${target.id}"]`).first().click({ timeout: 4000 });
          clicked = true;
        } catch (e) { ok(false, `${tag} contents jump: the contents link could not be clicked (${String(e.message).split('\n')[0]})`); } // a page that overflows puts other boxes over it: report, do not abort the other cases
      }
      if (target && clicked) {
        await settleScroll(page);
        const jump = await page.evaluate((id) => {
          const hd = document.getElementById(id).getBoundingClientRect();
          const rg = document.createRange(); rg.selectNodeContents(document.getElementById(id));
          const tx = [...rg.getClientRects()].filter((r) => r.width > 1);
          return { headTop: hd.top, textTop: Math.min(...tx.map((r) => r.top)), scrollY };
        }, target.id);
        const mid = await page.evaluate(chromeProbe);
        ok(jump.scrollY > 200 && mid.bar && jump.textTop >= mid.bar.b && jump.headTop - mid.bar.b >= 8 && jump.headTop - mid.bar.b <= 24, `${tag} contents jump: the heading lands about 16 px below the sticky bar, not 112 (heading top ${Math.round(jump.headTop)}, its text at ${Math.round(jump.textTop)}, bar bottom ${mid.bar && mid.bar.b})`);
        ok(mid.barOnTop && (!mid.dock || jump.textTop < mid.dock.t), `${tag} contents jump: the bar is still on top, and the heading is clear of the dock`);
        if (shots) await page.screenshot({ path: path.join(shots, `visual-fit-${c.theme}-${c.w}-jump.png`) });
        if (c.phone) {
          // a toast rests just above the dock and not on the heading the reader jumped to
          await page.evaluate(() => window.MDShareToast('Not found', true));
          await page.waitForTimeout(450);
          const ts = await page.evaluate((id) => { const t = document.getElementById('toast').getBoundingClientRect(), d = document.getElementById('mdock').getBoundingClientRect(), h = document.getElementById(id).getBoundingClientRect(); return { aboveDock: t.bottom <= d.top + 0.5, nearDock: d.top - t.bottom <= 40, overHeading: t.right > h.left && t.left < h.right && t.bottom > h.top && t.top < h.bottom, top: Math.round(t.top), dockTop: Math.round(d.top) }; }, target.id);
          ok(ts.aboveDock && ts.nearDock && !ts.overHeading, `${tag}: a toast rests just above the dock, not under the top bar on the heading (${JSON.stringify(ts)})`);
          await page.evaluate(() => document.getElementById('toast').classList.remove('show'));
          // the Aa panel opens inside the screen, above the dock, and scrolls inside
          await page.evaluate(() => document.getElementById('btn-aa').scrollIntoView({ block: 'center' }));
          await page.click('#btn-aa');
          await page.waitForTimeout(450);
          const pp = await page.evaluate(() => { const p = document.getElementById('aa-pop').getBoundingClientRect(), d = document.getElementById('mdock').getBoundingClientRect(); return { top: Math.round(p.top), bottom: Math.round(p.bottom), left: Math.round(p.left), right: Math.round(p.right), vw: document.documentElement.clientWidth, vh: innerHeight, dockTop: Math.round(d.top) }; });
          ok(pp.top >= 0 && pp.left >= 0 && pp.right <= pp.vw && pp.bottom <= pp.dockTop, `${tag}: the Aa panel is fully on screen and ends above the dock (${JSON.stringify(pp)})`);
          await page.keyboard.press('Escape');
          await page.evaluate(() => document.querySelectorAll('.popover.open').forEach((x) => x.classList.remove('open')));
        } else {
          // laptop: the Aa dropdown opens below the header row, which sits near the bottom of the first screen; the page scrolls just enough to show all of it
          await page.evaluate(() => scrollTo(0, 0));
          await settleScroll(page);
          await page.click('#btn-aa');
          await page.waitForTimeout(500);
          await settleScroll(page);
          const pp = await page.evaluate(() => { const p = document.getElementById('aa-pop').getBoundingClientRect(), d = document.getElementById('mdock'), db = d && !d.hidden ? d.getBoundingClientRect().top : innerHeight; return { top: Math.round(p.top), bottom: Math.round(p.bottom), limit: Math.round(db), h: Math.round(p.height) }; });
          ok(pp.top >= 0 && pp.bottom <= pp.limit + 1, `${tag}: the Aa dropdown is fully on screen and ends above the dock (${JSON.stringify(pp)})`);
          await page.keyboard.press('Escape');
          await page.evaluate(() => document.querySelectorAll('.popover.open').forEach((x) => x.classList.remove('open')));
        }
      }

      // ---------- 4c: the end ----------
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      await settleScroll(page);
      await page.waitForTimeout(150);
      const end = await page.evaluate(chromeProbe);
      ok(end.dock && end.dock.h >= 30, `${tag} end: the answer dock is on screen (${end.dock && end.dock.h} px tall)`);
      ok(end.dock && end.lastBottom <= end.dock.t - 4, `${tag} end: the last line of text (bottom ${end.lastBottom}) is clear of the dock (top ${end.dock && end.dock.t})`);
      ok(end.dock && (end.vh - end.lastBottom) >= end.dock.h, `${tag} end: the page ends at least a dock's height (${end.dock && end.dock.h} px) below its last line (${Math.round(end.vh - end.lastBottom)} px)`);
      ok(end.over.dock === 0 && end.over.up === 0, `${tag} end: the dock and the ↑ button cover no text (${end.over.dock} / ${end.over.up} runs under them)`);
      ok(!end.upShown && !!end.dockUp && end.dock && end.dockUp.l >= 0 && end.dockUp.r <= end.vw && end.dockUp.t >= end.dock.t - 1 && end.dockUp.b <= end.dock.b + 1, `${tag} end: the ↑ arrow is in the dock (${JSON.stringify(end.dockUp)} inside ${JSON.stringify(end.dock)}), and the floating one is not drawn`);
      if (shots) await page.screenshot({ path: path.join(shots, `visual-fit-${c.theme}-${c.w}-end.png`) });

      // ---------- 5: headings at nine widths (one case: breaks move with the width, the page does not reload) ----------
      if (c.phone && c.theme === 'light' && c.w === 390) {
        const worst = [];
        for (const w of [288, 304, 320, 336, 352, 368, 384, 400, 416]) {
          await page.setViewportSize({ width: w, height: c.hgt });
          await page.waitForTimeout(120);
          const e = await page.evaluate(edgeProbe);
          if (e.bad.length || e.scrollWidth > e.clientWidth) worst.push({ w, bad: e.bad.slice(0, 2), over: e.scrollWidth - e.clientWidth });
        }
        ok(worst.length === 0, `${tag}: at 288..416 px no heading line starts with closing punctuation or ends with an opening bracket, no Latin word is cut, and no width overflows (${JSON.stringify(worst.slice(0, 3))})`);
      }
    }, { pressDefault: true, viewport: { width: c.w, height: c.hgt }, colorScheme: c.theme, reducedMotion: 'reduce', ...(c.phone ? { hasTouch: true, isMobile: true } : {}) });
  }
}
