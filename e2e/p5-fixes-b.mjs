// e2e/p5-fixes-b.mjs — P5 fix batch B (N1 Library rows at 390, B16 Continue pill vs kicker, N3 toast vs card controls).
// N2 (publish check) and B19 (/agents wording) are server/text changes proven in tests/p5-fixes-b.test.mjs.
// Runner for the `p5-fixes-b` entry in features.json; run.mjs passes its helpers in `h`.
// Set P5B_SHOTS=<dir> to also save one screenshot per fixed screen (390/1280 x light/dark).

import fs from 'node:fs';
import path from 'node:path';

const LABEL = 'mdshare skill (qa-retest-2026-12-17)';
const LONG_TITLE = 'Retest launch date with a deliberately long title so the row has to truncate it somewhere sensible';
const BODY = (n) => `---\nask: decide\n---\n# ${n}\n\nTest document, label qa-retest-2026-12-17. ${'Some preview text that should show under the title. '.repeat(3)}\n\n` +
  Array.from({ length: 40 }, (_, i) => `## Section ${i + 1}\n\nParagraph ${i + 1}. ${'Some prose to make the page long enough to scroll. '.repeat(6)}`).join('\n\n');
const CARD = `# Retest launch date 2\n\nTest document two, label qa-retest-2026-12-17.\n\n## Decision\n\n:::question\nWhich day should we ship?\n- [ ] Monday: buffer for fixes\n- [ ] Friday: ship before the weekend\nRecommended: Monday\nIntent: decision\n:::\n\n` +
  Array.from({ length: 12 }, (_, i) => `## Tail ${i + 1}\n\nMore text after the card. ${'Filler. '.repeat(30)}`).join('\n\n');

const themeScript = () => ([t]) => { try { localStorage.setItem('mdshare-theme', t); } catch { /* opaque origin */ } };

