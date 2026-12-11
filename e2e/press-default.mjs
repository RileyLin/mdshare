// e2e/press-default.mjs — press becomes the default look (press-full-2026-12-10/TASK-default.md).
// Runners for the press-default-* entries in features.json; run.mjs passes its own helpers in `h`.
import { scanText } from './third-party-titles.mjs';

// A body image that is a screenshot of OTHER books: it must never become this doc's jacket.
const SCREENSHOT_MD = `# Cover leak test

Intro paragraph.

![a screenshot of a shelf](https://img.example/shelf-screenshot.png)

More text after the image.
`;

// ---------- 1. no third-party titles; the jacket is never a body image ----------
export async function runPressDefaultNoThirdParty(ctx, ok, h) {
  const doc = await h.seedPaste(ctx.serverUrl, SCREENSHOT_MD, { forwardedFor: '10.94.1.1' });
  const covers = await h.ownerApi(ctx, 'GET', '/api/doc?action=shelf&covers=1');
  const c = covers.json && covers.json.covers && covers.json.covers[doc.id];
  ok(!!c && c.cover === '', `a doc whose first image is a screenshot gets the procedural jacket, not the screenshot (${JSON.stringify(c)})`);
  for (const [w, hgt] of [[1440, 900], [390, 844]]) {
    await h.withContext(ctx, async (context) => {
      await context.route('https://img.example/**', (r) => r.fulfill({ status: 404, body: '' }));
      const page = await h.openOwner(ctx, context, `/v/${doc.id}?shell=press`);
      await h.waitRendered(page);
      await page.waitForSelector('.ps-flat-cover', { timeout: 6000 });
      const r = await page.evaluate(() => ({ cover: document.documentElement.getAttribute('data-ps-cover'), text: document.body.innerText, alts: [...document.querySelectorAll('[alt],[title],[aria-label]')].map((e) => [e.getAttribute('alt'), e.getAttribute('title'), e.getAttribute('aria-label')].join(' ')).join(' ') }));
      ok(r.cover === 'procedural', `${w}: the book page draws the procedural jacket (data-ps-cover=${r.cover})`);
      const hits = scanText(r.text + ' ' + r.alts);
      ok(hits.length === 0, `${w}: no third-party press titles in the book page DOM (${hits})`);
      const shelf = await context.newPage();
      await shelf.goto(`${ctx.serverUrl}/shelf?shell=press`, { waitUntil: 'load' });
      await shelf.waitForSelector('.ps-mq-item', { timeout: 8000 });
      const s = await shelf.evaluate(() => document.body.innerText + ' ' + [...document.querySelectorAll('[alt],[title],[aria-label]')].map((e) => e.getAttribute('alt') + ' ' + e.getAttribute('title') + ' ' + e.getAttribute('aria-label')).join(' '));
      const sh = scanText(s);
      ok(sh.length === 0, `${w}: no third-party press titles in the shelf DOM (${sh})`);
      await shelf.close();
    }, { viewport: { width: w, height: hgt }, ...(w < 760 ? { isMobile: true, hasTouch: true } : {}) });
  }
}

