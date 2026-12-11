// e2e/motion-block.mjs: the `:::motion` block (motion-block-2026-12-10). Runner for the `motion-block` entry in
// features.json; run.mjs passes its own helpers in `h`. What it proves, at 390 and 1280 px:
//   lazy        a page without the block never requests the player; one with it requests it only when the block nears the viewport
//   playback    plays muted when visible (state + frames advance + first-frame time), pauses offscreen and resumes, replay on tap/button
//   static      reduced motion / Motion switch off / `motion: off` -> the final frame, nothing animating, no controls
//   look        press shell + a classic skin, light + dark: every text >= 4.5:1, caption visible, no sideways scroll, no JS errors
//   fallback    bad data and a player that cannot load -> a readable note + the data + the caption, never a blank box
//   live        the tokens are re-read when the skin/theme changes under a mounted block
import fs from 'node:fs';
import path from 'node:path';

const E2E_DIR = path.resolve(new URL('.', import.meta.url).pathname);
const TEMPLATES = ['flow', 'compare', 'timeline', 'architecture', 'metaphor'];
const FIXTURE = fs.readFileSync(path.join(E2E_DIR, 'fixtures', 'motion.md'), 'utf8');
const TINY_PNG = fs.readFileSync(path.join(E2E_DIR, '..', 'tests', 'fixtures', 'media', 'tiny.png'));
const SHOT_DIR = process.env.MOTION_SHOTS_DIR || '';
const ISLAND = /\/vendor\/motion-island-/;

// WCAG contrast of every text drawn in block `i`, measured on pixels: hide the texts, screenshot the block (what is really
// behind each text: shapes, card fills, gradients, images), then compare each text's colour (with its group opacity)
// against the average background under its box.
async function measureContrast(page, i) {
  const texts = await page.evaluate((i) => {
    const block = document.querySelectorAll('#content mdshare-motion')[i];
    const b = block.getBoundingClientRect();
    const els = [...block.querySelectorAll('.mds-motion-stage-inner svg text, .mds-motion-stage-inner div')].filter((el) => !el.querySelector('svg, div') && (el.textContent || '').trim());
    const eff = (el) => { let o = 1; for (let n = el; n && n.nodeType === 1; n = n.parentElement) { const v = parseFloat(getComputedStyle(n).opacity); if (!Number.isNaN(v)) o *= v; } return o; };
    const out = els.map((el, k) => {
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); const svg = el instanceof SVGElement;
      el.setAttribute('data-ctr', String(k));
      return { k, text: el.textContent.trim().slice(0, 40), x: r.left - b.left, y: r.top - b.top, w: r.width, h: r.height, color: svg ? cs.fill : cs.color, alpha: (svg ? parseFloat(cs.fillOpacity) : 1) * eff(el) };
    }).filter((t) => t.w > 1 && t.h > 1);
    const st = document.createElement('style'); st.id = 'mds-ctr-hide'; st.textContent = '[data-ctr]{visibility:hidden !important}'; document.head.appendChild(st);
    return out;
  }, i);
  const png = await page.locator('#content mdshare-motion').nth(i).screenshot();
  await page.evaluate(() => { const st = document.getElementById('mds-ctr-hide'); if (st) st.remove(); document.querySelectorAll('[data-ctr]').forEach((e) => e.removeAttribute('data-ctr')); });
  return page.evaluate(async ({ texts, b64 }) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
    const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0);
    const col = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = (css) => { col.clearRect(0, 0, 1, 1); col.fillStyle = '#000'; col.fillStyle = css; col.fillRect(0, 0, 1, 1); const d = col.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
    const lum = ([r, g, bb]) => { const f = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(bb); };
    const ratio = (a, c) => { const l1 = lum(a) + 0.05; const l2 = lum(c) + 0.05; return l1 > l2 ? l1 / l2 : l2 / l1; };
    let worst = { ratio: 99, text: '' }; let n = 0;
    for (const t of texts) {
      const x = Math.max(0, Math.floor(t.x)); const y = Math.max(0, Math.floor(t.y)); const w = Math.max(1, Math.min(img.width - x, Math.ceil(t.w))); const h = Math.max(1, Math.min(img.height - y, Math.ceil(t.h)));
      const d = cx.getImageData(x, y, w, h).data; let r = 0; let g = 0; let bl = 0; const px = d.length / 4;
      for (let q = 0; q < d.length; q += 4) { r += d[q]; g += d[q + 1]; bl += d[q + 2]; }
      const bg = [r / px, g / px, bl / px];
      const f = rgba(t.color); const a = f[3] * t.alpha;
      const fg = [f[0] * a + bg[0] * (1 - a), f[1] * a + bg[1] * (1 - a), f[2] * a + bg[2] * (1 - a)];
      const rr = ratio(fg, bg); n++;
      if (rr < worst.ratio) worst = { ratio: Math.round(rr * 100) / 100, text: t.text };
    }
    return { n, worst };
  }, { texts, b64: png.toString('base64') });
}


