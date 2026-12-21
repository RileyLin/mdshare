// e2e/feedback-toast.mjs — "Kit 改好了" (Riley, 2026-12-21: "做法 1 + 做法 2"). On one of his documents a note on a
// quote selected ACROSS TABLE CELLS was fixed two minutes later, and the page showed nothing but "反馈 · 1 · 回复 1"
// in the dock: no <mark> could be placed, so the reply lived only in the hidden panel; the new version pulsed
// the section heading while the added table sat a screen below; the reply was signed
// "kit-openclaw (reading loop)：". The fixture is synthetic with the same shape (the repo is public).
// Runners for four features.json entries (run.mjs passes its helpers in `h`):
//   feedback-done-toast   (a) receipt right after the table + the sticky toast, 393/1280, light/dark, both shells
//   feedback-auto-jump    (b) the 3 s countdown -> /v/<new>#fb-<id> and Back, cancel, hidden tab, mid-action guard
//   feedback-landing      (c) the new version lands on the first changed block of the section and pulses it
//   feedback-agent-label  (d) Kit's own token signs as "Kit"; other names stay
// Every feature uses its own x-forwarded-for prefix (10.140-10.143) so the shared 60/min owner read budget and
// the hourly create quota of the full suite never starve it.
import fs from 'node:fs';

const FIXTURE = fs.readFileSync(new URL('./fixtures/feedback-toast.md', import.meta.url), 'utf8');
// The fixture is synthetic (the repo is public): the same shape as the real case, not its text.
const HEADING = '2. 淘汰策略：缓存满了先扔谁';
const ANCHOR = '- **怎么说：** "你们的缓存是按 LRU 还是 LFU 淘汰？批量任务会不会把热数据挤掉？"';
// What the new version adds right after the section's bullets: a paragraph and a trade-off table.
const ADDED = [
  '**四种策略的取舍。** 拿书架打比方：LRU 像把最久没翻过的书收进箱子；LFU 像收起翻得最少的书；FIFO 像按买书的先后收；TTL 像给每本书贴一个到期日，到期就收走。',
  '',
  '| 策略 | 得到什么 | 付出什么 | 什么时候选 |',
  '|---|---|---|---|',
  '| **LRU**（最近最少用） | 实现简单，读多写少时命中率不错 | 一次批量扫描就能把热数据挤出去 | 默认选它，访问比较均匀的时候 |',
  '| **LFU**（最不常用） | 常用的数据不容易被挤掉 | 要记次数，刚变热的新数据很难进来 | 热点很稳定，比如首页配置 |',
  '| **FIFO**（先进先出） | 最省事，几乎没有额外开销 | 不管冷热，常用的也会被扔掉 | 数据本身按时间变旧，比如日志 |',
  '| **TTL**（到点过期） | 数据不会旧得太久 | 同时过期时请求一起打到数据库 | 对新鲜度有要求的数据 |',
].join('\n');
const V2 = FIXTURE.replace(ANCHOR + '\n', ANCHOR + '\n\n' + ADDED + '\n');
const REPLY = '在表格下面补了一张取舍表，四种策略各写了得到什么、付出什么、什么时候选。简单说：LRU 简单好用，但怕批量扫描；LFU 留得住热数据，但新数据难进来。';
const KIT_TOKEN_NAME = 'kit-openclaw (reading loop)';
const SCOPES = ['documents:read', 'documents:write', 'activity:read', 'activity:write'];
// A short document for the countdown cases: one passage to quote, one to select while "busy".
const SHORT = '# 自动跳转演示\n\n这篇文档用来测试改好以后三秒跳到新版的提示，内容故意写得短一点，好让每个场景都很快。\n\n第一段 JUMPQUOTE 这里有一句话需要修改，用来留一条带引用的备注。\n\n第二段 BUSYMARK 这一句用来在倒计时的时候选中文字，或者打开写备注的输入框。\n';

