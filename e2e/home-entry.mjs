// e2e/home-entry.mjs — home page "Get started" (Riley 2026-12-12): headline B, one-click account, the private entry link to save,
// "Try it" with no account, the sign-in cards' way in. Signed out, 390 and 1280, light and dark.
// Runner for the `home-entry` entry in features.json; run.mjs passes its helpers in `h`.
import path from 'node:path';

const themeScript = () => ([t]) => { try { localStorage.setItem('mdshare-theme', t); } catch { /* opaque origin */ } };
let ipSeq = 0;
const freshIp = () => `10.201.${Math.floor(++ipSeq / 200)}.${(ipSeq % 200) + 1}`; // the sign-up limit counts per network: one per context

export async function runHomeEntry(ctx, ok, h) {
  const shot = (name) => path.join(path.dirname(ctx.proofPath), `home-entry-${name}.png`);
  const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

  async function visitor(w, hgt, theme, fn, extra = {}) {
    await h.withContext(ctx, async (context) => {
      await context.addInitScript(themeScript(), [theme]);
      const seen = []; // every request this browser makes: the secret must be in none of them but the one /enter POST
      context.on('request', (r) => seen.push({ url: r.url(), method: r.method(), body: r.postData() || '' }));
      await fn(context, seen);
    }, { pressDefault: true, viewport: { width: w, height: hgt }, colorScheme: theme, permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true, extraHTTPHeaders: { 'x-forwarded-for': freshIp() }, ...extra });
  }

  for (const theme of ['light', 'dark']) {
    for (const [w, hgt] of [[1280, 800], [390, 844]]) {
      const tag = `${w}-${theme}`;
      await visitor(w, hgt, theme, async (context, seen) => {
        const page = await h.openAnon(ctx, context, '/');
        await page.waitForSelector('#get-started', { timeout: 5000 });
        // ---------- headline B + copy ----------
        const h1 = (await page.innerText('h1')).replace(/\s+/g, ' ').trim();
        ok(h1 === 'Stop scrolling through walls of agent text.', `${tag}: the headline is B (got "${h1}")`);
        const body = await page.textContent('body');
        ok(/clean pages you can read on your phone and answer right on the page/.test(body) && /Read it like a page/.test(body) && /Answer and correct on the page/.test(body) && /Approve the rule/.test(body), `${tag}: subhead and steps 1-3 are the approved copy`);
        ok(/agent 写的长文/.test(body), `${tag}: the Chinese line is kept`);
        ok(/Hermes Agent/.test(body), `${tag}: Hermes Agent is listed`);
        ok((await page.locator('#get-started').isVisible()) && (await page.textContent('#get-started')).trim() === 'Get started', `${tag}: a Get started button`);
        const box = await page.locator('#get-started').boundingBox();
        ok(!!box && box.y + box.height < hgt, `${tag}: Get started is above the fold (bottom ${box && Math.round(box.y + box.height)} < ${hgt})`);
        ok((await overflow(page)) <= 0, `${tag}: no sideways scroll on the home page`);
        ok(!(await page.locator('#gs-panel').isVisible()), `${tag}: the panel stays closed until you ask`);
        await page.waitForTimeout(1300); // let the reveal animation finish before the picture
        await page.screenshot({ path: shot(`${tag}-1-home`) });

        // ---------- one click ----------
        await page.click('#get-started');
        await page.waitForSelector('#gs-done:not([hidden])', { timeout: 8000 });
        const link = await page.inputValue('#gs-link');
        const secret = (link.split('#')[1] || '');
        ok(/\/enter#[A-Za-z0-9_-]{43}$/.test(link), `${tag}: the private entry link is shown (${link.slice(0, 40)}…)`);
        const t = await page.textContent('#gs-panel');
        ok(/no email/i.test(t) && /password manager/i.test(t) && /Anyone who has it/i.test(t) && /Download/.test(t), `${tag}: it says to save it, why and how`);
        ok(await page.locator('#gs-open').isDisabled(), `${tag}: Open my library waits until the link is saved`);
        ok((await overflow(page)) <= 0, `${tag}: no sideways scroll with the panel open`);
        const lb = await page.locator('#gs-link').boundingBox(), vw = await page.evaluate(() => innerWidth);
        ok(!!lb && lb.x >= 0 && lb.x + lb.width <= vw, `${tag}: the link box fits the screen`);
        // the browser is signed in without touching the link again
        const cookies = await page.context().cookies();
        ok(cookies.some((c) => c.name === 'mdshare_auth' && c.httpOnly), `${tag}: this browser got a session cookie (HttpOnly)`);
        ok(page.url() === `${ctx.serverUrl}/`, `${tag}: the address bar never held the secret (${page.url()})`);
        await page.waitForTimeout(700);
        await page.screenshot({ path: shot(`${tag}-2-link`) });
        // leaving unsaved asks first
        const guard = await page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
        ok(guard, `${tag}: leaving before saving the link is stopped by a prompt`);
        // save: download
        const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), page.click('#gs-download')]);
        ok(dl.suggestedFilename() === 'mdshare-private-link.txt', `${tag}: Download gives mdshare-private-link.txt`);
        const fs = await import('node:fs');
        const file = fs.readFileSync(await dl.path(), 'utf8');
        ok(file.includes(link), `${tag}: the file holds the link`);
        ok(await page.isChecked('#gs-saved') && !(await page.locator('#gs-open').isDisabled()), `${tag}: saving ticks "I saved my link" and opens the button`);
        if (w === 1280 && theme === 'light') {
          await page.click('#gs-copy');
          const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
          ok(clip === link, `${tag}: Copy puts the link on the clipboard`);
        }
        // the secret never sits in storage, a link href or a request other than sign-up/enter
        const leak = await page.evaluate((s) => ({
          ls: JSON.stringify(Object.assign({}, localStorage)).includes(s), ss: JSON.stringify(Object.assign({}, sessionStorage)).includes(s),
          href: [...document.querySelectorAll('a[href]')].some((a) => a.href.includes(s)), cookie: document.cookie.includes(s),
        }), secret);
        ok(!leak.ls && !leak.ss && !leak.href && !leak.cookie, `${tag}: the secret is not in storage, a link or a cookie (${JSON.stringify(leak)})`);
        const carrying = seen.filter((r) => r.url.includes(secret) || r.body.includes(secret));
        ok(carrying.length === 1 && /action=enter$/.test(carrying[0].url) && carrying[0].method === 'POST', `${tag}: only the one POST /api/auth?action=enter carried the secret (${carrying.map((c) => c.method + ' ' + c.url).join(', ')})`);
        // open the library
        await page.click('#gs-open');
        await page.waitForURL(/\/dashboard$/, { timeout: 8000 });
        ok(!page.url().includes(secret), `${tag}: the library address has no secret`);
        const who = await page.evaluate(() => fetch('/api/auth').then((r) => r.json()));
        ok(who.ok === true, `${tag}: the library opens signed in as the new account`);
        await page.screenshot({ path: shot(`${tag}-3-library`) });
        // back must not bring the link back
        await page.goBack().catch(() => {});
        await page.waitForSelector('#get-started', { timeout: 5000 }).catch(() => {});
        ok(((await page.inputValue('#gs-link').catch(() => '')) || '') === '', `${tag}: going back does not bring the link back`);
        if (w === 1280 && theme === 'light') {
          // The saved link is a real credential: a different browser gets in with it and the home page does not re-sign-up.
          await visitor(1280, 800, 'light', async (ctx2) => {
            const p2 = await ctx2.newPage();
            await p2.goto(link, { waitUntil: 'load' });
            await p2.waitForURL(/\/dashboard$/, { timeout: 8000 });
            ok(!p2.url().includes(secret), `${tag}: the saved link signs a second browser in, then leaves no secret in the address`);
          });
        }
      });
    }
  }

  // ---------- "Try it" with no account (prod refuses anonymous creates with 401) ----------
  for (const [w, hgt, theme] of [[390, 844, 'light'], [1280, 800, 'dark']]) {
    const tag = `tryit-${w}-${theme}`;
    await visitor(w, hgt, theme, async (context) => {
      const page = await h.openAnon(ctx, context, '/');
      let first = true;
      await page.route('**/api/share', (route) => {
        if (first && !route.request().headers().cookie) { first = false; return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'Sign up or sign in to create documents.' }) }); }
        return route.continue();
      });
      const title = `Try it ${Math.random().toString(36).slice(2, 8)}`;
      await page.fill('#md', `# ${title}\n\nWritten before I had an account.`);
      await page.click('#share-btn');
      await page.waitForSelector('#gs-intro:not([hidden])', { timeout: 5000 });
      ok(/need an account/i.test(await page.textContent('#gs-intro')), `${tag}: no account -> the Get started path, not a 401 toast`);
      ok(!(await page.locator('#toast.show.err').count()), `${tag}: no error toast`);
      ok((await page.textContent('#share-btn')).trim() === 'Create link' && !(await page.locator('#share-btn').isDisabled()), `${tag}: the Create link button is back`);
      ok((await page.inputValue('#md')).includes(title), `${tag}: the draft is kept`);
      await page.waitForTimeout(900); // the smooth scroll to the panel
      await page.screenshot({ path: shot(`${tag}-1-intro`) });
      await page.click('#gs-go');
      await page.waitForSelector('#gs-done:not([hidden])', { timeout: 8000 });
      await page.waitForSelector('#result.show', { timeout: 8000 });
      const href = await page.getAttribute('#link', 'href');
      ok(/\/v\/[A-Za-z0-9_-]+$/.test(href || ''), `${tag}: after sign-up the draft is published (${href})`);
      const mine = await page.evaluate(() => fetch('/api/pastes').then((r) => r.json()));
      ok(Array.isArray(mine) && mine.length === 1 && /Try it/.test(JSON.stringify(mine)), `${tag}: it is in the new account's library (and only it)`);
      ok(/\/enter#/.test(await page.inputValue('#gs-link')), `${tag}: the entry link is still offered to save`);
      await page.waitForTimeout(900);
      await page.screenshot({ path: shot(`${tag}-2-published`) });
    });
  }

  // ---------- refusals say what happened ----------
  await visitor(390, 844, 'light', async (context) => {
    const page = await h.openAnon(ctx, context, '/');
    await page.route('**/api/auth?action=signup', (route) => route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'beta full' }) }));
    await page.click('#get-started');
    await page.waitForFunction(() => /beta is full/i.test(document.getElementById('gs-error').textContent), null, { timeout: 5000 });
    ok(!(await page.locator('#gs-done').isVisible()), 'beta full: no link is shown');
    await page.screenshot({ path: shot('full-390-light') });
    await page.unroute('**/api/auth?action=signup');
    await page.route('**/api/auth?action=signup', (route) => route.fulfill({ status: 429, headers: { 'retry-after': '1800' }, contentType: 'application/json', body: JSON.stringify({ error: 'Too many sign-ups', retry_after: 1800 }) }));
    await page.click('#get-started');
    await page.waitForFunction(() => /Too many sign-ups.*30 minute/i.test(document.getElementById('gs-error').textContent), null, { timeout: 5000 });
    ok(true, '429: says how long to wait');
  });

  // ---------- another site cannot sign a visitor up (CSRF / seat burning) ----------
  await visitor(1280, 800, 'light', async (context) => {
    const port = new URL(ctx.serverUrl).port;
    const page = await context.newPage();
    // localhost and 127.0.0.1 are different sites, so the browser itself labels this request Sec-Fetch-Site: cross-site.
    await page.goto(`http://localhost:${port}/privacy`, { waitUntil: 'domcontentloaded' }).catch(() => {});
    if (!page.url().startsWith(`http://localhost:${port}`)) { ok(true, 'cross-site: localhost does not resolve in this sandbox (covered by the unit test)'); return; }
    const before = ctx.sb.tables.mdshare_users.length;
    await page.evaluate((u) => fetch(u + '/api/auth?action=signup', { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body: '{"label":"evil"}' }).catch(() => {}), ctx.serverUrl);
    await page.waitForTimeout(500);
    ok(ctx.sb.tables.mdshare_users.length === before, 'cross-site: a page on another site cannot make the browser sign up (no user, no seat)');
  });

  // ---------- the sign-up limit is counted in the database (migration 037), by a keyed hash, not in this server's memory ----------
  {
    const ip = '10.77.5.9';
    const codes = [];
    let last429 = null;
    for (let i = 0; i < 7; i++) {
      const r = await fetch(`${ctx.serverUrl}/api/auth?action=signup`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ label: 'e2e gate', no_token: true }) });
      codes.push(r.status);
      if (r.status === 429) last429 = r.headers.get('retry-after');
    }
    ok(codes.filter((c) => c === 201).length === 5 && codes.filter((c) => c === 429).length === 2, `sign-up gate: 5 an hour from one network, then 429 (${codes.join(',')})`);
    ok(Number(last429) > 0, 'sign-up gate: the 429 carries Retry-After');
    const hits = ctx.sb.tables.mdshare_signup_hits.filter((h) => /^[0-9a-f]{64}$/.test(h.ip_hash));
    ok(hits.length >= 5 && !JSON.stringify(ctx.sb.tables.mdshare_signup_hits).includes(ip), 'sign-up gate: the database holds a keyed hash of the network, never the address');
  }

  // ---------- already signed in: Get started never swaps the session ----------
  await visitor(1280, 800, 'light', async (context) => {
    const cookie = ctx.ownerCookie.split('=');
    await context.addCookies([{ name: cookie[0], value: cookie.slice(1).join('='), url: ctx.serverUrl }]);
    const page = await context.newPage();
    let signups = 0;
    page.on('request', (r) => { if (/action=signup/.test(r.url())) signups++; });
    await page.goto(`${ctx.serverUrl}/`, { waitUntil: 'load' });
    await page.click('#get-started');
    await page.waitForURL(/\/dashboard$/, { timeout: 8000 });
    ok(signups === 0, 'signed in: Get started opens the library and makes no account');
  });

  // ---------- B1: the sign-in cards have a way in ----------
  for (const theme of ['light', 'dark']) {
    await visitor(390, 844, theme, async (context) => {
      const page = await h.openAnon(ctx, context, '/dashboard');
      const a = page.locator('a[href="/#get-started"]');
      ok((await a.count()) === 1 && /New to mdshare/.test(await page.textContent('.auth-card')), `B1 ${theme}: signed-out /dashboard says "New to mdshare? Get started"`);
      await a.click();
      await page.waitForURL(/\/#get-started$/, { timeout: 5000 });
      await page.waitForSelector('#get-started', { timeout: 5000 });
      ok(await page.evaluate(() => document.activeElement && document.activeElement.id === 'get-started'), `B1 ${theme}: it lands on the Get started button`);
      await page.waitForTimeout(1200); // the press page transition
      await page.screenshot({ path: shot(`signin-390-${theme}`) });
    });
  }
}
