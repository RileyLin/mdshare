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
//      on top; the heading lands below it; the last text is clear of the dock by at least the dock's height; the dock and the ↑ button
//      cover no text and each other.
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
    scrollWidth: de.scrollWidth, clientWidth: de.clientWidth, innerWidth,
    colRight: Math.round(col.right * 10) / 10, runs, worstOver: Math.round(worst * 10) / 10, worstAt,
    nBlocks: blocks.length, blockOutRight: Math.round(blockOut.right * 10) / 10, blockOutTag: blockOut.tag,
    kinds: { steps: !!content.querySelector('ol.md-steps'), note: !!content.querySelector('.md-callout'), table: !!content.querySelector('.table-wrap'), code: !!content.querySelector('.code-block pre'), q: content.querySelectorAll('.md-question').length, img: !!content.querySelector('img'), cap: !!content.querySelector('.table-block.has-caption'), h4: !!content.querySelector('h4.md-sub') },
  };
};

// 4: the sticky bar, the dock, the ↑ button and every visible text run, in viewport coordinates.
const chromeProbe = () => {
  const box = (el) => { if (!el) return null; const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); if (el.hidden || cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0 || r.height === 0) return null; return { l: r.left, t: r.top, r: r.right, b: r.bottom, op: parseFloat(cs.opacity), bg: cs.backgroundColor }; };
  const bar = box(document.querySelector('.ps-bar')), dock = box(document.getElementById('mdock')), up = box(document.getElementById('to-top'));
  const upShown = !!up && up.op > 0.5 && document.getElementById('to-top').classList.contains('show');
  const hit = (b, f) => !!f && b.right > f.l && b.left < f.r && b.bottom > f.t && b.top < f.b;
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const rg = document.createRange();
  const over = { bar: 0, dock: 0, up: 0 };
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
    }
  }
  const rectHit = (a, b) => !!a && !!b && a.r > b.l && a.l < b.r && a.b > b.t && a.t < b.b;
  const barPts = bar ? [0.06, 0.3, 0.5, 0.75, 0.94].map((f) => document.elementFromPoint(bar.l + (bar.r - bar.l) * f, (bar.t + bar.b) / 2)) : [];
  return {
    bar: bar && { l: Math.round(bar.l), r: Math.round(bar.r), t: Math.round(bar.t), b: Math.round(bar.b), bg: bar.bg },
    barOnTop: barPts.length > 0 && barPts.every((e) => e && !!e.closest('.ps-bar')),
    dock: dock && { t: Math.round(dock.t), b: Math.round(dock.b), h: Math.round(dock.b - dock.t) }, upShown, up: up && { l: Math.round(up.l), t: Math.round(up.t), r: Math.round(up.r), b: Math.round(up.b) },
    upOverDock: upShown && rectHit(up, dock), over, runs, lastBottom: Math.round(lastBottom * 10) / 10,
    scrollY: Math.round(scrollY), maxY: document.documentElement.scrollHeight - innerHeight, vh: innerHeight, vw: document.documentElement.clientWidth,
  };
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
        ok(jump.scrollY > 200 && mid.bar && jump.textTop >= mid.bar.b && jump.headTop >= mid.bar.b - 1, `${tag} contents jump: the heading lands below the sticky bar (heading top ${Math.round(jump.headTop)}, its text at ${Math.round(jump.textTop)}, bar bottom ${mid.bar && mid.bar.b})`);
        ok(mid.barOnTop && (!mid.dock || jump.textTop < mid.dock.t), `${tag} contents jump: the bar is still on top, and the heading is clear of the dock`);
        if (shots) await page.screenshot({ path: path.join(shots, `visual-fit-${c.theme}-${c.w}-jump.png`) });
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
      ok(end.upShown && !end.upOverDock, `${tag} end: the ↑ button is shown and does not overlap the dock (${JSON.stringify(end.up)} vs dock top ${end.dock && end.dock.t})`);
      if (shots) await page.screenshot({ path: path.join(shots, `visual-fit-${c.theme}-${c.w}-end.png`) });
    }, { pressDefault: true, viewport: { width: c.w, height: c.hgt }, colorScheme: c.theme, reducedMotion: 'reduce', ...(c.phone ? { hasTouch: true, isMobile: true } : {}) });
  }
}