// ---------- small helpers ----------
const bearer = (t) => ({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + t });
async function mintToken(ctx, h, name) {
  const r = await h.ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name, scopes: SCOPES, expires_in_days: 1 });
  if (!r.json || !r.json.token) throw new Error(`create_token failed: ${r.status} ${r.text}`);
  return r.json.token;
}
async function create(ctx, body, { token, ip }) {
  const r = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { ...bearer(token), 'x-forwarded-for': ip }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.id) throw new Error(`create failed: ${r.status} ${JSON.stringify(j)}`);
  return j;
}
async function agent(ctx, token, action, body) {
  const r = await fetch(`${ctx.serverUrl}/api/doc?action=${action}`, { method: 'POST', headers: bearer(token), body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${action} failed: ${r.status} ${JSON.stringify(j)}`);
  return j;
}
// The owner's own submitted note (no draft), the way the panel's sent notes are stored.
async function ownerNote(ctx, docId, quote, context, ip) {
  const r = await fetch(`${ctx.serverUrl}/api/doc?action=feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: ctx.ownerCookie, 'x-forwarded-for': ip }, body: JSON.stringify({ id: docId, kind: 'note', quote, note: '说清取舍', context, source: 'page' }) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.feedback) throw new Error(`feedback failed: ${r.status} ${JSON.stringify(j)}`);
  return j.feedback.id;
}
// Each context's own client address for the owner GETs (the r12/receipts precedent in run.mjs).
async function isolate(context, ip) {
  await context.route(/\/api\/(doc\?action=feedback|share\?id=)/, (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip } }));
}
async function withContexts(ctx, h, optsList, fn, acc = []) {
  if (acc.length === optsList.length) return fn(acc);
  return h.withContext(ctx, (c) => withContexts(ctx, h, optsList, fn, acc.concat([c])), optsList[acc.length]);
}
const PHONE = { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' };
const LAPTOP = { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' };
const dark = (o) => ({ ...o, colorScheme: 'dark' });
const setDark = (context) => context.addInitScript(() => { try { localStorage.setItem('mdshare-theme', 'dark'); } catch { /* opaque origin */ } });
const shot = (ctx, page, suffix) => page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-${suffix}.png`) });
const settled = (page) => page.waitForFunction(() => { const t = document.getElementById('fb-done-toast'); return t && !t.hidden && parseFloat(getComputedStyle(t).opacity) > 0.99; }, null, { timeout: 4000 });

// ---------- in-page probes ----------
// The sticky toast: on screen, above the dock, clear of every other fixed/sticky box, its buttons hit-testable.
const toastProbe = () => {
  const t = document.getElementById('fb-done-toast');
  if (!t || t.hidden) return { shown: false };
  const cs = getComputedStyle(t), r = t.getBoundingClientRect(), vw = document.documentElement.clientWidth;
  const dock = document.getElementById('mdock'), dr = dock && !dock.hidden ? dock.getBoundingClientRect() : null;
  const boxes = [...document.querySelectorAll('body *')].filter((e) => {
    if (e === t || t.contains(e) || e.contains(t)) return false;
    const s = getComputedStyle(e);
    if (s.position !== 'fixed' && s.position !== 'sticky') return false;
    const b = e.getBoundingClientRect();
    return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity) > 0.05 && b.width > 0 && b.height > 0;
  }).map((e) => ({ name: `${e.tagName.toLowerCase()}#${e.id}.${String(e.className).split(' ')[0]}`, b: e.getBoundingClientRect() }));
  const overlaps = boxes.filter(({ b }) => r.right > b.left && r.left < b.right && r.bottom > b.top && r.top < b.bottom).map((x) => x.name);
  const hit = (sel) => { const b = t.querySelector(sel); if (!b) return null; const br = b.getBoundingClientRect(); const at = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2); return !!at && (at === b || b.contains(at)); };
  const rgb = (c) => { const cv = document.createElement('canvas'); cv.width = cv.height = 1; const g = cv.getContext('2d'); g.fillStyle = c; g.fillRect(0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3); }; // any CSS colour (rgb, color(srgb …), oklab)
  const lum = (c) => { const m = rgb(c); const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]); };
  const l1 = lum(cs.color), l2 = lum(cs.backgroundColor);
  const go = t.querySelector('a.fbt-go');
  return {
    shown: cs.visibility !== 'hidden', opacity: parseFloat(cs.opacity), state: t.dataset.state, text: t.textContent.replace(/\s+/g, ' ').trim(),
    msg: (t.querySelector('.fbt-msg') || {}).textContent, act: (t.querySelector('.fbt-act') || {}).textContent, href: go ? go.getAttribute('href') : null,
    l: r.left, r: r.right, t: r.top, b: r.bottom, vw, vh: innerHeight, dockTop: dr ? dr.top : null, overlaps,
    actHit: hit('.fbt-act'), closeHit: hit('.fbt-close'), contrast: Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 10) / 10,
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
};
// A receipt for an unmarked quote: where it sits relative to the table, and whether it is really visible.
const receiptProbe = (id) => {
  const el = document.querySelector(`[data-fb-inline-id="${id}"]`);
  if (!el) return null;
  el.scrollIntoView({ block: 'center', behavior: 'instant' });
  const r = el.getBoundingClientRect(), prev = el.previousElementSibling;
  const at = document.elementFromPoint(r.left + Math.min(30, r.width / 2), r.top + r.height / 2);
  const link = el.querySelector('a');
  const rgb = (c) => { // drawn over the page's own background, so a translucent fill counts as it is seen
    const cv = document.createElement('canvas'); cv.width = cv.height = 1; const g = cv.getContext('2d');
    for (const fill of [getComputedStyle(document.documentElement).backgroundColor, getComputedStyle(document.body).backgroundColor, c]) { g.fillStyle = fill; g.fillRect(0, 0, 1, 1); }
    return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const lum = (c) => { const m = rgb(c); const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]); };
  const cs = getComputedStyle(el), l1 = lum(cs.color), l2 = lum(cs.backgroundColor);
  return {
    contrast: Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 10) / 10,
    cls: el.className, tag: el.tagName, parent: el.parentElement && el.parentElement.id,
    inCell: !!el.closest('td, th, table, .table-wrap, .table-block'),
    afterTable: !!(prev && prev.classList.contains('table-block') && prev.querySelector('table') && prev.textContent.includes('Least Recently Used')),
    text: el.textContent.replace(/\s+/g, ' ').trim(), href: link ? link.getAttribute('href') : null,
    inView: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= document.documentElement.clientWidth, hit: !!at && (at === el || el.contains(at)),
    marks: document.querySelectorAll('#content mark.fb-mark').length,
  };
};
const WIDE_FONT = '.fb-done-toast, .fb-done-toast *, .mdock, .mdock * { font-family: "DejaVu Sans Mono", "Courier New", monospace !important; letter-spacing: 1.2px !important; }';
function toastChecks(ok, p, where, expect) {
  ok(p.shown && p.opacity > 0.99, `${where}: the sticky toast is on screen (${JSON.stringify({ shown: p.shown, opacity: p.opacity, state: p.state })})`);
  ok(p.state === expect.state && p.msg === expect.msg && p.act === expect.act, `${where}: it reads "${expect.msg} · ${expect.act}" (got state=${p.state} "${p.text}")`);
  if (expect.href) ok(p.href === expect.href, `${where}: "看新版 →" opens ${expect.href} (got ${p.href})`);
  ok(p.l >= 0 && p.r <= p.vw && p.t >= 0 && p.b <= p.vh, `${where}: the toast is inside the viewport (${Math.round(p.l)}..${Math.round(p.r)} x ${Math.round(p.t)}..${Math.round(p.b)} in ${p.vw}x${p.vh})`);
  ok(p.dockTop != null && p.b <= p.dockTop, `${where}: it sits above the dock (toast bottom ${Math.round(p.b)}, dock top ${p.dockTop && Math.round(p.dockTop)})`);
  ok(p.overlaps.length === 0, `${where}: it overlaps no fixed or sticky control (${p.overlaps.join(', ') || 'none'})`);
  ok(p.actHit === true && p.closeHit === true, `${where}: its action and its × resolve to themselves through elementFromPoint (act ${p.actHit}, close ${p.closeHit})`);
  ok(p.contrast >= 4.5, `${where}: toast text contrast ${p.contrast}:1 >= 4.5`);
  ok(p.sideways <= 0, `${where}: no sideways scroll (${p.sideways})`);
}
function receiptChecks(ok, r, where, { id, v2Id }) {
  ok(!!r, `${where}: the receipt is on the page, not only in the panel`);
  if (!r) return;
  ok(r.afterTable && !r.inCell && r.parent === 'content', `${where}: it sits right after the table's block, outside every cell (${JSON.stringify({ afterTable: r.afterTable, inCell: r.inCell, parent: r.parent })})`);
  ok(/fb-inline-block/.test(r.cls) && /fb-inline-resolved/.test(r.cls), `${where}: a block receipt in the resolved state (${r.cls})`);
  ok(r.text.startsWith('Kit：') && r.text.includes(REPLY.slice(0, 20)) && r.href === `/v/${v2Id}#fb-${id}`, `${where}: "Kit：<reply> 看新版 →" linking /v/<new>#fb-<id> (got "${r.text.slice(0, 40)}…" ${r.href})`);
  ok(r.inView && r.hit, `${where}: scrolled to, it is fully on screen and nothing covers it (inView ${r.inView}, elementFromPoint ${r.hit})`);
  ok(r.contrast >= 4.5, `${where}: receipt text contrast ${r.contrast}:1 >= 4.5`);
}
// The production selection: from inside the header cell "缩写" across every row to the end of the last cell.
const selectAcrossTable = () => {
  const table = [...document.querySelectorAll('#content table')].find((t) => t.textContent.includes('Least Recently Used'));
  const w = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
  let first = null, last = null;
  for (let n = w.nextNode(); n; n = w.nextNode()) { if (!first && n.nodeValue.includes('缩写')) first = n; if (/\S/.test(n.nodeValue)) last = n; }
  table.scrollIntoView({ block: 'center', behavior: 'instant' });
  const r = document.createRange();
  r.setStart(first, first.nodeValue.indexOf('缩写') + 1);
  r.setEnd(last, last.nodeValue.length);
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  return s.toString();
};
const pollNow = (page) => page.evaluate(() => window.MDShareLoop.poll());