// ---- motion-polish (2026-12-11): the layout the reader sees is DESIGNED, not squeezed. Measured on the DOM of the final frame:
// no two texts overlap, every node's text sits inside its node, no ellipsis anywhere, no edge runs through a box, the caption
// is whole, and a scene that cannot be drawn says so calmly (no URL, no stack, no retry count).
async function polishFacts(page, i) {
  return page.evaluate((i) => {
    const block = document.querySelectorAll('#content mdshare-motion')[i];
    const out = { texts: 0, overlaps: [], outside: [], ellipsis: [], edgeThrough: [], clipped: [], nodes: 0, edges: 0, fallback: (block.querySelector('.mds-motion-fallback') || {}).textContent || '' };
    const stage = block.querySelector('.mds-motion-stage-inner'); if (!stage) return { ...out, noStage: true };
    const sb = stage.getBoundingClientRect();
    const texts = [...stage.querySelectorAll('svg text, div')].filter((el) => !el.querySelector('svg, div') && (el.textContent || '').trim());
    const boxes = texts.map((el) => { const r = el.getBoundingClientRect(); return { el, r, t: el.textContent.trim().slice(0, 24) }; }).filter((b) => b.r.width > 1 && b.r.height > 1);
    out.texts = boxes.length;
    for (const b of boxes) {
      if (b.r.left < sb.left - 1 || b.r.right > sb.right + 1 || b.r.top < sb.top - 1 || b.r.bottom > sb.bottom + 1) out.outside.push(b.t);
      if (/…/.test(b.el.textContent) || getComputedStyle(b.el).textOverflow === 'ellipsis') out.ellipsis.push(b.t);
    }
    for (let a = 0; a < boxes.length; a++) for (let c = a + 1; c < boxes.length; c++) {
      const p = boxes[a].r; const q = boxes[c].r;
      const ix = Math.min(p.right, q.right) - Math.max(p.left, q.left); const iy = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
      if (ix > 2 && iy > 3) out.overlaps.push(`${boxes[a].t} / ${boxes[c].t}`);
    }
    // a node's text sits inside the node's own shape
    const nodes = [...stage.querySelectorAll('g[data-node]')];
    out.nodes = nodes.length;
    const nodeBox = new Map();
    for (const g of nodes) {
      const shape = g.querySelector('rect, polygon, ellipse'); const text = g.querySelector('text'); if (!shape || !text) continue;
      const s = shape.getBoundingClientRect(); const t = text.getBoundingClientRect(); nodeBox.set(g.getAttribute('data-node'), s);
      if (t.left < s.left - 0.5 || t.right > s.right + 0.5 || t.top < s.top - 0.5 || t.bottom > s.bottom + 0.5) out.outside.push(`node text "${text.textContent.trim().slice(0, 16)}" leaves its box`);
    }
    // an edge never runs through a box that is not one of its two ends
    const edges = [...stage.querySelectorAll('g[data-edge]')];
    out.edges = edges.length;
    for (const g of edges) {
      const [from, to] = g.getAttribute('data-edge').split('>'); const path = g.querySelector('path'); if (!path) continue;
      const m = path.getScreenCTM(); const len = path.getTotalLength();
      for (let k = 2; k <= 48; k++) {
        const pt = path.getPointAtLength((len * k) / 50); const x = m.a * pt.x + m.c * pt.y + m.e; const y = m.b * pt.x + m.d * pt.y + m.f;
        for (const [id, r] of nodeBox) { if (id === from || id === to) { if (k <= 3 || k >= 47) continue; } if (x > r.left + 2 && x < r.right - 2 && y > r.top + 2 && y < r.bottom - 2) { out.edgeThrough.push(`${g.getAttribute('data-edge')} through ${id}`); break; } }
      }
    }
    const cap = block.querySelector('.mds-motion-caption');
    if (cap) { const r = cap.getBoundingClientRect(); const br = block.getBoundingClientRect(); if (cap.scrollWidth > cap.clientWidth + 1 || r.right > br.right + 1 || r.left < br.left - 1) out.clipped.push('caption'); }
    out.fallback = (block.querySelector('.mds-motion-fallback') || {}).textContent || '';
    out.overflow = document.documentElement.scrollWidth - innerWidth;
    return out;
  }, i);
}