// ---------- 2. the book-page title is readable on a phone (AA, light + dark, CJK sized) ----------
const TITLE_DOCS = [
  ['zh-long', '# 本地版 mdshare：怎么做，会不会抢了线上的生意，以及简历怎么改才对\n\n正文。'],
  ['en-long', '# The long report on everything we learned shipping the press shell to production this quarter\n\nBody.'],
  ['short', '# Notes\n\nBody.'],
];
// Contrast of an rgb(a) colour over an opaque background (alpha composited), WCAG 2.x.
export const CONTRAST_FN = `(() => {
  const parse = (c) => { const m = String(c).match(/[\\d.]+/g) || [0, 0, 0]; return { r: +m[0], g: +m[1], b: +m[2], a: m[3] == null ? 1 : +m[3] }; };
  const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
  const lum = (c) => { const ch = [c.r, c.g, c.b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]; };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  // The first opaque-ish background up the tree, composited over the page base.
  const bgOf = (el) => { const layers = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a > 0) { layers.push(c); if (c.a >= 1) break; } } let base = layers.length && layers[layers.length - 1].a >= 1 ? layers.pop() : { r: 255, g: 255, b: 255, a: 1 }; while (layers.length) base = over(layers.pop(), base); return base; };
  return { parse, over, ratio, bgOf };
})()`;
export async function runPressDefaultPhoneTitle(ctx, ok, h) {
  const docs = [];
  for (const [name, md] of TITLE_DOCS) docs.push([name, await h.seedPaste(ctx.serverUrl, md, { forwardedFor: '10.94.2.1' })]);
  for (const scheme of ['light', 'dark']) {
    await h.withContext(ctx, async (context) => {
      for (const [name, doc] of docs) {
        const page = await h.openOwner(ctx, context, `/v/${doc.id}?shell=press`);
        await h.waitRendered(page);
        await page.waitForSelector('[data-ps-title] .ps-mq-item.is-focus .ps-mq-title', { timeout: 6000 });
        if (name === 'zh-long') await page.waitForFunction(() => document.querySelector('[data-ps-title] .is-focus .ps-mq-title').getAttribute('data-cjk-phrased') === '1', null, { timeout: 6000 });
        await page.waitForTimeout(700); // the owner's library marquee swaps in after idle
        const r = await page.evaluate((fn) => {
          const C = eval(fn); // eslint-disable-line no-eval
          const t = document.querySelector('[data-ps-title] .ps-mq-item.is-focus .ps-mq-title');
          const tr = t.getBoundingClientRect(), cs = getComputedStyle(t);
          const cap = document.querySelector('.ps-caption'), capCs = getComputedStyle(cap), capBg = C.parse(capCs.backgroundColor);
          const capInk = C.parse(capCs.color);
          // worst case for a translucent scrim: the painting behind it is pure white or pure black
          const capRatio = Math.min(C.ratio(capInk, C.over(capBg, { r: 255, g: 255, b: 255, a: 1 })), C.ratio(capInk, C.over(capBg, { r: 0, g: 0, b: 0, a: 1 })));
          const rg = document.createRange(); rg.selectNodeContents(t);
          const lines = new Set([...rg.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.bottom))).size;
          return {
            ratio: C.ratio(C.parse(cs.color), C.bgOf(t)), px: parseFloat(cs.fontSize), left: tr.left, right: tr.right, w: innerWidth,
            clipped: t.scrollWidth > t.clientWidth + 1, text: t.textContent, full: t.textContent === document.querySelector('#content h1').textContent.trim(),
            visible: tr.height > 0 && tr.top >= 0 && tr.bottom <= innerHeight, lines, phrases: t.querySelectorAll('.h1-phrase').length, capRatio,
            others: [...document.querySelectorAll('[data-ps-title] .ps-mq-item:not(.is-focus)')].filter((e) => e.getBoundingClientRect().width > 0).length,
          };
        }, CONTRAST_FN);
        const tag = `${scheme} ${name}`;
        ok(r.ratio >= 4.5, `${tag}: title contrast ${r.ratio.toFixed(2)}:1 >= 4.5 against its band`);
        ok(r.visible && r.left >= 0 && r.right <= r.w && !r.clipped, `${tag}: the whole title is inside the first viewport, unclipped (${JSON.stringify({ l: r.left, r: r.right, clipped: r.clipped })})`);
        ok(r.full, `${tag}: the band shows the full title text (${r.text})`);
        ok(r.px >= (name === 'zh-long' ? 24 : 28) && r.px <= 40, `${tag}: title size ${r.px}px`);
        ok(r.others === 0, `${tag}: no other library titles are shown beside it on a phone (${r.others})`);
        if (name === 'zh-long') ok(r.phrases > 1 && r.lines >= 2, `${tag}: CJK wraps by phrase (${r.phrases} phrases, ${r.lines} lines)`);
        ok(r.capRatio >= 4.5, `${tag}: the caption over the painting is ${r.capRatio.toFixed(2)}:1 on any painting`);
        await page.close();
      }
    }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: scheme });
  }
}