// ===== (a) receipt after the table + sticky toast =====
export async function runFeedbackDoneToast(ctx, ok, h) {
  const IP = '10.140.1';
  const tok = await mintToken(ctx, h, KIT_TOKEN_NAME);
  const d1 = await create(ctx, { markdown: FIXTURE }, { token: tok, ip: `${IP}.1` }); // published by Kit's token with no origin, like the real case
  let fbId = null, v2Id = null;
  const quote = '最久没用过的先扔掉，最近用过的留着 LFU Least Frequently Used'; // across two rows of the table

  // 1280, classic, light: the real selection and note, then ack and resolve through the agent path.
  await h.withContext(ctx, async (context) => {
    await isolate(context, `${IP}.10`);
    const page = await h.openOwner(ctx, context, `/v/${d1.id}`);
    await h.waitRendered(page);
    const sel = await page.evaluate(selectAcrossTable);
    ok(/^写\s+全称\s+白话\s+LRU\s+Least Recently Used/.test(sel), `the selection starts inside the header cell and runs across the cells ("${sel.slice(0, 30)}…")`);
    await page.waitForSelector('#fb-bar:not([hidden])', { timeout: 3000 });
    await page.click('#fb-bar [data-act="note"]');
    await page.fill('#fb-bar .fb-note textarea', 'explain what are the tradeoffs on this');
    await page.click('#fb-bar .fb-note button[type="submit"]');
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('action=feedback') && r.request().method() === 'POST' && (r.request().postData() || '').includes('"submit":true')),
      page.click('#submit-bar .submit-btn'),
    ]);
    await page.waitForFunction(() => /2 分钟/.test(document.getElementById('toast').textContent), null, { timeout: 3000 });
    ok(/已发给 Kit，一般 2 分钟内开始处理/.test(await page.textContent('#toast')), `Kit's token is Kit (watched every 2 minutes), not a token-only client: "${await page.textContent('#toast')}"`);
    const row = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === d1.id && f.kind === 'note');
    ok(!!row && row.status === 'open' && /^写 全称 白话 LRU Least Recently Used 最久没用过的先扔掉/.test(row.quote) && row.context && row.context.heading === HEADING, `stored like production: an open note, quote across cells, heading "${row && row.context && row.context.heading}"`);
    fbId = row.id;
    ok(await page.evaluate((id) => !document.querySelector(`#content [data-fb-inline-id="${id}"]`), fbId), 'a plain submit inserts nothing into #content yet');

    await agent(ctx, tok, 'ack', { ids: [fbId] });
    await pollNow(page);
    await page.waitForSelector(`[data-fb-inline-id="${fbId}"].fb-inline-ack`, { timeout: 3000 });
    const ack = await page.evaluate(receiptProbe, fbId);
    ok(ack && ack.afterTable && !ack.inCell && /^Kit 收到了 · \d\d:\d\d$/.test(ack.text), `after ack: "Kit 收到了 · <time>" right after the table, with no reload (got ${JSON.stringify(ack && { text: ack.text, afterTable: ack.afterTable, inCell: ack.inCell })})`);

    v2Id = (await create(ctx, { markdown: V2, parent: d1.id }, { token: tok, ip: `${IP}.2` })).id;
    await agent(ctx, tok, 'resolve', { ids: [fbId], status: 'resolved', resolved_in: v2Id, reply: REPLY });
    await pollNow(page);
    await page.waitForSelector('#fb-done-toast[data-state="countdown"]', { timeout: 3000 });
    await page.click('#fb-done-toast .fbt-cancel'); // stay on this page: the countdown itself is feedback-auto-jump's
    await page.waitForSelector('#fb-done-toast[data-state="done"]', { timeout: 3000 });
    const rc = await page.evaluate(receiptProbe, fbId);
    receiptChecks(ok, rc, '1280', { id: fbId, v2Id });
    ok(rc && rc.marks === 0, 'a note is never highlighted (no <mark>), which is exactly why it needs the block receipt');
    await shot(ctx, page, 'receipt-1280');
    await settled(page);
    toastChecks(ok, await page.evaluate(toastProbe), '1280 light', { state: 'done', msg: 'Kit 改好了', act: '看新版 →', href: `/v/${v2Id}#fb-${fbId}` });
    await page.screenshot({ path: ctx.proofPath });
    await page.addStyleTag({ content: WIDE_FONT });
    await page.evaluate(() => dispatchEvent(new Event('resize')));
    await page.waitForTimeout(120);
    toastChecks(ok, await page.evaluate(toastProbe), '1280 wide font', { state: 'done', msg: 'Kit 改好了', act: '看新版 →' });
  }, LAPTOP);
  if (!fbId || !v2Id) return;

  // Fresh page loads (another tab / later): the toast comes back for 24 h until it is closed or opened, never as a countdown.
  const cases = [
    { where: '1280 dark', opts: dark(LAPTOP), dark: true, shot: '1280-dark' },
    { where: '393 press', opts: { ...PHONE, pressDefault: true }, shot: '393' },
    { where: '393 press dark', opts: dark({ ...PHONE, pressDefault: true }), dark: true, shot: '393-dark' },
    { where: '393 classic', opts: PHONE, wide: true, shot: '393-classic' },
  ];
  let n = 20;
  for (const c of cases) {
    await h.withContext(ctx, async (context) => {
      await isolate(context, `${IP}.${n++}`);
      if (c.dark) await setDark(context);
      const page = await h.openOwner(ctx, context, `/v/${d1.id}`);
      await h.waitRendered(page);
      await page.waitForSelector('#fb-done-toast:not([hidden])', { timeout: 4000 });
      await settled(page);
      const p = await page.evaluate(toastProbe);
      toastChecks(ok, p, c.where, { state: 'done', msg: 'Kit 改好了', act: '看新版 →', href: `/v/${v2Id}#fb-${fbId}` });
      if (c.where === '393 classic') {
        const pills = await page.evaluate(() => ['restyle-pill', 'modes-pill'].filter((id) => { const e = document.getElementById(id); return e && e.getBoundingClientRect().width > 0 && getComputedStyle(e).display !== 'none'; }));
        ok(pills.length === 2, `393 classic: the Restyle and reading-modes pills are up, so the no-overlap check above really covered them (${pills.join(', ')})`);
      }
      if (c.wide) {
        await page.addStyleTag({ content: WIDE_FONT });
        await page.evaluate(() => dispatchEvent(new Event('resize')));
        await page.waitForTimeout(120);
        toastChecks(ok, await page.evaluate(toastProbe), `${c.where} wide font`, { state: 'done', msg: 'Kit 改好了', act: '看新版 →' });
      }
      await shot(ctx, page, `toast-${c.shot}`);
      receiptChecks(ok, await page.evaluate(receiptProbe, fbId), c.where, { id: fbId, v2Id });
      await page.waitForTimeout(60);
      await shot(ctx, page, `receipt-${c.shot}`);
      if (c.where === '393 press') {
        await page.click('#fb-done-toast .fbt-close');
        ok(await page.evaluate(() => document.getElementById('fb-done-toast').hidden), '× closes the toast');
        await page.reload({ waitUntil: 'load' });
        await h.waitRendered(page);
        await page.waitForSelector(`[data-fb-inline-id="${fbId}"]`, { timeout: 4000 });
        ok(await page.evaluate(() => document.getElementById('fb-done-toast').hidden), 'once closed, a reload on this device shows no toast (remembered per fb id) and the receipt stays');
      }
    }, c.opts);
  }

  // A long agent name makes the toast wider than the free space left of the classic phone's Restyle /
  // reading-modes pills: placeDoneToast() has to narrow it (or lift it) to keep clear of them.
  const longName = 'Territory Intel Research Agent';
  const longTok = await mintToken(ctx, h, longName);
  const d4 = await create(ctx, { markdown: FIXTURE }, { token: longTok, ip: `${IP}.4` });
  const fb4 = await ownerNote(ctx, d4.id, quote, { heading: HEADING }, `${IP}.40`);
  const v4 = await create(ctx, { markdown: V2, parent: d4.id }, { token: longTok, ip: `${IP}.41` });
  await agent(ctx, longTok, 'resolve', { ids: [fb4], status: 'resolved', resolved_in: v4.id, reply: '好了。' });
  await h.withContext(ctx, async (context) => {
    await isolate(context, `${IP}.42`);
    const page = await h.openOwner(ctx, context, `/v/${d4.id}`);
    await h.waitRendered(page);
    await page.waitForSelector('#fb-done-toast:not([hidden])', { timeout: 4000 });
    await settled(page);
    const natural = await page.evaluate(() => { const t = document.getElementById('fb-done-toast'), keep = t.getAttribute('style'); t.removeAttribute('style'); const r = t.getBoundingClientRect(); if (keep) t.setAttribute('style', keep); return Math.round(r.right); });
    const pillLeft = await page.evaluate(() => Math.min(...['restyle-pill', 'modes-pill'].map((id) => document.getElementById(id).getBoundingClientRect().left)));
    ok(natural > pillLeft, `left where the CSS alone puts it, the long-name toast would end at ${natural}px, over the pills at ${Math.round(pillLeft)}px, so the next checks exercise the avoidance`);
    toastChecks(ok, await page.evaluate(toastProbe), '393 classic long agent name', { state: 'done', msg: `${longName} 改好了`, act: '看新版 →', href: `/v/${v4.id}#fb-${fb4}` });
    await shot(ctx, page, 'toast-393-classic-long-name');
  }, PHONE);

  // Two changes at once: one toast, counted, pointing at the newest new version.
  const d5 = await create(ctx, { markdown: FIXTURE }, { token: tok, ip: `${IP}.5` });
  const fbA = await ownerNote(ctx, d5.id, quote, { heading: HEADING }, `${IP}.50`);
  const fbB = await ownerNote(ctx, d5.id, '先进来的先扔掉，不管用得多不多', { heading: HEADING }, `${IP}.51`);
  const v5a = await create(ctx, { markdown: V2, parent: d5.id }, { token: tok, ip: `${IP}.52` });
  await agent(ctx, tok, 'resolve', { ids: [fbA], status: 'resolved', resolved_in: v5a.id, reply: '第一处改好了。' });
  await new Promise((r) => setTimeout(r, 30));
  const v5b = await create(ctx, { markdown: V2.replace('最省事，几乎没有额外开销', '最省事'), parent: v5a.id }, { token: tok, ip: `${IP}.53` });
  await agent(ctx, tok, 'resolve', { ids: [fbB], status: 'resolved', resolved_in: v5b.id, reply: '第二处也改好了。' });
  await h.withContext(ctx, async (context) => {
    await isolate(context, `${IP}.54`);
    const page = await h.openOwner(ctx, context, `/v/${d5.id}`);
    await h.waitRendered(page);
    await page.waitForSelector('#fb-done-toast:not([hidden])', { timeout: 4000 });
    await settled(page);
    toastChecks(ok, await page.evaluate(toastProbe), '1280 two changes', { state: 'done', msg: 'Kit 改好了 2 处', act: '看新版 →', href: `/v/${v5b.id}#fb-${fbB}` });
    ok((await page.locator('#fb-done-toast').count()) === 1, 'two changes share one toast');
  }, LAPTOP);

  // A reply with no new version: "Kit 回复了 · 查看" scrolls to (and pulses) the reply's own receipt.
  const d3 = await create(ctx, { markdown: FIXTURE }, { token: tok, ip: `${IP}.3` });
  const fb3 = await ownerNote(ctx, d3.id, quote, { heading: HEADING }, `${IP}.30`);
  await agent(ctx, tok, 'resolve', { ids: [fb3], status: 'resolved', reply: '这两行说的是按"多久没用"和按"用了几次"来挑。' });
  await h.withContext(ctx, async (context) => {
    await isolate(context, `${IP}.31`);
    await context.addInitScript(() => {
      window.__pulsed = [];
      new MutationObserver((ms) => ms.forEach((m) => { if (m.target.classList && m.target.classList.contains('fb-pulse')) window.__pulsed.push(m.target.getAttribute('data-fb-inline-id')); })).observe(document, { subtree: true, attributes: true, attributeFilter: ['class'] });
    });
    const page = await h.openOwner(ctx, context, `/v/${d3.id}`);
    await h.waitRendered(page);
    await page.waitForSelector('#fb-done-toast[data-state="reply"]', { timeout: 4000 });
    await settled(page);
    const p = await page.evaluate(toastProbe);
    toastChecks(ok, p, '393 reply only', { state: 'reply', msg: 'Kit 回复了', act: '查看' });
    await shot(ctx, page, 'reply-393');
    await page.click('#fb-done-toast .fbt-view');
    await page.waitForFunction((id) => { const e = document.querySelector(`[data-fb-inline-id="${id}"]`); const b = e.getBoundingClientRect(); return window.__pulsed.includes(id) && b.top >= 0 && b.bottom <= innerHeight; }, fb3, { timeout: 4000 });
    const r = await page.evaluate((id) => { const e = document.querySelector(`[data-fb-inline-id="${id}"]`); const b = e.getBoundingClientRect(); return { inView: b.top >= 0 && b.bottom <= innerHeight, hidden: document.getElementById('fb-done-toast').hidden, seen: JSON.parse(localStorage.getItem('mdshare-fb-seen') || '{}')[id] > 0 }; }, fb3);
    ok(r.inView && r.hidden && r.seen, `"查看" scrolls to and pulses the reply's receipt, closes the toast and remembers it (${JSON.stringify(r)})`);
  }, PHONE);
}