async function seed(ctx, h, markdown, ip) {
  const doc = await h.seedPaste(ctx.serverUrl, markdown, { forwardedFor: ip });
  const storagePath = 'u/imgMOT0001.png';
  ctx.sb.seed('mdshare_media', { id: 'imgMOT0001', owner_id: 1, doc_id: doc.id, storage_path: storagePath, mime: 'image/png', bytes: TINY_PNG.length, status: 'ready', finalized_at: new Date().toISOString() });
  ctx.sb.storage.put(storagePath, TINY_PNG, 'image/png');
  return doc;
}

const blockFacts = (page, i) => page.evaluate((i) => {
  const b = document.querySelectorAll('#content mdshare-motion')[i];
  if (!b) return null;
  const cap = b.querySelector('.mds-motion-caption');
  const r = b.getBoundingClientRect();
  const stage = b.querySelector('.mds-motion-stage-inner');
  const visible = (el) => { if (!el) return false; const q = el.getBoundingClientRect(); const cs = getComputedStyle(el); return q.width > 0 && q.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  return {
    template: b.getAttribute('data-template'), state: b.getAttribute('data-state'), ttff: b.getAttribute('data-ttff'), frame: b.getAttribute('data-frame'),
    label: b.getAttribute('aria-label') || '', role: b.getAttribute('role'),
    caption: cap ? cap.textContent.trim() : null, captionVisible: visible(cap),
    box: [Math.round(r.width), Math.round(r.height)],
    controls: [...b.querySelectorAll('.mds-motion-controls button')].map((x) => x.textContent.trim()),
    hasStatic: !!b.querySelector('.mds-motion-static'), hasSvg: !!b.querySelector('svg'),
    stageHtml: stage ? (() => { const h = stage.innerHTML; let x = 0; for (let k = 0; k < h.length; k++) x = (x * 31 + h.charCodeAt(k)) | 0; return h.length + ':' + x; })() : '',
    fallback: (b.querySelector('.mds-motion-fallback') || {}).textContent || '', stageW: stage ? Math.round(stage.getBoundingClientRect().width) : 0,
  };
}, i);

// MOTION_E2E_FAST=1 (set by motion-mutations.mjs): a broken build fails each wait in 3 s instead of 15-30 s
const FAST = process.env.MOTION_E2E_FAST ? 3000 : Infinity;
const waitState = (page, i, re, timeout = 20000) => page.waitForFunction(({ i, src }) => { const b = document.querySelectorAll('#content mdshare-motion')[i]; return !!b && new RegExp(src).test(b.getAttribute('data-state') || ''); }, { i, src: re.source }, { timeout: Math.min(timeout, FAST) }).then(() => true, () => false);
const toBlock = async (page, i) => { await page.evaluate((i) => document.querySelectorAll('#content mdshare-motion')[i].scrollIntoView({ block: 'center' }), i); };

async function shot(page, i, name) {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.locator('#content mdshare-motion').nth(i).screenshot({ path: path.join(SHOT_DIR, `${name}.png`) }).catch(() => {});
}

export async function runMotionBlock(ctx, ok, h) {
  const report = { ttff: {}, static: [], island: [] };
  const doc = await seed(ctx, h, FIXTURE, '10.71.2.11');
  const plain = await h.seedPaste(ctx.serverUrl, '# A plain page\n\nNo animation here, just text.\n\n```mermaid\nflowchart LR\n  A --> B\n```\n', { forwardedFor: '10.71.2.12' });
  const far = await seed(ctx, h, `# Far away\n\n${Array.from({ length: 70 }, (_, k) => `Paragraph ${k + 1} of filler text that pushes the animation far below the first screen.`).join('\n\n')}\n\n:::motion compare caption="Far block caption."\nitems:\n  - {label: A, value: 3}\n  - {label: B, value: 1}\n:::\n\nTail.\n`, '10.71.2.13');

  // ================= lazy: no cost on other pages; fetched only near the viewport =================
  await h.withContext(ctx, async (context) => {
    const reqs = []; context.on('request', (r) => { if (ISLAND.test(r.url())) reqs.push(r.url()); }); // listening BEFORE the navigation
    const page = await h.openOwner(ctx, context, `/v/${plain.id}`);
    await h.waitRendered(page); await page.waitForTimeout(1500);
    ok(reqs.length === 0, `lazy: a page WITHOUT :::motion never requests the player (requests: ${reqs.length})`);
    ok(await page.evaluate(() => !window.MDShareMotionIsland), 'lazy: window.MDShareMotionIsland is not defined on a page without the block');
  }, { viewport: { width: 390, height: 844 } });
  await h.withContext(ctx, async (context) => {
    const reqs = []; context.on('request', (r) => { if (ISLAND.test(r.url())) reqs.push(r.url()); });
    const page = await h.openOwner(ctx, context, `/v/${far.id}`);
    await h.waitRendered(page); await page.waitForTimeout(1500);
    ok(await page.locator('#content mdshare-motion').count() === 1, 'lazy: the far block upgraded to <mdshare-motion>');
    ok(reqs.length === 0, `lazy: a :::motion block far below the first screen does not load the player yet (requests: ${reqs.length})`);
    await toBlock(page, 0);
    ok(await waitState(page, 0, /playing|paused|ended|static/, 15000), 'lazy: scrolling the block into view loads the player and it mounts');
    ok(reqs.length === 1, `lazy: ...with exactly one request for the bundle (requests: ${reqs.length})`);
  }, { viewport: { width: 390, height: 844 } });

  // ================= playback at both widths (press shell is the site default) =================
  for (const width of [390, 1280]) {
    await h.withContext(ctx, async (context) => {
      const page = await h.openOwner(ctx, context, `/v/${doc.id}?shell=press`);
      await h.waitRendered(page);
      const count = await page.locator('#content mdshare-motion').count();
      ok(count === 6, `${width}px: all 6 :::motion blocks upgraded (got ${count})`);
      for (let i = 0; i < 5; i++) {
        await toBlock(page, i);
        const t = TEMPLATES[i];
        ok(await waitState(page, i, /playing/, 20000), `${width}px ${t}: plays when scrolled into view (state playing)`);
        const a = await blockFacts(page, i);
        let b = a;
        for (let k = 0; k < 16 && b && a && b.stageHtml === a.stageHtml; k++) { await page.waitForTimeout(250); b = await blockFacts(page, i); } // a loaded CI box can stall a render for a second
        ok(a && b && a.stageHtml !== b.stageHtml, `${width}px ${t}: frames actually advance while playing (${a && a.state}/${b && b.state}, frame ${a && a.frame}->${b && b.frame})`);
        ok(b.ttff !== null && Number(b.ttff) > 0, `${width}px ${t}: first frame time recorded (data-ttff=${b.ttff} ms)`);
        report.ttff[`${width}:${t}`] = Number(b.ttff);
        ok(b.template === t, `${width}px ${t}: template attribute`);
        ok(b.captionVisible && b.caption && b.caption.length > 10, `${width}px ${t}: caption is real, visible text under the player (${JSON.stringify(b.caption)})`);
        ok(b.role === 'group' && b.label.includes(b.caption.slice(0, 20)), `${width}px ${t}: role=group and the aria-label comes from the caption (${JSON.stringify(b.label.slice(0, 60))})`);
        ok(b.controls.join('|') === 'Pause|Restart', `${width}px ${t}: controls are Pause + Restart while playing (${JSON.stringify(b.controls)})`);
        ok(b.stageW <= width && b.stageW >= 280, `${width}px ${t}: the stage fits the column (${b.stageW}px)`);
        if (i === 0) {
          // keyboard: the controls are real buttons, reachable and operable from the keyboard
          await page.locator('#content mdshare-motion').nth(0).locator('.mds-motion-btn').first().focus();
          const focusOk = await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('mds-motion-btn'));
          ok(focusOk, `${width}px: the Pause/Play control takes keyboard focus`);
          await page.keyboard.press('Enter');
          ok(await waitState(page, 0, /paused/, 3000), `${width}px: Enter on the focused control pauses`);
          await page.keyboard.press('Enter');
          ok(await waitState(page, 0, /playing/, 3000), `${width}px: Enter again resumes`);
          // pauses offscreen, resumes when back
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          ok(await waitState(page, 0, /paused/, 4000), `${width}px: pauses when scrolled out of view`);
          await toBlock(page, 0);
          ok(await waitState(page, 0, /playing/, 4000), `${width}px: resumes when scrolled back`);
        }
        await shot(page, i, `playing-${width}-${t}`);
      }
      // bad data
      await toBlock(page, 5);
      ok(await waitState(page, 5, /error/, 15000), `${width}px: bad data -> state error`);
      const bad = await blockFacts(page, 5);
      ok(/could not be drawn/.test(bad.fallback) && /items/.test(bad.fallback) && /items: nope/.test(bad.fallback), `${width}px: bad data shows a readable note + the data (${JSON.stringify(bad.fallback.slice(0, 120))})`);
      ok(bad.captionVisible && /Bad data shows this note/.test(bad.caption) && bad.box[1] > 60, `${width}px: ...and the caption, in a box that is not blank (${bad.box})`);
      await shot(page, 5, `fallback-${width}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      ok(overflow <= 0, `${width}px: no sideways scroll (${overflow}px)`);
      if (width === 1280) {
        // tap to replay: let the compare block finish, then a tap plays it again
        await toBlock(page, 1);
        ok(await waitState(page, 1, /ended/, 30000), '1280px: the compare animation plays to the end and rests on its final frame (state ended)');
        const end = await blockFacts(page, 1);
        ok(end.controls.join('|') === 'Replay', `1280px: after the end the control is Replay (${JSON.stringify(end.controls)})`);
        await page.locator('#content mdshare-motion').nth(1).locator('.mds-motion-stage-inner').click();
        ok(await waitState(page, 1, /playing/, 3000), '1280px: tapping the animation replays it');
      }
    }, { viewport: { width, height: width < 600 ? 844 : 900 }, reducedMotion: 'no-preference', isMobile: width < 600, hasTouch: width < 600 });
  }

  // ================= static: reduced motion; looks x themes x widths: contrast, caption, no overflow =================
  const LOOKS = [
    { name: 'press-light', url: '?shell=press', theme: 'light', front: '' },
    { name: 'press-dark', url: '?shell=press', theme: 'dark', front: '' },
    { name: 'editorial-light', url: '?shell=classic', theme: 'light', front: '---\nskin: editorial\n---\n' },
    { name: 'editorial-dark', url: '?shell=classic', theme: 'dark', front: '---\nskin: editorial\n---\n' },
  ];
  let ipN = 20;
  for (const look of LOOKS) {
    const d = look.front ? await seed(ctx, h, look.front + FIXTURE, `10.71.2.${ipN++}`) : doc;
    for (const width of [390, 1280]) {
      await h.withContext(ctx, async (context) => {
        await context.addInitScript((theme) => { try { localStorage.setItem('mdshare-theme', theme); } catch { /* ignore */ } }, look.theme);
        const page = await h.openOwner(ctx, context, `/v/${d.id}${look.url}`);
        await h.waitRendered(page);
        let worstAll = { ratio: 99, text: '', tpl: '' };
        for (let i = 0; i < 5; i++) {
          const t = TEMPLATES[i];
          await toBlock(page, i);
          ok(await waitState(page, i, /static/, 15000), `${look.name} ${width}px ${t}: reduced motion -> state static`);
          await page.waitForTimeout(250);
          const a = await blockFacts(page, i);
          await page.waitForTimeout(500);
          const b = await blockFacts(page, i);
          ok(b.hasStatic && (b.hasSvg || t === 'metaphor') && b.controls.length === 0, `${look.name} ${width}px ${t}: shows the final frame only (static, drawn, no controls)`);
          ok(a.stageHtml === b.stageHtml, `${look.name} ${width}px ${t}: nothing animates under reduced motion`);
          ok(b.captionVisible && b.caption.length > 10, `${look.name} ${width}px ${t}: caption visible`);
          const c = await measureContrast(page, i);
          ok(c.n >= 1, `${look.name} ${width}px ${t}: found text to check (${c.n})`);
          if (c.worst.ratio < worstAll.ratio) worstAll = { ...c.worst, tpl: t };
          ok(c.worst.ratio >= 4.5, `${look.name} ${width}px ${t}: every text >= 4.5:1 (worst ${c.worst.ratio}:1 "${c.worst.text}")`);
          report.static.push({ look: look.name, width, template: t, worst: c.worst });
          await shot(page, i, `static-${look.name}-${width}-${t}`);
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        ok(overflow <= 0, `${look.name} ${width}px: no sideways scroll (${overflow}px)`);
        await toBlock(page, 5);
        ok(await waitState(page, 5, /error/, 8000), `${look.name} ${width}px: the bad-data block shows its fallback also under reduced motion`);
        const th = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
        ok(th === look.theme, `${look.name} ${width}px: theme is ${look.theme} (got ${th})`);
      }, { viewport: { width, height: width < 600 ? 844 : 900 }, reducedMotion: 'reduce', isMobile: width < 600, hasTouch: width < 600 });
    }
  }

  // ================= Motion switch off / `motion: off` -> static even though the OS allows motion =================
  const offDoc = await seed(ctx, h, `---\nmotion: off\n---\n${FIXTURE}`, '10.71.2.40');
  await h.withContext(ctx, async (context) => {
    const page = await h.openOwner(ctx, context, `/v/${offDoc.id}?shell=press`);
    await h.waitRendered(page); await toBlock(page, 1);
    ok(await waitState(page, 1, /static/, 15000), 'a document with `motion: off` shows the final frame (static), although the OS allows motion');
  }, { viewport: { width: 390, height: 844 }, reducedMotion: 'no-preference' });
  await h.withContext(ctx, async (context) => {
    await context.addInitScript(() => { try { localStorage.setItem('mdshare-motion', 'off'); } catch { /* ignore */ } });
    const page = await h.openOwner(ctx, context, `/v/${doc.id}?shell=press`);
    await h.waitRendered(page); await toBlock(page, 2);
    ok(await waitState(page, 2, /static/, 15000), 'the reader\'s Motion switch off -> the final frame (static)');
  }, { viewport: { width: 390, height: 844 }, reducedMotion: 'no-preference' });

  // ================= the reader flips the Motion switch while a block is playing =================
  await h.withContext(ctx, async (context) => {
    const page = await h.openOwner(ctx, context, `/v/${doc.id}?shell=press`);
    await h.waitRendered(page); await toBlock(page, 1);
    ok(await waitState(page, 1, /playing/, 15000), 'switch: the block is playing');
    await page.evaluate(() => { document.documentElement.classList.remove('motion-ok'); document.documentElement.setAttribute('data-motion', 'off'); });
    ok(await waitState(page, 1, /static/, 5000), 'switch: Motion switched off mid-play -> the block stops and shows its final frame (static)');
    const f = await blockFacts(page, 1);
    ok(f.controls.length === 0 && f.hasStatic, 'switch: ...with no controls');
    await page.evaluate(() => { document.documentElement.classList.add('motion-ok'); document.documentElement.removeAttribute('data-motion'); });
    ok(await waitState(page, 1, /playing/, 8000), 'switch: Motion switched back on -> it plays again');
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'no-preference' });

  // ================= player cannot load -> readable fallback =================
  await h.withContext(ctx, async (context) => {
    await context.route(ISLAND, (r) => r.abort());
    const page = await h.openOwner(ctx, context, `/v/${doc.id}?shell=press`);
    await h.waitRendered(page); await toBlock(page, 0);
    ok(await waitState(page, 0, /error/, 10000), 'a player that cannot load -> state error');
    const f = await blockFacts(page, 0);
    ok(/could not be loaded/.test(f.fallback) && /flowchart LR/.test(f.fallback) && f.captionVisible, `...with a note, the data and the caption (${JSON.stringify(f.fallback.slice(0, 80))})`);
  }, { viewport: { width: 390, height: 844 } });

  // ================= live: the tokens are re-read when the skin / theme changes =================
  await h.withContext(ctx, async (context) => {
    const page = await h.openOwner(ctx, context, `/v/${doc.id}?shell=classic`);
    await h.waitRendered(page); await toBlock(page, 1);
    ok(await waitState(page, 1, /static/, 15000), 'live: block mounted (static, reduced motion)');
    const bgOf = () => page.evaluate(() => {
      // the template's own Frame (inline background = the --paper token it read), not the page around it
      const stage = document.querySelectorAll('#content mdshare-motion')[1].querySelector('.mds-motion-stage-inner');
      const frame = [...stage.querySelectorAll('div')].find((d) => d.style.background || d.style.backgroundColor);
      const probe = document.createElement('div'); probe.style.background = 'var(--paper)'; document.body.appendChild(probe);
      const want = getComputedStyle(probe).backgroundColor; probe.remove();
      return { want, have: frame ? getComputedStyle(frame).backgroundColor : '' };
    });
    const before = await bgOf();
    await page.evaluate(() => { document.documentElement.setAttribute('data-skin', 'terminal'); document.documentElement.setAttribute('data-theme', 'dark'); });
    await page.waitForTimeout(600);
    const after = await bgOf();
    ok(before.want !== after.want, `live: the page's own --paper changed with the skin/theme switch (${before.want} -> ${after.want})`);
    ok(after.have === after.want, `live: the mounted animation re-read the tokens and now draws on the new --paper (${after.have} vs ${after.want})`);
    ok(before.have === before.want, `live: before the switch it matched the old --paper too (${before.have} vs ${before.want})`);
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  // ================= Chinese text: the self-hosted CJK fonts are used =================
  const zh = await seed(ctx, h, '# CJK\n\nEnglish prose only here.\n\n:::motion flow caption="缓存命中时直接返回。"\n%% title: 缓存命中\nflowchart LR\n  A[用户请求] --> B{命中缓存？}\n  B -->|是| C[直接返回结果]\n  B -->|否| D[调用模型] --> C\n:::\n', '10.71.2.41');
  await h.withContext(ctx, async (context) => {
    const fontReqs = []; context.on('request', (r) => { if (/\/fonts\/cjk\//.test(r.url())) fontReqs.push(r.url()); });
    const page = await h.openOwner(ctx, context, `/v/${zh.id}?shell=press`);
    await h.waitRendered(page); await toBlock(page, 0);
    ok(await waitState(page, 0, /static/, 15000), 'CJK: block mounted');
    await page.waitForTimeout(1200);
    const info = await page.evaluate(() => { const t = [...document.querySelectorAll('#content mdshare-motion svg text')].find((x) => /用户请求/.test(x.textContent)); const cs = t && getComputedStyle(t); return { found: !!t, family: cs ? cs.fontFamily : '', w: t ? Math.round(t.getBoundingClientRect().width) : 0 }; });
    ok(info.found && info.w > 20, `CJK: the Chinese label is drawn (${info.w}px wide)`);
    ok(/WenKai|Noto|Songti|SC/i.test(info.family), `CJK: the label's font stack includes the self-hosted CJK families (${info.family.slice(0, 90)})`);
    ok(fontReqs.length > 0, `CJK: the self-hosted CJK font chunks were requested (${fontReqs.length})`);
  }, { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });


  // ================= polish: the layout is designed (final frame, every look, both widths) =================
  const POLISH = fs.readFileSync(path.join(E2E_DIR, 'fixtures', 'motion-polish.md'), 'utf8');
  const polishLooks = [
    { name: 'press-light', url: '?shell=press', theme: 'light', front: '' },
    { name: 'press-dark', url: '?shell=press', theme: 'dark', front: '' },
    { name: 'editorial-light', url: '?shell=classic', theme: 'light', front: '---\nskin: editorial\n---\n' },
  ];
  let pIp = 60;
  for (const look of polishLooks) {
    const pd = await seed(ctx, h, look.front + POLISH, `10.71.2.${pIp++}`);
    for (const width of [390, 1280]) {
      await h.withContext(ctx, async (context) => {
        await context.addInitScript((theme) => { try { localStorage.setItem('mdshare-theme', theme); } catch { /* ignore */ } }, look.theme);
        const page = await h.openOwner(ctx, context, `/v/${pd.id}${look.url}`);
        await h.waitRendered(page);
        const n = await page.locator('#content mdshare-motion').count();
        ok(n === 8, `polish ${look.name} ${width}px: all 8 blocks upgraded (${n})`);
        for (let i = 0; i < 8; i++) {
          await toBlock(page, i);
          ok(await waitState(page, i, i === 7 ? /error/ : /static/, 15000), `polish ${look.name} ${width}px #${i}: settled`);
          await page.waitForTimeout(200);
          const f = await polishFacts(page, i);
          const tag = `polish ${look.name} ${width}px #${i} (${TEMPLATES[[0, 1, 2, 3, 0, 2, 1, 4][i]]})`;
          if (i === 7) {
            ok(/could not be drawn/.test(f.fallback) && !/http|maxRetries|server-side|Error loading|127\.0\.0\.1|localhost|\bat \w+\(/.test(f.fallback) && /这张图片不存在/.test(f.fallback), `${tag}: a missing image gives a calm note + the captions, no URL / retries / stack (${JSON.stringify(f.fallback.slice(0, 110))})`);
            continue;
          }
          ok(f.texts >= 2, `${tag}: drawn text found (${f.texts})`);
          ok(f.overlaps.length === 0, `${tag}: no two texts overlap (${f.overlaps.slice(0, 3).join('; ')})`);
          ok(f.outside.length === 0, `${tag}: every text is inside the stage and inside its node (${f.outside.slice(0, 3).join('; ')})`);
          ok(f.ellipsis.length === 0, `${tag}: nothing is ellipsized (${f.ellipsis.slice(0, 3).join('; ')})`);
          ok(f.edgeThrough.length === 0, `${tag}: no edge runs through a box (${f.edgeThrough.slice(0, 3).join('; ')})`);
          ok(f.clipped.length === 0, `${tag}: the caption is whole`);
          ok(f.overflow <= 0, `${tag}: no sideways scroll`);
          if ([0, 3, 4].includes(i)) ok(f.nodes >= 3 && f.edges >= 2, `${tag}: nodes and edges are drawn and measurable (${f.nodes}/${f.edges})`);
          await shot(page, i, `polish-${look.name}-${width}-${i}`);
        }
      }, { viewport: { width, height: width < 600 ? 844 : 900 }, reducedMotion: 'reduce', isMobile: width < 600, hasTouch: width < 600 });
    }
  }

  fs.writeFileSync(path.join(path.dirname(ctx.proofPath), 'motion-block.json'), JSON.stringify(report, null, 2));
}
