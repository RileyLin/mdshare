// e2e/press-shell.mjs — press shell P1 (press-full-2026-12-10, docs/ARCHITECTURE.md). Runners for
// the press-shell-* entries in features.json; run.mjs passes its own helpers in `h` so this file
// adds no second harness. WebGL is optional in CI's headless Chromium: assertions that need the
// 3D scene run only when the browser reports WebGL2, and the flat fallback is always forced and
// checked separately (MDS_PRESS_NOGL, reducedMotion, Motion off).

const BLOCKS_MD = (tag) => `# Press shell block test ${tag}

PRESSMARK opening paragraph with **bold**, a [link](https://example.com) and \`code\`.

## A table

| Name | Value | Note |
|---|---|---|
| alpha | 1 | first |
| beta | 2 | second |

## Code

\`\`\`js
const pressShell = true;
\`\`\`

> [!NOTE]
> A callout inside the shell.

:::question
Ship the press shell behind the flag?

- [ ] Yes
- [ ] Adjust
- [ ] No

Recommended: Yes
Intent: decision
:::

## Long section

${Array.from({ length: 14 }, (_, i) => `Paragraph ${i + 1} SELECTMARK${i} keeps the column long enough to scroll; the stage stays sticky on desktop.`).join('\n\n')}
`;

async function shellState(page) {
  return page.evaluate(() => ({
    shell: document.documentElement.getAttribute('data-shell'),
    page: document.documentElement.getAttribute('data-shell-page'),
    mode: document.documentElement.getAttribute('data-shell-mode'),
    overflow: document.documentElement.scrollWidth - innerWidth,
    url: location.pathname + location.search,
  }));
}
async function hasWebGL2(page) { return page.evaluate(() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } }); }
// Requests seen on this page so far: the listener (attached after goto) plus the page's own
// resource timing, so a request made before the listener existed still counts.
function netLog(page) {
  const urls = [];
  page.on('request', (r) => urls.push(r.url()));
  return {
    has: async (re) => urls.some((u) => re.test(u)) || (await page.evaluate((src) => performance.getEntriesByType('resource').some((e) => new RegExp(src).test(e.name)), re.source)),
  };
}

// ---------- 1. the flag; the default stays the default ----------
export async function runPressShellFlag(ctx, ok, h) {
  const doc = await h.seedPaste(ctx.serverUrl, BLOCKS_MD('flag'), { forwardedFor: '10.93.1.1' });
  await h.withContext(ctx, async (context) => {
    const page = await h.openOwner(ctx, context, `/v/${doc.id}`);
    const net = netLog(page);
    await h.waitRendered(page);
    const s = await shellState(page);
    ok(s.shell === null, `no flag -> the default shell (data-shell=${s.shell})`);
    ok(await page.locator('.ps-bar, .ps-stage').count() === 0, 'the default shell renders no press frame');
    await page.reload(); await h.waitRendered(page);
    ok(!(await net.has(/press-shell\/(shell\.js|scene\.mjs)|three-press/)), 'the default shell downloads no press JS and no three.js');
    const before = await page.evaluate(() => document.getElementById('content').textContent);

    await h.gotoResilient(page, `${ctx.serverUrl}/v/${doc.id}?shell=press`, { waitUntil: 'load' });
    await h.waitRendered(page);
    await page.waitForSelector('.ps-stage', { timeout: 5000 });
    const p = await shellState(page);
    ok(p.shell === 'press' && p.page === 'doc', `?shell=press turns the shell on (${JSON.stringify(p)})`);
    ok(p.url === `/v/${doc.id}`, `?shell= is stripped from the address bar (got ${p.url})`);
    const after = await page.evaluate(() => document.getElementById('content').textContent);
    ok(after === before, 'the reader text is identical in both shells (the shell never edits #content)');

    await h.gotoResilient(page, `${ctx.serverUrl}/v/${doc.id}`, { waitUntil: 'load' });
    ok((await shellState(page)).shell === 'press', 'the opt-in persists on this device (localStorage)');
    await h.gotoResilient(page, `${ctx.serverUrl}/dashboard`, { waitUntil: 'load' });
    const lib = await shellState(page);
    ok(lib.shell === 'press' && lib.page === 'page' && await page.locator('.ps-bar, .ps-stage').count() === 0, `other pages (Library) take the press look but build no press frame (${JSON.stringify(lib)})`);
    await h.gotoResilient(page, `${ctx.serverUrl}/v/${doc.id}?shell=default`, { waitUntil: 'load' });
    ok((await shellState(page)).shell === null && await page.evaluate(() => localStorage.getItem('mds_shell')) === 'classic', '?shell=default (alias of classic) turns it off and saves the classic choice');
  }, { viewport: { width: 1280, height: 900 } });

  // frontmatter opt-in works for a visitor with no stored preference; `shell: default` pins it off
  const fm = await h.seedPaste(ctx.serverUrl, `---\nshell: press\nbackdrop: kuncan-spring\n---\n${BLOCKS_MD('fm')}`, { forwardedFor: '10.93.1.2' });
  const pin = await h.seedPaste(ctx.serverUrl, `---\nshell: default\n---\n# Pinned default\n\nBody.`, { forwardedFor: '10.93.1.3' });
  await h.withContext(ctx, async (context) => {
    const page = await h.openOwner(ctx, context, `/v/${fm.id}`);
    await h.waitRendered(page);
    const s = await shellState(page);
    ok(s.shell === 'press', 'frontmatter `shell: press` opts that document in');
    ok(await page.evaluate(() => !document.querySelector('#content').innerText.includes('shell: press')), 'the shell/backdrop frontmatter keys keep the block valid (not shown as text)');
    ok(await page.evaluate(() => Array.from(document.querySelectorAll('.ps-paint-img')).some((i) => /kuncan-spring/.test(i.src))), '`backdrop:` picks that painting');
    await page.evaluate(() => localStorage.setItem('mds_shell', 'press'));
    await h.gotoResilient(page, `${ctx.serverUrl}/v/${pin.id}`, { waitUntil: 'load' });
    ok((await shellState(page)).shell === null, 'frontmatter `shell: default` wins over a stored opt-in');
  }, { viewport: { width: 1280, height: 900 } });
}