// ===== (b) countdown -> new version, cancel, hidden tab, mid-action guard =====
export async function runFeedbackAutoJump(ctx, ok, h) {
  const IP = '10.141.1';
  const tok = await mintToken(ctx, h, KIT_TOKEN_NAME);
  const quote = '第一段 JUMPQUOTE 这里有一句话需要修改';
  async function docWithItem(k) {
    const d = await create(ctx, { markdown: SHORT }, { token: tok, ip: `${IP}.${k}` });
    const id = await ownerNote(ctx, d.id, quote, { heading: '' }, `${IP}.${k + 100}`);
    return { d, id };
  }
  async function resolveNew(x, k) {
    const v2 = await create(ctx, { markdown: SHORT.replace('这里有一句话需要修改', '这里这句话已经改好了'), parent: x.d.id }, { token: tok, ip: `${IP}.${k + 50}` });
    await agent(ctx, tok, 'resolve', { ids: [x.id], status: 'resolved', resolved_in: v2.id, reply: '改好了' });
    return v2.id;
  }
  const state = (page) => page.evaluate(() => { const t = document.getElementById('fb-done-toast'); return { hidden: t.hidden, state: t.dataset.state, vis: getComputedStyle(t).visibility, text: t.textContent.replace(/\s+/g, ' ').trim() }; });
  const setVisibility = (page, v) => page.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); }, v);

  // B1: the live resolve counts down 3, 2, 1 and opens /v/<new>#fb-<id>; Back returns to the old version, which never jumps again.
  {
    const x = await docWithItem(1);
    await h.withContext(ctx, async (context) => {
      await isolate(context, `${IP}.200`);
      const page = await h.openOwner(ctx, context, `/v/${x.d.id}`);
      await h.waitRendered(page);
      await page.waitForFunction(() => /待处理/.test(document.getElementById('fb-pill').textContent), null, { timeout: 4000 });
      const v2 = await resolveNew(x, 1);
      await pollNow(page);
      const t0 = Date.now();
      const s0 = await state(page);
      ok(s0.state === 'countdown' && s0.text === 'Kit 改好了 · 3 秒后跳到新版 · 取消', `a live resolve on a visible, idle page counts down (got ${JSON.stringify(s0)})`);
      await shot(ctx, page, 'countdown-1280');
      await page.waitForFunction(() => /^Kit 改好了 · [12] 秒后跳到新版/.test(document.getElementById('fb-done-toast').textContent.replace(/\s+/g, ' ')), null, { timeout: 2500 });
      ok(true, 'the number counts down');
      await page.waitForURL((u) => u.pathname === `/v/${v2}` && u.hash === `#fb-${x.id}`, { timeout: 6000 });
      const waited = Date.now() - t0;
      ok(waited >= 2400, `it navigates to /v/<new>#fb-<id> after the countdown, not at once (${waited} ms)`);
      await page.waitForSelector('[data-fb-landed]', { timeout: 5000 });
      ok(true, 'the new version lands on the change');
      await page.goBack({ waitUntil: 'commit' });
      ok(new URL(page.url()).pathname === `/v/${x.d.id}`, `Back returns to the old version (${page.url()})`);
      await h.waitRendered(page);
      await page.waitForTimeout(3500);
      const back = await state(page);
      ok(new URL(page.url()).pathname === `/v/${x.d.id}` && (back.hidden || back.state !== 'countdown'), `back on the old version: no second countdown, no second jump (${JSON.stringify(back)} at ${page.url()})`);
    }, LAPTOP);
  }

  // B2-B7 run side by side, so their "did not jump" waits share one 3.5 s window.
  const xs = [];
  for (let k = 2; k <= 7; k++) xs.push(await docWithItem(k));
  const [cancelX, hiddenX, typingX, draftX, freshX, lateX] = xs;
  await resolveNew(freshX, 6); // already resolved before its page opens
  await withContexts(ctx, h, [LAPTOP, LAPTOP, LAPTOP, LAPTOP, LAPTOP, PHONE], async (cs) => {
    const pages = [];
    for (let i = 0; i < cs.length; i++) {
      await isolate(cs[i], `${IP}.${210 + i}`);
      const p = await h.openOwner(ctx, cs[i], `/v/${xs[i].d.id}`);
      await h.waitRendered(p);
      pages.push(p);
    }
    const [cancelP, hiddenP, typingP, draftP, freshP, lateP] = pages;
    // B4: the note composer open with its textarea focused.
    await typingP.evaluate(() => { const w = document.createTreeWalker(document.getElementById('content'), NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { const i = n.nodeValue.indexOf('BUSYMARK'); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 12); getSelection().removeAllRanges(); getSelection().addRange(r); return; } } });
    await typingP.waitForSelector('#fb-bar:not([hidden])', { timeout: 3000 });
    await typingP.click('#fb-bar [data-act="note"]');
    await typingP.type('#fb-bar .fb-note textarea', '写到一半');
    // B5: an unsent quick label (a draft).
    await h.selectText(draftP, 'BUSYMARK', 12);
    await draftP.waitForSelector('#fb-bar:not([hidden])', { timeout: 3000 });
    await draftP.click('#fb-bar [data-label="tradeoff"]');
    await draftP.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    // B3: the tab is in the background when the resolve is seen.
    await setVisibility(hiddenP, 'hidden');

    for (const [x, k] of [[cancelX, 2], [hiddenX, 3], [typingX, 4], [draftX, 5], [lateX, 7]]) await resolveNew(x, k);
    for (const p of [cancelP, hiddenP, typingP, draftP, lateP]) await pollNow(p);
    const t0 = Date.now();

    const c0 = await state(cancelP);
    ok(c0.state === 'countdown', `cancel case: the countdown is up (${JSON.stringify(c0)})`);
    await cancelP.click('#fb-done-toast .fbt-cancel');
    const c1 = await state(cancelP);
    ok(c1.state === 'done' && /^Kit 改好了 · 看新版 →/.test(c1.text), `取消 turns it into the sticky toast (${JSON.stringify(c1)})`);
    const hd = await state(hiddenP);
    ok(hd.state !== 'countdown', `hidden tab: no countdown while hidden (${JSON.stringify(hd)})`);
    const ty = await state(typingP);
    ok(ty.state === 'done' && ty.vis === 'hidden', `typing a note: no countdown; the sticky toast waits, out of the way of the open composer (${JSON.stringify(ty)})`);
    const dr = await state(draftP);
    ok(dr.state === 'done' && dr.vis === 'visible', `an unsent draft: no countdown, the sticky toast instead (${JSON.stringify(dr)})`);
    const fr = await state(freshP);
    ok(fr.state === 'done', `a fresh load of an item that was already resolved: the sticky toast only (${JSON.stringify(fr)})`);
    // B7: the owner starts selecting text during the countdown (phone).
    const l0 = await state(lateP);
    ok(l0.state === 'countdown', `late case: the countdown starts on an idle phone (${JSON.stringify(l0)})`);
    await shot(ctx, lateP, 'countdown-393');
    await lateP.waitForTimeout(700);
    await h.selectText(lateP, 'BUSYMARK', 12);
    await lateP.waitForFunction(() => document.getElementById('fb-done-toast').dataset.state === 'done', null, { timeout: 2000 });
    ok(true, 'selecting text mid-countdown stops it (the sticky toast stays)');

    await cancelP.waitForTimeout(Math.max(0, 3600 - (Date.now() - t0)));
    for (const [p, x, name] of [[cancelP, cancelX, 'cancelled'], [hiddenP, hiddenX, 'hidden'], [typingP, typingX, 'typing'], [draftP, draftX, 'draft'], [freshP, freshX, 'fresh load'], [lateP, lateX, 'selecting mid-countdown']]) {
      ok(new URL(p.url()).pathname === `/v/${x.d.id}`, `${name}: still on the old version after 3.6 s (${new URL(p.url()).pathname})`);
    }
    await typingP.click('#fb-bar .fb-note [data-act="cancel"]');
    const ty2 = await state(typingP);
    ok(ty2.state === 'done' && ty2.vis === 'visible', `closing the composer brings the sticky toast back (${JSON.stringify(ty2)})`);
    await shot(ctx, draftP, 'busy-draft-1280');

    // B3, continued: back in the foreground, the countdown runs and the page moves on.
    await setVisibility(hiddenP, 'visible');
    const hv = await state(hiddenP);
    ok(hv.state === 'countdown', `hidden tab: the countdown starts when it becomes visible (${JSON.stringify(hv)})`);
    await hiddenP.waitForURL((u) => u.pathname !== `/v/${hiddenX.d.id}` && u.hash === `#fb-${hiddenX.id}`, { timeout: 6000 });
    ok(true, 'hidden tab: then it opens the new version');
  });
}

