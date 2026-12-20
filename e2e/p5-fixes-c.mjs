// e2e/p5-fixes-c.mjs — P5 fix batch C, N4: the floating ✨ Restyle pill must never sit on top of an <h1>'s text.
// N6/N5 are copy changes proven in tests/p5-fixes-c.test.mjs. Runner for the `p5-fixes-c` entry in features.json.
// Set P5C_SHOTS=<dir> to also save one screenshot per case (390/1280 x light/dark).

import fs from 'node:fs';
import path from 'node:path';

// A CJK title wraps at any character, so its first line runs right up to the margin, like the retest's document
// (nlzlbEhuMz, "一篇长文在 mdshare 上读起来是什么样"): the last glyph of a line lands under the bottom-right pill.
const TITLE = '一篇长文在 mdshare 上读起来是什么样，这是一个故意写得很长的标题用来让每一行都排满到右边的页边距为止';
const DOC = `# ${TITLE}\n\nlabel qa-p5-fixes-c. ${'这是一段正文，用来让页面足够长可以滚动。'.repeat(30)}\n\n## 第二节\n\n${'更多正文。'.repeat(80)}\n`;

const themeScript = () => ([t]) => { try { localStorage.setItem('mdshare-theme', t); } catch { /* opaque origin */ } };

// Every <h1> text box (per text node, so a short title is not counted as full width) against the pill's box.
const overlapProbe = () => {
  const pill = document.getElementById('restyle-pill');
  if (!pill) return { pill: false };
  const p = pill.getBoundingClientRect();
  const cs = getComputedStyle(pill);
  const shown = p.width > 0 && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0.01; // any trace of it counts, even mid-fade
  let hit = false;
  for (const h of document.querySelectorAll('h1')) {
    const w = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
    const r = document.createRange();
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!/\S/.test(n.nodeValue)) continue;
      r.selectNodeContents(n);
      for (const b of r.getClientRects()) if (b.width > 0 && b.height > 0 && b.right > p.left && b.left < p.right && b.bottom > p.top && b.top < p.bottom) hit = true;
    }
  }
  return { pill: true, shown, hit, dodged: pill.classList.contains('rs-dodge'), box: [Math.round(p.left), Math.round(p.top), Math.round(p.width), Math.round(p.height)] };
};