// ---------- 2b. the book page on laptops: the phone's stacked order, one centred column ----------
// Riley 2026-12-16: the sticky painting beside the text "doesn't make sense" on a laptop and the
// details felt jammed; the phone page is the one he likes. From 760px up: full title band ->
// painted stage that scrolls away -> one centred column (contents rail beside it from 1180px).
const LAPTOP_MD = `# Caleb 在往哪走、背后的技术概念、跟你的工作有什么关系

*2026 年 12 月 16 日下午。资料来自今天抓下来的官网首页、About 页和文档首页，文中的数字都还没有第三方验证过。*

## 先说结论

- **他的核心判断：** agent 的成本有两头，一头是模型的 token，另一头是跑代码的机器。一个网页应用，一台服务器能同时接两千个请求；agent 不一样，每个 agent 都要一台自己的虚拟机。
- **他的方向：** 不满足于"给 agent 一个沙箱"，而是要"给自主 agent 一整台能用代码控制的电脑"。

## 一、用一个例子从头走一遍

LAPTOPMARK 正文第一段，足够长，长到在电脑上也要折成好几行，这样才量得出一行有多少字、行距是多少、段落之间的距离是多少，以及正文这一栏是不是放在页面正中间。

## 二、技术概念

正文。

## 三、他想往哪走

正文。
`;
export async function runPressBookLaptop(ctx, ok, h) {
  const doc = await h.seedPaste(ctx.serverUrl, LAPTOP_MD, { forwardedFor: '10.94.4.1' });
  for (const [w, hgt, scheme] of [[1024, 768, 'light'], [1280, 800, 'light'], [1280, 800, 'dark'], [1440, 900, 'light'], [1920, 1080, 'light']]) {
    await h.withContext(ctx, async (context) => {
      const errors = [];
      const page = await h.openOwner(ctx, context, `/v/${doc.id}?shell=press`);
      page.on('pageerror', (e) => errors.push(e.message));
      await h.waitRendered(page);
      await page.waitForSelector('[data-ps-title] .ps-mq-item.is-focus .ps-mq-title', { timeout: 6000 });
      await page.waitForTimeout(900); // the owner's library marquee swaps in after idle
      const r = await page.evaluate((fn) => {
        const C = eval(fn); // eslint-disable-line no-eval
        const box = (sel) => { const e = typeof sel === 'string' ? document.querySelector(sel) : sel; if (!e) return null; const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top + scrollY, b: b.bottom + scrollY, w: b.width, h: b.height }; };
        const hit = (a, b) => !!a && !!b && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
        const t = document.querySelector('[data-ps-title] .ps-mq-item.is-focus .ps-mq-title'), tcs = getComputedStyle(t);
        const stage = box('.ps-stage'), strip = box('.ps-strip'), art = box('.doc-layout > article'), head = box('.ps-col-head');
        const toc = document.querySelector('.doc-layout > .toc'), mob = document.querySelector('.toc-mobile');
        const p = [...document.querySelectorAll('#content p')].find((n) => n.textContent.includes('LAPTOPMARK')), pcs = getComputedStyle(p);
        const vw = document.documentElement.clientWidth;
        return {
          vw, stage, strip, art, head, titlePx: parseFloat(tcs.fontSize), titleLh: parseFloat(tcs.lineHeight), titleFont: tcs.fontFamily, ratio: C.ratio(C.parse(tcs.color), C.bgOf(t)),
          titleFull: t.textContent === document.querySelector('#content h1').textContent.trim(),
          titleBox: box(t), titleClipped: t.scrollWidth > t.clientWidth + 1,
          others: [...document.querySelectorAll('[data-ps-title] .ps-mq-item:not(.is-focus)')].filter((e) => e.getBoundingClientRect().width > 0).length,
          stagePos: getComputedStyle(document.querySelector('.ps-stage')).position,
          caption: getComputedStyle(document.querySelector('.ps-caption')).display,
          textOnArt: ['.ps-mq-title', '#content h1', '.ps-col-head', '.doc-layout > .toc'].filter((s) => { const e = document.querySelector(s); return e && e.getBoundingClientRect().width > 0 && hit(box(e), stage); }),
          tocShown: !!toc && !toc.hidden && getComputedStyle(toc).display !== 'none' && toc.getBoundingClientRect().width > 0, toc: box(toc),
          mobShown: !!mob && !mob.hidden && getComputedStyle(mob).display !== 'none' && mob.getBoundingClientRect().height > 0,
          bodyPx: parseFloat(pcs.fontSize), bodyLh: parseFloat(pcs.lineHeight),
          overflow: document.documentElement.scrollWidth - innerWidth,
        };
      }, CONTRAST_FN);
      const tag = `${w}${scheme === 'dark' ? ' dark' : ''}`;
      ok(r.strip.b <= r.stage.t + 1 && r.stage.b <= r.art.t + 1, `${tag}: title band, then the painted stage, then the text (${JSON.stringify({ strip: r.strip.b, stage: [r.stage.t, r.stage.b], art: r.art.t })})`);
      ok(r.stagePos !== 'sticky' && r.stagePos !== 'fixed' && r.stage.h <= 620 && r.stage.w >= r.vw - 40, `${tag}: the stage is a full-width band that scrolls with the page (${r.stagePos}, ${Math.round(r.stage.w)}x${Math.round(r.stage.h)})`);
      ok(r.titleFull && !r.titleClipped && r.others === 0 && r.titleBox.l >= 0 && r.titleBox.r <= r.vw && r.titleBox.b <= hgt, `${tag}: the band shows this doc's whole title in the first viewport, no neighbouring titles (${r.others})`);
      ok(r.titlePx >= 30 && r.titlePx <= 64, `${tag}: title size ${r.titlePx}px`);
      // The owner's title comes from the library marquee item (no lang attribute): CJK sizing must still apply.
      ok(r.titleLh >= r.titlePx * 1.2 && /Noto Serif SC/.test(r.titleFont), `${tag}: CJK title set as CJK (${r.titlePx}px / ${r.titleLh}px, ${r.titleFont.split(',')[0]})`);
      ok(r.ratio >= 4.5, `${tag}: title contrast ${r.ratio.toFixed(2)}:1`);
      ok(r.art.w >= 560 && r.art.w <= 700 && Math.abs((r.art.l + r.art.r) / 2 - r.vw / 2) <= 2, `${tag}: one reading column, ${Math.round(r.art.w)}px wide, centred (${Math.round((r.art.l + r.art.r) / 2)} vs ${r.vw / 2})`);
      ok(Math.abs(r.head.l - r.art.l) <= 1, `${tag}: the column's chrome lines up with the text (${Math.round(r.head.l)} vs ${Math.round(r.art.l)})`);
      ok(r.caption === 'none' && r.textOnArt.length === 0, `${tag}: no text sits on the painting (${r.caption}; ${r.textOnArt})`);
      ok(r.bodyPx === 17 && r.bodyLh >= 17 * 1.8, `${tag}: reading type ${r.bodyPx}px / ${r.bodyLh}px`);
      if (w >= 1180) ok(r.tocShown && !r.mobShown && r.toc.r <= r.art.l - 24, `${tag}: the contents are a rail left of the column (${JSON.stringify({ toc: r.toc && [Math.round(r.toc.l), Math.round(r.toc.r)], art: Math.round(r.art.l), mob: r.mobShown })})`);
      else ok(!r.tocShown && r.mobShown, `${tag}: narrow laptop: collapsible contents, no rail (${r.tocShown}, ${r.mobShown})`);
      ok(r.overflow <= 0, `${tag}: no horizontal overflow (${r.overflow})`);
      // Scroll past the stage: it is gone, the rail stays put beside the text.
      await page.evaluate((y) => window.scrollTo(0, y), Math.round(r.stage.b + 600));
      await page.waitForTimeout(250);
      const s = await page.evaluate(() => {
        const st = document.querySelector('.ps-stage').getBoundingClientRect(), toc = document.querySelector('.doc-layout > .toc');
        const tr = toc && toc.getBoundingClientRect();
        return { stageBottom: st.bottom, tocTop: tr && tr.width > 0 ? tr.top : null, bar: document.querySelector('.ps-bar').getBoundingClientRect().bottom };
      });
      ok(s.stageBottom <= 0, `${tag}: scrolled into the text, the painting is out of view (${Math.round(s.stageBottom)})`);
      if (w >= 1180) ok(s.tocTop != null && s.tocTop >= s.bar && s.tocTop <= s.bar + 80, `${tag}: the contents rail sticks under the bar (${s.tocTop} vs ${s.bar})`);
      ok(errors.length === 0, `${tag}: no page errors (${errors})`);
      if (w === 1440) await page.screenshot({ path: ctx.proofPath });
    }, { viewport: { width: w, height: hgt }, colorScheme: scheme });
  }
}