// ===== (c) the new version lands on the first changed block of the named section =====
export async function runFeedbackLanding(ctx, ok, h) {
  const IP = '10.142.1';
  const tok = await mintToken(ctx, h, KIT_TOKEN_NAME);
  const d1 = await create(ctx, { markdown: FIXTURE }, { token: tok, ip: `${IP}.1` });
  const quote = '写 全称 白话 LRU Least Recently Used 最久没用过的先扔掉，最近用过的留着';
  const fbId = await ownerNote(ctx, d1.id, quote, { heading: HEADING, before: '#2. 淘汰策略：缓存满了先扔谁 TableCards⤢ ExpandCopy 缩', after: '默认配置： 大多数缓存默认用 LRU，内存占到八成就开始淘汰。' }, `${IP}.2`);
  const v2Id = (await create(ctx, { markdown: V2, parent: d1.id }, { token: tok, ip: `${IP}.3` })).id;
  await agent(ctx, tok, 'resolve', { ids: [fbId], status: 'resolved', resolved_in: v2Id, reply: REPLY });
  const record = () => {
    window.__land = [];
    new MutationObserver((ms) => ms.forEach((m) => {
      const e = m.target;
      if (!e.classList) return;
      for (const c of ['fb-land-pulse', 'fb-heading-pulse']) if (e.classList.contains(c) && !window.__land.some((x) => x.el === e && x.cls === c)) window.__land.push({ el: e, cls: c, anim: getComputedStyle(e).animationName, y: scrollY });
    })).observe(document, { subtree: true, attributes: true, attributeFilter: ['class'] });
  };
  const landProbe = () => {
    const e = document.querySelector('[data-fb-landed]');
    const bar = document.querySelector('.ps-bar') || document.querySelector('.app-header');
    const dock = document.getElementById('mdock');
    const top = bar ? bar.getBoundingClientRect().bottom : 0, bottom = dock && !dock.hidden ? dock.getBoundingClientRect().top : innerHeight;
    const rec = (window.__land || []).find((x) => x.el === e);
    const heading = [...document.querySelectorAll('#content h3')].find((x) => x.textContent.includes('淘汰策略'));
    if (!e) return { landed: false, headingPulsed: (window.__land || []).some((x) => x.el === heading && x.cls === 'fb-heading-pulse'), seen: Object.keys(JSON.parse(localStorage.getItem('mdshare-fb-seen') || '{}')) };
    const r = e.getBoundingClientRect();
    return {
      landed: true, id: e.getAttribute('data-fb-landed'), tag: e.tagName, cls: String(e.className), text: e.textContent.replace(/\s+/g, ' ').trim().slice(0, 24), height: r.height,
      afterHeading: !!heading && !!(heading.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING),
      top: r.top, bottom: r.bottom, barBottom: top, dockTop: bottom, scrollY,
      pulsed: !!rec, anim: rec ? rec.anim : null, yAtPulse: rec ? rec.y : null,
      seen: Object.keys(JSON.parse(localStorage.getItem('mdshare-fb-seen') || '{}')),
    };
  };
  const inBand = (p) => p.top >= p.barBottom - 1 && p.bottom <= p.dockTop + 1;

  for (const c of [{ where: '393 press', opts: { ...PHONE, pressDefault: true }, calm: true, shot: '393' }, { where: '1280 classic', opts: { viewport: { width: 1280, height: 900 } }, calm: false, shot: '1280' }]) {
    await h.withContext(ctx, async (context) => {
      await isolate(context, `${IP}.${c.calm ? 10 : 11}`);
      await context.addInitScript(record);
      const page = await h.openOwner(ctx, context, `/v/${v2Id}#fb-${fbId}`);
      await h.waitRendered(page);
      await page.waitForSelector('[data-fb-landed]', { timeout: 5000 });
      if (!c.calm) await scrollSettled(page);
      await page.waitForTimeout(50);
      const p = await page.evaluate(landProbe);
      ok(p.id === fbId && p.tag === 'P' && p.text.startsWith('四种策略的取舍。') && p.afterHeading, `${c.where}: lands on the first block the new version added in the section (the trade-off paragraph), not the heading (${JSON.stringify({ tag: p.tag, text: p.text })})`);
      ok(inBand(p), `${c.where}: it is in view, below the sticky bar and above the dock (top ${Math.round(p.top)} >= ${Math.round(p.barBottom)}, bottom ${Math.round(p.bottom)} <= ${Math.round(p.dockTop)})`);
      ok(p.pulsed, `${c.where}: the landed block gets the pulse class`);
      if (c.calm) {
        ok(p.anim === 'none', `${c.where}: reduced motion: the pulse has no animation (${p.anim})`);
        ok(p.yAtPulse > 1000 && Math.abs(p.yAtPulse - p.scrollY) <= 40, `${c.where}: reduced motion: the scroll is instant, already there when the pulse starts (scrollY ${p.yAtPulse} at the pulse, ${p.scrollY} after; a smooth scroll would still be near the top)`);
      } else ok(p.anim === 'fb-land-flash', `${c.where}: with motion on it animates (${p.anim})`);
      ok(p.seen.includes(fbId), `${c.where}: landing marks the item opened, so the old version's toast stays away`);
      await shot(ctx, page, `landing-${c.shot}`);
    }, c.opts);
  }

  // A change taller than the screen (only the trade-off table, which is four tall cards on a phone): its top
  // goes right under the sticky bar.
  const V3 = FIXTURE.replace(ANCHOR + '\n', ANCHOR + '\n\n' + ADDED.split('\n').slice(2).join('\n') + '\n');
  const d3 = await create(ctx, { markdown: FIXTURE }, { token: tok, ip: `${IP}.6` });
  const fb3 = await ownerNote(ctx, d3.id, '用得最少的先扔掉，常用的留着', { heading: HEADING }, `${IP}.4`);
  const v3Id = (await create(ctx, { markdown: V3, parent: d3.id }, { token: tok, ip: `${IP}.5` })).id;
  await agent(ctx, tok, 'resolve', { ids: [fb3], status: 'resolved', resolved_in: v3Id, reply: REPLY });
  await h.withContext(ctx, async (context) => {
    await isolate(context, `${IP}.13`);
    await context.addInitScript(record);
    const page = await h.openOwner(ctx, context, `/v/${v3Id}#fb-${fb3}`);
    await h.waitRendered(page);
    await page.waitForSelector('[data-fb-landed]', { timeout: 5000 });
    await page.waitForTimeout(50);
    const p = await page.evaluate(landProbe);
    ok(/table-block/.test(p.cls) && p.pulsed, `393 tall change: lands on the added table's block (${p.cls})`);
    ok(p.height > p.dockTop - p.barBottom, `393 tall change: the table (${Math.round(p.height)} px) is taller than the band between the bar and the dock (${Math.round(p.dockTop - p.barBottom)} px), so its top is what has to be placed`);
    ok(p.top >= p.barBottom - 1 && p.top <= p.barBottom + 40, `393 tall change: its top sits just under the sticky bar (top ${Math.round(p.top)}, bar bottom ${Math.round(p.barBottom)})`);
    await shot(ctx, page, 'landing-393-tall');
  }, { ...PHONE, pressDefault: true });

  // The parent's Markdown unavailable: today's heading pulse is the fallback. No #fb- hash: nothing moves.
  await h.withContext(ctx, async (context) => {
    await isolate(context, `${IP}.12`);
    await context.route(/\/api\/share\?id=/, (route) => route.fulfill({ status: 500, body: 'down' }));
    await context.addInitScript(record);
    const page = await h.openOwner(ctx, context, `/v/${v2Id}#fb-${fbId}`);
    await h.waitRendered(page);
    await page.waitForFunction(() => (window.__land || []).some((x) => x.cls === 'fb-heading-pulse'), null, { timeout: 5000 });
    const p = await page.evaluate(landProbe);
    ok(!p.landed && p.headingPulsed, `parent Markdown unavailable: falls back to pulsing the section heading (${JSON.stringify(p)})`);
    await gotoNoHash(page, ctx, v2Id, h);
    await page.waitForTimeout(800);
    const q = await page.evaluate(() => ({ y: scrollY, landed: !!document.querySelector('[data-fb-landed]') }));
    ok(q.y === 0 && !q.landed, `without a #fb- hash the new version opens at the top (${JSON.stringify(q)})`);
  }, LAPTOP);
}
// Smooth scrolling has stopped: scrollY unchanged for 300 ms.
async function scrollSettled(page) {
  await page.waitForFunction(() => {
    const w = window.__settle || (window.__settle = { y: -1, t: 0 });
    if (w.y !== scrollY) { w.y = scrollY; w.t = performance.now(); return false; }
    return performance.now() - w.t > 300;
  }, null, { timeout: 5000, polling: 50 });
}
async function gotoNoHash(page, ctx, id, h) {
  await h.gotoResilient(page, `${ctx.serverUrl}/v/${id}`, { waitUntil: 'load' });
  await h.waitRendered(page);
}