// ---------- 2. the shelf: library, marquee, focus, open a book ----------
export async function runPressShellShelf(ctx, ok, h) {
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await h.seedPaste(ctx.serverUrl, i === 2 ? `# 中文标题的书 ${i}\n\n${'中文正文。'.repeat(200)}` : `# Shelf book ${i}\n\n${'Words '.repeat(200 * (i + 1))}`, { forwardedFor: `10.93.2.${i + 1}` })).id);
  const covers = await h.ownerApi(ctx, 'GET', '/api/doc?action=shelf&covers=1');
  const c0 = covers.json && covers.json.covers && covers.json.covers[ids[0]];
  ok(!!c0 && typeof c0.chars === 'number' && !('content' in c0), `shelf covers=1 returns {chars, cover, backdrop} per doc, never content (${JSON.stringify(c0)})`);
  ok(covers.json.covers[ids[4]].chars > covers.json.covers[ids[0]].chars, 'chars grows with the document (thickness ∝ length)');
  const plain = await h.ownerApi(ctx, 'GET', '/api/doc?action=shelf');
  ok(plain.json && !('covers' in plain.json), 'the default shelf call is unchanged (no covers key)');

  for (const [w, hgt] of [[1440, 900], [390, 844]]) {
    await h.withContext(ctx, async (context) => {
      const page = await h.openOwner(ctx, context, '/shelf?shell=press');
      const net = netLog(page);
      await page.waitForSelector('.ps-mq-item', { timeout: 6000 });
      const gl = await hasWebGL2(page);
      const s = await shellState(page);
      ok(s.shell === 'press' && s.page === 'shelf', `${w}: the shelf is in the press shell`);
      ok(s.mode === (gl ? 'gl' : 'flat'), `${w}: mode follows WebGL2 availability (gl=${gl}, mode=${s.mode})`);
      ok(s.overflow <= 0, `${w}: no horizontal overflow (${s.overflow})`);
      const n = await page.locator('.ps-mq-item').count();
      ok(n >= 5, `${w}: every library doc is a marquee title (${n})`);
      ok(await page.locator('.ps-mq-item.is-focus').count() === 1, `${w}: exactly one focused title`);
      ok(await page.evaluate(() => document.querySelector('#shelf') && getComputedStyle(document.querySelector('#shelf')).display === 'none'), `${w}: the default shelf DOM stays in the page, hidden`);
      const first = await page.evaluate(() => document.querySelector('.ps-mq-item.is-focus').getAttribute('data-i'));
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction((f) => document.querySelector('.ps-mq-item.is-focus').getAttribute('data-i') !== f, first, { timeout: 4000 });
      ok(true, `${w}: ArrowRight moves the focus to the next book`);
      const cap = await page.textContent('.ps-cap-title');
      const focTitle = await page.textContent('.ps-mq-item.is-focus .ps-mq-title');
      ok(cap === focTitle, `${w}: the caption follows the focused book ("${cap}")`);
      if (gl) {
        await page.waitForTimeout(400);
        ok((await net.has(/three-press-0\.169\.0\.min\.js/)), `${w}: three.js loads lazily in WebGL mode`);
      }
      // open the focused book (Enter / the Enter-to-open label)
      const target = await page.evaluate(() => document.querySelector('.ps-open').getAttribute('href'));
      await Promise.all([page.waitForURL((u) => u.pathname === target, { timeout: 8000 }), page.click('.ps-open')]);
      await h.waitRendered(page);
      await page.waitForSelector('.ps-stage', { timeout: 5000 });
      ok((await shellState(page)).page === 'doc', `${w}: opening a book lands on its book page in the shell`);
      if (w === 1440) await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-book.png') });
    }, { viewport: { width: w, height: hgt }, ...(w < 760 ? { isMobile: true, hasTouch: true } : {}) });
  }
  await h.withContext(ctx, async (context) => {
    const page = await h.openOwner(ctx, context, '/shelf?shell=press');
    await page.waitForSelector('.ps-mq-item', { timeout: 6000 });
    await page.waitForTimeout(600);
    await page.screenshot({ path: ctx.proofPath });
  }, { viewport: { width: 1440, height: 900 } });
}