export async function runP5FixesB(ctx, ok, h) {
  const shots = process.env.P5B_SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const snap = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
  const inCtx = (opts, fn) => h.withContext(ctx, async (context) => { await context.addInitScript(themeScript(), [opts.theme]); await fn(context); },
    { pressDefault: true, viewport: { width: opts.w, height: opts.hgt }, colorScheme: opts.theme, ...(opts.touch ? { hasTouch: true, isMobile: true } : {}) });

  // ---------- seed ----------
  const tok = (await h.ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name: LABEL, scopes: ['documents:read', 'documents:write', 'activity:read', 'activity:write'], expires_in_days: 1 })).json.token;
  const mk = async (markdown, ip) => {
    const r = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok, 'x-forwarded-for': ip }, body: JSON.stringify({ markdown, keep: true }) });
    const j = await r.json(); if (!r.ok) throw new Error('seed failed ' + r.status); return j;
  };
  const longDoc = await mk(BODY(LONG_TITLE), '10.96.1.1');
  const shortDoc = await mk(BODY('Retest launch date'), '10.96.1.2');
  ok(!!longDoc.id && !!shortDoc.id, 'seed: two kept documents exist');
  await h.ownerApi(ctx, 'PATCH', '/api/pin', { id: shortDoc.id, kind: 'paste', is_public: true });

  for (const theme of ['light', 'dark']) {
    // ---------- N1: Library rows ----------
    for (const [w, hgt] of [[390, 844], [1280, 800]]) {
      await inCtx({ w, hgt, theme }, async (context) => {
        const page = await h.openOwner(ctx, context, '/dashboard');
        await page.waitForSelector('.lib-row .preview', { state: 'attached', timeout: 6000 });
        const r = await page.evaluate(() => [...document.querySelectorAll('.lib-row')].map((row) => {
          const q = (s) => { const e = row.querySelector(s); const b = e ? e.getBoundingClientRect() : null; return b && { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; };
          return { title: q('.title b'), preview: q('.preview'), main: q('.main'), side: q('.side'), when: q('.when'), row: q(':scope') || row.getBoundingClientRect().toJSON(), vw: innerWidth };
        }));
        ok(r.length >= 2, `N1 ${theme} ${w}: the Library lists the seeded documents (${r.length})`);
        const narrow = w === 390;
        ok(r.every((x) => x.title && x.title.w > 40 && x.main.w >= (narrow ? 150 : 200)), `N1 ${theme} ${w}: every row's title column has room (min ${Math.round(Math.min(...r.map((x) => x.main ? x.main.w : 0)))} px, shortest title ${Math.round(Math.min(...r.map((x) => x.title ? x.title.w : 0)))} px)`);
        ok(r.every((x) => x.preview && x.preview.w >= (narrow ? 150 : 200)), `N1 ${theme} ${w}: every row's preview has room (min ${Math.round(Math.min(...r.map((x) => x.preview ? x.preview.w : 0)))} px)`);
        ok(r.every((x) => x.side && x.side.r <= x.vw + 0.5 && x.side.l >= 0), `N1 ${theme} ${w}: the Copy link / Publish / Unkeep group stays on screen`);
        if (narrow) ok(r.every((x) => x.side.t >= x.main.b - 1), `N1 ${theme} 390: the actions and time sit under the text, not beside it`);
        else ok(r.every((x) => x.side.l >= x.main.r - 1 && x.side.t < x.main.b), `N1 ${theme} 1280: the desktop row keeps its actions on the right of the text`);
        const ov = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
        ok(ov[0] <= ov[1], `N1 ${theme} ${w}: no sideways scroll (${ov})`);
        const names = await page.evaluate(() => [...document.querySelectorAll('.lib-row .acts button')].map((b) => b.textContent.trim()));
        ok(['Copy link', 'Publish', 'Unpublish', 'Unkeep'].every((n) => names.includes(n) || n === 'Publish' && names.includes('Unpublish')), `N1 ${theme} ${w}: the row actions are all still there (${[...new Set(names)]})`);
        if (narrow) {
          const vis = await page.evaluate(() => [...document.querySelectorAll('.lib-row .acts button')].every((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && getComputedStyle(b.parentElement).opacity === '1'; }));
          ok(vis, `N1 ${theme} 390: on a window without touch the actions are visible under the text`);
        }
        await snap(page, `N1-library-${w}-${theme}`);
        await page.close();
      });
    }
    // A touch phone hides the actions (hover: none) and shows only tags + time under the text; title and preview must have room.
    await inCtx({ w: 390, hgt: 844, theme, touch: true }, async (context) => {
      const page = await h.openOwner(ctx, context, '/dashboard');
      await page.waitForSelector('.lib-row .preview', { state: 'attached', timeout: 6000 });
      const r = await page.evaluate(() => [...document.querySelectorAll('.lib-row')].map((row) => ({ t: row.querySelector('.main').getBoundingClientRect().width, p: row.querySelector('.preview').getBoundingClientRect().width, acts: getComputedStyle(row.querySelector('.acts')).display })));
      ok(r.every((x) => x.t >= 150 && x.p >= 150 && x.acts === 'none'), `N1 ${theme} 390 touch: title and preview show (>= 150 px) and the hidden actions take no room (${JSON.stringify(r)})`);
      await snap(page, `N1-library-390-touch-${theme}`);
      await page.close();
    });

    // ---------- B16: the Continue pill must not hide the kicker line ----------
    for (const [w, hgt] of [[390, 844], [1280, 800]]) {
      await inCtx({ w, hgt, theme }, async (context) => {
        await context.addInitScript(([id]) => { try { localStorage.setItem('mdshare-resume', JSON.stringify({ [id]: { h: '', r: 0.5, t: Date.now() } })); } catch { /* opaque origin */ } }, [shortDoc.id]);
        const page = await h.openOwner(ctx, context, `/v/${shortDoc.id}`);
        await page.waitForTimeout(1200);
        const r = await page.evaluate(() => {
          const pl = document.getElementById('resume-pill'); const k = document.querySelector('.ps-kicker');
          const avoid = 'h1, .ps-kicker, .ps-esc, .ps-col .app-header, .ps-col-head a, .ps-col .app-header button, .ps-col .app-header summary';
          if (!pl) return { pill: false, kicker: !!k };
          const a = pl.getBoundingClientRect();
          // only what is visible can be covered: the closed Aa / ⋯ panels keep their buttons in the DOM (visibility: hidden), and on a phone those now sit inside the screen (visual-fit D7)
          const cover = [...document.querySelectorAll(avoid)].filter((x) => { const b = x.getBoundingClientRect(); return b.height > 0 && getComputedStyle(x).visibility !== 'hidden' && b.bottom > a.top && b.top < a.bottom; }).map((x) => x.className || x.tagName);
          return { pill: true, kicker: !!k, cover };
        });
        ok(!r.pill || r.cover.length === 0, `B16 ${theme} ${w}: the Continue pill (${r.pill ? 'shown' : 'skipped'}) covers neither the kicker, the Shelf link, the Public/Edit row nor an <h1> (${JSON.stringify(r)})`);
        await snap(page, `B16-resume-${w}-${theme}`);
        await page.close();
      });
    }

    // ---------- N3: the "Sent to…" toast must not sit on the card's Other… option or note ----------
    // desktop: the toast keeps its place above the dock and still covers no card control
    const deskDoc = await mk(CARD, theme === 'light' ? '10.96.1.5' : '10.96.1.6');
    await inCtx({ w: 1280, hgt: 800, theme }, async (context) => {
      const page = await h.openOwner(ctx, context, `/v/${deskDoc.id}`);
      await page.waitForSelector('.mq-choice', { timeout: 8000 });
      await page.evaluate(() => { const c = document.querySelector('.md-question'); if (c) c.scrollIntoView({ block: 'center' }); });
      await page.locator('.mq-choice').first().click();
      await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 6000 });
      await Promise.all([page.waitForResponse((r) => r.url().includes('action=feedback') && r.request().method() === 'POST'), page.click('#submit-bar .submit-btn')]);
      await page.waitForSelector('.toast.show', { timeout: 4000 });
      await page.waitForTimeout(350);
      const d = await page.evaluate(() => {
        const t = document.querySelector('.toast').getBoundingClientRect();
        const over = [...document.querySelectorAll('.mq-choice, .mq-other-text, .mq-note-btn')].some((e) => { const b = e.getBoundingClientRect(); return b.height > 0 && t.right > b.left && t.left < b.right && t.bottom > b.top && t.top < b.bottom; });
        return { over, top: t.top, h: t.height, vh: innerHeight };
      });
      ok(!d.over && d.top > d.vh / 2 && d.h <= 60, `N3 ${theme} 1280: the toast stays at the bottom on one or two lines and covers no card control (${JSON.stringify(d)})`);
      await snap(page, `N3-toast-1280-${theme}`);
      await page.close();
    });
    const cardDoc = await mk(CARD, theme === 'light' ? '10.96.1.3' : '10.96.1.4'); // a fresh card per theme: a second pick on the same card would clear the first
    await inCtx({ w: 390, hgt: 844, theme }, async (context) => {
      const page = await h.openOwner(ctx, context, `/v/${cardDoc.id}`);
      await page.waitForSelector('.mq-choice', { timeout: 8000 });
      await page.locator('.mq-choice').first().scrollIntoViewIfNeeded();
      await page.evaluate(() => { const c = document.querySelector('.md-question, .mq-choices'); if (c) c.scrollIntoView({ block: 'center' }); });
      await page.locator('.mq-choice').first().click();
      await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 6000 });
      const [resp] = await Promise.all([
        page.waitForResponse((r) => r.url().includes('action=feedback') && r.request().method() === 'POST'),
        page.click('#submit-bar .submit-btn'),
      ]);
      ok(resp.ok(), `N3 ${theme}: the send POST succeeds`);
      await page.waitForSelector('.toast.show', { timeout: 4000 });
      await page.waitForTimeout(350);
      const m = await page.evaluate(() => {
        const rect = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; };
        const hit = (a, b) => !!a && !!b && b.h > 0 && a.r > b.l && a.l < b.r && a.b > b.t && a.t < b.b;
        const toast = document.querySelector('.toast');
        const t = rect(toast);
        const other = rect(document.querySelector('.mq-other-input')?.closest('label, .mq-choice, li, div'));
        const otherText = rect(document.querySelector('.mq-other-text'));
        const note = rect(document.querySelector('.mq-note-btn'));
        const choice = rect(document.querySelector('.mq-choice'));
        const visible = (b) => !!b && b.b > 0 && b.t < innerHeight;
        return { text: toast.textContent, t, lines: Math.round(t.h / 20), over: { other: hit(t, other), otherText: hit(t, otherText), note: hit(t, note), choice: hit(t, choice) }, inView: { other: visible(other), note: visible(note) }, vw: innerWidth };
      });
      ok(/Sent to/.test(m.text), `N3 ${theme}: the toast still names who got it (${m.text})`);
      ok(m.t.h <= 90, `N3 ${theme}: the toast is at most three lines tall (${Math.round(m.t.h)} px, ${Math.round(m.t.w)} px wide)`);
      ok(m.t.w > 250, `N3 ${theme}: the toast is as wide as its text needs, not squeezed into half the screen (${Math.round(m.t.w)} px)`);
      ok(m.inView.other && m.inView.note, `N3 ${theme}: the Other… option and the note control are on screen for the check (${JSON.stringify(m.inView)})`);
      ok(!m.over.other && !m.over.otherText && !m.over.note && !m.over.choice, `N3 ${theme}: the toast covers none of the card's options, Other… or note (${JSON.stringify(m.over)})`);
      await snap(page, `N3-toast-390-${theme}`);
      await page.close();
    });
  }
}
