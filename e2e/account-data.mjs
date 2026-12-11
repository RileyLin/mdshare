// e2e/account-data.mjs: launch P1 (2026-12-11), self-serve "Download all my data" and "Delete my account"
// in a real browser against the local stack + fake Supabase. run.mjs passes its own helpers in `h`.
//   account-data   a signed-in user (not the owner) downloads their data (only their rows), deletes the account
//                  through the type-to-confirm panel, is signed out and everything is gone; a bystander's data and
//                  the owner's are untouched; the owner has the download but no delete button, and the server
//                  refuses the owner anyway. Screenshots at 390 and 1280.
import fs from 'node:fs';

const FUTURE = '2999-01-01T00:00:00Z';
let signUserSession; // imported once the harness has set the server's environment (session.js reads its key at load)
const cookieFor = (uid) => ({ name: 'mdshare_auth', value: encodeURIComponent(signUserSession(uid, Math.floor(Date.now() / 1000) + 3600)) });

function seedUser(ctx, uid, label) {
  const t = `acct${uid}`;
  ctx.sb.seed('mdshare_users', { id: uid, label });
  ctx.sb.seed('mdshare_pastes', { id: `doc${t}`, owner_id: uid, title: `${label} private notes`, content: `# ${label} private notes\n\nsecret-${t}`, expires_at: FUTURE, pinned: true, collection: `col-${t}`, root_id: `doc${t}`, version_no: 1 });
  ctx.sb.seed('mdshare_pastes', { id: `ver${t}`, owner_id: uid, title: `${label} private notes`, content: `# ${label} private notes v2\n\nsecret-${t}`, expires_at: FUTURE, pinned: true, collection: `col-${t}`, root_id: `doc${t}`, version_no: 2, parent_id: `doc${t}` });
  ctx.sb.seed('mdshare_feedback', { id: `fb_${t}`, owner_id: uid, doc_id: `doc${t}`, kind: 'note', note: `feedback-${t}` });
  ctx.sb.seed('mdshare_skins', { id: `skin${t}`, owner_id: uid, name: `skin-${t}`, prompt: 'p', base: 'warm', tokens: {} });
  ctx.sb.seed('mdshare_agent_tokens', { id: `tok_${t}`, owner_id: uid, name: `token-${t}`, token_hash: `hash${t}`, expires_at: FUTURE, scopes: ['documents:read'] });
  ctx.sb.seed('mdshare_media', { id: `med${t}`, owner_id: uid, doc_id: `doc${t}`, storage_path: `media/${t}.png`, mime: 'image/png', bytes: 4, status: 'ready' });
  ctx.sb.storage.put(`media/${t}.png`, 'PNG!', 'image/png');
  return t;
}
const USER_TABLES = ['mdshare_pastes', 'mdshare_feedback', 'mdshare_skins', 'mdshare_agent_tokens', 'mdshare_media'];
const rowsOf = (ctx, uid) => USER_TABLES.reduce((n, t) => n + ctx.sb.tables[t].filter((r) => r.owner_id === uid).length, 0);

async function openAs(context, ctx, h, uid, url) {
  const c = uid === 1 ? { name: 'mdshare_auth', value: ctx.ownerCookie.split('=').slice(1).join('=') } : cookieFor(uid);
  await context.addCookies([{ ...c, url: ctx.serverUrl }]);
  const page = await context.newPage();
  await h.gotoResilient(page, `${ctx.serverUrl}${url}`, { waitUntil: 'load' });
  return page;
}