// ---------- 3. the book page: every block + feedback UI inside the shell, ESC, no CLS ----------
export async function runPressShellBook(ctx, ok, h) {
  const doc = await h.seedPaste(ctx.serverUrl, BLOCKS_MD('book'), { forwardedFor: '10.93.3.1' });
  for (const [w, hgt] of [[1440, 900], [390, 844]]) {
    await h.withContext(ctx, async (context) => {
      await context.addInitScript(() => {
        window.__cls = 0;
        try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch { /* unsupported */ }
      });
      const page = await h.openOwner(ctx, context, `/v/${doc.id}?shell=press`);
      await h.waitRendered(page);
      await page.waitForSelector('.ps-stage', { timeout: 5000 });
      await page.waitForTimeout(900);
      const r = await page.evaluate(() => {
        const col = document.querySelector('.ps-col'), c = document.getElementById('content');
        const inCol = (sel) => { const e = document.querySelector(sel); return !!e && col.contains(e); };
        const st = document.querySelector('.ps-stage').getBoundingClientRect(), cr = col.getBoundingClientRect();
        return {
          table: inCol('#content table'), code: inCol('#content pre'), callout: inCol('#content .md-callout'), question: inCol('#content .md-question'),
          header: inCol('.app-header'), esc: !!document.querySelector('.ps-esc'), contentInCol: col.contains(c),
          stageLeftOfCol: st.right <= cr.left + 1, stageAboveCol: st.bottom <= cr.top + 1,
          ink: getComputedStyle(document.documentElement).getPropertyValue('--ink').trim(), mono: getComputedStyle(document.documentElement).getPropertyValue('--mono'),
          byline: getComputedStyle(document.querySelector('#content h1'), '::after').content,
          overflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
      ok(r.contentInCol && r.table && r.code && r.callout && r.question, `${w}: every block renders inside the shell's text column (${JSON.stringify(r)})`);
      ok(r.header && r.esc, `${w}: owner chrome + the back-to-shelf link live in the column`);
      // Stacked at every width since 2026-12-16 (Riley: the side-by-side split read badly on a laptop); press-book-laptop pins the laptop layout.
      ok(r.stageAboveCol && !r.stageLeftOfCol, `${w}: the painted stage sits above the text`);
      ok(r.ink === '#1d1a16' && /Press Mono/.test(r.mono), `${w}: the shell sets the tokens blocks read (--ink ${r.ink})`);
      ok(/by .+/.test(r.byline) && !/\+/.test(r.byline), `${w}: the "by …" byline (${r.byline})`);
      ok(r.overflow <= 0, `${w}: no horizontal overflow (${r.overflow})`);
      // question card answered inside the shell
      await page.click('.md-question .mq-choice.mq-recommended');
      await page.waitForFunction(() => document.querySelector('.md-question').classList.contains('mq-answered'), null, { timeout: 4000 });
      ok(true, `${w}: a question card answers inside the shell`);
      ok(/1\s*\/\s*1/.test(await page.textContent('#qc-pill')), `${w}: the dock counts the answer`);
      // the label toolbar on a text selection
      const quote = await h.selectText(page, 'SELECTMARK3', 14);
      await page.waitForSelector('#fb-bar:not([hidden])', { timeout: 3000 });
      ok(!!quote, `${w}: selecting text opens the label toolbar inside the shell`);
      ok(await page.evaluate(() => { const b = document.getElementById('fb-bar').getBoundingClientRect(); return b.width > 0 && b.left >= 0 && b.right <= innerWidth; }), `${w}: the label toolbar stays inside the viewport`);
      const cls = await page.evaluate(() => window.__cls);
      ok(cls < 0.1, `${w}: no layout shift (CLS ${cls.toFixed(3)})`);
      if (w === 1440) {
        await page.keyboard.press('Escape'); // closes the toolbar first
        await page.mouse.click(5, 300);
        await page.waitForTimeout(150);
        await Promise.all([page.waitForURL((u) => u.pathname === '/shelf', { timeout: 6000 }), page.keyboard.press('Escape')]);
        ok(true, '[ESC] goes back to the shelf');
        await page.waitForSelector('.ps-mq-item.is-focus', { timeout: 6000 });
        const back = await page.evaluate(() => document.querySelector('.ps-mq-item.is-focus').getAttribute('href'));
        ok(back === `/v/${doc.id}`, `the shelf comes back focused on the book you left (${back})`);
      } else {
        await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-390.png') });
        // Scrolled down into the text, the stage (and its canvas) is off-screen and its render loop
        // sleeps: "to shelf" must still navigate instead of waiting on a fly-out that never draws.
        await page.keyboard.press('Escape');
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await page.waitForTimeout(200);
        const off = await page.evaluate(() => document.querySelector('.ps-stage').getBoundingClientRect().bottom <= 0);
        await Promise.all([page.waitForURL((u) => u.pathname === '/shelf', { timeout: 6000 }), page.click('.ps-esc')]);
        ok(off, `${w}: "to shelf" works when the painted stage is scrolled out of view`);
      }
    }, { viewport: { width: w, height: hgt }, ...(w < 760 ? { isMobile: true, hasTouch: true } : {}) });
  }
  await h.withContext(ctx, async (context) => {
    const page = await h.openOwner(ctx, context, `/v/${doc.id}?shell=press`);
    await h.waitRendered(page);
    await page.waitForTimeout(800);
    await page.screenshot({ path: ctx.proofPath });
  }, { viewport: { width: 1440, height: 900 } });
}

// ---------- 4. the shared-link view ----------
export async function runPressShellShared(ctx, ok, h) {
  const doc = await h.seedPaste(ctx.serverUrl, BLOCKS_MD('shared'), { forwardedFor: '10.93.4.1' });
  await h.ownerApi(ctx, 'PATCH', '/api/pin', { id: doc.id, kind: 'paste', is_public: true });
  const priv = await h.seedPaste(ctx.serverUrl, `---\nshell: press\n---\n# Private one\n\nSecret body PRIVMARK.`, { forwardedFor: '10.93.4.2' });
  await h.withContext(ctx, async (context) => {
    const page = await h.openAnon(ctx, context, `/v/${doc.id}?shell=press`);
    await h.waitRendered(page);
    await page.waitForSelector('.ps-stage', { timeout: 5000 });
    const r = await page.evaluate(() => ({
      esc: !!document.querySelector('.ps-esc'), shared: /Shared document/.test(document.querySelector('.ps-bar').textContent),
      text: document.getElementById('content').innerText.includes('PRESSMARK'), q: !!document.querySelector('#content .md-question'),
      wordmark: document.querySelector('.ps-wordmark').getAttribute('href'),
    }));
    ok(r.text && r.q, 'a shared-link visitor reads the whole document (blocks included) in the shell');
    ok(!r.esc && r.shared && r.wordmark === '/', 'a visitor gets no shelf link, only this book (Shared document)');
    await page.waitForTimeout(500);
    const net = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((u) => /action=shelf/.test(u)).length);
    ok(net === 0, 'a visitor never requests the owner\'s library');
    const gate = await h.openAnon(ctx, context, `/v/${priv.id}`);
    const body = await gate.evaluate(() => document.body.innerText);
    ok(!body.includes('PRIVMARK') && await gate.locator('.ps-stage').count() === 0, 'a private doc still shows only the gate, even with `shell: press`');
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
}

// ---------- 5. fallbacks: NoWebGL, reduced motion, Motion off ----------
export async function runPressShellFallbacks(ctx, ok, h) {
  for (let i = 0; i < 3; i++) await h.seedPaste(ctx.serverUrl, `# Fallback book ${i}\n\nBody ${i}.`, { forwardedFor: `10.93.5.${i + 1}` });
  const doc = await h.seedPaste(ctx.serverUrl, BLOCKS_MD('fallback'), { forwardedFor: '10.93.5.9' });
  const cases = [
    ['NoWebGL', { viewport: { width: 1280, height: 900 } }, (c) => c.addInitScript(() => { window.MDS_PRESS_NOGL = true; })],
    ['reduced motion', { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' }, null],
    ['Motion off', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, (c) => c.addInitScript(() => { try { localStorage.setItem('mdshare-motion', 'off'); } catch { /* about:blank */ } })],
  ];
  for (const [name, opts, init] of cases) {
    await h.withContext(ctx, async (context) => {
      if (init) await init(context);
      const page = await h.openOwner(ctx, context, '/shelf?shell=press');
      const net = netLog(page);
      await page.waitForSelector('.ps-flat-book img', { timeout: 6000 });
      const s = await shellState(page);
      ok(s.mode === 'flat', `${name}: the shelf falls back to flat covers (mode=${s.mode})`);
      const n = await page.locator('.ps-flat-book').count();
      ok(n >= 4 && n === await page.locator('.ps-mq-item').count(), `${name}: one flat cover per book (${n})`);
      ok(await page.evaluate(() => getComputedStyle(document.querySelector('.ps-canvas')).display === 'none'), `${name}: no canvas`);
      await h.gotoResilient(page, `${ctx.serverUrl}/v/${doc.id}`, { waitUntil: 'load' });
      await h.waitRendered(page);
      await page.waitForSelector('.ps-flat-cover', { timeout: 5000 });
      ok((await shellState(page)).mode === 'flat', `${name}: the book page shows the flat book`);
      ok(!(await net.has(/three-press|scene\.mjs/)), `${name}: three.js is never downloaded`);
      if (name === 'NoWebGL') await page.screenshot({ path: ctx.proofPath });
    }, opts);
  }
}

// ---------- 6. the list view: the shelf's other face, in the same look ----------
export async function runPressShellList(ctx, ok, h) {
  const needle = `listneedle${Math.random().toString(36).slice(2, 8)}`;
  const ids = [];
  for (let i = 0; i < 6; i++) {
    const md = i === 2 ? `# 中文列表标题 ${i}\n\n${'中文正文。'.repeat(300)} ${needle}` : `# List book ${i} ${i % 2 ? 'with a rather long title that has to wrap on a phone screen without any sideways scroll' : ''}\n\n${'Words '.repeat(300 * (i + 1))}${i === 4 ? ` ${needle}` : ''}`;
    ids.push((await h.seedPaste(ctx.serverUrl, md, { forwardedFor: `10.93.6.${i + 1}` })).id);
  }
  await h.ownerApi(ctx, 'POST', '/api/doc?action=retag', { id: ids[1], topics: ['life-finance'] });
  await h.ownerApi(ctx, 'POST', '/api/doc?action=retag', { id: ids[3], topics: ['life-finance'] });

  // The owner API's read limiter is 60/min per IP and every shelf/book load costs one; these contexts use their own
  // client address so a long run of press features cannot starve the features that follow (a 429 leaves the shelf empty).
  for (const [w, hgt] of [[1440, 900], [390, 844]]) {
    await h.withContext(ctx, async (context) => {
      await context.setExtraHTTPHeaders({ 'x-forwarded-for': `10.93.6.${w === 1440 ? 201 : 202}` });
      const page = await h.openOwner(ctx, context, '/shelf?shell=press');
      await page.waitForSelector('.ps-mq-item', { timeout: 6000 });
      // labels: margin notes, not [ BRACKETS ]
      const lab = await page.evaluate(() => Array.from(document.querySelectorAll('.ps-label')).map((e) => ({ t: e.textContent, pil: getComputedStyle(e, '::before').content, mono: getComputedStyle(e).fontFamily, up: getComputedStyle(e).textTransform })));
      ok(lab.length >= 3 && lab.every((l) => !/[[\]]/.test(l.t) && l.up === 'none' && /Press Mono|monospace/.test(l.mono)), `${w}: labels are mono sentence-case without brackets (${lab.map((l) => l.t).join(' | ')})`);
      ok(lab.filter((l) => /Recent|Library/.test(l.t)).every((l) => /¶/.test(l.pil)), `${w}: section labels carry the pilcrow marker`);
      ok(await page.evaluate(() => document.querySelector('.ps-classic').getAttribute('href')) === '/shelf?shell=default', `${w}: the classic shelf stays reachable (Classic link)`);
      ok(await page.evaluate(() => document.querySelector('.ps-vbtn[aria-pressed="true"]').textContent) === 'Shelf', `${w}: the shelf is the first-visit view`);
      const shelfY = await page.evaluate(() => { window.scrollTo(0, 240); return window.scrollY; });
      // The shelf's focus follows the scroll through a damped animation; wait until it has arrived on the book this
      // scroll position selects (marquee items carry data-i), not a fixed 400 ms that a slow runner can outrun.
      await page.waitForFunction((y) => { const f = document.querySelector('.ps-mq-item.is-focus'); return !!f && Number(f.getAttribute('data-i')) === Math.round(y / (innerWidth < 760 ? 90 : 120)); }, shelfY, { timeout: 8000 });
      const focusedBefore = await page.evaluate(() => document.querySelector('.ps-mq-item.is-focus').getAttribute('href'));

      await page.click('.ps-vbtn:text-is("List")');
      await page.waitForSelector('html[data-ps-view="list"] .ps-row', { timeout: 6000 });
      const L = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('.ps-row')), rects = rows.map((r) => r.getBoundingClientRect());
        const t = rows[0].querySelector('.ps-row-title'), m = rows[0].querySelector('.ps-row-meta');
        const list = document.querySelector('.ps-list');
        return {
          n: rows.length, oneEach: rects.every((r, i) => i === 0 || r.top > rects[i - 1].top + 20), sameLeft: new Set(rects.map((r) => Math.round(r.left))).size === 1,
          overflow: document.documentElement.scrollWidth - innerWidth, titlePx: parseFloat(getComputedStyle(t).fontSize), titleFont: getComputedStyle(t).fontFamily,
          meta: m.textContent, metaFont: getComputedStyle(m).fontFamily, listTag: list.tagName, labelled: !!document.getElementById(list.getAttribute('aria-labelledby')),
          ol: !!document.querySelector('.ps-sec ol.ps-rows li > a.ps-row'), pressed: Array.from(document.querySelectorAll('.ps-vbtn')).map((b) => b.getAttribute('aria-pressed')).join(','),
          shelfHidden: getComputedStyle(document.querySelector('.ps-stage')).display === 'none', bg: getComputedStyle(document.documentElement).backgroundColor,
          cur: document.querySelector('.ps-row.is-current') && document.querySelector('.ps-row.is-current').getAttribute('data-id'),
        };
      });
      ok(L.n >= 6 && L.oneEach && L.sameLeft, `${w}: one book per row, stacked (${L.n} rows)`);
      ok(L.overflow <= 0, `${w}: list view has no sideways scroll (${L.overflow})`);
      ok(L.titlePx >= 24 && /Newsreader|Noto Serif|serif/.test(L.titleFont), `${w}: large serif title (${L.titlePx}px ${L.titleFont.slice(0, 30)})`);
      ok(/Press Mono|monospace/.test(L.metaFont) && /\b\d+ (min read|分钟)|分钟/.test(L.meta) && /\d/.test(L.meta), `${w}: mono meta line with date and reading time ("${L.meta}")`);
      ok(L.listTag === 'SECTION' && L.labelled && L.ol && L.pressed === 'false,true', `${w}: real list semantics, labelled region, aria-pressed toggle`);
      ok(L.shelfHidden && L.bg === (await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)), `${w}: the 3D shelf steps aside; same paper tone (${L.bg})`);
      ok(await page.evaluate(() => localStorage.getItem('mds_shelf_view')) === 'list' && (await page.evaluate(() => location.search)) === '?view=list', `${w}: the choice is remembered and in the URL`);
      ok(L.cur === focusedBefore.replace('/v/', ''), `${w}: the list opens on the book the shelf was on (${L.cur})`);
      void shelfY;

      // keyboard: / focuses search; arrows walk rows
      await page.keyboard.press('/');
      ok(await page.evaluate(() => document.activeElement.id) === 'ps-q', `${w}: "/" focuses search`);
      await page.keyboard.press('ArrowDown');
      ok(await page.evaluate(() => document.activeElement.classList.contains('ps-row')), `${w}: ArrowDown from search lands on the first row`);
      const first = await page.evaluate(() => document.activeElement.getAttribute('data-id'));
      await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
      const third = await page.evaluate(() => document.activeElement.getAttribute('data-id'));
      ok(third && third !== first, `${w}: ArrowDown walks the rows (${first} -> ${third})`);
      const ring = await page.evaluate(() => { const c = getComputedStyle(document.activeElement); return { w: c.outlineWidth, s: c.outlineStyle, title: getComputedStyle(document.activeElement.querySelector('.ps-row-title')).color }; });
      ok(ring.s !== 'none' && parseFloat(ring.w) >= 2, `${w}: a visible focus ring on the focused row (${ring.w} ${ring.s})`);

      // place is kept going back to the shelf
      await page.click('.ps-vbtn:text-is("Shelf")');
      await page.waitForSelector('html[data-ps-view="shelf"]', { timeout: 3000 });
      await page.waitForFunction((id) => document.querySelector('.ps-mq-item.is-focus') && document.querySelector('.ps-mq-item.is-focus').getAttribute('href') === `/v/${id}`, third, { timeout: 5000 });
      ok(true, `${w}: back on the shelf, focused on the row the reader was on`);
      ok(await page.evaluate(() => localStorage.getItem('mds_shelf_view')) === 'shelf', `${w}: the shelf choice is remembered too`);
      await page.click('.ps-vbtn:text-is("List")');
      await page.waitForSelector('html[data-ps-view="list"] .ps-row.is-current', { timeout: 3000 });
      const vis = await page.evaluate(() => { const r = document.querySelector('.ps-row.is-current').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
      ok(vis, `${w}: and the list scrolls that row into view`);

      // search + filters (the classic shelf's endpoint)
      await page.fill('#ps-q', needle);
      await page.waitForFunction(() => /result/.test(document.querySelector('.ps-list-status').textContent), null, { timeout: 6000 });
      const sr = await page.evaluate(() => ({ n: document.querySelectorAll('.ps-row').length, snip: !!document.querySelector('.ps-row-snip mark'), st: document.querySelector('.ps-list-status').textContent }));
      ok(sr.n === 2 && sr.snip, `${w}: search finds the 2 docs with the needle and highlights it (${sr.st})`);
      await page.fill('#ps-q', '');
      await page.waitForFunction(() => document.querySelectorAll('.ps-row').length >= 6 && /documents/.test(document.querySelector('.ps-list-status').textContent), null, { timeout: 6000 });
      await page.click('.ps-fbtn');
      await page.waitForSelector('.ps-filters:not([hidden])', { timeout: 2000 });
      await page.waitForFunction(() => document.querySelectorAll('.ps-sel')[0].options.length > 1, null, { timeout: 5000 });
      await page.selectOption('.ps-sel >> nth=0', 'life-finance');
      await page.waitForFunction(() => document.querySelectorAll('.ps-row').length === 2, null, { timeout: 4000 });
      ok(true, `${w}: the Topic filter narrows the list to that shelf`);
      await page.fill('.ps-date >> nth=0', '2999-01-01');
      await page.waitForFunction(() => /No documents match/.test(document.querySelector('.ps-list-status').textContent), null, { timeout: 4000 });
      ok(true, `${w}: the date filter can empty the list, with a clear message`);
      await page.click('.ps-fclear');
      await page.waitForFunction(() => document.querySelectorAll('.ps-row').length >= 6, null, { timeout: 4000 });
      ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, `${w}: still no sideways scroll with filters open`);
      if (w === 1440) await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-list.png') });
      else await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-list-390.png') });

      // open a row, Escape back: lands on the list, on that row
      const target = await page.evaluate(() => document.querySelectorAll('.ps-row')[3].getAttribute('data-id'));
      await Promise.all([page.waitForURL((u) => u.pathname === `/v/${target}`, { timeout: 8000 }), page.click(`.ps-row[data-id="${target}"]`)]);
      await h.waitRendered(page);
      await page.waitForSelector('.ps-stage', { timeout: 5000 });
      ok((await shellState(page)).page === 'doc', `${w}: a row opens its book page in the shell`);
      await page.click('.ps-esc');
      await page.waitForURL((u) => u.pathname === '/shelf', { timeout: 8000 });
      await page.waitForSelector('html[data-ps-view="list"] .ps-row.is-current', { timeout: 6000 });
      ok(await page.evaluate(() => document.querySelector('.ps-row.is-current').getAttribute('data-id')) === target, `${w}: coming back from the book lands on the list, on the book you left`);
    }, { viewport: { width: w, height: hgt }, ...(w < 760 ? { isMobile: true, hasTouch: true } : {}) });
  }

  // the NoWebGL fallback also gets the list, and ?view=list opens it directly
  await h.withContext(ctx, async (context) => {
    await context.setExtraHTTPHeaders({ 'x-forwarded-for': '10.93.6.203' });
    await context.addInitScript(() => { window.MDS_PRESS_NOGL = true; });
    const page = await h.openOwner(ctx, context, '/shelf?shell=press&view=list');
    await page.waitForSelector('html[data-ps-view="list"] .ps-row', { timeout: 6000 });
    ok((await shellState(page)).mode === 'flat', 'NoWebGL: the list view works');
    await page.click('.ps-vbtn:text-is("Shelf")');
    await page.waitForSelector('.ps-flat-book img', { timeout: 6000 });
    ok(true, 'NoWebGL: and flipping to the shelf builds the flat covers');
  }, { viewport: { width: 1280, height: 900 } });

  // REGRESSION (Riley's device flipped to classic after one tap on the old LIST VIEW link, 2026-12-11):
  // the press list view is reached with no ?shell= at all, and opening it, toggling back and reloading never
  // writes the saved shell (localStorage.mds_shell). Only the explicit "Classic" link may carry ?shell=default.
  for (const [start, saved] of [['/shelf?shell=press', 'press'], ['/shelf', 'press']]) { // first visit that opts in, then a visit with the choice already saved (the e2e site default is classic, so a plain /shelf needs the saved choice)
    await h.withContext(ctx, async (context) => {
      await context.setExtraHTTPHeaders({ 'x-forwarded-for': start === '/shelf' ? '10.93.6.205' : '10.93.6.204' });
      if (start === '/shelf') await context.addInitScript((v) => { try { localStorage.setItem('mds_shell', v); } catch (e) { /* */ } }, saved);
      const page = await h.openOwner(ctx, context, start);
      await page.waitForSelector('.ps-mq-item', { timeout: 6000 });
      const mds = () => page.evaluate(() => localStorage.getItem('mds_shell'));
      const before = await mds();
      ok(before === saved, `saved shell starts as ${saved} (${before}) via ${start}`);
      await page.click('.ps-vbtn:text-is("List")'); await page.waitForSelector('html[data-ps-view="list"] .ps-row', { timeout: 6000 });
      const urls = [page.url()];
      await page.click('.ps-vbtn:text-is("Shelf")'); await page.waitForSelector('html[data-ps-view="shelf"]', { timeout: 3000 }); urls.push(page.url());
      await page.click('.ps-vbtn:text-is("List")'); await page.waitForSelector('html[data-ps-view="list"] .ps-row', { timeout: 3000 });
      await page.reload({ waitUntil: 'load' }); await page.waitForSelector('html[data-ps-view="list"] .ps-row', { timeout: 6000 }); urls.push(page.url());
      await h.gotoResilient(page, `${ctx.serverUrl}/shelf?view=list`, { waitUntil: 'load' }); await page.waitForSelector('html[data-ps-view="list"] .ps-row', { timeout: 6000 });
      await page.click('.ps-vbtn:text-is("Shelf")'); await page.waitForSelector('html[data-ps-view="shelf"]', { timeout: 3000 });
      ok((await mds()) === saved, `list view: opening, toggling back, reloading and ?view=list leave mds_shell as it was (${saved} -> ${await mds()})`);
      ok(urls.every((u) => !/shell=/.test(u)), `list view URLs never carry ?shell= (${urls.join(' , ')})`);
      const sh = await page.evaluate(() => ({ shell: document.documentElement.getAttribute('data-shell'), rows: Array.from(document.querySelectorAll('.ps-row')).map((a) => a.getAttribute('href')), shellLinks: Array.from(document.querySelectorAll('a[href*="shell="]')).map((a) => a.className + ' ' + a.getAttribute('href')) }));
      ok(sh.shell === 'press' && sh.rows.every((hr) => /^\/v\/[\w-]+$/.test(hr)), 'list rows link to plain /v/:id, still the press shell');
      ok(sh.shellLinks.length === 1 && /ps-classic/.test(sh.shellLinks[0]), `the only ?shell= link in the shelf is the explicit Classic one (${sh.shellLinks.join(' | ')})`);
    }, { viewport: { width: 1280, height: 900 } });
  }
}

// ---------- the earlier oil paintings + grey-blue paper stay available: Aa → Style → "Press · oils" ----------
export async function runPressShellOils(ctx, ok, h) {
  const plain = await h.seedPaste(ctx.serverUrl, `# Oils plain\n\n${'Words '.repeat(200)}`, { forwardedFor: '10.93.7.1' });
  const pinned = await h.seedPaste(ctx.serverUrl, `---\nbackdrop: troyon-normandy\n---\n# Oils pinned\n\n${'Words '.repeat(200)}`, { forwardedFor: '10.93.7.2' });
  await h.withContext(ctx, async (context) => {
    await context.setExtraHTTPHeaders({ 'x-forwarded-for': '10.93.7.201' }); // own read-limit key, see runPressShellList
    const page = await h.openOwner(ctx, context, '/shelf?shell=press');
    await page.waitForSelector('.ps-mq-item', { timeout: 6000 });
    const read = () => page.evaluate(() => ({
      set: document.documentElement.getAttribute('data-ps-set'), shell: document.documentElement.getAttribute('data-shell'),
      bg: getComputedStyle(document.documentElement).backgroundColor, accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      saved: localStorage.getItem('mds_ps_set'), n: window.MDSPress ? window.MDSPress.PAINTINGS.length : 0,
      slug: ((Array.from(document.querySelectorAll('.ps-paint-img')).find((i) => i.classList.contains('is-on')) || {}).src || '').replace(/^.*paintings\//, '').replace(/-(1600|800)\.webp.*$/, ''),
      pressed: Array.from(document.querySelectorAll('#style-seg button')).filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('data-v')).join(','),
    }));
    let s = await read();
    ok(!s.set && s.shell === 'press' && s.n === 10 && s.bg === 'rgb(241, 234, 220)' && /#a54a22/i.test(s.accent), `default: ink paintings, warm paper, terracotta accent (${JSON.stringify(s)})`);
    await h.gotoResilient(page, `${ctx.serverUrl}/v/${plain.id}`, { waitUntil: 'load' }); await h.waitRendered(page); await page.waitForSelector('.ps-stage', { timeout: 6000 });
    await page.click('#btn-aa');
    await page.waitForSelector('#style-seg button[data-v="press-oils"]', { state: 'visible', timeout: 4000 });
    ok((await page.evaluate(() => document.querySelector('#style-seg button[data-v="press-oils"]').textContent)) === 'Press · oils', 'Aa → Style lists "Press · oils" next to Press');
    await Promise.all([page.waitForEvent('load', { timeout: 10000 }), page.click('#style-seg button[data-v="press-oils"]')]);
    await h.waitRendered(page); await page.waitForSelector('.ps-stage', { timeout: 6000 }); await page.waitForTimeout(800);
    await h.gotoResilient(page, `${ctx.serverUrl}/shelf`, { waitUntil: 'load' }); await page.waitForSelector('.ps-mq-item', { timeout: 6000 }); await page.waitForTimeout(800);
    s = await read();
    ok(s.set === 'oil' && s.shell === 'press' && s.saved === 'oil' && s.n === 20 && s.bg === 'rgb(226, 233, 240)' && /#2b3350/i.test(s.accent), `Press · oils: the 20 oils, grey-blue paper, navy accent, shell still press (${JSON.stringify(s)})`);
    ok(/^(keith|cole|inness|velde|cazin|lorrain|church|heade|bradford|rousseau|hobbema|troyon|gifford|whistler|monet)/.test(s.slug), `the painting behind the shelf is one of the oils (${s.slug})`);
    await h.gotoResilient(page, `${ctx.serverUrl}/v/${plain.id}`, { waitUntil: 'load' }); await h.waitRendered(page); await page.waitForSelector('.ps-stage', { timeout: 6000 }); await page.waitForTimeout(600);
    s = await read();
    ok(s.set === 'oil' && /^(keith|cole|inness|velde|cazin|lorrain|church|heade|bradford|rousseau|hobbema|troyon|gifford|whistler|monet)/.test(s.slug), `the choice follows to a book page (${s.slug})`);
    await page.click('#btn-aa');
    await page.waitForSelector('#style-seg button[data-v="press"]', { state: 'visible', timeout: 4000 });
    ok((await read()).pressed === 'press-oils', 'the picker marks Press · oils as current');
    await Promise.all([page.waitForEvent('load', { timeout: 10000 }), page.click('#style-seg button[data-v="press"]')]);
    await page.waitForSelector('.ps-stage', { timeout: 6000 }); await page.waitForTimeout(600);
    s = await read();
    ok(!s.set && s.saved === 'ink' && s.n === 10 && s.bg === 'rgb(241, 234, 220)', `back to Press: ink set and warm paper again (${JSON.stringify(s)})`);
    // a document's own `backdrop:` works in either set
    await h.gotoResilient(page, `${ctx.serverUrl}/v/${pinned.id}`, { waitUntil: 'load' }); await h.waitRendered(page); await page.waitForSelector('.ps-stage', { timeout: 6000 }); await page.waitForTimeout(600);
    s = await read();
    ok(s.slug === 'troyon-normandy', `backdrop: troyon-normandy still picks that oil in the default set (${s.slug})`);
  });
}
