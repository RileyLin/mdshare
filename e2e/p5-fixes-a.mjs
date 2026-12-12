// e2e/p5-fixes-a.mjs — P5 fresh-user journey bug batch A (B5 B6 B7 B10 B11 B12 B13 B14 B16).
// Runner for the `p5-fixes-a` entry in features.json; run.mjs passes its helpers in `h`.

const LONG_LABEL = 'mdshare skill (qa-journey-2026-12-11)';
const LONG_DOC = '---\nask: decide\n---\n# QA journey: launch date\n\nTest document from the stranger journey.\n\n' +
  Array.from({ length: 40 }, (_, i) => `## Section ${i + 1}\n\nParagraph ${i + 1}. ${'Some prose to make the page long enough to scroll. '.repeat(6)}`).join('\n\n');

const themeScript = () => ([t, ex]) => { try { localStorage.setItem('mdshare-theme', t); for (const k of Object.keys(ex)) localStorage.setItem(k, ex[k]); } catch { /* opaque origin */ } };

async function inContext(ctx, h, { w, hgt, theme, storage = {} }, fn) {
  await h.withContext(ctx, async (context) => {
    await context.addInitScript(themeScript(), [theme, storage]);
    await fn(context);
  }, { pressDefault: true, viewport: { width: w, height: hgt }, colorScheme: theme });
}