export async function runP5FixesC(ctx, ok, h) {
  const shots = process.env.P5C_SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const snap = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };

  const tok = (await h.ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name: 'p5-fixes-c', scopes: ['documents:read', 'documents:write'], expires_in_days: 1 })).json.token;
  const r = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok, 'x-forwarded-for': '10.97.1.1' }, body: JSON.stringify({ markdown: DOC, keep: true }) });
  const doc = await r.json();
  ok(r.ok && !!doc.id, 'seed: a kept document with a long CJK title exists');
  await h.ownerApi(ctx, 'PATCH', '/api/pin', { id: doc.id, kind: 'paste', is_public: true });

  for (const theme of ['light', 'dark']) {
    for (const [w, hgt] of [[390, 844], [1280, 800]]) {
      await h.withContext(ctx, async (context) => {
        await context.addInitScript(themeScript(), [theme]);
        // visual fit: below 1100 px the 50 px lane and the phrase wrap now keep a headline's lines short of the right margin, where this pill sits, so at 390 no headline line reaches the pill's corner any more and the
        // "the sweep did put the h1 under the pill" non-vacuity checks below could not hold. To keep exercising the DODGE itself (a pill that IS over a headline), the pill is moved to the left margin here, where
        // the headline's first glyphs are; the first sweep assertion (the visible pill never sits on h1 text) is the same either way.
        if (w === 390) await context.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '#restyle-pill { left: 14px !important; right: auto !important; }'; document.head.appendChild(s); }); });
        const page = await h.openAnon(ctx, context, `/v/${doc.id}`);
        await h.waitRendered(page);
        await page.waitForSelector('#restyle-pill', { state: 'attached', timeout: 6000 });
        const tag = `N4 ${theme} ${w}`;
        const total = await page.evaluate(() => document.documentElement.scrollHeight);

        // 1) Sweep the page: at no scroll offset may a visible pill sit on an h1's text.
        let bad = [], dodgedAt = [], shownAt = 0, checked = 0;
        const STEP = w === 390 ? 48 : 96; // the e2e job has ~1 min of headroom under its 15 min limit: keep this feature near 15 s
        for (let y = 0; y < Math.min(total, w === 390 ? 1500 : 1200); y += STEP) {
          await page.evaluate((yy) => window.scrollTo(0, yy), y);
          await page.waitForTimeout(25);
          await page.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))));
          const p = await page.evaluate(overlapProbe);
          checked++;
          if (p.shown && p.hit) bad.push([y, p.box]);
          if (p.hit && p.dodged) dodgedAt.push(y);
          if (p.shown) shownAt++;
        }
        ok(bad.length === 0, `${tag}: at ${checked} scroll offsets (every ${STEP} px) the visible pill never sits on an h1's text (${JSON.stringify(bad.slice(0, 3))})`);
        if (w === 390) ok(dodgedAt.length > 0, `${tag}: the sweep did put the h1 under the pill's corner, and the pill stepped aside there (${dodgedAt.length} offsets of ${STEP} px) — so the check above is not vacuous`);
        ok(shownAt >= 3, `${tag}: the pill is shown at the other offsets (${shownAt}/${checked})`);

        // 2) Away from the headline the pill is back and still opens the panel (what it does is unchanged).
        await page.evaluate(() => window.scrollTo(0, Math.max(0, document.documentElement.scrollHeight - innerHeight)));
        await page.waitForTimeout(120);
        const away = await page.evaluate(overlapProbe);
        ok(away.shown && !away.dodged, `${tag}: scrolled away from the h1 the pill is back (${JSON.stringify(away)})`);
        await page.click('#restyle-pill');
        await page.waitForSelector('#restyle-panel:not([hidden])', { timeout: 3000 });
        ok(await page.evaluate(() => document.getElementById('restyle-pill').getAttribute('aria-expanded') === 'true'), `${tag}: clicking the pill still opens the Restyle panel`);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
        // Escape hands keyboard focus back to the pill (:focus-visible), and a keyboard-focused pill deliberately stays put;
        // a reader who tapped it and moved on has no such focus.
        await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });

        // 3) First screen as a reader sees it: put the h1's first line right where the pill is, take the picture.
        await page.evaluate(() => { const h1 = document.querySelector('#content h1, h1'); const top = h1.getBoundingClientRect().top + scrollY; window.scrollTo(0, Math.max(0, top - (innerHeight - 100))); });
        await page.waitForTimeout(250);
        const near = await page.evaluate(overlapProbe);
        ok(!(near.shown && near.hit), `${tag}: with the headline in the pill's band the pill does not cover it (${JSON.stringify(near)})`);
        await snap(page, `N4-${w}-${theme}-headline-in-band`);
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(250);
        await snap(page, `N4-${w}-${theme}-top`);

        // 4) Mutation: without the dodge rule, the same sweep must find the pill on the h1 (390 only; 1280 has the pill clear of the h1).
        if (w === 390) {
          await page.addStyleTag({ content: '.restyle-pill.rs-dodge{opacity:1!important;visibility:visible!important;pointer-events:auto!important}' });
          let found = 0;
          for (let y = 0; y < 900; y += 48) {
            await page.evaluate((yy) => window.scrollTo(0, yy), y);
            await page.waitForTimeout(25);
            await page.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))));
            const p = await page.evaluate(overlapProbe);
            if (p.shown && p.hit) found++;
          }
          ok(found > 0, `${tag} mutation: with the dodge rule neutralised the pill DOES cover the h1 at ${found} offsets (the check can fail)`);
        }
        await page.close();
      }, { pressDefault: true, viewport: { width: w, height: hgt }, colorScheme: theme, ...(w === 390 ? { hasTouch: true, isMobile: true } : {}) });
    }
  }
}