// ---------- 3. press is the default; the resolution order; the [ STYLE ] picker ----------
const st = (page) => page.evaluate(() => ({ shell: document.documentElement.getAttribute('data-shell'), page: document.documentElement.getAttribute('data-shell-page'), skin: document.documentElement.getAttribute('data-skin'), saved: localStorage.getItem('mds_shell'), frame: !!document.querySelector('.ps-stage') }));
async function pickStyle(page, v) {
  await page.click('#btn-aa');
  await page.waitForSelector('#style-seg button[data-v="press"]', { state: 'visible', timeout: 4000 });
  await Promise.all([page.waitForEvent('load', { timeout: 10000 }), page.click(`#style-seg button[data-v="${v}"]`)]);
}
export async function runPressDefaultResolution(ctx, ok, h) {
  const plain = await h.seedPaste(ctx.serverUrl, '# Plain doc\n\nNo page settings at all. PLAINMARK', { forwardedFor: '10.94.3.1' });
  const styled = await h.seedPaste(ctx.serverUrl, '---\nskin: research\n---\n# Research styled\n\nBody.', { forwardedFor: '10.94.3.2' });
  const pinned = await h.seedPaste(ctx.serverUrl, '---\nshell: classic\n---\n# Pinned classic\n\nBody.', { forwardedFor: '10.94.3.3' });
  await h.ownerApi(ctx, 'PATCH', '/api/pin', { id: plain.id, kind: 'paste', is_public: true });
  // a first-time visitor (nothing saved): press everywhere
  await h.withContext(ctx, async (context) => {
    const anon = await h.openAnon(ctx, context, `/v/${plain.id}`);
    await h.waitRendered(anon);
    await anon.waitForSelector('.ps-stage', { timeout: 6000 });
    const a = await st(anon);
    ok(a.shell === 'press' && a.page === 'doc' && a.frame, `a shared-link visitor with nothing saved gets press by default (${JSON.stringify(a)})`);
    ok(await anon.evaluate(() => document.getElementById('content').innerText.includes('PLAINMARK')), 'the visitor reads the document');
    await anon.close();
  }, { viewport: { width: 1280, height: 900 }, pressDefault: true });
  await h.withContext(ctx, async (context) => {
    const page = await h.openOwner(ctx, context, `/v/${plain.id}`);
    await h.waitRendered(page);
    let s = await st(page);
    ok(s.shell === 'press' && s.saved === null, `owner, nothing saved -> press (${JSON.stringify(s)})`);
    for (const [path, name] of [['/settings', 'Settings'], ['/inbox', 'Inbox'], ['/v/zzzzzzzzzz', '404'], ['/guide', 'the guide']]) {
      await h.gotoResilient(page, `${ctx.serverUrl}${path}`, { waitUntil: 'load' });
      const p = await st(page);
      ok(p.shell === 'press' && p.page === 'page' && !p.frame, `${name} takes the press look by default (${JSON.stringify(p)})`);
    }
    // sweep items: no emoji tile on the 404, no orange dot in the wordmark, no rounded cards
    await h.gotoResilient(page, `${ctx.serverUrl}/v/zzzzzzzzzz`, { waitUntil: 'load' });
    const sw = await page.evaluate(() => ({
      glyph: (() => { const g = document.querySelector('.msg .glyph'); return g ? getComputedStyle(g).display : 'none'; })(),
      dot: (() => { const d = document.querySelector('.wordmark i'); return d ? getComputedStyle(d).display : 'none'; })(),
      radius: getComputedStyle(document.querySelector('.msg .btn, .msg a') || document.body).borderTopLeftRadius,
      kicker: getComputedStyle(document.querySelector('.msg h1'), '::before').content,
    }));
    ok(sw.glyph === 'none' && sw.dot === 'none' && sw.radius === '0px' && /¶ mdshare/.test(sw.kicker), `404 in the press language: no emoji tile, no dot, square, ¶ mdshare kicker (${JSON.stringify(sw)})`);
    // a styled document keeps its look; `shell: classic` pins classic
    await h.gotoResilient(page, `${ctx.serverUrl}/v/${styled.id}`, { waitUntil: 'load' }); await h.waitRendered(page);
    s = await st(page);
    ok(s.shell === null && s.skin === 'research', `a document with skin: research keeps it on the classic shell (${JSON.stringify(s)})`);
    await h.gotoResilient(page, `${ctx.serverUrl}/v/${pinned.id}`, { waitUntil: 'load' }); await h.waitRendered(page);
    ok((await st(page)).shell === null, 'frontmatter shell: classic pins classic');
    // the picker: Press is current; Classic; a skin; back to Press
    await h.gotoResilient(page, `${ctx.serverUrl}/v/${plain.id}`, { waitUntil: 'load' }); await h.waitRendered(page);
    await page.click('#btn-aa');
    const cur = await page.evaluate(() => [...document.querySelectorAll('#style-seg button')].map((b) => b.getAttribute('data-v') + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')));
    ok(cur[0] === 'press*' && cur.includes('classic') && cur.includes('research'), `Aa → Style lists Press (current), Classic and the skins (${cur})`);
    ok(await page.evaluate(() => getComputedStyle(document.getElementById('skin-seg').closest('.aa-group')).display === 'none'), 'the separate Skin row is hidden while press is on');
    await page.keyboard.press('Escape');
    await pickStyle(page, 'classic'); await h.waitRendered(page);
    s = await st(page);
    ok(s.shell === null && s.saved === 'classic' && !s.frame, `Style → Classic: the previous default look, saved (${JSON.stringify(s)})`);
    await h.gotoResilient(page, `${ctx.serverUrl}/settings`, { waitUntil: 'load' });
    ok((await st(page)).shell === null && await page.locator('#style-seg button[data-v="classic"][aria-pressed="true"]').count() === 1, 'the choice follows to other pages and Settings shows it');
    await h.gotoResilient(page, `${ctx.serverUrl}/v/${plain.id}`, { waitUntil: 'load' }); await h.waitRendered(page);
    await pickStyle(page, 'research'); await h.waitRendered(page);
    s = await st(page);
    ok(s.shell === null && s.skin === 'research', `Style → Research: that skin on the classic shell (${JSON.stringify(s)})`);
    await pickStyle(page, 'press'); await h.waitRendered(page);
    await page.waitForSelector('.ps-stage', { timeout: 6000 });
    s = await st(page);
    ok(s.shell === 'press' && s.saved === 'press' && s.skin === null, `Style → Press brings the book back (${JSON.stringify(s)})`);
    // ?shell= links
    await h.gotoResilient(page, `${ctx.serverUrl}/v/${plain.id}?shell=classic`, { waitUntil: 'load' }); await h.waitRendered(page);
    s = await st(page);
    ok(s.shell === null && s.saved === 'classic', '?shell=classic switches and persists');
    await h.gotoResilient(page, `${ctx.serverUrl}/v/${plain.id}?shell=press`, { waitUntil: 'load' }); await h.waitRendered(page);
    ok((await st(page)).shell === 'press', '?shell=press switches back');
  }, { viewport: { width: 1280, height: 900 }, pressDefault: true });
  // the folded pills: on a phone nothing floats over the text; the ⋯ menu carries them
  await h.withContext(ctx, async (context) => {
    const page = await h.openOwner(ctx, context, `/v/${plain.id}`);
    await h.waitRendered(page);
    await page.waitForSelector('.ps-stage', { timeout: 6000 });
    await page.waitForFunction(() => !!document.getElementById('modes-pill') || !!document.getElementById('restyle-pill'), null, { timeout: 6000 }).catch(() => {});
    const r = await page.evaluate(() => ({
      pills: ['modes-pill', 'restyle-pill'].map((id) => document.getElementById(id)).filter((e) => e && e.getBoundingClientRect().width > 0).length,
      exist: ['modes-pill', 'restyle-pill'].filter((id) => document.getElementById(id)).length,
    }));
    await page.click('#btn-more');
    const items = await page.evaluate(() => [...document.querySelectorAll('#more-pop .ps-fold')].filter((b) => !b.hidden).length);
    ok(r.pills === 0 && items === r.exist, `the floating pills fold into ⋯ (${r.exist} pill(s) -> ${items} menu item(s), ${r.pills} still floating)`);
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, pressDefault: true });
}