// ===== (d) Kit's own token signs as "Kit" =====
export async function runFeedbackAgentLabel(ctx, ok, h) {
  const IP = '10.143.1';
  const pageData = async (id) => {
    const html = await (await fetch(`${ctx.serverUrl}/v/${id}`, { headers: { cookie: ctx.ownerCookie, 'x-forwarded-for': `${IP}.90` } })).text();
    const m = html.match(/<script type="application\/json" id="mdshare-data">([\s\S]*?)<\/script>/);
    return m ? JSON.parse(m[1]) : null;
  };
  const docs = {};
  for (const [k, name] of [[1, KIT_TOKEN_NAME], [2, 'KIT'], [3, 'Claude Code'], [4, 'Kitchen helper']]) {
    const tok = await mintToken(ctx, h, name);
    const d = await create(ctx, { markdown: SHORT }, { token: tok, ip: `${IP}.${k}` });
    const D = await pageData(d.id);
    docs[name] = { tok, id: d.id };
    const kit = k <= 2;
    ok(D && D.agentLabel === (kit ? 'Kit' : name) && D.agentTokenOrigin === !kit, `a document made by a token named "${name}" signs as ${kit ? '"Kit" (watched, not token-only)' : 'its own name (token-only)'} (got ${JSON.stringify(D && { label: D.agentLabel, tokenOrigin: D.agentTokenOrigin })})`);
  }
  const { tok, id } = docs[KIT_TOKEN_NAME];
  const fb = await ownerNote(ctx, id, '第一段 JUMPQUOTE 这里有一句话需要修改', {}, `${IP}.20`);
  await agent(ctx, tok, 'ack', { ids: [fb], note: '开始改' });
  await h.withContext(ctx, async (context) => {
    await isolate(context, `${IP}.21`);
    const page = await h.openOwner(ctx, context, `/v/${id}`);
    await h.waitRendered(page);
    await page.waitForSelector(`[data-fb-inline-id="${fb}"]`, { timeout: 4000 });
    const ack = await page.textContent(`[data-fb-inline-id="${fb}"]`);
    ok(/^Kit 收到了 · \d\d:\d\d（开始改）$/.test(ack.trim()), `the ack line reads "Kit 收到了" (got "${ack}")`);
    await agent(ctx, tok, 'resolve', { ids: [fb], status: 'resolved', reply: '这句改成了更短的说法。' });
    await pollNow(page);
    await page.waitForSelector(`[data-fb-inline-id="${fb}"].fb-inline-resolved`, { timeout: 3000 });
    const reply = await page.textContent(`[data-fb-inline-id="${fb}"]`);
    ok(reply.startsWith('Kit：这句改成了更短的说法。'), `the reply reads "Kit：<reply>" (got "${reply}")`);
    await h.selectText(page, 'BUSYMARK', 12);
    await page.waitForSelector('#fb-bar:not([hidden])', { timeout: 3000 });
    await page.click('#fb-bar [data-label="ask"]');
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    ok((await page.textContent('#submit-bar .submit-btn')).startsWith('发给 Kit'), `the dock button says "发给 Kit" (got "${await page.textContent('#submit-bar .submit-btn')}")`);
    await page.click('#fb-pill');
    const all = await page.evaluate(() => document.body.innerText);
    ok(!/kit-openclaw|reading loop/i.test(all), 'the token\'s raw name appears nowhere on the page');
    await page.screenshot({ path: ctx.proofPath });
  }, PHONE);
  // Another agent keeps its own name in the same templates.
  const other = docs['Claude Code'];
  const fb2 = await ownerNote(ctx, other.id, '第一段 JUMPQUOTE 这里有一句话需要修改', {}, `${IP}.30`);
  await agent(ctx, other.tok, 'resolve', { ids: [fb2], status: 'resolved', reply: '好的。' });
  await h.withContext(ctx, async (context) => {
    await isolate(context, `${IP}.31`);
    const page = await h.openOwner(ctx, context, `/v/${other.id}`);
    await h.waitRendered(page);
    await page.waitForSelector('#fb-done-toast[data-state="reply"]', { timeout: 4000 });
    const t = (await page.textContent('#fb-done-toast')).replace(/\s+/g, ' ');
    const r = await page.textContent(`[data-fb-inline-id="${fb2}"]`);
    ok(t.startsWith('Claude Code 回复了') && r.startsWith('Claude Code：好的。'), `a named agent keeps its name in the toast and the receipt ("${t}", "${r}")`);
  }, LAPTOP);
}