export async function runP5FixesA(ctx, ok, h) {
  const sw = (page) => page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  const ownerOpen = (context, url) => h.openOwner(ctx, context, url);

  // ---------- seed ----------
  const tok = (await h.ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name: LONG_LABEL, scopes: ['documents:read', 'documents:write', 'activity:read', 'activity:write'], expires_in_days: 1 })).json.token;
  const made = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok, 'x-forwarded-for': '10.95.1.1' }, body: JSON.stringify({ markdown: LONG_DOC, keep: true }) });
  const doc = await made.json();
  ok(made.status === 200 && !!doc.id, 'seed: a token-made document with frontmatter exists');
  const priv = await h.seedPaste(ctx.serverUrl, '# Private page\n\nbody', { forwardedFor: '10.95.1.2' });
  const draft = () => h.ownerApi(ctx, 'POST', '/api/doc?action=feedback', { id: doc.id, kind: 'wrong', quote: 'Test document from the stranger journey', note: 'tighten', draft: true });
  await draft();

  // B18 (server text): the no-image nudge must not send a skill-only agent to tools it lacks
  const nudge = (doc.checks?.warnings || []).find((x) => x.rule === 'no-image');
  ok(!!nudge && /OpenClaw skill/.test(nudge.message) && /can ignore/.test(nudge.message), `B18: the no-image check tells a skill-only agent it can ignore it (${nudge && nudge.message.slice(0, 80)})`);
  ok(!!nudge && !/public\/agents\.md/.test(nudge.message), 'B18: the check no longer points at public/agents.md');

  for (const theme of ['light', 'dark']) {
    // ---------- B7: home editor ink on panel, 1280 + 390 ----------
    for (const [w, hgt] of [[1280, 800], [390, 844]]) {
      await inContext(ctx, h, { w, hgt, theme, owner: false }, async (context) => {
        const page = await h.openAnon(ctx, context, '/');
        await page.waitForSelector('#md', { timeout: 5000 });
        // Canvas resolves any CSS colour (oklab/color-mix included) to plain sRGB, which the WCAG maths needs.
        const r = await page.evaluate(() => {
          const cv = document.createElement('canvas'); cv.width = cv.height = 1; const g = cv.getContext('2d', { willReadFrequently: true });
          const rgb = (c) => { g.clearRect(0, 0, 1, 1); g.fillStyle = '#000'; g.fillStyle = c; g.fillRect(0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3); };
          const lum = (a) => { const ch = a.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]; };
          const t = document.getElementById('md'), cs = getComputedStyle(t);
          const x = lum(rgb(cs.color)), y = lum(rgb(cs.backgroundColor));
          return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
        });
        ok(r >= 7, `B7 ${theme} ${w}: the home editor text has ${r.toFixed(2)}:1 contrast on its panel (>= 7)`);
      });
    }
    // ---------- B6 + B12 + B5: library at 390 and 1280 ----------
    for (const [w, hgt] of [[390, 844], [1280, 800]]) {
      await inContext(ctx, h, { w, hgt, theme }, async (context) => {
        const page = await ownerOpen(context, '/dashboard');
        await page.waitForSelector('.preview', { state: 'attached', timeout: 6000 });
        const menu = await page.evaluate(() => { const s = document.querySelector('.hdr-menu summary'); return { shown: !!s && s.getBoundingClientRect().width > 0, row: [...document.querySelectorAll('.hdr-nav a')].filter((a) => a.getBoundingClientRect().width > 0).length }; });
        if (w === 390) {
          ok(menu.shown && menu.row === 0, `B6 ${theme} 390: the phone shows a Menu button and not the hidden nav row (${JSON.stringify(menu)})`);
          await page.click('.hdr-menu summary');
          const links = await page.evaluate(() => [...document.querySelectorAll('.hdr-menu-list a')].filter((a) => a.getBoundingClientRect().height > 0).map((a) => a.getAttribute('href')));
          ok(['/shelf', '/inbox', '/dashboard', '/c', '/settings'].every((x) => links.includes(x)), `B6 ${theme} 390: Shelf, Inbox, Library, Collections and Settings are reachable from the menu (${links})`);
        } else {
          ok(!menu.shown && menu.row === 5, `B6 ${theme} 1280: the desktop keeps its five-link row and no Menu button (${JSON.stringify(menu)})`);
        }
        const previews = await page.evaluate(() => [...document.querySelectorAll('.preview')].map((e) => e.textContent));
        ok(previews.length > 0 && previews.every((t) => !/^\s*-{1,}\s*ask:/.test(t) && !/ask: decide/.test(t)), `B12 ${theme} ${w}: no row preview starts with frontmatter (${previews[0]})`);
        const ov = await sw(page);
        ok(ov[0] <= ov[1], `${theme} ${w}: the library has no sideways scroll (${ov})`);
        await page.close();
        const s = await ownerOpen(context, '/settings');
        await s.waitForSelector('#scope-row', { timeout: 6000 });
        const checked = await s.evaluate(() => [...document.querySelectorAll('#scope-row input:checked')].map((i) => i.id).sort());
        ok(JSON.stringify(checked) === JSON.stringify(['scope-activity-read', 'scope-activity-write', 'scope-read', 'scope-write']), `B5 ${theme} ${w}: the token form preselects the recommended four scopes (${checked})`);
      });
    }
    // ---------- B13 ----------
    await inContext(ctx, h, { w: 390, hgt: 844, theme, owner: false }, async (context) => {
      const a = await h.openAnon(ctx, context, '/dashboard');
      const t1 = await a.textContent('.auth-card .fine');
      ok(/Not the owner\? Open your private entry link in this browser first/.test(t1), `B13 ${theme}: signed-out /dashboard says where an entry-link user goes (${t1.slice(0, 60)})`);
      const b = await h.openAnon(ctx, context, `/v/${priv.id}`);
      const t2 = await b.textContent('.auth-card .fine');
      ok(/Not the owner\? Open your private entry link in this browser first/.test(t2), `B13 ${theme}: the private/expired page says it too (${t2.slice(0, 60)})`);
    });
    // ---------- B10: no sideways scroll on /agents and /guide at 390 (and 360) ----------
    for (const w of [390, 360]) {
      await inContext(ctx, h, { w, hgt: 800, theme, owner: false }, async (context) => {
        for (const p of ['/agents', '/guide']) {
          const page = await h.openAnon(ctx, context, p);
          await page.waitForSelector('#content h2', { timeout: 6000 });
          await page.waitForTimeout(300);
          const o = await sw(page);
          ok(o[0] <= o[1], `B10 ${theme} ${w}: ${p} has no sideways page scroll (${o})`);
          if (p === '/agents') {
            const t = await page.textContent('#content');
            ok(/openclaw skills install git:RileyLin\/mdshare\/skills\/openclaw\/mdshare/.test(t), 'B3: /agents names the exact new-user OpenClaw install line');
            ok(/mdshare-cli login.{0,60}owner password/s.test(t) || /owner can mint one from a terminal/.test(t), 'B3: /agents says mdshare-cli login is owner-only');
            ok(/claude mcp add --transport http mdshare https:\/\/\S+\/mcp --header/.test(t), 'B9: /agents has the Claude Code hosted /mcp line');
          }
        }
      });
    }
    // ---------- B11 + B14 + B16: reading page at 390 ----------
    await draft();
    await inContext(ctx, h, { w: 390, hgt: 844, theme }, async (context) => {
      const page = await ownerOpen(context, `/v/${doc.id}`);
      await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 8000 });
      const b = await page.evaluate(() => { const e = document.querySelector('#submit-bar .submit-btn'); const r = e.getBoundingClientRect(); return { right: r.right, w: innerWidth, text: e.textContent, title: e.title, over: e.scrollWidth > e.clientWidth, count: /\(\d+\)$/.test(e.textContent) }; });
      ok(b.right <= b.w, `B11 ${theme} 390: the answer-bar button ends inside the screen (right ${Math.round(b.right)} of ${b.w})`);
      ok(b.title === b.text, 'B11: the full label stays available as the tooltip');
      ok(b.count, 'B11: the (n) count is still shown');
      const [resp] = await Promise.all([
        page.waitForResponse((r) => r.url().includes('action=feedback') && r.request().method() === 'POST'),
        page.click('#submit-bar .submit-btn'),
      ]);
      ok(resp.ok(), 'the send POST succeeds');
      await page.waitForSelector('.toast.show, .toast[data-show], .toast', { timeout: 4000 });
      await page.waitForTimeout(200);
      const toast = await page.evaluate(() => (document.querySelector('.toast') || {}).textContent || '');
      const n = (toast.match(/qa-journey-2026-12-11/g) || []).length;
      ok(/Sent to/.test(toast) && n === 1, `B14 ${theme}: the toast names the agent once (${toast})`);
    });
    await inContext(ctx, h, { w: 390, hgt: 844, theme, storage: { 'mdshare-resume': JSON.stringify({ [doc.id]: { h: '', r: 0.5, t: Date.now() } }) } }, async (context) => {
      const page = await ownerOpen(context, `/v/${doc.id}`);
      await page.waitForTimeout(900);
      const r = await page.evaluate(() => {
        const pl = document.getElementById('resume-pill'); if (!pl) return { pill: false };
        const a = pl.getBoundingClientRect();
        return { pill: true, hit: [...document.querySelectorAll('h1')].some((x) => { const b = x.getBoundingClientRect(); return b.height > 0 && b.bottom > a.top && b.top < a.bottom; }) };
      });
      ok(r.pill === false || r.hit === false, `B16 ${theme} 390: the Continue pill (${r.pill ? 'shown' : 'skipped'}) does not cover an <h1>`);
    });
  }
}
