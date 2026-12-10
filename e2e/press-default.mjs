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
