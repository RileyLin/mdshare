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
  const fm = await h.seedPaste(ctx.serverUrl, `---\nshell: press\nbackdrop: cole-niagara\n---\n${BLOCKS_MD('fm')}`, { forwardedFor: '10.93.1.2' });
  const pin = await h.seedPaste(ctx.serverUrl, `---\nshell: default\n---\n# Pinned default\n\nBody.`, { forwardedFor: '10.93.1.3' });
  await h.withContext(ctx, async (context) => {
    const page = await h.openOwner(ctx, context, `/v/${fm.id}`);
    await h.waitRendered(page);
    const s = await shellState(page);
    ok(s.shell === 'press', 'frontmatter `shell: press` opts that document in');
    ok(await page.evaluate(() => !document.querySelector('#content').innerText.includes('shell: press')), 'the shell/backdrop frontmatter keys keep the block valid (not shown as text)');
    ok(await page.evaluate(() => Array.from(document.querySelectorAll('.ps-paint-img')).some((i) => /cole-niagara/.test(i.src))), '`backdrop:` picks that painting');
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
      // open the focused book (Enter / [ ENTER ] TO OPEN)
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
      ok(r.header && r.esc, `${w}: owner chrome + [ESC] TO SHELF live in the column`);
      // Stacked at every width since 2026-12-16 (Riley: the side-by-side split read badly on a laptop); press-book-laptop pins the laptop layout.
      ok(r.stageAboveCol && !r.stageLeftOfCol, `${w}: the painted stage sits above the text`);
      ok(r.ink === '#18191b' && /Press Mono/.test(r.mono), `${w}: the shell sets the tokens blocks read (--ink ${r.ink})`);
      ok(/\+ by .+ \+/.test(r.byline), `${w}: the "+ by … +" byline (${r.byline})`);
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
      esc: !!document.querySelector('.ps-esc'), shared: /SHARED DOCUMENT/.test(document.querySelector('.ps-bar').textContent),
      text: document.getElementById('content').innerText.includes('PRESSMARK'), q: !!document.querySelector('#content .md-question'),
      wordmark: document.querySelector('.ps-wordmark').getAttribute('href'),
    }));
    ok(r.text && r.q, 'a shared-link visitor reads the whole document (blocks included) in the shell');
    ok(!r.esc && r.shared && r.wordmark === '/', 'a visitor gets no shelf link, only this book ([ SHARED DOCUMENT ])');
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