export async function runAccountData(ctx, ok, h) {
  ({ signUserSession } = await import('../api/_lib/session.js'));
  const bystander = seedUser(ctx, 42, 'Bea');
  seedUser(ctx, 43, 'Pip');
  const t = seedUser(ctx, 41, 'Dana');
  ctx.sb.seed('mdshare_pastes', { id: 'ownerdoc', owner_id: 1, title: 'Owner document', content: '# Owner document', expires_at: FUTURE });
  const bystanderBefore = JSON.stringify(USER_TABLES.map((tb) => ctx.sb.tables[tb].filter((r) => r.owner_id === 42)));

  // ---------- phone, 390 px: the section, then the confirm panel (the user cancels) ----------
  await h.withContext(ctx, async (context) => {
    const page = await openAs(context, ctx, h, 43, '/settings');
    await page.waitForSelector('#your-data', { timeout: 5000 });
    ok(await page.isVisible('#btn-export') && await page.isVisible('#btn-delete-open'), '390px: Settings → Your data has "Download" and "Delete my account…"');
    ok(await page.isHidden('#delete-panel'), '390px: the delete panel starts closed (no accidental one-click delete)');
    await page.locator('#your-data').scrollIntoViewIfNeeded();
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-phone.png') });
    await page.click('#btn-delete-open');
    ok(await page.isVisible('#delete-panel') && await page.isDisabled('#btn-delete-account'), '390px: the panel opens with the confirm button disabled');
    await page.locator('#delete-panel').scrollIntoViewIfNeeded();
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-phone-confirm.png') });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(overflow <= 0, `390px: no sideways scroll with the panel open (${overflow}px)`);
    const boxes = await page.evaluate(() => ['delete-confirm', 'btn-delete-account', 'btn-delete-cancel', 'btn-export'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return { id, w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right) }; }));
    ok(boxes.every((b) => b.right <= 390 && b.h >= 32), `390px: every control fits the screen and is tappable (${JSON.stringify(boxes)})`);
    await page.click('#btn-delete-cancel');
    ok(await page.isHidden('#delete-panel') && rowsOf(ctx, 43) === 6, '390px: Cancel closes the panel and deletes nothing');
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  // ---------- desktop, 1280 px: download, then delete ----------
  await h.withContext(ctx, async (context) => {
    const page = await openAs(context, ctx, h, 41, '/settings');
    await page.waitForSelector('#your-data', { timeout: 5000 });
    await page.locator('#your-data').scrollIntoViewIfNeeded();
    await page.screenshot({ path: ctx.proofPath });

    // Download all my data: a real browser download of one JSON file
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click('#btn-export')]);
    ok(/^mdshare-export-user41-\d{4}-\d{2}-\d{2}\.json$/.test(download.suggestedFilename()), `the download is named for the account (${download.suggestedFilename()})`);
    const raw = fs.readFileSync(await download.path(), 'utf8');
    const data = JSON.parse(raw);
    ok(data.documents.length === 2 && data.documents.every((d) => d.id.endsWith(t) || d.id === `doc${t}`) && data.documents.some((d) => d.version_no === 2), 'the file has all of Dana\'s documents and both versions');
    ok(data.feedback.length === 1 && data.skins.length === 1 && data.media.length === 1 && data.tokens.length === 1 && data.collections.length === 1, 'feedback, skins, media list, tokens and collections are in it');
    ok(!raw.includes('acct42') && !raw.includes('acct43') && !raw.includes('Owner document'), 'no other user\'s row (nor the owner\'s) is in it');
    ok(!raw.includes(`hash${t}`) && !raw.includes(`media/${t}.png`), 'no token hash and no storage path is in it');
    ok(rowsOf(ctx, 41) === 6, 'downloading changes nothing');

    // Delete my account: type-to-confirm
    await page.click('#btn-delete-open');
    ok(await page.isVisible('#delete-panel') && await page.isDisabled('#btn-delete-account'), 'the panel opens with Delete disabled');
    await page.fill('#delete-confirm', 'delete');
    ok(await page.isDisabled('#btn-delete-account'), 'a partial phrase keeps Delete disabled');
    await page.fill('#delete-confirm', 'delete my account');
    ok(await page.isEnabled('#btn-delete-account'), 'the full phrase enables Delete');
    await page.locator('#delete-panel').scrollIntoViewIfNeeded();
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-confirm.png') });
    await Promise.all([page.waitForURL(/\/\?account=deleted/, { timeout: 15000 }), page.click('#btn-delete-account')]);
    ok(page.url().endsWith('/?account=deleted'), 'after deleting, the browser lands on the home page');

    ok(rowsOf(ctx, 41) === 0 && !ctx.sb.tables.mdshare_users.some((u) => u.id === 41), 'every row of Dana is gone, and the account itself');
    ok(!ctx.sb.storage.has(`media/${t}.png`), 'the uploaded file is gone from storage');
    const cookie = (await context.cookies()).find((c) => c.name === 'mdshare_auth');
    ok(!cookie || cookie.value === '', 'the session cookie is cleared');
    const again = await context.newPage();
    const r = await again.goto(`${ctx.serverUrl}/settings`);
    ok(r.status() === 401, `Settings is the sign-in page again, not the account (HTTP ${r.status()})`);
    const exp = await fetch(`${ctx.serverUrl}/api/auth?action=export`, { headers: { cookie: `${cookieFor(41).name}=${cookieFor(41).value}` } });
    ok(exp.status === 401, `the old session cookie exports nothing (HTTP ${exp.status})`);
  }, { viewport: { width: 1280, height: 900 }, acceptDownloads: true });

  ok(JSON.stringify(USER_TABLES.map((tb) => ctx.sb.tables[tb].filter((r) => r.owner_id === 42))) === bystanderBefore, 'another user\'s documents, feedback, skins, tokens and media are untouched');
  ok(ctx.sb.storage.has(`media/${bystander}.png`) && ctx.sb.tables.mdshare_users.some((u) => u.id === 42), 'and so are their file and account');
  ok(ctx.sb.tables.mdshare_pastes.some((p) => p.id === 'ownerdoc') && rowsOf(ctx, 43) === 6, 'the owner\'s document and the phone user\'s data are untouched too');

  // ---------- the owner: can download, cannot delete ----------
  await h.withContext(ctx, async (context) => {
    const page = await openAs(context, ctx, h, 1, '/settings');
    await page.waitForSelector('#your-data', { timeout: 5000 });
    ok(await page.isVisible('#btn-export'), 'the owner has the download');
    ok((await page.locator('#btn-delete-open, #delete-confirm, #btn-delete-account').count()) === 0, 'the owner has no delete button');
    ok((await page.innerText('#your-data')).includes('cannot be deleted from here'), 'the owner is told why');
  }, { viewport: { width: 1280, height: 900 } });
  const refuse = await h.ownerApi(ctx, 'POST', '/api/auth?action=delete-account', { confirm: 'delete my account' });
  ok(refuse.status === 403 && /cannot be deleted/.test(refuse.text), `the server refuses the owner even when asked directly (HTTP ${refuse.status})`);
  ok(ctx.sb.tables.mdshare_users.some((u) => u.id === 1) && ctx.sb.tables.mdshare_pastes.some((p) => p.id === 'ownerdoc'), 'nothing of the owner was touched');
}
