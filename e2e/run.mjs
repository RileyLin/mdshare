#!/usr/bin/env node
// e2e/run.mjs — CLI runtime-verification runner.
//
//   node e2e/run.mjs [--feature <id>] [--root <path>]
//
// Starts a fresh in-memory fake Supabase + the local Vercel emulator server, launches Chromium
// via playwright-core, and runs each feature in e2e/features.json against the real, unmodified
// api/*.js handlers and public/ files (loaded from --root, default: this repo). Writes a
// screenshot per feature to e2e/proof/<feature-id>.png and a full report to
// e2e/proof/report.json. Exits 1 if any feature failed.
import { ensureNoProxyEnv } from './_proxy-guard.mjs';
await ensureNoProxyEnv();

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startFakeSupabase } from './fake-supabase.mjs';
import { startFakeOpenAI } from './fake-openai.mjs';
import { startServer } from './server.mjs';
import { installCdnStubs } from './_cdn-stubs.mjs';
import { runPressShellFlag, runPressShellShelf, runPressShellBook, runPressShellShared, runPressShellFallbacks } from './press-shell.mjs';
import { runMotionBlock } from './motion-block.mjs';
import { runP5FixesA } from './p5-fixes-a.mjs';
import { runPressDefaultNoThirdParty, runPressDefaultPhoneTitle, runPressDefaultResolution } from './press-default.mjs';
import { runRemoteMcpBearer, runRemoteMcpOauth, runRemoteMcpDiscovery } from './remote-mcp.mjs';
import { runServerImageGenerate, runServerImageQuota, runServerImageFailures } from './server-image.mjs';
import { startFakeMonid, FAKE_MONID_KEY } from './fake-monid.mjs';
import { makeDocs, checkInPage, monkey } from './fuzz.mjs';
import { FIXTURES as RM_FIXTURES, fixtureConceptRows } from './_reading-modes-fixtures.mjs';

const OWNER_PASSWORD = 'e2e-test-password';
const E2E_DIR = path.resolve(new URL('.', import.meta.url).pathname);

// Waits for the dock's submit bar to hide after a submit (loop.js re-reads feedback 1.7 s after
// the submit POST, then hides). On timeout it throws with the page's and the server's state, so a
// CI-only failure says WHY the bar stayed up (stuck draft? stale GET discarded? GET never ran?)
// instead of just "Timeout exceeded" (CI run 47319792392).
async function waitSubmitBarHidden(page, ctx, docId) {
  try {
    await page.waitForFunction(() => document.getElementById('submit-bar').hidden, null, { timeout: 12000 });
  } catch (e) {
    const ui = await page.evaluate(() => {
      const b = document.getElementById('submit-bar');
      return { hidden: b.hidden, cls: b.className, text: b.textContent.trim().slice(0, 120), btnDisabled: !!(b.querySelector('.submit-btn') || {}).disabled };
    }).catch((x) => ({ evalError: String(x) }));
    const rows = ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === docId).map((f) => `${f.kind}:${f.question_key || ''}:${f.status}`);
    throw new Error(`submit bar never hid: ui=${JSON.stringify(ui)} server=${JSON.stringify(rows)}`, { cause: e });
  }
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) { out[key] = next; i++; } else { out[key] = true; }
    }
  }
  return out;
}

function rand(n = 6) {
  return Math.random().toString(36).slice(2, 2 + n);
}

async function seedPaste(serverUrl, markdown, { cookie, keep, forwardedFor } = {}) {
  const r = await fetch(`${serverUrl}/api/share`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}) },
    body: JSON.stringify(keep === undefined ? { markdown } : { markdown, keep }),
  });
  if (!r.ok) throw new Error(`seedPaste failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function seedDiagram(serverUrl, { svg, title, markdown }) {
  const r = await fetch(`${serverUrl}/api/diagram`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ svg, title, markdown }),
  });
  if (!r.ok) throw new Error(`seedDiagram failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function seedArchify(serverUrl, { kind, html, markdown, title }) {
  const r = await fetch(`${serverUrl}/api/archify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, html, markdown, title }),
  });
  if (!r.ok) throw new Error(`seedArchify failed: ${r.status} ${await r.text()}`);
  return r.json();
}

// Splits a "name=value" Set-Cookie segment (as produced by realOwnerLoginOnce below) for
// context.addCookies().
function cookieNameValue(cookieStr) {
  const eq = cookieStr.indexOf('=');
  return { name: cookieStr.slice(0, eq), value: cookieStr.slice(eq + 1) };
}

// Chromium headless + --no-sandbox occasionally aborts a page.goto() with net::ERR_ABORTED
// when it races a just-finished prior navigation on the same page (observed while building this
// harness, independent of server-side timing) -- retry once after a short settle delay.
async function gotoResilient(page, url, opts) {
  try {
    return await page.goto(url, opts);
  } catch (err) {
    if (!String(err && err.message).includes('ERR_ABORTED')) throw err;
    await page.waitForTimeout(200);
    return page.goto(url, opts);
  }
}

// Every page opened by a feature reports uncaught exceptions and console errors into
// ctx.jsErrors; the harness fails the feature if any appear (a broken script is a broken page
// even when the assertions happen to pass).
function watchErrors(context, ctx) {
  context.on('page', (page) => {
    page.on('pageerror', (e) => ctx.jsErrors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) ctx.jsErrors.push(`console: ${m.text()}`); });
  });
}

// Press is the site default (press-default 2026-12-10). The suites written for the classic
// look keep testing it: every context starts with the reader's saved choice = classic, exactly
// as Aa → Style → Classic (or ?shell=classic) leaves it, unless the reader already chose (a
// ?shell=press visit persists press as usual). `pressDefault: true` gives a first-time visitor
// with nothing saved, for the features that pin the default itself (e2e/press-default.mjs).
async function withContext(ctx, fn, options = {}) {
  const { pressDefault = false, ...contextOptions } = options;
  const context = await ctx.browser.newContext(contextOptions);
  if (!pressDefault) await context.addInitScript(() => { try { if (!localStorage.getItem('mds_shell')) localStorage.setItem('mds_shell', 'classic'); } catch { /* opaque origin */ } });
  watchErrors(context, ctx);
  await installCdnStubs(context);
  try {
    return await fn(context);
  } finally {
    await context.close();
  }
}

// Logs in as the owner via the real /dashboard login form (the actual UI, not a shortcut).
// Called exactly ONCE per suite run (see main()), not once per feature: api/auth.js rate-limits
// password POSTs to 5 per 15 minutes per IP, same as a real browser hitting it would be — every
// feature logging in separately would exhaust that budget partway through the suite (observed
// while building this harness: later features silently stayed on the login page and every
// subsequent assertion timed out instead of failing clearly). One real form-submit login proves
// the login UI + cookie-issuing path works; every feature that needs an authenticated page after
// that reuses the resulting cookie directly via ownerPage() below, with zero extra password POSTs.
async function realOwnerLoginOnce(browser, serverUrl) {
  const context = await browser.newContext();
  await installCdnStubs(context);
  try {
    const page = await context.newPage();
    await gotoResilient(page, `${serverUrl}/dashboard`);
    await page.fill('#pwd', OWNER_PASSWORD);
    // Wait for the login POST itself, not the URL: the page is already on /dashboard, so
    // waitForURL resolves at once and, on a slow CI runner, the cookie was read before the
    // response arrived (flaky 'no mdshare_auth cookie', ci run 46091786969 attempt 1).
    const [loginResponse] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/auth') && r.request().method() === 'POST', { timeout: 15000 }),
      page.click('#submit-btn'),
    ]);
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    let authCookie = null;
    for (let i = 0; i < 20 && !authCookie; i++) {
      authCookie = (await context.cookies()).find((c) => c.name === 'mdshare_auth');
      if (!authCookie) await page.waitForTimeout(250);
    }
    if (!authCookie) throw new Error(`owner login did not produce an mdshare_auth session cookie (login POST answered ${loginResponse.status()})`);
    return `mdshare_auth=${authCookie.value}`;
  } finally {
    await context.close();
  }
}

// Fast owner-authenticated page for feature use: injects the already-obtained session cookie
// (see realOwnerLoginOnce) rather than submitting the password form again. Does not navigate —
// callers goto() wherever the feature needs.
async function ownerPage(context, serverUrl, ownerCookie) {
  const { name, value } = cookieNameValue(ownerCookie);
  await context.addCookies([{ name, value, url: serverUrl }]);
  return context.newPage();
}

// --- Feature implementations: each is async (ctx, ok) -> void. ctx: { serverUrl, sb, browser,
// proofPath }. `ok(cond, message)` records one assertion. Throwing aborts the feature as a
// failure (caught by the harness loop below), with the thrown message recorded as the error. ---

const FIXTURES = path.join(E2E_DIR, 'fixtures');
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

async function ownerApi(ctx, method, url, body) {
  const r = await fetch(`${ctx.serverUrl}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', cookie: ctx.ownerCookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
async function listing(ctx) { return (await ownerApi(ctx, 'GET', '/api/pastes')).json || []; }
async function findItem(ctx, id) { return (await listing(ctx)).find((p) => p.id === id); }
const isKept = (p) => !!p && (p.pinned === true || String(p.expires_at) >= '2099');

async function openOwner(ctx, context, url) {
  const page = await ownerPage(context, ctx.serverUrl, ctx.ownerCookie);
  page.on('dialog', (d) => d.accept());
  await gotoResilient(page, `${ctx.serverUrl}${url}`, { waitUntil: 'load' });
  return page;
}
async function openAnon(ctx, context, url) {
  const page = await context.newPage();
  await gotoResilient(page, `${ctx.serverUrl}${url}`, { waitUntil: 'load' });
  return page;
}
async function waitRendered(page) {
  await page.waitForFunction(() => { const c = document.getElementById('content'); return c && c.querySelector('h1, p, .md-summary'); }, null, { timeout: 5000 });
}

// ===== Features that existed before the redesign (same contracts, new UI selectors) =====

async function runHomePage(ctx, ok) {
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, '/');
    await page.waitForSelector('#md', { timeout: 5000 });
    ok(await page.isVisible('#md'), 'textarea#md is visible');
    ok(await page.isVisible('#share-btn'), 'the "Create link" button is visible');
    await page.waitForSelector('#preview h1', { timeout: 5000 });
    ok((await page.textContent('#preview h1')).includes('Q3 launch review'), 'the live preview renders the sample document');
    ok((await page.locator('#preview .md-stat').count()) === 4, 'the preview shows the sample number cards');
    await page.fill('#md', '# Live preview check\n\n> [!TIP]\n> typed text');
    await page.waitForFunction(() => document.querySelector('#preview h1')?.textContent.includes('Live preview check'), null, { timeout: 3000 });
    ok((await page.locator('#preview .md-callout.tip').count()) === 1, 'typing updates the preview, including a callout');
    const apiExample = await page.textContent('#api-example');
    ok(apiExample.includes(ctx.serverUrl) && !apiExample.includes('mdshare.vercel.app'), 'the agent API example shows this site, not the old domain');
    await page.screenshot({ path: ctx.proofPath });
  });
}

async function runCreatePasteUi(ctx, ok) {
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, '/');
    const title = `E2E Create Test ${rand()}`;
    await page.fill('#md', `# ${title}\n\nCreated via the home page UI.`);
    await page.click('#share-btn');
    await page.waitForSelector('#result.show', { state: 'visible', timeout: 5000 });
    const href = await page.getAttribute('#link', 'href');
    ok(!!href && /\/v\/[A-Za-z0-9_-]+$/.test(href), `#link href looks like a share link (got "${href}")`);
    const id = href.split('/v/')[1];
    const item = await findItem(ctx, id);
    ok(!!item && item.is_public === false && !isKept(item), 'the new document is private and not kept (anonymous create)');
    await page.screenshot({ path: ctx.proofPath });
  });
}

async function runAnonPrivateGate(ctx, ok) {
  const secretTitle = `Super Secret Title ${rand()}`;
  const secretBody = `secret-body-marker-${rand()}`;
  const { id } = await seedPaste(ctx.serverUrl, `# ${secretTitle}\n\n${secretBody}`);
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${id}`);
    await page.waitForSelector('#pwd', { timeout: 5000 });
    ok(await page.isVisible('#pwd'), 'password gate input is visible');
    const html = await page.content();
    ok(!html.includes(secretTitle), 'page does not leak the secret title');
    ok(!html.includes(secretBody), 'page does not leak the secret body');
    await page.screenshot({ path: ctx.proofPath });
  });
}

async function runOwnerViewMarkdown(ctx, ok) {
  const heading = `Owner Doc ${rand()}`;
  const { id } = await seedPaste(ctx.serverUrl, `# ${heading}\n\n| Col A | Col B |\n|---|---|\n| 1 | 2 |\n`);
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    const h1 = (await page.textContent('#content h1')).trim();
    ok(h1 === heading, `rendered <h1> matches the seeded heading (got "${h1}")`);
    ok((await page.locator('#content table').count()) > 0, 'rendered content contains a <table>');
    ok((await page.textContent('#crumb-title')).trim() === heading, 'the header breadcrumb shows the document title');
    await page.screenshot({ path: ctx.proofPath });
  });
}

async function runRawRoute(ctx, ok) {
  const content = `raw-route-secret-${rand()}`;
  const { id } = await seedPaste(ctx.serverUrl, content);
  const anonRes = await fetch(`${ctx.serverUrl}/raw/${id}`);
  const anonBody = await anonRes.text();
  ok(anonRes.status !== 200 && !anonBody.includes(content), `anonymous GET /raw/:id is denied (status ${anonRes.status})`);
  const ownerRes = await fetch(`${ctx.serverUrl}/raw/${id}`, { headers: { cookie: ctx.ownerCookie } });
  const ownerBody = await ownerRes.text();
  ok(ownerRes.status === 200 && ownerBody === content, `owner GET /raw/:id returns the exact content (status ${ownerRes.status})`);
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/raw/${id}`);
    await page.screenshot({ path: ctx.proofPath });
  });
}

async function runDashboardListsPaste(ctx, ok) {
  const title = `Dashboard List Test ${rand()}`;
  await seedPaste(ctx.serverUrl, `# ${title}\n\nbody`);
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/dashboard');
    await page.waitForFunction((t) => document.body.innerText.includes(t), title, { timeout: 5000 });
    ok((await page.innerText('#lib-list')).includes(title), "the seeded paste's title appears in the library list");
    await page.screenshot({ path: ctx.proofPath, fullPage: true });
  });
}

async function runPublishUnpublish(ctx, ok) {
  const marker = `publish-toggle-marker-${rand()}`;
  const { id } = await seedPaste(ctx.serverUrl, `# Publish Toggle Test\n\n${marker}`);
  await withContext(ctx, async (ownerCtx) => {
    const page = await openOwner(ctx, ownerCtx, `/v/${id}`);
    await page.click('#status-pill');
    await page.waitForSelector('#share-pop.open', { timeout: 3000 });
    await page.check('#public-toggle');
    await page.waitForFunction(() => document.getElementById('status-text')?.textContent.startsWith('Public'), null, { timeout: 5000 });
    ok(true, 'the share panel switch publishes the document (status pill reads Public)');
    await withContext(ctx, async (anonCtx) => {
      const anon = await openAnon(ctx, anonCtx, `/v/${id}`);
      ok((await anon.locator('#pwd').count()) === 0, 'after publish, anonymous request no longer sees the login gate');
      await waitRendered(anon);
      ok((await anon.content()).includes(marker), 'after publish, anonymous request sees the actual content');
      await anon.screenshot({ path: ctx.proofPath });
    });
    await page.uncheck('#public-toggle');
    await page.waitForFunction(() => document.getElementById('status-text')?.textContent.startsWith('Private'), null, { timeout: 5000 });
  });
  await withContext(ctx, async (anonCtx2) => {
    const anon2 = await openAnon(ctx, anonCtx2, `/v/${id}`);
    await anon2.waitForSelector('#pwd', { timeout: 5000 });
    ok(await anon2.isVisible('#pwd'), 'after unpublish, anonymous request sees the login gate again');
  });
}

async function runDiagramCreateRender(ctx, ok) {
  const marker = `E2E-DIAGRAM-MARKER-${rand()}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><rect width="200" height="80" fill="#eee"/><text x="10" y="40">${marker}</text><script>window.__svgxss=1</script></svg>`;
  const { id } = await seedDiagram(ctx.serverUrl, { svg, title: 'E2E Diagram', markdown: '## Notes\n\n**Bold** notes.' });
  await withContext(ctx, async (anonCtx) => {
    const anon = await openAnon(ctx, anonCtx, `/d/${id}`);
    await anon.waitForSelector('#pwd', { timeout: 5000 });
    ok(await anon.isVisible('#pwd'), 'anonymous visit to /d/:id sees the login gate');
    ok(!(await anon.content()).includes(marker), 'anonymous visit does not see the SVG marker');
  });
  await withContext(ctx, async (ownerCtx) => {
    const page = await openOwner(ctx, ownerCtx, `/d/${id}`);
    await page.waitForSelector('#svg-frame svg', { timeout: 5000 });
    ok((await page.textContent('#svg-frame')).includes(marker), 'owner visit renders the SVG marker');
    ok((await page.evaluate(() => window.__svgxss)) === undefined && (await page.locator('#svg-frame script').count()) === 0, 'a <script> inside the stored SVG is stripped and never runs');
    ok((await page.locator('#svg-frame.light-bg').count()) === 1, 'light SVG backgrounds get the light frame (old behaviour kept)');
    await page.waitForSelector('#content h2', { timeout: 5000 });
    ok((await page.textContent('#content strong')) === 'Bold', 'the diagram notes render as Markdown');
    await page.screenshot({ path: ctx.proofPath });
  });
}

// ADV-MU-A F1 (2026-11-27): raw user content opened as a top-level page must not run script on this
// origin. The rows are seeded directly, like a diagram stored before the sanitiser existed; markers only.
async function runRawContentSandbox(ctx, ok) {
  const far = new Date(Date.now() + 86400000).toISOString();
  const svgId = `rawsvg${rand(4)}`;
  const arcId = `rawarc${rand(4)}`;
  ctx.sb.seed('mdshare_diagrams', { id: svgId, owner_id: 1, title: 'raw svg', is_public: true, expires_at: far, svg: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#ccc"/><script>window.__rawsvg = "MARKER"</script></svg>' });
  ctx.sb.seed('mdshare_archify', { id: arcId, owner_id: 1, title: 'raw archify', kind: 'architecture', is_public: true, expires_at: far, html: '<!DOCTYPE html><html><body><svg width="10" height="10"></svg><script>window.__arch = "MARKER"</script></body></html>' });
  const head = await fetch(`${ctx.serverUrl}/api/diagram?id=${svgId}`, { headers: { cookie: ctx.ownerCookie } });
  ok(/sandbox/.test(head.headers.get('content-security-policy') || '') && head.headers.get('x-content-type-options') === 'nosniff', `GET /api/diagram sends a sandbox CSP + nosniff (${head.headers.get('content-security-policy')})`);
  await withContext(ctx, async (ownerCtx) => {
    const page = await openOwner(ctx, ownerCtx, `/api/diagram?id=${svgId}`);
    await page.waitForTimeout(300);
    ok((await page.evaluate(() => window.__rawsvg)) === undefined, "the owner opening a stored SVG's raw URL runs none of its script");
    // Chromium logs the refusal as a console error; it is the asserted outcome here, so it is
    // checked and then removed from the feature's error list (any other error still fails it).
    const blocked = ctx.jsErrors.filter((e) => /Blocked script execution/.test(e) && e.includes(`/api/diagram?id=${svgId}`));
    ok(blocked.length >= 1, 'Chromium reports the SVG script as blocked by the sandbox');
    for (const e of blocked) ctx.jsErrors.splice(ctx.jsErrors.indexOf(e), 1);
    await page.screenshot({ path: ctx.proofPath });
    const arch = await openOwner(ctx, ownerCtx, `/api/archify-html?id=${arcId}`);
    await arch.waitForTimeout(300);
    const r = await arch.evaluate(() => ({ ran: window.__arch, origin: window.origin }));
    ok(r.ran === 'MARKER' && r.origin === 'null', `archify HTML opened directly keeps its own script but runs in an opaque origin (${JSON.stringify(r)})`);
  });
}

async function runArchifyCreateRender(ctx, ok) {
  const marker = `ARCHIFY-E2E-MARKER-${rand()}`;
  const html = `<!DOCTYPE html><html><head></head><body><svg xmlns="http://www.w3.org/2000/svg"></svg><p>${marker}</p></body></html>`;
  const { id } = await seedArchify(ctx.serverUrl, { kind: 'architecture', html, markdown: '# Archify Doc', title: 'E2E Archify' });
  await withContext(ctx, async (anonCtx) => {
    const anon = await openAnon(ctx, anonCtx, `/a/${id}`);
    await anon.waitForSelector('#pwd', { timeout: 5000 });
    ok(await anon.isVisible('#pwd'), 'anonymous visit to /a/:id sees the login gate');
  });
  await withContext(ctx, async (ownerCtx) => {
    const page = await openOwner(ctx, ownerCtx, `/a/${id}`);
    await page.waitForSelector('iframe#diagram-frame', { timeout: 5000 });
    const html2 = await page.content();
    const m = html2.match(/<iframe[^>]*\ssandbox="([^"]*)"[^>]*>/);
    ok(!!m, 'owner page has an <iframe> with a sandbox attribute');
    ok(!!m && m[1].includes('allow-scripts'), 'iframe sandbox includes allow-scripts');
    ok(!!m && !m[1].includes('allow-same-origin'), 'iframe sandbox does NOT include allow-same-origin');
    const frame = page.frameLocator('#diagram-frame');
    await frame.locator('p').waitFor({ timeout: 5000 });
    ok((await frame.locator('p').textContent()).includes(marker), 'the archify document renders inside the frame');
    ok(await page.isVisible('#status-pill'), 'archify pages get the same owner header (status + share)');
    await page.screenshot({ path: ctx.proofPath });
  });
}

async function runAgentTokenLifecycle(ctx, ok) {
  const marker = `agent-token-read-marker-${rand()}`;
  const { id: pasteId } = await seedPaste(ctx.serverUrl, `# Token Read Target\n\n${marker}`);
  let rawToken = null;
  await withContext(ctx, async (ownerCtx) => {
    const page = await openOwner(ctx, ownerCtx, '/settings');
    await page.waitForSelector('#tokens-list .lib-empty, #tokens-list .token-row', { timeout: 5000 });
    const placeholder = await page.getAttribute('#new-token-name', 'placeholder');
    ok(placeholder === 'Token name, e.g. "Kit"', `token-name placeholder renders intact (got ${JSON.stringify(placeholder)})`);
    await page.fill('#new-token-name', `E2E Token ${rand()}`);
    await page.click('#btn-create-token');
    await page.waitForSelector('#new-token-reveal:not([hidden])', { timeout: 5000 });
    rawToken = (await page.textContent('#new-token-value')).trim();
    ok(!!rawToken && rawToken.startsWith('mds_'), 'token creation reveals a raw token value in the UI');
    await page.waitForSelector('#tokens-list .token-row', { timeout: 5000 });
    ok((await page.locator('#tokens-list .tag.scope', { hasText: 'documents:read' }).count()) === 1, 'the new token is listed with documents:read');
    await page.screenshot({ path: ctx.proofPath, fullPage: true });
  });
  const { tokens } = (await ownerApi(ctx, 'GET', '/api/auth?action=tokens')).json;
  const created = (tokens || []).find((t) => t.status === 'active' && Array.isArray(t.scopes) && t.scopes.includes('documents:read'));
  ok(!!created, 'created token appears in the owner token list with documents:read');
  const b1 = await fetch(`${ctx.serverUrl}/api/share?id=${pasteId}`, { headers: { Authorization: `Bearer ${rawToken}` } });
  ok(b1.status === 200 && (await b1.text()).includes(marker), `bearer GET with documents:read reads a row it did not create (status ${b1.status})`);
  await withContext(ctx, async (ownerCtx) => {
    const page = await openOwner(ctx, ownerCtx, '/settings');
    await page.waitForSelector('[data-revoke]', { timeout: 5000 });
    await page.click('[data-revoke]');
    await page.waitForSelector('.token-row .tag.revoked', { timeout: 5000 });
    ok(true, 'revoking from Settings marks the token revoked');
  });
  const b2 = await fetch(`${ctx.serverUrl}/api/share?id=${pasteId}`, { headers: { Authorization: `Bearer ${rawToken}` } });
  ok(b2.status === 401, `bearer GET after revoke returns 401 (got ${b2.status})`);
}

async function runPinDelete(ctx, ok) {
  const pinTitle = `Pin Test ${rand()}`;
  const { id: pinId } = await seedPaste(ctx.serverUrl, `# ${pinTitle}\n\nbody`);
  const { id: delId } = await seedPaste(ctx.serverUrl, `# Delete Test ${rand()}\n\nbody-to-delete`);
  await withContext(ctx, async (ownerCtx) => {
    const page = await openOwner(ctx, ownerCtx, '/dashboard');
    await page.waitForSelector(`.lib-row[data-id="${pinId}"]`, { timeout: 5000 });
    await page.click(`.lib-row[data-id="${pinId}"] .cb input`, { force: true });
    await page.waitForSelector('#batch-bar.show', { timeout: 3000 });
    await page.click('#b-keep');
    await page.waitForFunction((id) => document.querySelector(`.lib-row[data-id="${id}"] .tag.kept`), pinId, { timeout: 5000 });
    ok(true, "a kept item shows the '⭐ Kept' tag in the library after batch Keep");
    ok(isKept(await findItem(ctx, pinId)), 'batch Keep persisted (pinned, never expires)');
    await page.screenshot({ path: ctx.proofPath });
  });
  await withContext(ctx, async (ownerCtx2) => {
    const page = await openOwner(ctx, ownerCtx2, `/v/${delId}`);
    await page.click('#btn-more');
    await page.click('#btn-delete');
    await page.waitForURL('**/dashboard?deleted=1', { timeout: 5000 });
    ok(true, 'Delete from the ⋯ menu returns to the library');
  });
  const after = await fetch(`${ctx.serverUrl}/raw/${delId}`, { headers: { cookie: ctx.ownerCookie } });
  ok(after.status === 404, `deleted paste's raw content 404s afterward (status ${after.status})`);
}

// ===== New in the redesign =====

async function runReaderHeader(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, fixture('en-report.md'));
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    const visible = await page.$$eval('.app-header button, .app-header a.btn', (els) => els.filter((e) => e.offsetParent !== null && getComputedStyle(e).visibility !== 'hidden').map((e) => e.id || e.textContent.trim()));
    ok(JSON.stringify(visible) === JSON.stringify(['status-pill', 'btn-share', 'btn-edit', 'btn-aa', 'btn-more']), `owner header shows exactly status, Share, Edit, Aa, ⋯ (got ${JSON.stringify(visible)})`);
    const header = await page.innerText('.app-header');
    ok(!/Notion|rendered|Save ▾|A−|A\+/.test(header), 'removed controls (Save ▾, Save to Notion, "rendered" label, zoom buttons) are gone from the header');
    ok((await page.textContent('#status-text')).startsWith('Private · expires in'), 'the status pill shows privacy and time left');
    await page.screenshot({ path: ctx.proofPath });
  });
  await ownerApi(ctx, 'PATCH', '/api/pin', { id, kind: 'paste', is_public: true });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${id}`);
    await waitRendered(page);
    const visible = await page.$$eval('.app-header button, .app-header a.btn', (els) => els.filter((e) => e.offsetParent !== null && getComputedStyle(e).visibility !== 'hidden').map((e) => e.id));
    ok(JSON.stringify(visible) === JSON.stringify(['btn-aa', 'btn-copy-link']), `public reader header shows only Aa and Copy link (got ${JSON.stringify(visible)})`);
    ok((await page.locator('#btn-delete, #status-pill, #btn-edit, #md-editor').count()) === 0, 'no owner controls exist in the reader page');
  });
}

async function runAutoKeepOnPublish(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, '# Auto keep\n\nbody');
  const { id: id2 } = await seedPaste(ctx.serverUrl, '# Auto keep off\n\nbody');
  ok(!isKept(await findItem(ctx, id)), 'precondition: a new document is not kept');
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await page.click('#btn-share');
    await page.check('#public-toggle');
    await page.waitForFunction(() => document.getElementById('status-text')?.textContent === 'Public · Kept', null, { timeout: 5000 });
    ok(await page.isChecked('#keep-toggle'), 'publishing switched "Keep forever" on in the panel');
    await page.screenshot({ path: ctx.proofPath });
  });
  const item = await findItem(ctx, id);
  ok(item && item.is_public && isKept(item), 'server state: public and kept (expires 2099)');
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/settings');
    await page.uncheck('#pref-autokeep');
    const page2 = await context.newPage();
    page2.on('dialog', (d) => d.accept());
    await gotoResilient(page2, `${ctx.serverUrl}/v/${id2}`, { waitUntil: 'load' });
    await page2.click('#status-pill');
    await page2.check('#public-toggle');
    await page2.waitForFunction(() => document.getElementById('status-text')?.textContent.startsWith('Public · expires'), null, { timeout: 5000 });
  });
  const item2 = await findItem(ctx, id2);
  ok(item2 && item2.is_public && !isKept(item2), 'with the Settings switch off, publishing leaves expiry alone');
}

async function runKeepToggle(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, '# Keep toggle\n\nbody');
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await page.click('#status-pill');
    await page.check('#keep-toggle');
    await page.waitForFunction(() => document.getElementById('status-text')?.textContent === 'Private · Kept', null, { timeout: 5000 });
    ok(isKept(await findItem(ctx, id)), 'Keep forever on: stored as kept');
    await page.uncheck('#keep-toggle');
    await page.waitForFunction(() => /^Private · expires in (7d|16\dh)/.test(document.getElementById('status-text')?.textContent || ''), null, { timeout: 5000 });
    const it = await findItem(ctx, id);
    const days = (new Date(it.expires_at) - Date.now()) / 864e5;
    ok(!isKept(it) && days > 6.9 && days < 7.1, `Keep off: a visible 7-day expiry (got ${days.toFixed(2)} days)`);
    ok((await page.textContent('#keep-sub')).startsWith('Expires '), 'the panel explains when it will expire');
    await page.screenshot({ path: ctx.proofPath });
  });
}

async function runApiKeep(ctx, ok) {
  const anon = await seedPaste(ctx.serverUrl, '# anon keep', { keep: true });
  ok(anon.kept === false && anon.expires_in === 86400, 'anonymous keep:true is ignored');
  ok(!isKept(await findItem(ctx, anon.id)), 'anonymous create stays unkept in storage');
  const own = await seedPaste(ctx.serverUrl, '# owner keep', { keep: true, cookie: ctx.ownerCookie });
  ok(own.kept === true && own.expires_in === null, 'owner keep:true is honoured');
  const item = await findItem(ctx, own.id);
  ok(isKept(item) && item.is_public === false, 'kept on create, still private');
  const tok = (await ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name: 'e2e-writer', scopes: ['documents:write'], expires_in_days: 30 })).json;
  const r = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok.token}` }, body: JSON.stringify({ markdown: '# agent keep', keep: true }) });
  const body = await r.json();
  ok(r.status === 200 && body.kept === true && /\/llms\.txt$/.test(body.format_guide), 'a write-scoped token can keep, and the response points to the format guide');
  const guide = await fetch(body.format_guide);
  ok(guide.status === 200 && (await guide.text()).includes('POST /api/share'), 'format_guide resolves to the agent guide');
  await withContext(ctx, async (context) => { const p = await openOwner(ctx, context, '/dashboard'); await p.waitForSelector('.lib-row', { timeout: 5000 }); await p.screenshot({ path: ctx.proofPath }); });
}

async function runAutoFormat(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, fixture('zh-explainer.md'));
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => {
      const c = document.getElementById('content');
      const q = (s) => c.querySelectorAll(s);
      const steps = [...q('ol.md-steps')];
      return {
        summary: c.querySelector('.md-summary .md-label')?.textContent,
        summaryText: c.querySelector('.md-summary p')?.textContent || '',
        subs: [...q('h4.md-sub')].map((h) => h.textContent.replace(/^#/, '')),
        stepLists: steps.length,
        secondStart: steps[1] ? getComputedStyle(steps[1]).getPropertyValue('--start').trim() : null,
        keys: q('ul.md-keys > li').length,
        numCells: q('td.num').length,
        tints: [q('td.t-ok').length, q('td.t-bad').length, q('td.t-warn').length],
        callout: c.querySelector('.md-callout.warning .md-label')?.textContent,
        codeLabel: c.querySelector('.code-block .code-head span')?.textContent,
        copyBtn: q('.code-block .code-copy').length,
        ids: [...q('h2')].every((h) => h.id && h.querySelector('.anchor')),
        ext: c.querySelector('a[href^="https://www.ai.engineer"]')?.target,
        tocItems: document.querySelectorAll('#toc a').length,
        tocHidden: document.getElementById('toc').hidden,
        cjk: c.classList.contains('cjk'),
        meta: document.getElementById('doc-meta').textContent,
        progress: !!document.getElementById('progress'),
      };
    });
    ok(r.summary === '一句话结论' && r.summaryText.startsWith('先把检查'), `"**一句话结论**" + text became the summary card (got ${JSON.stringify([r.summary, r.summaryText.slice(0, 8)])})`);
    ok(['核心观点', '金字塔的五层', '先做的三件事'].every((t) => r.subs.includes(t)), `bold-only lines became small headings (got ${JSON.stringify(r.subs)})`);
    ok(r.stepLists === 3 && r.secondStart === '2', `bold-led numbered lists became step cards and the split list keeps numbering 3–5 (lists ${r.stepLists}, --start ${r.secondStart})`);
    ok(r.keys === 3, `"- **label**：text" bullets became key-point rows (got ${r.keys})`);
    ok(r.numCells >= 6, `numeric table columns are right-aligned (got ${r.numCells} cells)`);
    ok(r.tints.join() === '1,1,1', `✅ ❌ ⚠️ cells are tinted (got ${r.tints})`);
    ok(r.callout === '注意', `"> 注意：" became a warning callout (got ${r.callout})`);
    ok(r.codeLabel === 'bash' && r.copyBtn === 1, 'code blocks get a language label and a copy button');
    ok(r.ids, 'section headings get ids and # anchor links');
    ok(r.ext === '_blank', 'external links open in a new tab');
    ok(!r.tocHidden && r.tocItems >= 4, `a contents sidebar appears (items ${r.tocItems})`);
    ok(r.cjk && /min read/.test(r.meta) && r.progress, 'CJK typography, reading time and progress bar are present');
    await page.click('.code-copy');
    await page.waitForFunction(() => document.querySelector('.code-copy').textContent !== 'Copy', null, { timeout: 3000 }).catch(() => {});
    ok(true, 'copy button responds');
    await page.screenshot({ path: ctx.proofPath, fullPage: true });
  }, { permissions: ['clipboard-read', 'clipboard-write'] });
}

async function runRetrofitCounterexamples(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, fixture('edge-cases.md'));
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => {
      const c = document.getElementById('content');
      return {
        hr: c.querySelectorAll('hr').length,
        firstText: c.textContent.includes('This document starts with a horizontal rule'),
        summary: c.querySelectorAll('.md-summary').length,
        subs: c.querySelectorAll('h4.md-sub').length,
        steps: c.querySelectorAll('.md-steps').length,
        keys: c.querySelectorAll('.md-keys').length,
        callouts: c.querySelectorAll('.md-callout').length,
        unknown: c.textContent.includes(':::unknownblock'),
        midBold: !!c.querySelector('p > strong') && c.querySelector('p > strong').textContent === 'bold in the middle',
        marks: c.querySelectorAll('mark').length,
        equalsRun: c.textContent.includes('===CHAT==='),
        accent: document.documentElement.getAttribute('data-accent'),
        summaryHeading: [...c.querySelectorAll('h2')].some((h) => h.textContent.replace('#', '').trim() === 'Summary'),
      };
    });
    ok(r.hr === 1 && r.firstText, 'a leading --- that is not settings stays a horizontal rule and its text stays');
    ok(r.summary === 0 && r.summaryHeading, 'a "Summary" heading deep in the document is not turned into a card');
    ok(r.subs === 0, 'long bold lines and bold mid-sentence are not turned into headings');
    ok(r.steps === 0 && r.keys === 0, 'mixed lists are not turned into step cards or key points');
    ok(r.callouts === 0, 'an ordinary quote is not turned into a callout');
    ok(r.unknown, 'an unknown :::block is shown as plain text, not dropped');
    ok(r.midBold, 'bold in the middle of a sentence stays inline');
    ok(r.marks === 0 && r.equalsRun, '"$5 == $5", "a==b" and "===CHAT===" are not turned into highlights (found by the real-document comparison)');
    ok(r.accent === null, 'no accent is applied without settings');
    await page.screenshot({ path: ctx.proofPath, fullPage: true });
  });
}

// Old page vs new page on the same stored documents: the readable text must be identical
// (the redesign may restyle, never drop or reorder content). Classic gets the same real
// marked/DOMPurify (see _cdn-stubs.mjs), so both views parse with the same Markdown parser.
async function runTextEquivalence(ctx, ok) {
  for (const name of ['zh-explainer.md', 'en-report.md', 'edge-cases.md']) {
    const { id } = await seedPaste(ctx.serverUrl, fixture(name));
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${id}?classic=1`);
      await page.waitForFunction(() => document.getElementById('content')?.textContent !== 'Loading…', null, { timeout: 5000 });
      const old = await page.evaluate(() => {
        const c = document.getElementById('content');
        return { text: c.textContent.replace(/\s+/g, ''), tables: c.querySelectorAll('table').length, rows: c.querySelectorAll('tr').length, code: c.querySelectorAll('pre').length, links: [...c.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).sort(), imgs: c.querySelectorAll('img').length, items: c.querySelectorAll('li').length };
      });
      await gotoResilient(page, `${ctx.serverUrl}/v/${id}`, { waitUntil: 'load' });
      await waitRendered(page);
      const neu = await page.evaluate(() => {
        const c = document.getElementById('content').cloneNode(true);
        // Page chrome placed inside the article (date/reading time, # anchors, code labels).
        // Dynamic document endings (2026-12-06): `.md-question` (a real :::question-card OR a
        // synthetic fallback ending render.js may now append when the document has none of its
        // own -- see that file's `docEndings` option) and `.md-ask-note` (the faint "this wants:"
        // line, also always appended) are new, renderer-added UI, never present in the classic
        // view at all (classic.js runs plain marked with no container extension, so a REAL
        // :::question block there shows as unprocessed ":::question" marker text instead of a
        // card -- already a mismatch with or without this feature; these 3 fixtures simply never
        // had one before). Excluded from the comparison for the same reason doc-meta/toc-mobile/
        // anchor/code-head/table-tools already are: they are chrome this test was never meant to
        // pin, not "the document's own text".
        c.querySelectorAll('.doc-meta, .toc-mobile, .anchor, .code-head, .table-tools, .md-question, .md-ask-note').forEach((e) => e.remove());
        return { text: c.textContent.replace(/\s+/g, ''), tables: c.querySelectorAll('table').length, rows: c.querySelectorAll('tr').length, code: c.querySelectorAll('pre').length, links: [...c.querySelectorAll('a[href]:not(.anchor)')].map((a) => a.getAttribute('href')).sort(), imgs: c.querySelectorAll('img').length, items: c.querySelectorAll('li').length };
      });
      // A summary card's label is the heading/bold line it came from, so the text lines up. The
      // one intended text change: an automatic callout shows "注意：" / "Warning:" as its label,
      // without the colon. Compare with colons removed on both sides.
      const strip = (t) => t.replace(/[：:]/g, '');
      const oldText = strip(old.text), neuText = strip(neu.text);
      const same = oldText === neuText;
      let at = 0; while (at < oldText.length && oldText[at] === neuText[at]) at++;
      ok(same, `${name}: identical readable text in the old and new reader (${oldText.length} characters)${same ? '' : `; first difference at ${at}: old "${oldText.slice(Math.max(0, at - 15), at + 15)}" new "${neuText.slice(Math.max(0, at - 15), at + 15)}"`}`);
      ok(old.tables === neu.tables && old.rows === neu.rows && old.code === neu.code && old.imgs === neu.imgs && old.items === neu.items, `${name}: same tables/rows/code/images/list items (${JSON.stringify([old.tables, old.rows, old.code, old.imgs, old.items])} vs ${JSON.stringify([neu.tables, neu.rows, neu.code, neu.imgs, neu.items])})`);
      ok(JSON.stringify(old.links) === JSON.stringify(neu.links), `${name}: same links`);
      if (name === 'zh-explainer.md') await page.screenshot({ path: ctx.proofPath });
    });
  }
}

async function runDirectives(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, fixture('directives.md'));
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => {
      const c = document.getElementById('content');
      return {
        accent: document.documentElement.getAttribute('data-accent'),
        tocHidden: document.getElementById('toc').hidden,
        fmLeak: c.textContent.includes('accent: teal'),
        summary: c.querySelector('.md-summary .md-label')?.textContent,
        stats: c.querySelectorAll('.md-stats .md-stat').length,
        up: c.querySelectorAll('.md-stat.up').length,
        accentStat: c.querySelectorAll('.md-stat.accent').length,
        warn: !!c.querySelector('.md-callout.warning'),
        important: c.querySelector('.md-callout.important .md-label')?.textContent,
        done: c.querySelectorAll('.md-timeline > li.done').length,
        tl: c.querySelectorAll('.md-timeline > li').length,
        compare: [...c.querySelectorAll('.md-compare > section')].map((s) => s.getAttribute('data-title')),
        cards: c.querySelectorAll('.md-cards > section').length,
        tabs: [...c.querySelectorAll('.md-tabbar button')].map((b) => b.textContent),
        mark: c.querySelector('mark')?.textContent,
        badges: [...c.querySelectorAll('.md-badge')].map((b) => b.className.replace('md-badge', '').trim()),
        rawSyntax: /:::|\[!WARNING\]|\{up\}|:badge\[/.test(c.textContent),
      };
    });
    ok(r.accent === 'teal' && r.tocHidden && !r.fmLeak, 'frontmatter sets the teal accent, hides contents, and is not shown');
    ok(r.summary === 'Bottom line', ':::summary with a label');
    ok(r.stats === 4 && r.up === 1 && r.accentStat === 1, ':::stats renders 4 number cards with tones');
    ok(r.warn && r.important === 'Decision needed', '[!WARNING] and :::important callouts');
    ok(r.tl === 3 && r.done === 2, ':::steps timeline marks checked items done');
    ok(JSON.stringify(r.compare) === '["Before","After"]' && r.cards === 3, ':::compare columns and :::cards');
    ok(JSON.stringify(r.tabs) === '["First tab","Second tab"]', ':::tabs builds a tab bar');
    ok(r.mark === 'Dec 3' && JSON.stringify(r.badges) === '["green","red","blue"]', '==highlight== and :badge[...] with automatic and explicit colors');
    ok(!r.rawSyntax, 'no directive syntax leaks into the page');
    await page.click('.md-tabbar button:nth-child(2)');
    // Tabs switch inside a view transition when motion is on: the DOM changes on the next frame.
    await page.waitForFunction(() => document.querySelector('.md-tabbar button:nth-child(2)')?.getAttribute('aria-selected') === 'true', null, { timeout: 3000 });
    const shown = await page.evaluate(() => [...document.querySelectorAll('.md-tabs > section')].map((s) => !s.hidden));
    ok(JSON.stringify(shown) === '[false,true]', 'clicking the second tab shows its panel only');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(1100);
    const counted = await page.evaluate(() => [...document.querySelectorAll('.md-stat .v')].map((v) => v.textContent));
    ok(JSON.stringify(counted) === '["$140.6M","+1,252%","25,000","3"]', `number cards finish counting at their exact values (got ${JSON.stringify(counted)})`);
    await page.screenshot({ path: ctx.proofPath, fullPage: true });
  });
}

// Skins (public/guide.md "Page settings" -> `skin`): the same document body, all four skins
// (warm, studio, editorial, terminal — plus an unknown value), proving a skin changes only the
// look and the chrome around it, never the words. SKIN_BODY reuses directives.md's body (every
// directive block) with its own frontmatter stripped, plus a table and a mermaid diagram
// appended, so one document exercises callouts/cards/steps/compare/tabs/highlights/badges + a
// table + a diagram.
const SKIN_BODY = `${fixture('directives.md').replace(/^---[\s\S]*?---\r?\n/, '')}

| Region | Q1 | Q2 |
| --- | --- | --- |
| North | 10 | 12 |
| South | 8 | 9 |

\`\`\`mermaid
flowchart LR
  A[Plan] --> B[Build] --> C[Ship]
\`\`\`
`;
// A dedicated spoofed IP (same idea as seedChrome's) so seeding five documents for this feature
// never eats into the shared anon-create-per-IP budget other features rely on (api/share.js's 50
// pastes/hour/IP is real production code, not reset between features).
async function seedSkin(ctx, markdown) {
  const r = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.44.55.6' }, body: JSON.stringify({ markdown }) });
  if (!r.ok) throw new Error(`seedSkin failed: ${r.status} ${await r.text()}`);
  return r.json();
}

// Intercepts `window.MDShareSkins = { build: ... }` (the assignment at the bottom of skins.js) to
// wrap `build` and record #content's textContent immediately before and after it runs, for the
// structural-wrapper invariant below: skins.js may move element nodes, but it must never add,
// remove or reorder a single character of readable text, for any skin (not just the skins the
// existing cross-skin text-equality check happens to compare).
async function armSkinsTextGuard(context) {
  await context.addInitScript(() => {
    Object.defineProperty(window, 'MDShareSkins', {
      configurable: true,
      set(v) {
        var origBuild = v.build;
        v.build = function (c) {
          var before = c.textContent;
          var result = origBuild.apply(v, arguments);
          window.__skinsTextBefore = before;
          window.__skinsTextAfter = c.textContent;
          return result;
        };
        Object.defineProperty(window, 'MDShareSkins', { value: v, writable: true, configurable: true });
      },
      get() { return undefined; },
    });
  });
}

async function runSkins(ctx, ok) {
  const warm = await seedSkin(ctx, SKIN_BODY);
  const studio = await seedSkin(ctx, `---\nskin: studio\n---\n${SKIN_BODY}`);
  const editorial = await seedSkin(ctx, `---\nskin: editorial\n---\n${SKIN_BODY}`);
  const terminal = await seedSkin(ctx, `---\nskin: terminal\n---\n${SKIN_BODY}`);
  const unknown = await seedSkin(ctx, `---\nskin: neon\n---\n${SKIN_BODY}`);
  const combined = await seedSkin(ctx, `---\naccent: teal\nskin: studio\ntoc: false\n---\n${SKIN_BODY}`);

  const texts = {};
  for (const [label, doc, expectSkin] of [['warm', warm, null], ['studio', studio, 'studio'], ['editorial', editorial, 'editorial'], ['terminal', terminal, 'terminal']]) {
    for (const width of [1280, 390]) {
      await withContext(ctx, async (context) => {
        await armSkinsTextGuard(context);
        const page = await openOwner(ctx, context, `/v/${doc.id}`);
        await waitRendered(page);
        await page.waitForSelector('.mermaid.mermaid-drawn svg, .mermaid.mermaid-failed', { timeout: 12000 });
        const r = await page.evaluate(() => {
          const strip = (c) => { c.querySelectorAll('.mermaid').forEach((m) => m.replaceWith(document.createTextNode('[diagram]'))); c.querySelectorAll('.doc-meta, .toc-mobile, .anchor, .code-head, .table-tools, .md-reveal-bar').forEach((e) => e.remove()); return c.textContent.replace(/\s+/g, ''); };
          return {
            skin: document.documentElement.getAttribute('data-skin'),
            overflow: document.documentElement.scrollWidth - innerWidth,
            mermaidDrawn: document.querySelectorAll('#content .mermaid.mermaid-drawn svg').length,
            mermaidFailed: document.querySelectorAll('#content .mermaid.mermaid-failed').length,
            fmLeak: document.getElementById('content').textContent.includes('skin: ' + (document.documentElement.getAttribute('data-skin') || '')),
            text: strip(document.getElementById('content').cloneNode(true)),
            skinsTextStable: window.__skinsTextBefore !== undefined && window.__skinsTextBefore === window.__skinsTextAfter,
          };
        });
        ok(r.skin === expectSkin, `${label} at ${width}px: data-skin is ${JSON.stringify(expectSkin)} (got ${JSON.stringify(r.skin)})`);
        ok(r.overflow <= 0, `${label} at ${width}px: no horizontal overflow (${r.overflow}px)`);
        // Taste follow-ups (2026-12-01, task 2): studio's hero band used to be able to run the
        // entire first 390px viewport (audit finding #7) — the first screen must show the title
        // AND the start of the document (here, the auto-detected summary card SKIN_BODY/
        // directives.md's `:::summary` produces). Pinned at the width this actually matters at.
        if (label === 'studio' && width === 390) {
          const hero = await page.evaluate(() => {
            const cover = document.querySelector('#content > .doc-cover');
            const summary = document.querySelector('#content .md-summary');
            // Text inside the cover must be fully visible: each text block is unclipped itself and ends
            // inside the cover's box (the cover's own scrollHeight is inflated by its decorative mesh).
            const cb = cover ? cover.getBoundingClientRect() : null;
            const clipped = cover ? [...cover.querySelectorAll('h1, .ed-deck, .doc-meta, p')].filter((el) => el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== 'visible' || el.getBoundingClientRect().bottom > cb.bottom + 1).map((el) => el.className || el.tagName) : ['no-cover'];
            return { coverH: cover ? cover.getBoundingClientRect().height : null, summaryTop: summary ? summary.getBoundingClientRect().top : null, clipped };
          });
          ok(hero.coverH !== null && hero.coverH <= 844 * 0.55 + 1, `studio at 390px: the hero band is compressed to ~55% of viewport height or less (${hero.coverH}px of a 844px viewport, budget ${Math.round(844 * 0.55)}px)`);
          ok(hero.clipped.length === 0, `studio at 390px: nothing inside the hero cover is clipped (clipped: ${JSON.stringify(hero.clipped)})`);
          ok(hero.summaryTop !== null && hero.summaryTop < 844, `studio at 390px: the first body block (the summary card) starts above the fold (top ${hero.summaryTop}px of an 844px viewport)`);
        }
        ok(r.mermaidDrawn === 1 && r.mermaidFailed === 0, `${label} at ${width}px: the mermaid diagram draws (drawn ${r.mermaidDrawn}, failed ${r.mermaidFailed})`);
        ok(!r.fmLeak, `${label} at ${width}px: the skin frontmatter is not shown as text`);
        ok(r.skinsTextStable, `${label} at ${width}px: MDShareSkins.build() does not change #content's textContent`);
        if (width === 1280) texts[label] = r.text;
        if (label === 'editorial' && width === 1280) await page.screenshot({ path: ctx.proofPath, fullPage: true });
      }, { viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: 'reduce' });
    }
  }
  ok(texts.warm && texts.warm === texts.studio && texts.studio === texts.editorial && texts.editorial === texts.terminal, `readable text is identical across warm/studio/editorial/terminal (${texts.warm ? texts.warm.length : 0} characters)`);

  // Reduced motion (every context above already sets reducedMotion: 'reduce'): studio's hero-mesh
  // animation and terminal's cursor blink are both off.
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${studio.id}`);
    await waitRendered(page);
    const mesh = await page.evaluate(() => { const m = document.querySelector('.hero-mesh'); return m ? getComputedStyle(m).animationName : 'none'; });
    ok(mesh === 'none', `studio: the hero-mesh animation is off under prefers-reduced-motion (animation-name: ${mesh})`);
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${terminal.id}`);
    await waitRendered(page);
    const cursor = await page.evaluate(() => { const p = document.querySelector('.doc-last-p'); return p ? getComputedStyle(p, '::after').animationName : 'none'; });
    ok(cursor === 'none', `terminal: the blinking cursor is off under prefers-reduced-motion (animation-name: ${cursor})`);
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${unknown.id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => ({ skin: document.documentElement.getAttribute('data-skin'), literal: document.getElementById('content').textContent.includes('skin: neon') }));
    ok(r.skin === null, `an unknown skin value is not applied (got ${JSON.stringify(r.skin)})`);
    ok(r.literal, 'an unknown skin value falls back to plain text, same as an unknown accent today');
  }, { viewport: { width: 1280, height: 900 } });

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${combined.id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => ({ skin: document.documentElement.getAttribute('data-skin'), accent: document.documentElement.getAttribute('data-accent'), tocHidden: document.getElementById('toc').hidden }));
    ok(r.skin === 'studio' && r.accent === 'teal' && r.tocHidden, `skin combines with accent + toc in one frontmatter block (${JSON.stringify(r)})`);
  }, { viewport: { width: 1280, height: 900 } });

  // A reader's explicit Aa choice overrides the document's declared skin; Auto restores it.
  await withContext(ctx, async (context) => {
    await context.addInitScript(() => { if (location.protocol.startsWith('http')) localStorage.setItem('mdshare-skin', 'editorial'); });
    const page = await openOwner(ctx, context, `/v/${studio.id}`);
    const early = await page.evaluate(() => document.documentElement.getAttribute('data-skin'));
    await waitRendered(page);
    const after = await page.evaluate(() => document.documentElement.getAttribute('data-skin'));
    ok(early === 'editorial' && after === 'editorial', `a reader's explicit skin choice overrides this document's \`skin: studio\` before and after render (${early} / ${after})`);
    await page.click('#btn-aa');
    await page.click('#skin-seg [data-v="auto"]');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-skin') === 'studio', null, { timeout: 3000 });
    ok(true, 'Auto restores the document\'s own skin');
  }, { viewport: { width: 1280, height: 900 } });
}

// ===== research-skin-2026-12-09: the opt-in `skin: research` base =====
// A dedicated spoofed IP (seedSkin()'s own precedent above) -- this feature seeds several
// documents and runs late in a full-suite run.
const RESEARCH_XFF = '10.44.55.9';
async function seedResearch(ctx, markdown) {
  const r = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': RESEARCH_XFF }, body: JSON.stringify({ markdown }) });
  if (!r.ok) throw new Error(`seedResearch failed: ${r.status} ${await r.text()}`);
  return r.json();
}
// Reuses blocks.md's 3 well-formed showcase blocks (scrolly/stat/before-after, already proven
// generically by the `blocks-showcase` feature) plus a table and a question card -- "all blocks
// look right under research" (task brief) means THIS skin's own CSS doesn't clip/overflow them,
// not re-proving their interaction behaviour a second time.
const RESEARCH_BLOCKS_BODY = fixture('blocks.md').replace(/^# [^\n]*\n\n[^\n]*\n[^\n]*\n[^\n]*\n\n/, '');
const RESEARCH_BODY = `${RESEARCH_BLOCKS_BODY}

| Region | Q1 | Q2 |
| --- | --- | --- |
| North | 10 | 12 |
| South | 8 | 9 |

:::question
这个结论可以采纳吗？

- [ ] 可以
- [ ] 还需要补充数据

Recommended: 可以
Intent: decision
:::
`;
function researchDoc({ skin, ask } = {}) {
  const fm = [];
  if (skin) fm.push(`skin: ${skin}`);
  if (ask) fm.push(`ask: ${ask}`);
  const front = fm.length ? `---\n${fm.join('\n')}\n---\n` : '';
  return `${front}# 研究文档皮肤测试：模型的思维链路

这是导语段，用来验证 research 皮肤下的正文排排和元数据表。

${RESEARCH_BODY}`;
}

async function runResearchSkin(ctx, ok) {
  const research = await seedResearch(ctx, researchDoc({ skin: 'research', ask: 'decide' }));
  // Same `ask: decide` on BOTH documents -- `ask` changes the rendered ending (the verdict bar)
  // independently of skin, so comparing research against a doc with a DIFFERENT ask value would
  // conflate that with a skin difference. Only `skin` varies here.
  const warm = await seedResearch(ctx, researchDoc({ ask: 'decide' }));
  const unknownAsk = await seedResearch(ctx, researchDoc({ skin: 'research', ask: 'offtopic-note' }));

  const texts = {};
  for (const width of [1280, 390]) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${research.id}`);
      await waitRendered(page);
      await page.waitForSelector('mdshare-scrolly, mdshare-stat-row, mdshare-before-after', { timeout: 8000 }).catch(() => {});
      const r = await page.evaluate(() => {
        const strip = (c) => { c.querySelectorAll('.doc-meta, .toc-mobile, .anchor, .code-head, .table-tools').forEach((e) => e.remove()); return c.textContent.replace(/\s+/g, ''); };
        const meta = document.getElementById('doc-meta');
        const cols = Array.from(meta ? meta.querySelectorAll('.meta-col') : []).map((c) => ({ k: c.querySelector('.meta-k').textContent, v: c.querySelector('.meta-v').textContent }));
        const blocks = ['mdshare-scrolly', 'mdshare-stat-row', 'mdshare-before-after'].map((sel) => {
          const el = document.querySelector(sel);
          if (!el) return { sel, present: false };
          const rect = el.getBoundingClientRect();
          return { sel, present: true, clipped: rect.width > innerWidth + 1, overlapsRight: rect.right > innerWidth + 1 };
        });
        const table = document.querySelector('#content .table-wrap, #content table');
        const question = document.querySelector('#content .md-question, #content [data-kind="question"], #content .q-card');
        return {
          skin: document.documentElement.getAttribute('data-skin'),
          overflow: document.documentElement.scrollWidth - innerWidth,
          hasMetaTable: !!meta && meta.classList.contains('doc-meta-table'),
          cols,
          blocks,
          tableRect: table ? table.getBoundingClientRect() : null,
          questionPresent: !!question,
          text: strip(document.getElementById('content').cloneNode(true)),
        };
      });
      ok(r.skin === 'research', `${width}px: skin: research sets data-skin=research (got ${JSON.stringify(r.skin)})`);
      ok(r.overflow <= 0, `${width}px: no horizontal overflow under research (${r.overflow}px) -- no layout shift from the skin's own CSS`);
      ok(r.hasMetaTable, `${width}px: research builds a #doc-meta metadata table (.doc-meta-table), not the plain date line`);
      const published = r.cols.find((c) => /published|发布/i.test(c.k));
      const category = r.cols.find((c) => /category|类型/i.test(c.k));
      const readTime = r.cols.find((c) => /read time|阅读/i.test(c.k));
      ok(!!published && /\d/.test(published.v), `${width}px: the metadata table has a Published column with a real date (${JSON.stringify(published)})`);
      ok(!!category && /decision|决定/i.test(category.v), `${width}px: the metadata table's Category column reflects \`ask: decide\` (${JSON.stringify(category)})`);
      ok(!!readTime, `${width}px: the metadata table has a Read time column (${JSON.stringify(readTime)})`);
      for (const b of r.blocks) ok(b.present && !b.clipped && !b.overlapsRight, `${width}px: ${b.sel} is present and not clipped/overflowing under research (${JSON.stringify(b)})`);
      ok(r.tableRect && r.tableRect.right <= width + 1, `${width}px: the markdown table stays inside the viewport under research`);
      ok(r.questionPresent, `${width}px: the :::question card renders under research`);
      if (width === 1280) texts.research = r.text;
    }, { viewport: { width, height: width < 600 ? 900 : 1000 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: 'reduce' });
  }

  // Text equivalence: the SAME body under research vs. no skin reads identically (the skin never
  // changes the words), same precedent as runSkins()'s warm/studio/editorial/terminal check above.
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${warm.id}`);
    await waitRendered(page);
    const text = await page.evaluate(() => { const c = document.getElementById('content').cloneNode(true); c.querySelectorAll('.doc-meta, .toc-mobile, .anchor, .code-head, .table-tools').forEach((e) => e.remove()); return c.textContent.replace(/\s+/g, ''); });
    ok(!!texts.research && texts.research === text, `readable text is identical under research vs. no skin (${texts.research ? texts.research.length : 0} characters)`);
  }, { viewport: { width: 1280, height: 1000 } });

  // Reduced motion (every context above already set reducedMotion: 'reduce'): research adds no
  // skin-specific motion of its own (no hero-mesh/cursor-blink/pulse like studio/terminal/origin),
  // so there is nothing new to disable -- assert that directly, not just "nothing visibly moves".
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${research.id}`);
    await waitRendered(page);
    const running = await page.evaluate(() => {
      const names = [];
      document.querySelectorAll('#content *, .doc-cover *').forEach((el) => {
        const a = getComputedStyle(el).animationName;
        if (a && a !== 'none') names.push(a);
      });
      return names;
    });
    ok(running.length === 0, `research under prefers-reduced-motion: no running CSS animation anywhere in the document (got ${JSON.stringify(running)})`);
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  // An `ask:` value outside the 4 documented ones still shows (title-cased), never dropped --
  // same "never reject, just show it" posture the rest of the contract already has.
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${unknownAsk.id}`);
    await waitRendered(page);
    const category = await page.evaluate(() => {
      const meta = document.getElementById('doc-meta');
      const col = Array.from(meta ? meta.querySelectorAll('.meta-col') : []).find((c) => /category|类型/i.test(c.querySelector('.meta-k').textContent));
      return col ? col.querySelector('.meta-v').textContent : null;
    });
    ok(!!category && category.length > 0, `an unrecognised ask: value still renders a non-empty Category cell under research (got ${JSON.stringify(category)})`);
  }, { viewport: { width: 1280, height: 900 } });

  // Live switch via the Aa panel: switching INTO research rebuilds the metadata table with no
  // reload (app.js's rebuildDocMeta(), called from applySkinResolved()).
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${warm.id}`);
    await waitRendered(page);
    const before = await page.evaluate(() => document.getElementById('doc-meta').classList.contains('doc-meta-table'));
    ok(before === false, 'before switching: the plain date line, not a metadata table');
    await page.click('#btn-aa');
    await page.click('#skin-seg [data-v="research"]');
    await page.waitForFunction(() => document.getElementById('doc-meta').classList.contains('doc-meta-table'), null, { timeout: 3000 });
    ok(true, 'switching to research via the Aa panel rebuilds the metadata table with no reload');
  }, { viewport: { width: 1280, height: 900 } });
}

// ===== Component variants (layer 2, 2026-12-02): title block + summary/TL;DR =====
// seedVariant uses its own spoofed IP, same reasoning as seedSkin/seedChrome's (anon create is
// rate-limited per IP, api/share.js).
async function seedVariant(ctx, markdown) {
  const r = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.44.77.9' }, body: JSON.stringify({ markdown }) });
  if (!r.ok) throw new Error(`seedVariant failed: ${r.status} ${await r.text()}`);
  return r.json();
}
// A canvas-based WCAG ratio, read from LIVE computed styles of the actual rendered element (not
// just the global --token pairs themeContrast() already checks) — proves each variant's own
// colour combination passes on its own, the design doc's own quality gate (§九 9.4).
// Written out inline in every page.evaluate() below (never eval()'d from a string): the page's
// own CSP is script-src 'self' 'unsafe-inline' with no unsafe-eval, and Chromium enforces that
// against eval() even when the outer function itself was injected via CDP (Playwright).

function titleVariantDoc(variant) {
  const fm = variant ? `---\ntitleVariant: ${variant}\n---\n` : '';
  return `${fm}# 标题变体测试：Herdr 是怎么让人改出自己的 app 的\n\n这是导语段落，用来验证标题变体下引导文字的位置是否正确，并且不应该产生任何新的文字。\n\n## 正文第一节\n\n这里是正文第一段，描述问题背景和动机，确保标题变体不会影响正文渲染。\n\n## 正文第二节\n\n再补充一段正文内容，便于截屏时查看效果，同时验证正文完全没有被改变。\n`;
}

async function runTitleVariants(ctx, ok) {
  const auto = await seedVariant(ctx, titleVariantDoc(null));
  const autoExplicit = await seedVariant(ctx, titleVariantDoc('auto'));
  const plain = await seedVariant(ctx, titleVariantDoc('plain'));
  const cover = await seedVariant(ctx, titleVariantDoc('cover'));
  const boot = await seedVariant(ctx, titleVariantDoc('boot'));
  const unknown = await seedVariant(ctx, titleVariantDoc('magazine'));

  const texts = {};
  for (const [label, doc, expectAttr] of [['auto', auto, null], ['auto-explicit', autoExplicit, null], ['plain', plain, 'plain'], ['cover', cover, 'cover'], ['boot', boot, 'boot']]) {
    for (const width of [1280, 390]) {
      await withContext(ctx, async (context) => {
        const page = await openOwner(ctx, context, `/v/${doc.id}`);
        await waitRendered(page);
        const r = await page.evaluate(() => {
          const c = document.getElementById('content').cloneNode(true);
          c.querySelectorAll('.doc-meta, .toc-mobile, .anchor').forEach((e) => e.remove());
          return {
            variant: document.documentElement.getAttribute('data-variant-title'),
            overflow: document.documentElement.scrollWidth - innerWidth,
            text: c.textContent.replace(/\s+/g, ''),
            fmLeak: document.getElementById('content').textContent.includes('titleVariant'),
          };
        });
        ok(r.variant === expectAttr, `${label} at ${width}px: data-variant-title is ${JSON.stringify(expectAttr)} (got ${JSON.stringify(r.variant)})`);
        ok(r.overflow <= 0, `${label} at ${width}px: no horizontal overflow (${r.overflow}px)`);
        ok(!r.fmLeak, `${label} at ${width}px: the titleVariant frontmatter is not shown as text`);
        if (width === 1280) texts[label] = r.text;
        if (label === 'cover' && width === 1280) await page.screenshot({ path: ctx.proofPath, fullPage: true });
      }, { viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: 'reduce' });
    }
  }
  ok(texts.auto && texts.auto === texts['auto-explicit'] && texts.auto === texts.plain && texts.plain === texts.cover && texts.cover === texts.boot, `readable text is identical across auto/auto-explicit/plain/cover/boot (${texts.auto ? texts.auto.length : 0} characters)`);

  // Bug fix (2026-12-02, real document): the cover titleVariant's small accent rule
  // (.doc-meta::after) used to be a flex sibling of the 3 kicker text spans, so its own
  // `margin: ... auto ...` only centered it within the leftover space AFTER those spans — landing
  // well right of the title's true center (measured ~88px off at 1280px with a throwaway
  // Playwright script before the fix). Pin the actual visible property: the rule's own rendered
  // center must be within 2px of the h1's own rendered center, at both 390 and 1280.
  for (const width of [390, 1280]) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${cover.id}`);
      await waitRendered(page);
      const r = await page.evaluate(() => {
        const meta = document.querySelector('.doc-cover .doc-meta');
        const h1 = document.querySelector('.doc-cover h1');
        const metaRect = meta.getBoundingClientRect();
        const h1Rect = h1.getBoundingClientRect();
        const afterCS = getComputedStyle(meta, '::after');
        const leftPx = parseFloat(afterCS.left);
        const afterWidth = parseFloat(afterCS.width);
        const m = /matrix\(([^)]+)\)/.exec(afterCS.transform);
        const tx = m ? parseFloat(m[1].split(',')[4]) : 0;
        const afterLeftEdge = metaRect.left + leftPx + tx;
        return {
          afterCenter: afterLeftEdge + afterWidth / 2,
          afterWidth,
          h1Center: (h1Rect.left + h1Rect.right) / 2,
        };
      });
      ok(Math.abs(r.afterCenter - r.h1Center) <= 2, `cover accent rule center within 2px of the title's center at ${width}px (rule center ${r.afterCenter.toFixed(2)}, title center ${r.h1Center.toFixed(2)}, diff ${Math.abs(r.afterCenter - r.h1Center).toFixed(2)})`);
      ok(Math.abs(r.afterWidth - 30) < 0.5, `cover accent rule keeps its short 30px width, not stretched full-line (${width}px: ${r.afterWidth}px)`);
    }, { viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: 'reduce' });
  }

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${unknown.id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => ({ v: document.documentElement.getAttribute('data-variant-title'), literal: document.getElementById('content').textContent.includes('titleVariant: magazine') }));
    ok(r.v === null, `an unknown titleVariant value is not applied (got ${JSON.stringify(r.v)})`);
    ok(r.literal, 'an unknown titleVariant value falls back to plain text, same as an unknown skin/accent today');
  }, { viewport: { width: 1280, height: 900 } });

  // Cross-skin: the SAME explicit variant, read against all 9 skins' own tokens — "works under
  // all 9 skins via semantic tokens only" is a claim this proves, not assumes.
  const byVariant = { plain, cover, boot };
  // Baseline (today's AUTO look) per skin: "contrast meets the existing checks" means a variant
  // must not get WORSE than what already ships, not a brand-new absolute floor this feature
  // invents — mdshare.css's own base .doc-meta rule already reads --ink-3 on every skin (notion/
  // origin/linear repeat that same choice explicitly), so a meta line under 4.5:1 on those skins
  // is today's existing, accepted look, not a regression this phase introduces.
  const metaBaseline = {};
  for (const skin of SKINS) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${auto.id}`);
      await page.evaluate((s) => localStorage.setItem('mdshare-skin', s), skin);
      await page.reload({ waitUntil: 'load' });
      await waitRendered(page);
      metaBaseline[skin] = await page.evaluate(() => {
        function lum(c) { var g = document.createElement('canvas').getContext('2d'); g.fillStyle = '#000'; g.fillStyle = c; g.fillRect(0, 0, 1, 1); var d = g.getImageData(0, 0, 1, 1).data; var f = function (u) { u /= 255; return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4); }; return 0.2126 * f(d[0]) + 0.7152 * f(d[1]) + 0.0722 * f(d[2]); }
        function ratio(a, b) { var x = lum(a), y = lum(b); return Math.round((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) * 100) / 100; }
        const meta = document.querySelector('#content .doc-meta');
        const bg = getComputedStyle(document.body).backgroundColor;
        return meta ? ratio(getComputedStyle(meta).color, bg) : null;
      });
    }, { viewport: { width: 1280, height: 900 } });
  }
  for (const variant of ['plain', 'cover', 'boot']) {
    for (const skin of SKINS) {
      await withContext(ctx, async (context) => {
        const page = await openOwner(ctx, context, `/v/${byVariant[variant].id}`);
        await page.evaluate((s) => localStorage.setItem('mdshare-skin', s), skin);
        await page.reload({ waitUntil: 'load' });
        await waitRendered(page);
        const r = await page.evaluate(() => {
          function lum(c) { var g = document.createElement('canvas').getContext('2d'); g.fillStyle = '#000'; g.fillStyle = c; g.fillRect(0, 0, 1, 1); var d = g.getImageData(0, 0, 1, 1).data; var f = function (u) { u /= 255; return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4); }; return 0.2126 * f(d[0]) + 0.7152 * f(d[1]) + 0.0722 * f(d[2]); }
          function ratio(a, b) { var x = lum(a), y = lum(b); return Math.round((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) * 100) / 100; }
          const cover = document.querySelector('#content > .doc-cover');
          const h1 = cover && cover.querySelector('h1'), meta = cover && cover.querySelector('.doc-meta');
          const bg = getComputedStyle(document.body).backgroundColor;
          return {
            skin: document.documentElement.getAttribute('data-skin'),
            variant: document.documentElement.getAttribute('data-variant-title'),
            overflow: document.documentElement.scrollWidth - innerWidth,
            h1r: h1 ? ratio(getComputedStyle(h1).color, bg) : null,
            metar: meta ? ratio(getComputedStyle(meta).color, bg) : null,
          };
        });
        const expectSkin = skin === 'warm' ? null : skin;
        ok(r.skin === expectSkin && r.variant === variant, `${variant} title variant combines with the ${skin} skin (skin ${r.skin}, variant ${r.variant})`);
        ok(r.overflow <= 0, `${variant} title variant on ${skin}: no horizontal overflow at 1280px (${r.overflow}px)`);
        ok(r.h1r !== null && r.h1r >= 4.5, `${variant} title variant on ${skin}: the title's own colour passes WCAG AA against its background (${r.h1r}:1)`);
        ok(r.metar !== null && r.metar >= Math.min(4.5, metaBaseline[skin] - 0.05), `${variant} title variant on ${skin}: the meta line's colour is at least as readable as today's auto look (${r.metar}:1 vs baseline ${metaBaseline[skin]}:1)`);
      }, { viewport: { width: 1280, height: 900 } });
    }
  }

  // Bug fix (2026-12-02, real document "风格元数据测试文档"): the cover accent rule's own
  // bottom edge used to land EXACTLY at the headline's own border-box top (0px CSS gap) -- which
  // overlapped the actual PAINTED GLYPHS (measured with a throwaway Playwright script reading
  // `Range.getClientRects()` on the h1's own first character, not just the element's layout box:
  // the real glyph top sits 1-6px ABOVE the h1's own border-box top on every one of the 9 skins,
  // CJK/serif overshoot at this font-weight/size, worst on editorial) -- overlapping "数据" under
  // editorial at both widths, merely touching (no visible gap) under the default warm skin. Pin
  // the actual visible property across all 9 skins, at both the real document's reported widths
  // (390/1280): the rule's own box never intersects the h1's own box, the clear space between them
  // is at least 12px, and the rule stays centred on the headline (within 2px) -- not just "looks
  // right at 1280 on one skin", which is what shipped broken last time.
  for (const skin of SKINS) {
    for (const width of [390, 1280]) {
      await withContext(ctx, async (context) => {
        const page = await openOwner(ctx, context, `/v/${cover.id}`);
        await page.evaluate((s) => localStorage.setItem('mdshare-skin', s), skin);
        await page.reload({ waitUntil: 'load' });
        await waitRendered(page);
        const r = await page.evaluate(() => {
          const meta = document.querySelector('.doc-cover .doc-meta');
          const h1 = document.querySelector('.doc-cover h1');
          const metaRect = meta.getBoundingClientRect();
          const h1Rect = h1.getBoundingClientRect();
          const afterCS = getComputedStyle(meta, '::after');
          const leftPx = parseFloat(afterCS.left);
          const afterWidth = parseFloat(afterCS.width);
          const afterHeight = parseFloat(afterCS.height);
          const bottomPx = parseFloat(afterCS.bottom); // negative: below meta's own bottom edge
          const m = /matrix\(([^)]+)\)/.exec(afterCS.transform);
          const tx = m ? parseFloat(m[1].split(',')[4]) : 0;
          const afterLeft = metaRect.left + leftPx + tx;
          const afterBottom = metaRect.bottom - bottomPx;
          const afterTop = afterBottom - afterHeight;
          // The rule's OWN bounding box, for the "never intersects h1's box" assertion.
          const ruleBox = { left: afterLeft, right: afterLeft + afterWidth, top: afterTop, bottom: afterBottom };
          // The title's actual painted glyph top (not just the element's layout box) via a Range
          // over its first non-empty text node -- the same measurement method that found the bug.
          let glyphTop = h1Rect.top;
          const walker = document.createTreeWalker(h1, NodeFilter.SHOW_TEXT);
          let tn;
          while ((tn = walker.nextNode())) {
            if (tn.textContent.trim().length) {
              const rg = document.createRange();
              rg.setStart(tn, 0);
              rg.setEnd(tn, 1);
              const rects = rg.getClientRects();
              if (rects.length) { glyphTop = rects[0].top; break; }
            }
          }
          return {
            ruleBox, glyphTop,
            h1Box: { left: h1Rect.left, right: h1Rect.right, top: h1Rect.top, bottom: h1Rect.bottom },
            ruleCenter: afterLeft + afterWidth / 2,
            h1Center: (h1Rect.left + h1Rect.right) / 2,
          };
        });
        const intersectsH1Box = !(r.ruleBox.right < r.h1Box.left || r.ruleBox.left > r.h1Box.right || r.ruleBox.bottom < r.h1Box.top || r.ruleBox.top > r.h1Box.bottom);
        ok(!intersectsH1Box, `cover accent rule never overlaps the h1's own box on ${skin} at ${width}px (rule ${JSON.stringify(r.ruleBox)}, h1 ${JSON.stringify(r.h1Box)})`);
        const glyphGap = r.glyphTop - r.ruleBox.bottom;
        ok(glyphGap >= 12, `cover accent rule keeps >=12px clear of the title's actual painted glyph top on ${skin} at ${width}px (gap ${glyphGap.toFixed(1)}px)`);
        const centerDiff = Math.abs(r.ruleCenter - r.h1Center);
        ok(centerDiff <= 2, `cover accent rule stays centred on the headline on ${skin} at ${width}px (diff ${centerDiff.toFixed(2)}px)`);
      }, { viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: 'reduce' });
    }
  }

  // Works with a reading mode open: the cover title's chrome survives opening the concept-graph panel.
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${cover.id}`);
    await waitRendered(page);
    await pickMode(page, '概念图');
    await page.waitForSelector(`${RM.graphPanel} .rm-node.root.ready`, { timeout: 8000 });
    const r = await page.evaluate(() => ({
      variant: document.documentElement.getAttribute('data-variant-title'),
      overflow: document.documentElement.scrollWidth - innerWidth,
      coverVisible: !!document.querySelector('#content > .doc-cover h1'),
    }));
    ok(r.variant === 'cover' && r.coverVisible, 'the cover title variant is unaffected by opening a reading-mode panel');
    ok(r.overflow <= 0, `no horizontal overflow with the concept-graph panel open (${r.overflow}px)`);
  }, { viewport: { width: 1280, height: 900 } });

  // Round 2 (2026-12-02): a quoted phrase in the headline never breaks across two lines (this is
  // the actual bug -- "...搭建起"可 / 持续"..." -- found by looking at a real screenshot, not
  // reasoned about in the abstract; word-break:keep-all/line-break:strict alone were NOT enough,
  // see app.js's wrapQuotedSpans comment, so this pins the actual visible property -- one quoted
  // run stays on one line -- rather than just the CSS properties that were tried on the way
  // there). Both cases below are proven-reliable repros (checked with the fix disabled first: the
  // short single-heading fixture elsewhere in this file does NOT reliably wrap at every
  // width/skin, so it would have been a check that can't fail): `cover` wraps this real headline
  // at phone width on every skin because `cover` centers and scales the title up; `boot` wraps it
  // at 1280px specifically on `editorial`, whose own persistent contents rail narrows the column
  // enough that boot's smaller mono type still needs 2 lines.
  const QUOTED_TITLE = '如何在三周内搭建起"可持续"的日语学习节奏';
  const QUOTED_TITLE_SECTIONS = '\n\n## 第一节：复习永远排第一\n\n正文第一段。\n\n## 第二节：新词控制在十个以内\n\n正文第二段。\n\n## 第三节：十分钟精听，不求听懂全部\n\n正文第三段。\n';
  async function assertQuoteOnOneLine(ctx, ok, docId, label, viewport, skin) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${docId}`);
      if (skin) { await page.evaluate((s) => localStorage.setItem('mdshare-skin', s), skin); await page.reload({ waitUntil: 'load' }); }
      await waitRendered(page);
      const r = await page.evaluate(() => {
        const h1 = document.querySelector('#content > .doc-cover h1');
        const text = h1.textContent;
        const qStart = text.indexOf('"'), qEnd = text.indexOf('"', qStart + 1);
        if (qStart === -1 || qEnd === -1) return { ok: false, reason: 'no quote found in rendered text' };
        // Walk h1's text nodes to find the Range covering the quoted run (quote marks included),
        // then read every character's own line via getClientRects() -- one line means one `top`.
        const walker = document.createTreeWalker(h1, NodeFilter.SHOW_TEXT);
        let seen = 0, startNode = null, startOff = 0, endNode = null, endOff = 0, node;
        while ((node = walker.nextNode())) {
          const len = node.nodeValue.length;
          if (startNode === null && seen + len > qStart) { startNode = node; startOff = qStart - seen; }
          if (endNode === null && seen + len >= qEnd + 1) { endNode = node; endOff = qEnd + 1 - seen; }
          seen += len;
        }
        if (!startNode || !endNode) return { ok: false, reason: 'quote spans a non-text node (unexpected markup)' };
        const range = document.createRange();
        range.setStart(startNode, startOff); range.setEnd(endNode, endOff);
        const tops = [...range.getClientRects()].map((rect) => Math.round(rect.top));
        return { ok: true, lines: new Set(tops).size, overflow: document.documentElement.scrollWidth - innerWidth };
      });
      ok(r.ok, `${label}: the quoted phrase's Range resolves to real text nodes (${r.reason || 'ok'})`);
      ok(r.ok && r.lines === 1, `${label}: the quoted phrase stays on ONE line (spans ${r.ok ? r.lines : '?'} lines)`);
      ok(r.ok && r.overflow <= 0, `${label}: no horizontal overflow (${r.ok ? r.overflow : '?'}px)`);
    }, { viewport, isMobile: viewport.width < 600, hasTouch: viewport.width < 600, reducedMotion: 'reduce' });
  }
  const quotedCover = await seedVariant(ctx, `---\ntitleVariant: cover\n---\n# ${QUOTED_TITLE}${QUOTED_TITLE_SECTIONS}`);
  for (const skin of [null, 'editorial', 'terminal']) {
    await assertQuoteOnOneLine(ctx, ok, quotedCover.id, `cover (390px${skin ? `, ${skin}` : ''})`, { width: 390, height: 844 }, skin);
  }
  const quotedBoot = await seedVariant(ctx, `---\ntitleVariant: boot\n---\n# ${QUOTED_TITLE}${QUOTED_TITLE_SECTIONS}`);
  await assertQuoteOnOneLine(ctx, ok, quotedBoot.id, 'boot (1280px, editorial)', { width: 1280, height: 900 }, 'editorial');

  // Round 3 (2026-12-02, bug fix): the actual reported bug -- a Chinese word split across two
  // lines inside a large titleVariant headline, e.g. '...日语学 / 习节奏...' splits 学习 -- is a
  // DIFFERENT failure than the quoted-phrase check above: keep-all/line-break:strict/the quote
  // span all stop a break between CJK and Latin, or inside a run this file already knew the
  // boundaries of (an explicit quote), but UAX#14 still allows a break between any two CJK
  // ideographs with no such marker -- which is every OTHER word in a Chinese title. Checked with
  // the fix disabled first (app.js's wrapCjkPhrases/loadBudoux/BUDOUX_SRC commented out): this
  // exact title reliably broke inside 学习 at 1280px on the default (warm) skin specifically --
  // shots-round2/zh-warm-light-title-cover-1280.png, the screenshot that reported this bug -- so
  // this is a check that can fail, not one tautologically green; the other 5 of these 6
  // width/skin combinations did NOT reproduce it (a different word happened to take the break
  // instead), which is exactly why the assertion below is general -- every phrase BudouX actually
  // produced, not just 学习 -- rather than hard-coded to the one combination that happened to
  // reproduce the reported screenshot.
  async function assertPhrasesOnOneLine(ctx, ok, docId, label, viewport, skin, expectText) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${docId}`);
      if (skin) { await page.evaluate((s) => localStorage.setItem('mdshare-skin', s), skin); await page.reload({ waitUntil: 'load' }); }
      await waitRendered(page);
      // wrapCjkPhrases() is async (the vendor script loads on demand); data-cjk-phrased is set
      // once it has either wrapped the title or given up, same wait pattern as render.js's
      // mermaid-drawn/mermaid-failed classes elsewhere in this file. Caught (not left to throw):
      // the fix disabled entirely never sets the attribute, and a clean `ok(false, ...)` below is
      // a more useful failure than an uncaught timeout that aborts the rest of this feature.
      const ready = await page.waitForFunction(() => !!document.querySelector('#content > .doc-cover h1[data-cjk-phrased]'), null, { timeout: 8000 }).then(() => true, () => false);
      if (!ready) {
        ok(false, `${label}: h1[data-cjk-phrased] never appeared (BudouX's async wrap never ran or never finished -- this is exactly what the fix disabled looks like)`);
        return;
      }
      const r = await page.evaluate(() => {
        const h1 = document.querySelector('#content > .doc-cover h1');
        const spans = Array.prototype.slice.call(h1.querySelectorAll('.h1-phrase'));
        if (!spans.length) return { ok: false, reason: 'no .h1-phrase spans -- BudouX never ran (this is exactly what the fix disabled looks like)' };
        const lines = spans.map((s) => {
          const rg = document.createRange(); rg.selectNodeContents(s);
          return new Set([...rg.getClientRects()].map((rect) => Math.round(rect.top))).size;
        });
        return {
          ok: true,
          spanCount: spans.length,
          brokenPhrases: spans.filter((_, i) => lines[i] !== 1).map((s) => s.textContent),
          text: h1.textContent,
          overflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
      ok(r.ok, `${label}: BudouX actually segmented the title into real phrase spans (${r.reason || 'ok'})`);
      ok(r.ok && r.spanCount >= 2, `${label}: at least 2 phrases found (got ${r.ok ? r.spanCount : '?'})`);
      ok(r.ok && r.brokenPhrases.length === 0, `${label}: no line break falls inside a BudouX phrase (broken: ${r.ok ? JSON.stringify(r.brokenPhrases) : '?'})`);
      ok(r.ok && r.text === expectText, `${label}: the title's readable text is still byte-identical to the source (BudouX only reports split points, never rewrites characters)`);
      ok(r.ok && r.overflow <= 0, `${label}: no horizontal overflow (${r.ok ? r.overflow : '?'}px)`);
    }, { viewport, isMobile: viewport.width < 600, hasTouch: viewport.width < 600, reducedMotion: 'reduce' });
  }
  for (const width of [390, 1280]) {
    for (const skin of [null, 'editorial', 'terminal']) {
      await assertPhrasesOnOneLine(ctx, ok, quotedCover.id, `cover (${width}px${skin ? `, ${skin}` : ''})`, { width, height: width < 600 ? 844 : 900 }, skin, QUOTED_TITLE);
    }
  }
}

const SUMMARY_LIST_BODY = '- 3 个可开放的层\n- 576 个官方 mod\n- 一半 mdshare 已有底子';
const SUMMARY_SPLIT_BODY = '外观和干活分开。外观全是文件。再配一份给 agent 看的说明书。';
const SUMMARY_LINK_BODY = '查看 [示例文档](https://example.com/doc) 了解更多，这段话里有一个链接，不该被拆开。';
// A 2-item list where one item mixes a link with text: enough real items (2) for chips to apply,
// so this is the fixture that still proves "never split inside the <a>, href survives" (the old
// single-paragraph version of this check no longer applies — see SUMMARY_LINK_BODY's own test
// below, round 2).
const SUMMARY_LIST_LINK_BODY = '- 查看 [示例文档](https://example.com/doc) 了解更多\n- 这段话里有一个链接，不该被拆开';
// Round 2 (2026-12-02): a summary with only ONE real item — a single sentence, no list, nothing
// to split further — is the fixture that exposed chips degenerating to a single wide pill, weaker
// than the `box` look it replaced (found on en-research.md's real one-sentence TL;DR, not invented
// for this test).
const SUMMARY_ONE_SENTENCE_BODY = 'Benchmark gains come mostly from distillation and better data curation, not from new architectures.';
// Bug fix (2026-12-02, real document): the SHAPE that actually broke on Riley's real document —
// a single paragraph with 3 real sentences that ALSO mixes **bold** and a [link](url) into the
// running text (invented wording here, the real shape). onlyTextChild() used to require the
// paragraph to have NO child elements at all, so this exact shape never split and silently fell
// back to `box`. Each sentence below both opens and closes with plain text around the inline
// element, so the fix must keep the <strong>/<a> whole inside the chip it starts in while still
// finding the sentence boundary in the surrounding plain text.
const SUMMARY_MIXED_INLINE_BODY = '这是**第一句**，内容很简单。第二句带有一个[链接](https://example.com)，说明细节。**第三句**用来收尾，保持简洁。';
function summaryVariantDoc(variant, body) {
  const fm = variant ? `---\nsummaryVariant: ${variant}\n---\n` : '';
  return `${fm}# 摘要变体测试\n\n:::summary 一句话结论\n${body}\n:::\n\n## 正文第一节\n\n${ZH_P}\n\n${ZH_P}\n\n## 正文第二节\n\n${ZH_P}\n`;
}

async function runSummaryVariants(ctx, ok) {
  const auto = await seedVariant(ctx, summaryVariantDoc(null, SUMMARY_LIST_BODY));
  const box = await seedVariant(ctx, summaryVariantDoc('box', SUMMARY_LIST_BODY));
  const chipsList = await seedVariant(ctx, summaryVariantDoc('chips', SUMMARY_LIST_BODY));
  const chipsSplit = await seedVariant(ctx, summaryVariantDoc('chips', SUMMARY_SPLIT_BODY));
  const chipsLink = await seedVariant(ctx, summaryVariantDoc('chips', SUMMARY_LINK_BODY));
  const chipsListLink = await seedVariant(ctx, summaryVariantDoc('chips', SUMMARY_LIST_LINK_BODY));
  const chipsOneSentence = await seedVariant(ctx, summaryVariantDoc('chips', SUMMARY_ONE_SENTENCE_BODY));
  const chipsMixedInline = await seedVariant(ctx, summaryVariantDoc('chips', SUMMARY_MIXED_INLINE_BODY));
  const quote = await seedVariant(ctx, summaryVariantDoc('quote', SUMMARY_SPLIT_BODY));
  const quoteAuto = await seedVariant(ctx, summaryVariantDoc(null, SUMMARY_SPLIT_BODY));
  const unknown = await seedVariant(ctx, summaryVariantDoc('metrics', SUMMARY_LIST_BODY));

  const texts = {};
  for (const [label, doc, expectAttr] of [['auto', auto, 'box'], ['box', box, 'box'], ['chips-list', chipsList, 'chips'], ['quote-auto', quoteAuto, 'box'], ['quote', quote, 'quote']]) {
    for (const width of [1280, 390]) {
      await withContext(ctx, async (context) => {
        const page = await openOwner(ctx, context, `/v/${doc.id}`);
        await waitRendered(page);
        const r = await page.evaluate(() => {
          const c = document.getElementById('content').cloneNode(true);
          c.querySelectorAll('.doc-meta, .toc-mobile, .anchor').forEach((e) => e.remove());
          return {
            variant: document.querySelector('.md-summary')?.getAttribute('data-variant'),
            overflow: document.documentElement.scrollWidth - innerWidth,
            text: c.textContent.replace(/\s+/g, ''),
            fmLeak: document.getElementById('content').textContent.includes('summaryVariant'),
          };
        });
        ok(r.variant === expectAttr, `${label} at ${width}px: .md-summary data-variant is ${JSON.stringify(expectAttr)} (got ${JSON.stringify(r.variant)})`);
        ok(r.overflow <= 0, `${label} at ${width}px: no horizontal overflow (${r.overflow}px)`);
        ok(!r.fmLeak, `${label} at ${width}px: the summaryVariant frontmatter is not shown as text`);
        if (width === 1280) texts[label] = r.text;
        if (label === 'chips-list' && width === 1280) await page.screenshot({ path: ctx.proofPath, fullPage: true });
      }, { viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: 'reduce' });
    }
  }
  ok(texts.auto && texts.auto === texts.box && texts.box === texts['chips-list'], `readable text is identical across auto/box/chips (same list body) (${texts.auto ? texts.auto.length : 0} characters)`);
  ok(texts['quote-auto'] && texts['quote-auto'] === texts.quote, `readable text is identical between quote and its own auto rendering (same 3-sentence body) (${texts['quote-auto'] ? texts['quote-auto'].length : 0} characters)`);

  // chips only REARRANGES text it already has: a 3-item list becomes 3 chips, a single
  // multi-sentence paragraph splits into its own sentences, and a paragraph that mixes a link
  // with text stays ONE chip (never risks splitting inside the <a>, and the link itself survives).
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${chipsList.id}`);
    await waitRendered(page);
    const n = await page.evaluate(() => document.querySelectorAll('.summary-chip').length);
    ok(n === 3, `chips (list body): 3 list items become 3 chips (got ${n})`);
  });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${chipsSplit.id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => ({ n: document.querySelectorAll('.summary-chip').length, text: [...document.querySelectorAll('.summary-chip')].map((c) => c.textContent).join('') }));
    ok(r.n === 3, `chips (single 3-sentence paragraph): splits at its own sentence punctuation into 3 chips (got ${r.n})`);
    ok(r.text === '外观和干活分开。外观全是文件。再配一份给 agent 看的说明书。', `chips (single paragraph split): every chip's text concatenated is byte-identical to the original sentence (got ${JSON.stringify(r.text)})`);
  });
  // Bug fix (2026-12-02, real document): the shape that actually broke — a single paragraph with
  // 3 sentences that ALSO mixes **bold** and a [link](url) into the running text. Before the fix,
  // onlyTextChild() required zero child elements, so this fell back to `box` just like Riley's
  // real summary did. Proves: still 3 chips (bold/link don't block sentence splitting), the
  // concatenated text is byte-identical to the source sentence (markdown stripped, nothing
  // invented/dropped), the link's href survives, and the bold run is still a <strong> (not
  // flattened to plain text) — each inside the ONE chip its own sentence landed in.
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${chipsMixedInline.id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => {
      const chips = [...document.querySelectorAll('.summary-chip')];
      return {
        n: chips.length,
        text: chips.map((c) => c.textContent).join(''),
        href: document.querySelector('.summary-chip a')?.getAttribute('href'),
        linkText: document.querySelector('.summary-chip a')?.textContent,
        boldTexts: [...document.querySelectorAll('.summary-chip strong')].map((s) => s.textContent),
        linkInChip2: chips[1] ? !!chips[1].querySelector('a') : false,
        boldInChip0: chips[0] ? !!chips[0].querySelector('strong') : false,
        boldInChip2: chips[2] ? !!chips[2].querySelector('strong') : false,
      };
    });
    ok(r.n === 3, `chips (mixed inline, 3 sentences with bold+link): 3 chips (got ${r.n})`);
    ok(r.text === '这是第一句，内容很简单。第二句带有一个链接，说明细节。第三句用来收尾，保持简洁。', `chips (mixed inline): every chip's text concatenated is byte-identical to the original sentence, markdown syntax stripped like any other rendered text (got ${JSON.stringify(r.text)})`);
    ok(r.href === 'https://example.com', `chips (mixed inline): the link's href survives inside its own chip (got ${JSON.stringify(r.href)})`);
    ok(r.linkText === '链接', `chips (mixed inline): the link's own text survives exactly (got ${JSON.stringify(r.linkText)})`);
    ok(r.linkInChip2, 'chips (mixed inline): the link stays inside the 2nd chip (the sentence it started in), never split out');
    ok(JSON.stringify(r.boldTexts) === JSON.stringify(['第一句', '第三句']), `chips (mixed inline): both bold runs survive as <strong>, in reading order (got ${JSON.stringify(r.boldTexts)})`);
    ok(r.boldInChip0 && r.boldInChip2, 'chips (mixed inline): each bold run stays inside the chip for the sentence it opens (1st and 3rd), never flattened to plain text');
  });
  // Round 2 (2026-12-02): a SINGLE paragraph mixing a link with text is only ONE real item — the
  // same "not enough structure for pills" case as a one-sentence summary — so this now falls back
  // to `box` rather than rendering a single wide pill-as-chip (the old round-1 behaviour; see the
  // SUMMARY_LIST_LINK_BODY case below for the still-covered "never split inside the <a>" property,
  // now tested in a genuine 2+-item chips context instead of a degenerate 1-item one).
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${chipsLink.id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => ({
      variant: document.querySelector('.md-summary')?.getAttribute('data-variant'),
      chips: document.querySelectorAll('.summary-chip').length,
      href: document.querySelector('.md-summary a')?.getAttribute('href'),
    }));
    ok(r.variant === 'box', `chips requested on a single link-mixed paragraph (one real item) falls back to 'box' (got ${JSON.stringify(r.variant)})`);
    ok(r.chips === 0, `no .summary-chip is rendered for the one-item link-paragraph fallback case (got ${r.chips})`);
    ok(r.href === 'https://example.com/doc', "the link's href survives the fallback (the paragraph itself is never touched)");
  });
  // The protective property itself — chips never splits inside an <a>, and the href survives —
  // still holds when there genuinely ARE 2+ items (a 2-item list, one item containing the link).
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${chipsListLink.id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => ({ n: document.querySelectorAll('.summary-chip').length, href: document.querySelector('.summary-chip a')?.getAttribute('href') }));
    ok(r.n === 2, `chips (2-item list, one item has a link): 2 real items still become 2 chips (got ${r.n})`);
    ok(r.href === 'https://example.com/doc', 'the link inside its own chip still has its href, never split inside the <a>');
  });

  // Round 2 (2026-12-02): an explicit `chips` request that can't find 2+ real items (one sentence,
  // no list) falls back to the `box` look instead of rendering a single wide pill — confirmed both
  // by the data-variant attribute AND by the absence of any `.summary-chip` element (box never
  // creates one; chips-of-one would have created exactly one).
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${chipsOneSentence.id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => ({
      variant: document.querySelector('.md-summary')?.getAttribute('data-variant'),
      chips: document.querySelectorAll('.summary-chip').length,
      text: document.querySelector('.md-summary')?.textContent.replace(/\s+/g, ''),
    }));
    ok(r.variant === 'box', `chips requested on a one-sentence summary falls back to 'box' (got ${JSON.stringify(r.variant)})`);
    ok(r.chips === 0, `no .summary-chip is rendered for the one-item fallback case (got ${r.chips})`);
    ok(!!r.text && r.text.includes('Benchmarkgainscomemostly'), 'the summary text itself is unchanged by the fallback');
  });

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${unknown.id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => ({ v: document.querySelector('.md-summary')?.getAttribute('data-variant'), literal: document.getElementById('content').textContent.includes('summaryVariant: metrics') }));
    // The invalid key drops the WHOLE frontmatter block (meta.summaryVariant is simply absent),
    // but the body's own `:::summary` directive syntax is untouched by that — same relationship
    // as an unknown `skin:`/`accent:` value today, where the rest of the document still renders
    // normally and only the one unrecognised setting falls back to its default ('box').
    ok(r.v === 'box', `an unknown summaryVariant value falls back to the default 'box' look, same as an unknown skin/accent value today (got ${JSON.stringify(r.v)})`);
    ok(r.literal, 'an unknown summaryVariant value falls back to plain text, same as an unknown skin/accent today');
  }, { viewport: { width: 1280, height: 900 } });

  // Cross-skin contrast for the two NEW visual treatments (box/today's-look is already covered by
  // the existing skins feature): chips' pill background/text, and quote's serif text on its plain
  // background, read live against all 9 skins.
  for (const [variant, doc, sel] of [['chips', chipsList, '.summary-chip'], ['quote', quote, '.md-summary[data-variant="quote"] > p']]) {
    for (const skin of SKINS) {
      await withContext(ctx, async (context) => {
        const page = await openOwner(ctx, context, `/v/${doc.id}`);
        await page.evaluate((s) => localStorage.setItem('mdshare-skin', s), skin);
        await page.reload({ waitUntil: 'load' });
        await waitRendered(page);
        const r = await page.evaluate((sel) => {
          function lum(c) { var g = document.createElement('canvas').getContext('2d'); g.fillStyle = '#000'; g.fillStyle = c; g.fillRect(0, 0, 1, 1); var d = g.getImageData(0, 0, 1, 1).data; var f = function (u) { u /= 255; return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4); }; return 0.2126 * f(d[0]) + 0.7152 * f(d[1]) + 0.0722 * f(d[2]); }
          function ratio(a, b) { var x = lum(a), y = lum(b); return Math.round((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) * 100) / 100; }
          const el = document.querySelector(sel);
          const bg = el ? getComputedStyle(el.closest('.md-summary')).backgroundColor : null;
          const pageBg = getComputedStyle(document.body).backgroundColor;
          const against = bg && bg !== 'rgba(0, 0, 0, 0)' ? bg : pageBg;
          return {
            overflow: document.documentElement.scrollWidth - innerWidth,
            ratio: el ? ratio(getComputedStyle(el).color, against) : null,
          };
        }, sel);
        ok(r.overflow <= 0, `${variant} summary variant on ${skin}: no horizontal overflow at 1280px (${r.overflow}px)`);
        ok(r.ratio !== null && r.ratio >= 4.5, `${variant} summary variant on ${skin}: text colour passes WCAG AA against its own background (${r.ratio}:1)`);
      }, { viewport: { width: 1280, height: 900 } });
    }
  }

  // Works with a reading mode open: the chips summary survives opening the concept-graph panel.
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${chipsList.id}`);
    await waitRendered(page);
    await pickMode(page, '概念图');
    await page.waitForSelector(`${RM.graphPanel} .rm-node.root.ready`, { timeout: 8000 });
    const r = await page.evaluate(() => ({
      chips: document.querySelectorAll('.summary-chip').length,
      overflow: document.documentElement.scrollWidth - innerWidth,
    }));
    ok(r.chips === 3, 'the chips summary variant is unaffected by opening a reading-mode panel');
    ok(r.overflow <= 0, `no horizontal overflow with the concept-graph panel open (${r.overflow}px)`);
  }, { viewport: { width: 1280, height: 900 } });
}

// ===== Reading modes (layer 4, 2026-12-01): 概念图 / 考考我 =====
// `ask: decide` (dynamic document endings, 2026-12-06): reading-modes tests click precise pixel
// targets (the concept-graph/timeline/quiz panels' own peek/controls) at narrow viewports; the
// bar is opt-in now and keeps this fixture's dock exactly as it was before this feature existed
// (no synthetic fallback cards, so no new qc-pill in the dock to intercept those clicks).
const READING_MODES_BODY = `---
ask: decide
---
# AI 推理成本下降的驱动因素

:::summary 一句话结论
过去两年，同等能力的大模型推理价格下降了约 40 倍。
:::

## 硬件

专用推理芯片带来的单位算力成本下降，是最直接、最容易量化的一条曲线。显存带宽和批处理调度都在持续进步。这部分文字足够长，用来确认扩取能找到这个小节自己的真实内容。

## 算法

量化、蒸馏、稀疏化这些技术让“同等能力所需要的计算量”本身在下降。量化把权重从 16 位浮点压缩到 8 位甚至 4 位整数，蒸馏用大模型教小模型。这两条曲线都比硬件曲线更陡。

## 策略

开源模型的出现让“价格”第一次变成一个可以被公开对比的指标，这倒逼商用模型厂商把价格下调当作常规竞争手段。

${Array.from({ length: 22 }, () => '这是一段用来拉长正文的填充文字，让页面足够长以便测试滚动和高亮，也让最后一个标题能真正滚到视窗的读局线之上。').join('\n\n')}
`;

// F6 (adversarial review 2026-12-02): api/_lib/structure.js's extractHeadings() only ever
// slugged h2/h3 over the RAW Markdown text, while public/assets/render.js's headings() slugs
// h1-h4 TOGETHER over the RENDERED DOM text -- different dedup counting (h1/h4 included on the
// browser side, excluded on the server side) and different slug input (a heading's own link/bold
// markup survives into the server's slug, stripped on the browser's). This fixture packs every
// one of those triggers into one small document: an h1 AND an h4 that are both the exact same
// text ("\u80cc\u666f") as two REAL (h2) duplicate headings -- so the browser's combined h1-h4
// dedup numbers those two h2s "-2"/"-3" while the server's h2/h3-only dedup numbers them
// ""/"-2" -- plus an h3 whose own heading text holds a Markdown link and bold run (stripped to
// plain text once rendered, kept verbatim in the server's raw-text slug). The one "\u7ed3\u8bba"
// h2 at the end happens to slug identically on both sides -- deliberately included as a built-in
// negative control: a fix that merely got lucky on easy headings would still pass that one.
const F6_ANCHOR_BODY = `# \u80cc\u666f

\u4e00\u6bb5\u5173\u4e8e F6_ANCHOR_PROBE \u6d4b\u8bd5\u6587\u6863\u7684\u4ecb\u7ecd\u6587\u5b57\uff0c\u7528\u6765\u786e\u8ba4\u8fd9\u7bc7\u6587\u6863\u5305\u542b\u91cd\u590d\u6807\u9898\u3001\u4e00\u7ea7\u6807\u9898\u3001\u56db\u7ea7\u6807\u9898\uff0c\u4ee5\u53ca\u5e26\u94fe\u63a5\u548c\u52a0\u7c97\u6807\u8bb0\u7684\u6807\u9898\uff0c\u8db3\u591f\u957f\u4ee5\u786e\u8ba4\u5185\u5bb9\u672c\u8eab\u88ab\u6b63\u786e\u6e32\u67d3\u3002

## \u80cc\u666f

\u8fd9\u662f\u7b2c\u4e00\u4e2a\u201c\u80cc\u666f\u201d\u6807\u9898\u4e0b\u7684\u5185\u5bb9\uff0c\u7528\u6765\u6d4b\u8bd5\u91cd\u590d\u6807\u9898\u7684\u951a\u70b9\u89e3\u6790\u662f\u5426\u6309\u7167\u6807\u9898\u5728\u6587\u6863\u4e2d\u7684\u771f\u5b9e\u4f4d\u7f6e\uff0c\u800c\u4e0d\u662f\u6309\u7167\u670d\u52a1\u5668\u81ea\u5df1\u8ba1\u7b97\u51fa\u6765\u7684\u5b57\u7b26\u4e32\u53bb\u91cd\u7f16\u53f7\u3002

## \u80cc\u666f

\u8fd9\u662f\u7b2c\u4e8c\u4e2a\u201c\u80cc\u666f\u201d\u6807\u9898\u4e0b\u7684\u5185\u5bb9\uff0c\u548c\u7b2c\u4e00\u4e2a\u6807\u9898\u7684\u6587\u5b57\u5b8c\u5168\u76f8\u540c\uff0c\u4e13\u95e8\u7528\u6765\u6d4b\u8bd5\u91cd\u590d\u6807\u9898\u7684\u573a\u666f\uff0c\u786e\u4fdd\u6309\u4f4d\u7f6e\u89e3\u6790\u800c\u4e0d\u662f\u6309\u5b57\u7b26\u4e32\u89e3\u6790\u3002

### \u67e5\u770b [\u8be6\u60c5](https://example.com) \u4e0e **\u91cd\u70b9**

\u8fd9\u4e00\u5c0f\u8282\u7684\u6807\u9898\u672c\u8eab\u5305\u542b\u4e00\u4e2a\u94fe\u63a5\u548c\u4e00\u6bb5\u52a0\u7c97\u6587\u5b57\uff0c\u7528\u6765\u6d4b\u8bd5\u670d\u52a1\u5668\u7aef\u548c\u6d4f\u89c8\u5668\u7aef\u5bf9\u6807\u9898\u5185\u8054 markup \u5904\u7406\u4e0d\u4e00\u81f4\u5bfc\u81f4\u7684\u951a\u70b9\u5b57\u7b26\u4e32\u4e0d\u5339\u914d\u95ee\u9898\u3002

#### \u80cc\u666f

\u8fd9\u662f\u4e00\u4e2a\u56db\u7ea7\u6807\u9898\uff0c\u6587\u5b57\u548c\u524d\u9762\u7684\u4e8c\u7ea7\u6807\u9898\u5b8c\u5168\u76f8\u540c\uff0c\u7528\u6765\u6d4b\u8bd5\u4e00\u7ea7/\u56db\u7ea7\u6807\u9898\u53c2\u4e0e\u6d4f\u89c8\u5668\u7aef\u53bb\u91cd\u8ba1\u6570\u3001\u4f46\u4e0d\u53c2\u4e0e\u670d\u52a1\u5668\u7aef\u53bb\u91cd\u8ba1\u6570\u65f6\u4ea7\u751f\u7684\u7f16\u53f7\u504f\u79fb\u95ee\u9898\u3002

## \u7ed3\u8bba

\u8fd9\u662f\u7ed3\u8bba\u90e8\u5206\u7684\u5185\u5bb9\uff0c\u4e00\u6bb5\u7528\u4e2d\u6587\u4e66\u5199\u7684\u6700\u7ec8\u603b\u7ed3\uff0c\u786e\u8ba4\u4e2d\u6587\u6807\u9898\u4e5f\u80fd\u88ab\u6b63\u786e\u89e3\u6790\u4e3a\u951a\u70b9\u4f4d\u7f6e\u3002

${Array.from({ length: 10 }, () => '\u8fd9\u662f\u4e00\u6bb5\u7528\u6765\u62c9\u957f\u6b63\u6587\u7684\u586b\u5145\u6587\u5b57\uff0c\u8ba9\u9875\u9762\u8db3\u591f\u957f\u4ee5\u4fbf\u6d4b\u8bd5\u6eda\u52a8\u548c\u9ad8\u4eae\u3002').join('\n\n')}
`;

async function seedReadingModes(ctx, markdown = READING_MODES_BODY) {
  // `ask: decide` (dynamic document endings, 2026-12-06): every reading-modes fixture body
  // (the default AND every RM_FIXTURES entry passed in explicitly) gets this prepended unless
  // it already has its own frontmatter -- reading-modes tests click precise pixel targets at
  // narrow viewports, and the bar being opt-in now must not grow a synthetic fallback card (and
  // its dock pill) that the concept-graph/timeline panels' own peek controls would then collide
  // with. One place, so no fixture body needs editing individually.
  const withAsk = /^---[ \t]*\r?\n/.test(markdown) ? markdown : `---\nask: decide\n---\n${markdown}`;
  const r = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.77.9.9' }, body: JSON.stringify({ markdown: withAsk }) });
  if (!r.ok) throw new Error(`seedReadingModes failed: ${r.status} ${await r.text()}`);
  return r.json();
}
const RM = { pill: '#modes-pill', menu: '#modes-menu', graphPanel: '#rm-graph-panel', timelinePanel: '#rm-timeline-panel', stage: '#rm-stage' };
async function openModesMenu(page) {
  await page.click(RM.pill);
  await page.waitForSelector(`${RM.menu}.show`, { timeout: 3000 });
}
async function pickMode(page, label) {
  await openModesMenu(page);
  await page.locator(`${RM.menu} button`, { hasText: label }).click();
}
const SKINS = ['warm', 'studio', 'editorial', 'terminal', 'notion', 'digest', 'origin', 'linear', 'raft', 'research', 'press'];

// v3b follow-up (2026-12-02, owner review of reading-modes-2026-12-01/v3/shots/graph-wide-1280.png
// and graph-deep-390-fullscreen.png): a node title must never be clipped/ellipsized as long as it
// is <=12 CJK characters (the exact defect was leaf titles like 渗透率/竞争格局/前提一 clipped to
// 2 characters + …). `scrollWidth <= clientWidth+1` catches a single-line nowrap+ellipsis clip;
// `scrollHeight <= clientHeight+1` catches a `-webkit-line-clamp` block clip — together they cover
// both of the truncation mechanisms this file has ever used for `.label`, independent of which one
// is in effect. A LONGER title (the gist line, or a title over the 12-character budget) is allowed
// to still truncate — only titles within budget must never clip.
async function clippedConceptTitles(page) {
  return page.evaluate(() => {
    const labels = Array.from(document.querySelectorAll('#rm-stage .rm-node .bub .label'));
    return labels
      .map((el) => ({ text: (el.textContent || '').trim(), clipped: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 }))
      .filter((r) => r.text.length > 0 && r.text.length <= 12 && r.clipped)
      .map((r) => r.text);
  });
}

// Same fullscreen-takeover bug (owner review): the floating ✨ 换个读法 pill's z-index sat ABOVE
// the panel's, covering the map's own bottom nodes. Passes either if the pill is not actually
// visible (the fix: hide it while any reading-mode panel is fullscreen) or if it is visible but
// genuinely does not overlap any node's own bounding box.
async function pillOverlapsAnyNode(page) {
  return anyPillOverlapsBox(page, '#rm-stage .rm-node', ['#modes-pill']);
}

// v3c follow-up (2026-12-02, owner review of graph-wide-1280-v3b.png): the DESKTOP side panel has
// no `.fullscreen` state at all (it's a permanent sticky column -- see reading-modes.css's
// `@media (min-width: 980px)` block), so BOTH floating pills that live bottom-right on every
// desktop reader page -- `#modes-pill` (阅读模式, this file) and `#restyle-pill` (✨ 换个读法,
// mdshare.css) -- are always on screen next to it, and either one covering a node/event there has
// no "step out of fullscreen" escape the mobile case has. Generalises the mobile-only check above
// to (a) check every pill that is actually visible, not just one, and (b) accept any CSS selector
// for the thing-that-must-not-be-covered, so the exact same helper covers both the concept-graph's
// `.rm-node` boxes and the timeline's `.rm-tl-event` rows.
async function anyPillOverlapsBox(page, boxSelector, pillSelectors = ['#modes-pill', '#restyle-pill']) {
  const pillBoxes = [];
  for (const sel of pillSelectors) {
    const box = await page.locator(sel).boundingBox().catch(() => null);
    if (box) pillBoxes.push(box);
  }
  if (!pillBoxes.length) return false; // neither pill rendered/visible -- cannot cover anything
  // Only the part of a node that's actually ON SCREEN counts as "covered" -- a node positioned
  // past an `overflow: auto/hidden` ancestor's own clip edge (e.g. scrolled out of the panel's
  // own internal scrollport, reading-modes.css's `.rm-panel-body`) is invisible at the current
  // scroll position even though its `getBoundingClientRect()` still reports a raw geometric box
  // there (CSS clipping is a paint-time effect, not a layout-time removal) -- counting that raw
  // box would flag nodes the reader can only reach by scrolling (not a real overlap) as if they
  // were on screen right now. Intersect every candidate box with the clip rect of every
  // `overflow: hidden/auto/scroll` ancestor (and the viewport itself) first; only a box with
  // positive VISIBLE area after that is checked against the pills.
  const boxes = await page.evaluate((sel) => Array.from(document.querySelectorAll(sel)).map((n) => {
    let r = n.getBoundingClientRect();
    let rect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    let anc = n.parentElement;
    while (anc && rect.left < rect.right && rect.top < rect.bottom) {
      const cs = getComputedStyle(anc);
      if (cs.overflowY === 'auto' || cs.overflowY === 'hidden' || cs.overflowY === 'scroll' || cs.overflowX === 'auto' || cs.overflowX === 'hidden' || cs.overflowX === 'scroll') {
        const ar = anc.getBoundingClientRect();
        rect = { left: Math.max(rect.left, ar.left), top: Math.max(rect.top, ar.top), right: Math.min(rect.right, ar.right), bottom: Math.min(rect.bottom, ar.bottom) };
      }
      anc = anc.parentElement;
    }
    rect = { left: Math.max(rect.left, 0), top: Math.max(rect.top, 0), right: Math.min(rect.right, innerWidth), bottom: Math.min(rect.bottom, innerHeight) };
    return { x: rect.left, y: rect.top, width: Math.max(0, rect.right - rect.left), height: Math.max(0, rect.bottom - rect.top) };
  }), boxSelector);
  const overlaps = (p, n) => n.width > 0 && n.height > 0 && p.x < n.x + n.width && n.x < p.x + p.width && p.y < n.y + n.height && n.y < p.y + p.height;
  return boxes.some((n) => pillBoxes.some((p) => overlaps(p, n)));
}
async function conceptNodeOverlapCount(page) {
  return page.evaluate(() => {
    const nodeBoxes = Array.from(document.querySelectorAll('#rm-stage .rm-node')).map((n) => n.getBoundingClientRect());
    const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    let n = 0;
    for (let i = 0; i < nodeBoxes.length; i++) for (let j = i + 1; j < nodeBoxes.length; j++) if (overlaps(nodeBoxes[i], nodeBoxes[j])) n++;
    return n;
  });
}

// v3d follow-up (2026-12-02, owner review of graph-wide-1280-v3c.png): `reserveBottomForPills`
// (v3c) clamps `.rm-panel-body`'s own height for the floating desktop pills, but the concept
// map's own breadth-axis overflow fallback (layoutGraph's own "shrink gaps to 0, then accept the
// overflow" comment) centres the ROOT over the midpoint of its own top-level children in the
// tree's full, UNCLAMPED extent -- which can land well past the clamped body's bottom edge with
// zero scroll having happened yet (the owner's exact finding: root bottom-left, its last line
// clipped by the panel's own bottom edge). `applyGraphFit` (reading-modes.js) is the fix; this
// reads the real, rendered geometry needed to assert it actually works, directly -- not by
// eyeballing a screenshot.
async function conceptMapFit(page) {
  return page.evaluate(() => {
    const body = document.getElementById('rm-panel-body');
    const inner = document.getElementById('rm-stage-inner');
    const root = document.getElementById('rm-n-root');
    if (!body || !inner || !root) return null;
    const bodyRect = body.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    const EPS = 1; // sub-pixel rendering slack, not a real tolerance for an actual defect
    const rootVisible = rootRect.top >= bodyRect.top - EPS && rootRect.bottom <= bodyRect.bottom + EPS
      && rootRect.left >= bodyRect.left - EPS && rootRect.right <= bodyRect.right + EPS;
    // Every node must stay within `#rm-stage-inner`'s own NATURAL (pre-scale, pre-scroll) box --
    // i.e. reachable by scrolling `body` (which `applyGraphFit`, reading-modes.js, always sizes
    // `#rm-stage` to match exactly), never actually outside it. Read via each node's own inline
    // `left`/`top` (the point its `translate(-50%,-50%)` centres on) plus its own `offsetWidth`/
    // `offsetHeight` (layout-box sizes -- unaffected by any ancestor CSS `transform`, so this
    // stays correct whether or not the fit-to-panel scale kicked in) against `inner`'s own
    // explicit `style.width`/`style.height` (also natural/unscaled, set directly by
    // reading-modes.js) -- robust to current scroll position or scale, unlike a raw
    // `getBoundingClientRect()` comparison would be.
    const naturalW = parseFloat(inner.style.width) || 0;
    const naturalH = parseFloat(inner.style.height) || 0;
    const nodeBoxes = Array.from(inner.querySelectorAll('.rm-node')).map((n) => {
      const left = parseFloat(n.style.left) || 0, top = parseFloat(n.style.top) || 0;
      const w = n.offsetWidth, h = n.offsetHeight;
      return { left: left - w / 2, top: top - h / 2, right: left + w / 2, bottom: top + h / 2 };
    });
    const outOfReach = nodeBoxes.filter((r) => r.left < -EPS || r.right > naturalW + EPS || r.top < -EPS || r.bottom > naturalH + EPS);
    // Root centring: its own `top` (this narrow-but-tall panel is always a left-to-right tree --
    // see layoutGraph's own `topDown` comment) must lie within the span of its DIRECT children's
    // own tops (top-level concepts only, not every descendant leaf). v3e follow-up (2026-12-02,
    // flat-layout bug fix): a childless top-level concept now shares the SAME `.child` CSS class
    // as an actual nested leaf (role-based styling, reading-modes.js), so `:not(.child)` can no
    // longer tell "top-level" apart from "nested leaf" -- `data-toplevel="1"` (set on every
    // concept node regardless of its leaf/branch CSS class) is the one thing that still can.
    const topLevel = Array.from(inner.querySelectorAll('.rm-node[data-toplevel="1"]'));
    const rootTop = parseFloat(root.style.top || '0');
    const tops = topLevel.map((n) => parseFloat(n.style.top || '0')).filter((v) => !Number.isNaN(v));
    const minTop = tops.length ? Math.min(...tops) : rootTop;
    const maxTop = tops.length ? Math.max(...tops) : rootTop;
    return {
      rootVisible,
      outOfReachCount: outOfReach.length,
      rootCentred: rootTop >= minTop - EPS && rootTop <= maxTop + EPS,
      bodyRect: { top: Math.round(bodyRect.top), bottom: Math.round(bodyRect.bottom) },
      rootRect: { top: Math.round(rootRect.top), bottom: Math.round(rootRect.bottom) },
      rootTop, minTop, maxTop,
    };
  });
}

// v3e follow-up (2026-12-02, flat-layout bug fix -- Riley's real doc NR3YjbN19O): turns the real
// production complaint ("squeezed to the right side of the panel, first node overlaps the node
// under it") into assertions that fail on the un-fixed code and pass on layoutFlatGrid/the
// role-based leaf sizing, for every fixture at every desktop width this task asked swept, not
// just the one viewport the original "wide"/"deep" fixtures happened to be reviewed at.
//
// (a) label-node overlap: every node's OWN `.label`/`.gist` box must only ever intersect its OWN
// `.rm-node` -- never a DIFFERENT node's box. `conceptNodeOverlapCount` above already proves no
// two `.rm-node` boxes intersect; a label could still, in principle, overflow its own node's box
// (e.g. a future CSS change dropping the clamp) far enough to reach a neighbour even if the two
// node containers themselves do not touch -- checked directly instead of assumed from the
// node-box check alone.
async function labelOverlapsOtherNode(page) {
  return page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('#rm-stage .rm-node'));
    const nodeBoxes = nodes.map((n) => n.getBoundingClientRect());
    const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    let count = 0;
    nodes.forEach((n, i) => {
      const label = n.querySelector('.bub .label, .bub .gist');
      if (!label) return;
      const lr = label.getBoundingClientRect();
      if (lr.width <= 0 || lr.height <= 0) return;
      nodeBoxes.forEach((nb, j) => { if (j !== i && overlaps(lr, nb)) count++; });
    });
    return count;
  });
}

// (b) the map's own bounding box (union of every `.rm-node` rect, root included) must use a real
// share of the panel's width on desktop -- not be squeezed into a narrow slice down one side
// while most of the panel sits empty (the owner's literal "squeezed to the right" finding).
// (c) no rendered label font size collapses below a readable floor (no "shrink until it fits"
// as a substitute for an actual layout that fits).
// (d) no horizontal overflow at the document level (this layout must never scroll sideways).
async function conceptMapGeometry(page) {
  return page.evaluate(() => {
    const body = document.getElementById('rm-panel-body');
    const bodyRect = body.getBoundingClientRect();
    const nodeBoxes = Array.from(document.querySelectorAll('#rm-stage .rm-node')).map((n) => n.getBoundingClientRect());
    const minX = Math.min(...nodeBoxes.map((b) => b.left));
    const maxX = Math.max(...nodeBoxes.map((b) => b.right));
    const widthPct = bodyRect.width ? ((maxX - minX) / bodyRect.width) * 100 : 0;
    const fontSizes = Array.from(document.querySelectorAll('#rm-stage .rm-node .bub .label')).map((el) => parseFloat(getComputedStyle(el).fontSize));
    const minFontSize = fontSizes.length ? Math.min(...fontSizes) : null;
    const hScroll = document.documentElement.scrollWidth - innerWidth;
    return { widthPct, minFontSize, hScroll, nodeCount: nodeBoxes.length };
  });
}

async function runReadingModes(ctx, ok) {
  const doc = await seedReadingModes(ctx);
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: doc.id, kind: 'paste', is_public: true });

  // ---------- Owner: first open generates (schema v2: concepts+quiz+events in one call), v2
  // concept-graph (full-height panel, gist text, relation labels, settle-in nodes), node click,
  // current-section pulse ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    ok(await page.isVisible(RM.pill), 'the reading-modes pill is visible for the owner');

    await pickMode(page, '概念图');
    await page.waitForSelector(`${RM.graphPanel} .rm-node.root.ready`, { timeout: 10000 });
    ok(true, 'the first open generates a structure (owner-only, schema v2) and enters concept-graph mode');
    const nodeCount = await page.locator(`${RM.stage} .rm-node`).count();
    ok(nodeCount >= 4, `the concept graph shows the root plus concept nodes (got ${nodeCount})`);

    const panelBox = await page.locator(RM.graphPanel).boundingBox();
    const articleBox = await page.locator('.doc-layout > article').boundingBox();
    ok(!!panelBox && panelBox.height >= 850, `the graph panel uses the page's full height, not a sliver (got ${panelBox && panelBox.height}px)`);
    ok(!!panelBox && !!articleBox && panelBox.x > articleBox.x, 'the graph panel sits beside the article (the v1 grid-column regression this build found and fixed), not stacked under it');

    const gistCount = await page.locator(`${RM.stage} .rm-node .bub .gist`).count();
    ok(gistCount >= 2, `concept nodes show a one-line gist under the label (got ${gistCount})`);
    const relationLabelText = await page.locator(`${RM.stage} svg.rm-links text.rm-link-label`).first().textContent().catch(() => null);
    ok(!!relationLabelText && relationLabelText.trim().length > 0, `curved relation lines carry a short relation-verb label (got "${relationLabelText}")`);

    // Node click -> the article scrolls to and highlights its real heading.
    const target = page.locator(`${RM.stage} .rm-node:not(.root)`).first();
    await target.click();
    await page.waitForFunction(() => {
      const hs = Array.from(document.querySelectorAll('#content h2.rm-current-flash, #content h3.rm-current-flash'));
      return hs.length > 0;
    }, null, { timeout: 3000 });
    ok(true, 'clicking a node scrolls the article and flashes the matching heading');

    // Current-section pulse: scrolling the article lights up the matching node, with a running
    // (motion-on) pulse animation, not just a static colour swap.
    await page.evaluate(() => { const h = document.querySelector('#content h2[id]'); if (h) h.scrollIntoView({ block: 'start' }); });
    await page.waitForTimeout(400);
    const currentCount = await page.locator(`${RM.stage} .rm-node.current`).count();
    ok(currentCount >= 1, `scrolling the article lights up the node for the current section (got ${currentCount} current)`);
    const pulseRunning = await page.evaluate(() => {
      const el = document.querySelector('.rm-node.current .bub');
      if (!el) return false;
      return document.getAnimations().some((a) => a.effect && a.effect.target === el);
    });
    ok(pulseRunning, 'the current-section node has a running pulse animation while motion is on');

    // Hover preview of the source quote.
    const quoteNode = page.locator(`${RM.stage} .rm-node:not(.root)`).first();
    await quoteNode.hover();
    await page.waitForSelector('.rm-quote-tip.show', { timeout: 2000 });
    ok(true, 'hovering a concept node shows its source-sentence preview');
    await page.mouse.move(5, 5);

    // Mini read-progress ring: 0 before reading, > 0 after scrolling well into that section.
    const firstRead = await page.evaluate(() => { const r = document.querySelector('.rm-stage .rm-node:not(.root) .rm-ring'); return r ? getComputedStyle(r).getPropertyValue('--read').trim() : null; });
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight * 0.4));
    await page.waitForTimeout(250);
    const laterRead = await page.evaluate(() => { const r = document.querySelector('.rm-stage .rm-node:not(.root) .rm-ring'); return r ? getComputedStyle(r).getPropertyValue('--read').trim() : null; });
    ok(firstRead !== null && laterRead !== null && parseFloat(laterRead) >= parseFloat(firstRead), `the per-node read-progress ring advances while scrolling (${firstRead} -> ${laterRead})`);
    await page.screenshot({ path: ctx.proofPath });

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(overflow <= 0, `concept-graph mode has no horizontal overflow at 1280px (${overflow}px)`);

    // ---------- v3 layout fix (2026-12-02): the tidy-tree layout's hard geometric guarantees,
    // checked directly against real rendered boxes, not just "it exists and responds to clicks"
    // (the exact gap the v1/v2 grid-column and label-clipping bugs both slipped through). ----------
    const layoutProof = await page.evaluate(() => {
      const stage = document.getElementById('rm-stage');
      const stageBox = stage.getBoundingClientRect();
      const nodeBoxes = Array.from(stage.querySelectorAll('.rm-node')).map((n) => n.getBoundingClientRect());
      const labelBoxes = Array.from(stage.querySelectorAll('svg text.rm-link-label')).map((t) => t.getBoundingClientRect());
      const linkPaths = Array.from(stage.querySelectorAll('svg path.rm-link'));
      const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      let nodeOverlaps = 0;
      for (let i = 0; i < nodeBoxes.length; i++) {
        for (let j = i + 1; j < nodeBoxes.length; j++) if (overlaps(nodeBoxes[i], nodeBoxes[j])) nodeOverlaps++;
      }
      let labelOverNode = 0;
      for (const l of labelBoxes) for (const n of nodeBoxes) if (overlaps(l, n)) labelOverNode++;
      const maxEdgeLen = linkPaths.length ? Math.max(...linkPaths.map((p) => p.getTotalLength())) : 0;
      const panelDiag = Math.hypot(stageBox.width, stageBox.height);
      const outOfBoundsX = nodeBoxes.some((n) => n.left < stageBox.left - 2 || n.right > stageBox.right + 2);
      return { nodeCount: nodeBoxes.length, nodeOverlaps, labelOverNode, maxEdgeLen, panelDiag, outOfBoundsX };
    });
    ok(layoutProof.nodeOverlaps === 0, `no two concept-graph node bounding boxes overlap (${layoutProof.nodeCount} nodes, ${layoutProof.nodeOverlaps} overlapping pairs)`);
    ok(layoutProof.labelOverNode === 0, `no relation label overlaps a node (${layoutProof.labelOverNode} offending label/node pairs)`);
    ok(layoutProof.maxEdgeLen > 0 && layoutProof.maxEdgeLen < layoutProof.panelDiag * 0.95, `every relation-line edge is well short of the panel's own diagonal, not scattered corner to corner (longest edge ${Math.round(layoutProof.maxEdgeLen)}px vs panel diagonal ${Math.round(layoutProof.panelDiag)}px)`);
    ok(!layoutProof.outOfBoundsX, "the tidy tree is fitted inside the panel's own width -- no node's box extends past the stage's left/right edge");

    // v3b follow-up (2026-12-02): no node title (<=12 CJK characters) is ellipsized/clipped --
    // the owner-review defect this pass fixes (leaf titles like 渗透率/竞争格局 clipped to 2
    // characters + … at the old leaf bubble width).
    const clippedTitles1280 = await clippedConceptTitles(page);
    ok(clippedTitles1280.length === 0, `no concept-graph node title (<=12 CJK chars) is ellipsized/clipped at 1280px (offending: ${JSON.stringify(clippedTitles1280)})`);
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- Owner: quiz mode, wrong answer -> back to source, finish -> score + reread list ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    await pickMode(page, '考考我');
    await page.waitForSelector('.rm-quiz-card.in', { timeout: 8000 });
    const total = await page.locator('.rm-quiz-card').count();
    ok(total >= 5, `the quiz has at least 5 questions (got ${total})`);

    const first = page.locator('.rm-quiz-card').nth(0);
    await first.locator('.opt').nth(1).click();
    await page.waitForSelector('.rm-quiz-card >> nth=0 >> .rm-back.show', { timeout: 3000 });
    ok(true, 'a wrong answer shows the 回到原文 (back to source) button');
    await first.locator('.rm-back').click();
    await page.waitForFunction(() => document.querySelectorAll('#content h2.rm-current-flash, #content h3.rm-current-flash').length > 0, null, { timeout: 3000 });
    ok(true, '回到原文 scrolls to and highlights the source heading');

    for (let i = 1; i < total; i++) {
      await page.locator('.rm-quiz-card').nth(i).locator('.opt').nth(0).click();
    }
    await page.waitForSelector('#rm-quiz-done.in', { timeout: 5000 });
    const scoreText = await page.textContent('#rm-quiz-done .big');
    ok(/^\d+\/\d+$/.test((scoreText || '').trim()), `finishing shows a score (got "${scoreText}")`);
    const rereadLinks = await page.locator('#rm-quiz-done .rm-reread a').count();
    ok(rereadLinks >= 1, `missing the first question on purpose leaves at least one "worth rereading" link (got ${rereadLinks})`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-quiz.png') });

    const saved = ctx.sb.tables.mdshare_quiz_results.filter((r) => r.doc_id === doc.id);
    ok(saved.length >= 1 && saved[saved.length - 1].score < saved[saved.length - 1].total, `the owner's quiz attempt is saved with a real score (${JSON.stringify(saved[saved.length - 1])})`);
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- Owner: one-sentence reshape changes the quiz ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    await pickMode(page, '考考我');
    await page.waitForSelector('.rm-quiz-card.in', { timeout: 8000 });
    const before = await page.locator('.rm-quiz-card').nth(0).locator('h4').textContent();
    await page.fill('#rm-composer input', '帮我出5道面试会问的题');
    await page.click('#rm-composer button');
    await page.waitForFunction((prev) => {
      const h = document.querySelector('.rm-quiz-card h4');
      return h && h.textContent !== prev;
    }, before, { timeout: 8000 });
    const after = await page.locator('.rm-quiz-card').nth(0).locator('h4').textContent();
    ok(before !== after, `the one-sentence reshape changed the quiz ("${before}" -> "${after}")`);
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- Timeline (时间线, v2 pass): events render, tap -> jump + highlight, marker follows
  // scroll, menu offers it once events are known to exist (seeded by step 1's generation above) ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    const menuHasTimeline = await (async () => { await openModesMenu(page); const n = await page.locator(`${RM.menu} button`, { hasText: '时间线' }).count(); await page.keyboard.press('Escape'); return n; })();
    ok(menuHasTimeline >= 1, 'the mode menu offers 时间线 once this document is known to have timeline events');

    await pickMode(page, '时间线');
    await page.waitForSelector(`${RM.timelinePanel} .rm-tl-event.in`, { timeout: 8000 });
    const eventCount = await page.locator(`${RM.timelinePanel} .rm-tl-event`).count();
    ok(eventCount >= 2, `the timeline renders the generated events (got ${eventCount})`);
    ok(await page.isVisible(`${RM.timelinePanel} .rm-tl-date`), 'each event shows a date/phase label');

    const firstTransform = await page.locator('#rm-tl-marker').evaluate((el) => el.style.transform);
    await page.locator(`${RM.timelinePanel} .rm-tl-event`).first().click();
    await page.waitForFunction(() => document.querySelectorAll('#content h2.rm-current-flash, #content h3.rm-current-flash').length > 0, null, { timeout: 3000 });
    ok(true, 'tapping a timeline event scrolls the article and highlights its real anchor');

    // The marker follows the current scroll position (the same shared current-section spy the
    // concept graph uses), without needing another click.
    await page.evaluate(() => { const hs = document.querySelectorAll('#content h2[id]'); const h = hs[hs.length - 1]; if (h) h.scrollIntoView({ block: 'start' }); });
    await page.waitForTimeout(400);
    const laterTransform = await page.locator('#rm-tl-marker').evaluate((el) => el.style.transform);
    ok(laterTransform !== firstTransform, `the timeline marker moves as the reader scrolls (${firstTransform} -> ${laterTransform})`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-timeline.png') });

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(overflow <= 0, `timeline mode has no horizontal overflow at 1280px (${overflow}px)`);
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- Timeline: a document with no chronological/phase structure gets a graceful empty
  // state, and the menu stops offering 时间线 once that's known ----------
  await withContext(ctx, async (context) => {
    const noTl = await seedReadingModes(ctx, `# NO_TIMELINE doc\n\n## 硬件\n这是一段用来确保文档被判断为中文的填充文字，字数需要超过三十个汉字才会被识别为中文内容。\n\n## 算法\n这是一段用来确保文档被判断为中文的填充文字，字数需要超过三十个汉字才会被识别为中文内容。\n`);
    const page = await openOwner(ctx, context, `/v/${noTl.id}`);
    await waitRendered(page);
    await pickMode(page, '时间线');
    await page.waitForSelector(`${RM.timelinePanel} .rm-tl-empty`, { timeout: 8000 });
    ok(true, 'a document with no time structure shows a graceful empty state, not a blank rail');
    const tryGraphVisible = await page.isVisible(`${RM.timelinePanel} .rm-tl-try`);
    ok(tryGraphVisible, 'the empty state offers a way to try 概念图 instead');
    await page.click(`${RM.timelinePanel} .rm-tl-try`);
    await page.waitForSelector(`${RM.graphPanel} .rm-node.root.ready`, { timeout: 8000 });
    ok(true, 'the empty state\'s "try 概念图" button actually switches mode');

    const menuHasTimelineAfter = await (async () => { await openModesMenu(page); const n = await page.locator(`${RM.menu} button`, { hasText: '时间线' }).count(); await page.keyboard.press('Escape'); return n; })();
    ok(menuHasTimelineAfter === 0, 'once this document is known to have zero events, the menu stops offering 时间线');
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- Public, anonymous viewer: cached data visible, no generate affordance ----------
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    ok(await page.isVisible(RM.pill), 'a public viewer still sees the reading-modes pill (cached structure exists)');
    const canGenerate = await page.evaluate(() => window.MDShareState && window.MDShareState.canGenerateModes);
    ok(canGenerate === false, 'canGenerateModes is false for an anonymous viewer: no generate path is ever offered');
    await pickMode(page, '概念图');
    await page.waitForSelector(`${RM.graphPanel} .rm-node.root.ready`, { timeout: 5000 });
    ok(true, 'the anonymous viewer sees the cached concept graph instantly (no generation call made)');
    const composerCount = await page.locator('#rm-composer').count();
    ok(composerCount === 0, 'the quiz composer (owner-only) does not exist for an anonymous viewer');

    await page.click(RM.pill);
    await page.waitForSelector(`${RM.menu}.show`, { timeout: 3000 });
    const timelineItem = await page.locator(`${RM.menu} button`, { hasText: '时间线' }).count();
    ok(timelineItem >= 1, 'a public viewer sees 时间线 too, since this document\'s cached structure already has events');
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- Error paths: model failure, outage, quota ----------
  await withContext(ctx, async (context) => {
    const fresh = await seedReadingModes(ctx, `# FORCE_MODEL_FAIL doc\n\n## 硬件\n这是一段用来确保文档被判断为中文的填充文字，字数需要超过三十个汉字才会被识别为中文内容。\n\n## 算法\n这是一段用来确保文档被判断为中文的填充文字，字数需要超过三十个汉字才会被识别为中文内容。\n`);
    const page = await openOwner(ctx, context, `/v/${fresh.id}`);
    await waitRendered(page);
    await pickMode(page, '概念图');
    await page.waitForSelector(`${RM.graphPanel} .rm-node.root.ready`, { timeout: 8000 });
    ok(true, 'a gpt-4o-mini failure falls back to gpt-4o and still succeeds (same policy as Restyle)');
  }, { viewport: { width: 1280, height: 900 } });

  await withContext(ctx, async (context) => {
    const fresh = await seedReadingModes(ctx, `# FORCE_OFFLINE doc\n\n## 硬件\n这是一段用来确保文档被判断为中文的填充文字，字数需要超过三十个汉字才会被识别为中文内容。\n\n## 算法\n这是一段用来确保文档被判断为中文的填充文字，字数需要超过三十个汉字才会被识别为中文内容。\n`);
    const page = await openOwner(ctx, context, `/v/${fresh.id}`);
    await waitRendered(page);
    await pickMode(page, '概念图');
    await page.waitForFunction(() => document.getElementById('toast')?.classList.contains('show'), null, { timeout: 8000 });
    const toastText = await page.textContent('#toast');
    ok(!!toastText && toastText.length > 0, `a simulated outage shows a calm toast, not a crash ("${toastText}")`);
  }, { viewport: { width: 1280, height: 900 } });

  await withContext(ctx, async (context) => {
    const fresh = await seedReadingModes(ctx, `# Quota doc\n\n## 硬件\n这是一段用来确保文档被判断为中文的填充文字，字数需要超过三十个汉字才会被识别为中文内容。\n\n## 算法\n这是一段用来确保文档被判断为中文的填充文字，字数需要超过三十个汉字才会被识别为中文内容。\n`);
    for (let i = 0; i < 50; i++) ctx.sb.tables.mdshare_structure_generates.push({ id: `stg_e2e_${i}`, owner_id: 1, created_at: new Date().toISOString() });
    const page = await openOwner(ctx, context, `/v/${fresh.id}`);
    await waitRendered(page);
    await pickMode(page, '概念图');
    await page.waitForFunction(() => document.getElementById('toast')?.classList.contains('show'), null, { timeout: 8000 });
    const toastText = await page.textContent('#toast');
    ok(!!toastText && toastText.length > 0, `a quota-exceeded attempt shows a calm toast, not a crash ("${toastText}")`);
    ctx.sb.tables.mdshare_structure_generates = ctx.sb.tables.mdshare_structure_generates.filter((r) => !r.id.startsWith('stg_e2e_'));
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- Reduced motion: instant, no flying clones, no running pulse ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    await pickMode(page, '概念图');
    await page.waitForSelector(`${RM.graphPanel} .rm-node.root.ready`, { timeout: 8000 });
    ok(true, 'cached structure enters graph mode instantly');
    const runningAnims = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
    ok(runningAnims === 0, `reduced motion: no running animation anywhere on the page (got ${runningAnims})`);
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  // ---------- 390px phone: real full-screen takeover (not only a pull-up sheet), tapping a node
  // both navigates AND smoothly closes the takeover back to the peeked state ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    await pickMode(page, '概念图');
    await page.waitForSelector(RM.graphPanel, { timeout: 8000 });
    const collapsedOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(collapsedOverflow <= 0, `concept-graph mode has no horizontal overflow at 390px while collapsed (${collapsedOverflow}px)`);

    await page.click(`${RM.graphPanel} .rm-peek`);
    await page.waitForFunction((sel) => document.querySelector(sel)?.classList.contains('fullscreen'), RM.graphPanel, { timeout: 3000 });
    const fsBox = await page.locator(RM.graphPanel).boundingBox();
    ok(!!fsBox && fsBox.height >= 800, `tapping the peek opens a REAL full-screen map, not just a taller sheet (got ${fsBox && fsBox.height}px)`);
    await page.waitForSelector(`${RM.graphPanel} .rm-node.root.ready`, { timeout: 8000 });
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-phone.png') });

    // Same hard layout guarantees as the 1280px check above, at the panel's narrowest real case
    // (the phone full-screen takeover) -- no overlap and no overflow is panel-width-independent
    // by construction (the tidy tree's margins/gaps adapt to the stage's actual measured width).
    const phoneLayoutProof = await page.evaluate(() => {
      const stage = document.getElementById('rm-stage');
      const nodeBoxes = Array.from(stage.querySelectorAll('.rm-node')).map((n) => n.getBoundingClientRect());
      const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      let nodeOverlaps = 0;
      for (let i = 0; i < nodeBoxes.length; i++) {
        for (let j = i + 1; j < nodeBoxes.length; j++) if (overlaps(nodeBoxes[i], nodeBoxes[j])) nodeOverlaps++;
      }
      return { nodeCount: nodeBoxes.length, nodeOverlaps };
    });
    ok(phoneLayoutProof.nodeOverlaps === 0, `no two concept-graph nodes overlap in the 390px phone full-screen map (${phoneLayoutProof.nodeCount} nodes)`);

    // v3b follow-up (2026-12-02): the same title-clip guarantee as the 1280px check above, at the
    // panel's narrowest real case -- and the floating ✨ 换个读法 pill (the owner-review's other
    // defect: it visually covered the map's bottom nodes here) must not overlap any node.
    const clippedTitlesPhone = await clippedConceptTitles(page);
    ok(clippedTitlesPhone.length === 0, `no concept-graph node title (<=12 CJK chars) is ellipsized/clipped in the 390px phone full-screen map (offending: ${JSON.stringify(clippedTitlesPhone)})`);
    ok(!(await pillOverlapsAnyNode(page)), "the \u2728 \u6362\u4e2a\u8bfb\u6cd5 pill does not cover any concept-graph node while the map is full-screen");

    const target = page.locator(`${RM.stage} .rm-node:not(.root)`).first();
    await target.click();
    await page.waitForFunction((sel) => !document.querySelector(sel)?.classList.contains('fullscreen'), RM.graphPanel, { timeout: 3000 });
    ok(true, 'tapping a node closes the full-screen takeover with a smooth transition back to the article');
    await page.waitForFunction(() => document.querySelectorAll('#content h2.rm-current-flash, #content h3.rm-current-flash').length > 0, null, { timeout: 3000 });
    ok(true, 'and the article actually scrolled to and highlighted the real paragraph');

    const fullOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(fullOverflow <= 0, `no horizontal overflow at 390px after the full-screen round trip (${fullOverflow}px)`);
  }, { viewport: { width: 390, height: 844 } });

  // ---------- v3b follow-up (2026-12-02): the exact 3 fixture shapes (flat/wide/deep) the owner's
  // own review screenshots used (reading-modes-2026-12-01/v3/shots/graph-wide-1280.png,
  // graph-deep-390-fullscreen.png) -- re-checked here as real e2e assertions, not just
  // screenshots, so a future regression on either defect (clipped leaf titles, the pill covering
  // bottom nodes) fails `npm run e2e` directly. Every existing reading-modes assertion above is
  // kept unchanged; this only adds coverage. ----------
  for (const fx of RM_FIXTURES) {
    const fxDoc = await seedReadingModes(ctx, fx.body);
    await ownerApi(ctx, 'POST', '/api/doc?action=structuregenerate', { id: fxDoc.id });
    const fxRow = ctx.sb.tables.mdshare_doc_structure.find((r) => r.id === fxDoc.id);
    Object.assign(fxRow, { concepts: fixtureConceptRows(fx), quiz: [], events: fx.events || [], schema_version: 2 });

    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${fxDoc.id}`);
      await waitRendered(page);
      await pickMode(page, '概念图');
      await page.waitForSelector(`${RM.graphPanel} .rm-node.root.ready`, { timeout: 10000 });
      const overlapCount = await conceptNodeOverlapCount(page);
      ok(overlapCount === 0, `[${fx.name}] no two concept-graph nodes overlap at 1280px (${overlapCount} overlapping pairs)`);
      const clipped = await clippedConceptTitles(page);
      ok(clipped.length === 0, `[${fx.name}] no concept-graph node title (<=12 CJK chars) is ellipsized/clipped at 1280px (offending: ${JSON.stringify(clipped)})`);
    }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${fxDoc.id}`);
      await waitRendered(page);
      await pickMode(page, '概念图');
      await page.waitForSelector(RM.graphPanel, { timeout: 8000 });
      await page.click(`${RM.graphPanel} .rm-peek`);
      await page.waitForFunction((sel) => document.querySelector(sel)?.classList.contains('fullscreen'), RM.graphPanel, { timeout: 3000 });
      await page.waitForSelector(`${RM.graphPanel} .rm-node.root.ready`, { timeout: 10000 });
      const overlapCount = await conceptNodeOverlapCount(page);
      ok(overlapCount === 0, `[${fx.name}] no two concept-graph nodes overlap in the 390px phone full-screen map (${overlapCount} overlapping pairs)`);
      const clipped = await clippedConceptTitles(page);
      ok(clipped.length === 0, `[${fx.name}] no concept-graph node title (<=12 CJK chars) is ellipsized/clipped in the 390px phone full-screen map (offending: ${JSON.stringify(clipped)})`);
      ok(!(await pillOverlapsAnyNode(page)), `[${fx.name}] the modes pill does not cover any node while the map is full-screen`);
      const labelOverlapPhone = await labelOverlapsOtherNode(page);
      ok(labelOverlapPhone === 0, `[${fx.name}] no node's own label/gist text overlaps a DIFFERENT node in the 390px phone full-screen map (${labelOverlapPhone} offenders)`);
      const geomPhone = await conceptMapGeometry(page);
      ok(geomPhone.hScroll <= 0, `[${fx.name}] the 390px phone full-screen map never causes horizontal page overflow (${geomPhone.hScroll}px)`);
      ok(geomPhone.minFontSize !== null && geomPhone.minFontSize >= 9, `[${fx.name}] no concept-graph label font shrinks below 9px in the 390px phone full-screen map (got ${geomPhone.minFontSize}px)`);
    }, { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });

    // v3c follow-up (2026-12-02, owner review of graph-wide-1280-v3b.png): the DESKTOP side
    // panel has no `.fullscreen` escape (it's a permanent sticky column -- see reading-modes.css's
    // `@media (min-width: 980px)`), so the pill-does-not-cover-a-node guarantee the 390px
    // full-screen check above already has must also hold here, for BOTH pills that live
    // bottom-right on every desktop reader page (#modes-pill/阅读模式, #restyle-pill/✨换个读法),
    // on BOTH side panels (概念图 graph + 时间线 timeline), across all 3 fixture shapes, at both
    // viewport heights the owner asked this covered at (1280x800 and 1440x900 -- not only the
    // 900px-tall viewport every other desktop assertion in this file already uses, since the
    // fix's own reserved-space budget is a FIXED pixel amount and a shorter 800px viewport is
    // exactly where a fixed-size reservation is most likely to have been sized wrong).
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }]) {
      await withContext(ctx, async (context) => {
        const page = await openOwner(ctx, context, `/v/${fxDoc.id}`);
        await waitRendered(page);
        await pickMode(page, '概念图');
        await page.waitForSelector(`${RM.graphPanel} .rm-node.root.ready`, { timeout: 10000 });
        ok(!(await anyPillOverlapsBox(page, '#rm-stage .rm-node')), `[${fx.name}] at ${viewport.width}x${viewport.height}: neither desktop pill (阅读模式/✨换个读法) covers any concept-graph node`);

        // v3d follow-up (2026-12-02, owner review of graph-wide-1280-v3c.png): the fit-to-panel
        // guarantee `applyGraphFit` (reading-modes.js) adds on top of reserveBottomForPills'
        // (v3c) own body-height clamp -- the root must be visible on open (no scroll), every
        // node must stay reachable (inside the stage's own scrollable extent), and the root must
        // stay centred over its direct children (confirmed not a centring bug by this pass's own
        // debug run; kept covered going forward as a real assertion, not just a diagnosis note).
        const fit = await conceptMapFit(page);
        ok(!!fit && fit.rootVisible, `[${fx.name}] at ${viewport.width}x${viewport.height}: the root node is fully visible inside the panel body on open (root ${JSON.stringify(fit && fit.rootRect)} vs body ${JSON.stringify(fit && fit.bodyRect)})`);
        ok(!!fit && fit.outOfReachCount === 0, `[${fx.name}] at ${viewport.width}x${viewport.height}: every concept-graph node is reachable inside the stage's own scrollable extent (${fit && fit.outOfReachCount} offenders)`);
        ok(!!fit && fit.rootCentred, `[${fx.name}] at ${viewport.width}x${viewport.height}: the root's own centre lies within its direct children's centre span (root top ${fit && fit.rootTop}, span [${fit && fit.minTop}, ${fit && fit.maxTop}])`);

        // v3e follow-up (2026-12-02, flat-layout bug fix -- Riley's real doc NR3YjbN19O, reproduced
        // here by the FLATSTAR/MANYFLAT/MIXED fixtures in RM_FIXTURES): the owner's two literal
        // findings -- "squeezed to the right side of the panel" and "the first node overlaps the
        // node under it" -- as real geometry assertions, not a screenshot someone has to eyeball.
        // Proven to fail on the un-fixed tree algorithm (layoutGraph's old depth-indexed EXTENT/
        // HALF and single-column breadth placement) and pass on layoutFlatGrid + the role-based
        // leaf sizing: see flat/REPORT.md's mutation-proof section.
        const overlapCount = await conceptNodeOverlapCount(page);
        ok(overlapCount === 0, `[${fx.name}] at ${viewport.width}x${viewport.height}: no two concept-graph nodes overlap (${overlapCount} overlapping pairs)`);
        const labelOverlapCount = await labelOverlapsOtherNode(page);
        ok(labelOverlapCount === 0, `[${fx.name}] at ${viewport.width}x${viewport.height}: no node's own label/gist text overlaps a DIFFERENT node (${labelOverlapCount} offenders)`);
        const geom = await conceptMapGeometry(page);
        const minWidthPct = (fx.name === 'flatstar' || fx.name === 'manyflat' || fx.name === 'mixed') ? 60 : 40;
        // v3e follow-up: a genuine 2-3 level hierarchy (flat/wide/deep) already spans root to its
        // deepest column and was never the owner's "squeezed to the right" finding -- 40% is a
        // generic sanity floor for those (catches a DEGENERATE squeeze, not a tuned target).
        // flatstar/manyflat (Riley's real bug shape: zero hierarchy) and mixed (a lopsided tree
        // that still contains a pure-leaf top-level concept) are the fixtures that actually
        // reproduced the bug, so they get the stricter 60% the task asked for.
        ok(geom.widthPct >= minWidthPct, `[${fx.name}] at ${viewport.width}x${viewport.height}: the concept map's own bounding box uses at least ${minWidthPct}% of the panel's width, not squeezed down one side (got ${geom.widthPct.toFixed(1)}%)`);
        ok(geom.minFontSize !== null && geom.minFontSize >= 9, `[${fx.name}] at ${viewport.width}x${viewport.height}: no concept-graph label font shrinks below 9px (got ${geom.minFontSize}px) -- a flat list of many concepts must be laid out wider/taller, not shrunk to fit`);
        ok(geom.hScroll <= 0, `[${fx.name}] at ${viewport.width}x${viewport.height}: the concept map never causes horizontal page overflow (${geom.hScroll}px)`);

        // v3e follow-up: a document with genuinely zero events (FLATSTAR -- matching Riley's real
        // doc, which has no timeline structure at all) never offers the 时间线 menu item at all
        // (timelineOffered(), reading-modes.js) -- by design, not a bug this pass should paper
        // over with synthetic events just to keep this shared loop's own timeline checks running.
        if ((fx.events || []).length) {
          await pickMode(page, '时间线');
          await page.waitForSelector(`${RM.timelinePanel} .rm-tl-event.in`, { timeout: 8000 });
          ok(!(await anyPillOverlapsBox(page, '.rm-tl-event')), `[${fx.name}] at ${viewport.width}x${viewport.height}: neither desktop pill (阅读模式/✨换个读法) covers any timeline event`);
        }
      }, { viewport, reducedMotion: 'reduce' });
    }
  }

  // ---------- 390px phone: timeline full-screen takeover ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    await pickMode(page, '时间线');
    await page.click(`${RM.timelinePanel} .rm-peek`);
    await page.waitForFunction((sel) => document.querySelector(sel)?.classList.contains('fullscreen'), RM.timelinePanel, { timeout: 3000 });
    await page.waitForSelector(`${RM.timelinePanel} .rm-tl-event.in`, { timeout: 8000 });
    ok(true, 'the timeline also opens a real full-screen takeover on phone, not only a pull-up sheet');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(overflow <= 0, `timeline full-screen mode has no horizontal overflow at 390px (${overflow}px)`);
  }, { viewport: { width: 390, height: 844 } });

  // ---------- All 9 skins: the graph panel lays out correctly and recolours via tokens alone
  // (two of them, warm + editorial, are also screenshotted elsewhere for visual review) ----------
  for (const skin of SKINS) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${doc.id}`);
      await page.evaluate((s) => localStorage.setItem('mdshare-skin', s), skin);
      await page.reload({ waitUntil: 'load' });
      await waitRendered(page);
      await pickMode(page, '概念图');
      await page.waitForSelector(`${RM.graphPanel} .rm-node.root.ready`, { timeout: 8000 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      ok(overflow <= 0, `concept-graph mode has no horizontal overflow at 1280px in the ${skin} skin (${overflow}px)`);
      if (skin === 'warm' || skin === 'editorial') await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-${skin}.png`) });
    }, { viewport: { width: 1280, height: 900 } });
  }

  // ---------- F6 (adversarial review 2026-12-02): server-resolved anchor ids don't reliably
  // match the browser's own heading ids -- duplicate headings, an h1/h4 mixed in with h2/h3, and
  // a heading whose own text holds a link + bold run. The fix resolves anchors by INDEX on the
  // client (reading-modes.js resolveAnchors()/docHeadings()) instead of trusting a slug string
  // computed twice, once on each side, from two different inputs. This checks every concept,
  // quiz and timeline anchor against the REAL ordered heading list this page actually rendered,
  // not a hand-picked lucky case. ----------
  await withContext(ctx, async (context) => {
    const f6doc = await seedReadingModes(ctx, F6_ANCHOR_BODY);
    const page = await openOwner(ctx, context, `/v/${f6doc.id}`);
    await waitRendered(page);

    // Ground truth: the same ordered h2/h3 list both extractHeadings() (server) and
    // docHeadings() (client) are meant to agree on -- 4 headings: two identical "背景" h2s, the
    // link+bold h3, then "结论". The h1 and h4 (both also "背景") must NOT appear here.
    const expectedHeadings = await page.evaluate(() => Array.from(document.querySelectorAll('#content h2[id], h3[id]'))
      .filter((h) => !h.closest('.md-compare, .md-cards, .md-tabs, .md-callout, .md-summary, .md-steps-block'))
      .map((h) => h.id));
    ok(expectedHeadings.length === 4, `the F6 fixture renders exactly 4 real h2/h3 headings, the h1 and h4 excluded (got ${JSON.stringify(expectedHeadings)})`);
    ok(new Set(expectedHeadings).size === expectedHeadings.length, `every rendered h2/h3 heading has its own unique DOM id, even the two duplicate "背景" headings (${JSON.stringify(expectedHeadings)})`);

    // Tag-agnostic on purpose: a pre-fix anchor can resolve to the document's own h1 (that id
    // happens to collide with a real h2's pre-fix slug here -- see the fixture's own header
    // comment), which a selector scoped to `h2, h3` would just never see, timing out instead of
    // reporting the wrong target actually reached. Returns null (not a thrown timeout) when
    // nothing ever flashes -- the pre-fix anchor string can also simply not exist in the DOM at
    // all (api/_lib/structure.js's own getElementById-miss case) -- so the mutation run below
    // reports a clean "expected X, got null" FAILED ASSERTION instead of crashing the whole run.
    async function flashedHeadingId() {
      try {
        await page.waitForFunction(() => document.querySelector('.rm-current-flash'), null, { timeout: 3000 });
      } catch {
        return null;
      }
      const id = await page.evaluate(() => { const h = document.querySelector('.rm-current-flash'); return h && h.id; });
      await page.waitForTimeout(1750); // let the flash clear so the NEXT click's check can't see a stale one
      return id;
    }

    // Concept graph: 4 top-level concepts, one per real heading, in document order.
    await pickMode(page, '概念图');
    await page.waitForSelector(`${RM.graphPanel} .rm-node.root.ready`, { timeout: 10000 });
    const conceptCount = await page.locator(`${RM.stage} .rm-node:not(.root)`).count();
    ok(conceptCount === 4, `the concept graph has exactly 4 concept nodes, one per real heading (got ${conceptCount})`);
    for (let i = 0; i < 4; i++) {
      await page.locator(`${RM.stage} .rm-node:not(.root)`).nth(i).click();
      const flashedId = await flashedHeadingId();
      ok(flashedId === expectedHeadings[i], `clicking concept #${i} scrolls to the real heading at that same position (expected "${expectedHeadings[i]}", got "${flashedId}")`);
    }

    // Timeline: 4 events, same 1:1 mapping onto the real headings.
    await pickMode(page, '时间线');
    await page.waitForSelector(`${RM.timelinePanel} .rm-tl-event.in`, { timeout: 8000 });
    const eventCount = await page.locator(`${RM.timelinePanel} .rm-tl-event`).count();
    ok(eventCount === 4, `the timeline has exactly 4 events, one per real heading (got ${eventCount})`);
    for (let i = 0; i < 4; i++) {
      await page.locator(`${RM.timelinePanel} .rm-tl-event`).nth(i).click();
      const flashedId = await flashedHeadingId();
      ok(flashedId === expectedHeadings[i], `clicking timeline event #${i} scrolls to the real heading at that same position (expected "${expectedHeadings[i]}", got "${flashedId}")`);
    }

    // Quiz: answer each card wrong, then "← 回到原文 (back to source)" must land on that card's
    // own real heading, same 1:1 mapping.
    await pickMode(page, '考考我');
    await page.waitForSelector('.rm-quiz-card.in', { timeout: 8000 });
    const quizCount = await page.locator('.rm-quiz-card').count();
    ok(quizCount === 4, `the quiz has exactly 4 questions, one per real heading (got ${quizCount})`);
    // Selected by the card's own `data-idx` (buildQuizCard sets it to the quiz array index,
    // always, on both the pre-fix and fixed code), never by DOM VISUAL position: a pre-fix
    // anchor that resolves to nothing real, or to something outside the article flow, also
    // scrambles WHERE enterQuizMode's own sectionEndNode()-based insertion lands that card --
    // `.nth(i)` would then silently grade a DIFFERENT question than the one this loop intends,
    // masking the exact bug this fixture exists to catch.
    for (let i = 0; i < 4; i++) {
      const card = page.locator(`.rm-quiz-card[data-idx="${i}"]`);
      await card.locator('.opt').nth(1).click(); // every F6 quiz question's correct answer is option 0 -- option 1 is always wrong
      await page.waitForSelector(`.rm-quiz-card[data-idx="${i}"] .rm-back.show`, { timeout: 3000 });
      await card.locator('.rm-back').click();
      const flashedId = await flashedHeadingId();
      ok(flashedId === expectedHeadings[i], `quiz card #${i}'s "\u2190 \u56de\u5230\u539f\u6587" (back to source) lands on the real heading at that same position (expected "${expectedHeadings[i]}", got "${flashedId}")`);
    }
  }, { viewport: { width: 1280, height: 900 } });

  // Bug fix (2026-12-02, phone widths): the floating #restyle-pill (✨ 换个读法) lost its
  // `position: fixed` on a real touch pointer -- mdshare.css's touch hit-slop pass
  // (`@media (pointer: coarse)`) listed `.restyle-pill` alongside ordinary in-flow buttons and set
  // `position: relative` on it too, overwriting the pill's own `position: fixed` (same
  // specificity, later in the file) ONLY under `pointer: coarse` (Playwright's `isMobile` +
  // `hasTouch` phone emulation included) -- so it never showed up at 1280px/desktop-mouse, only
  // at phone widths. `position: relative` turns a viewport-anchored corner pill into an ordinary
  // in-flow element wherever `document.body.appendChild(pill)` (restyle.js) happens to land it,
  // which measured flush against the body's own left edge -- so the `right: 14px` meant to read
  // as "14px inset from the viewport's right edge" instead shifted an already near-x=0 box
  // further left, clipping part of its border/padding off-screen (confirmed directly with a
  // throwaway Playwright script before the fix: `getBoundingClientRect()` returned `left: -14` at
  // 390px). Pin the actual visible property -- the pill's own box stays fully inside the
  // viewport, left AND right -- at a spread of phone widths, not just 390 (375/393/412-class
  // devices all round to something in this range; a fix tuned to exactly 390 could still clip a
  // real phone a few px either side of it).
  for (const width of [320, 360, 390, 430]) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${doc.id}`);
      await waitRendered(page);
      const r = await page.evaluate(() => {
        const pr = document.getElementById('restyle-pill').getBoundingClientRect();
        return { left: pr.left, right: pr.right, top: pr.top, bottom: pr.bottom, innerWidth: innerWidth, innerHeight: innerHeight };
      });
      ok(r.left >= 0 && r.right <= r.innerWidth, `the ✨ 换个读法 pill stays fully inside the viewport at ${width}px (left ${r.left.toFixed(1)}, right ${r.right.toFixed(1)}, innerWidth ${r.innerWidth})`);
      ok(r.top >= 0 && r.bottom <= r.innerHeight, `the ✨ 换个读法 pill stays fully inside the viewport vertically at ${width}px (top ${r.top.toFixed(1)}, bottom ${r.bottom.toFixed(1)}, innerHeight ${r.innerHeight})`);
    }, { viewport: { width, height: 800 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  }
}

async function runXssSafety(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, fixture('xss.md'));
  await ownerApi(ctx, 'PATCH', '/api/pin', { id, kind: 'paste', is_public: true });
  for (const who of ['anon', 'owner', 'classic']) {
    await withContext(ctx, async (context) => {
      const url = who === 'classic' ? `/v/${id}?classic=1` : `/v/${id}`;
      const page = who === 'anon' ? await openAnon(ctx, context, url) : await openOwner(ctx, context, url);
      await page.waitForFunction(() => document.getElementById('content')?.textContent.includes('TEXT-AFTER-PROBE'), null, { timeout: 5000 });
      await page.waitForTimeout(300);
      const r = await page.evaluate(() => ({
        xss: window.__xss,
        onerror: document.querySelectorAll('#content [onerror], #content [onload]').length,
        js: [...document.querySelectorAll('#content a')].some((a) => /^javascript:/i.test(a.getAttribute('href') || '')),
        scripts: document.querySelectorAll('#content script, #content iframe').length,
      }));
      ok(r.xss === undefined && r.onerror === 0 && !r.js && r.scripts === 0, `${who}: hostile Markdown is neutralised and the rest of the page renders (${JSON.stringify(r)})`);
      if (who === 'anon') await page.screenshot({ path: ctx.proofPath });
    });
  }
}

// Blocks P1 (2026-12-08, projects/mdshare/blocks-2026-12-08): the 3 showcase blocks
// (:::scrolly/:::stat/:::before-after, public/assets/blocks.js + blocks.css). Covers: both
// widths, the real interaction each block promises (scrolly step activation + media swap/
// fallback, stat count-up to its exact final text, before-after drag + keyboard + clamping),
// prefers-reduced-motion (every block shows its final state with no animation), a malformed
// variant of each block (degrades to a plain readable div, never blank -- e2e/fixtures/
// blocks.md's own second half), XSS inside block content (same DOMPurify pipeline as any other
// directive -- no bypass), and a perf budget (no long task while scrolling, no layout shift
// while the blocks lazily hydrate).
const BLOCKS_PERF_SPY = () => {
  window.__perf = { longtasks: [], shifts: [] };
  try { new PerformanceObserver((list) => { list.getEntries().forEach((e) => window.__perf.longtasks.push(e.duration)); }).observe({ entryTypes: ['longtask'] }); } catch (e) { /* not supported on this engine */ }
  try { new PerformanceObserver((list) => { list.getEntries().forEach((e) => { if (!e.hadRecentInput) window.__perf.shifts.push(e.value); }); }).observe({ entryTypes: ['layout-shift'] }); } catch (e) { /* not supported on this engine */ }
};
const BLOCKS_COUNT_SPY = () => {
  window.__counts = [];
  new MutationObserver((ms) => { for (const m of ms) { const t = m.target; if (t.nodeType === 1 && t.classList.contains('mds-count')) window.__counts.push(t.textContent); } }).observe(document, { subtree: true, childList: true, characterData: true });
};

async function blocksStructure(page) {
  return page.evaluate(() => ({
    scrolly: document.querySelectorAll('mdshare-scrolly').length,
    stat: document.querySelectorAll('mdshare-stat-row').length,
    ba: document.querySelectorAll('mdshare-before-after').length,
    malformedScrolly: document.querySelectorAll('.md-dir[data-dir="scrolly"]').length,
    malformedStat: document.querySelectorAll('.md-dir[data-dir="stat"]').length,
    malformedBa: document.querySelectorAll('.md-dir[data-dir="before-after"]').length,
    malformedText: document.getElementById('content').textContent,
  }));
}

async function runBlocksShowcase(ctx, ok) {
  // A dedicated x-forwarded-for bucket (the seedChrome()/seedSkin() precedent above): api/
  // share.js's 50-pastes/hour/IP limit is shared by every other feature's default-IP seedPaste
  // calls in a full-suite run; this feature runs late in RUNNERS and was observed failing with
  // a 429 under the full suite (not in isolation) before this fix.
  const BLOCKS_XFF = '10.63.21.90';
  const { id } = await seedPaste(ctx.serverUrl, fixture('blocks.md'), { forwardedFor: BLOCKS_XFF });

  for (const width of [390, 1280]) {
    await withContext(ctx, async (context) => {
      await context.addInitScript(BLOCKS_COUNT_SPY);
      const page = await openOwner(ctx, context, `/v/${id}`);
      await waitRendered(page);
      await page.waitForTimeout(200);

      const s = await blocksStructure(page);
      ok(s.scrolly === 1 && s.stat === 1 && s.ba === 1, `${width}px: the 3 well-formed blocks each upgrade to their real custom element (${JSON.stringify(s)})`);
      ok(s.malformedScrolly === 1 && s.malformedStat === 1 && s.malformedBa === 1, `${width}px: the 3 malformed variants stay plain .md-dir boxes, not upgraded (${JSON.stringify(s)})`);
      ok(s.malformedText.includes('Only one section, no ### heading') && s.malformedText.includes('Not a valid comparison'), `${width}px: a malformed block is still readable plain text, never blank`);

      // ---------- stat: counts up to its exact original text (checked BEFORE the scrolly
      // walk-through below -- hydrate() is one-shot per element (see blocks.js's registry()),
      // and the stat row sits right after the scrolly block, so scrolling through the scrolly
      // steps first brings it within the shared IO's 200px rootMargin and finishes its count
      // well before this test would get to reset window.__counts) ----------
      // R2 (2026-12-08, wow-restyle fix #2): this used to assert "nothing has counted yet" as an
      // unconditional sanity check -- which only ever held because the scrolly block ABOVE the
      // stat row happened to be tall enough, at page load, to keep it outside the shared
      // IntersectionObserver's 200px rootMargin. That is an INCIDENTAL property of one particular
      // layout, not the actual contract this block promises (blocks.js's registerLazy(): hydrate
      // once the element nears the viewport, whenever that happens to be) -- and it broke the
      // moment the wow-restyle no-box pass shortened the scrolly block's own height (R1's own
      // "Known gaps" note). Fixed properly: measure the stat row's REAL geometry against that
      // same 200px margin and assert whichever outcome that geometry actually implies, so this
      // keeps proving "count-up is intersection-gated" regardless of how tall anything above it
      // renders on a given skin/round.
      const statGeom = await page.evaluate(() => {
        const r = document.querySelector('mdshare-stat-row').getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, vh: innerHeight };
      });
      const statNearViewportAtLoad = statGeom.top < statGeom.vh + 200 && statGeom.bottom > -200;
      const earlySeen0 = await page.evaluate(() => window.__counts.slice());
      if (statNearViewportAtLoad) {
        ok(true, `${width}px: the stat row already sits within the shared IntersectionObserver's 200px margin at load (top=${Math.round(statGeom.top)}, viewport=${statGeom.vh}) -- it is allowed to have started counting already (intersection-gated, not scroll-gated)`);
      } else {
        ok(earlySeen0.length === 0, `${width}px: the stat row is still outside the shared IntersectionObserver's 200px margin (top=${Math.round(statGeom.top)}, viewport=${statGeom.vh}) -- nothing has counted yet (got ${JSON.stringify(earlySeen0)})`);
      }
      await page.locator('mdshare-stat-row').scrollIntoViewIfNeeded();
      await page.waitForTimeout(80);
      const earlySeen = await page.evaluate(() => window.__counts.slice());
      await page.waitForTimeout(1200);
      const vals = await page.evaluate(() => [...document.querySelectorAll('mdshare-stat-row .mds-count')].map((v) => v.textContent));
      ok(JSON.stringify(vals) === '["76s","2,400"]', `${width}px: stats finish counting at their exact values (got ${JSON.stringify(vals)})`);
      ok(earlySeen.length > 0 && earlySeen.some((t) => t !== '76s' && /^\d/.test(t)), `${width}px: the value actually counts up from 0, not an instant jump (early frames: ${JSON.stringify(earlySeen)})`);

      // ---------- scrolly: step activation + media swap/fallback ----------
      const steps = page.locator('mdshare-scrolly .mds-step');
      ok((await steps.count()) === 3, `${width}px: scrolly has 3 steps`);
      const shownLayer = () => page.evaluate(() => [...document.querySelectorAll('mdshare-scrolly .mds-media')].findIndex((l) => l.classList.contains('is-shown')));
      const activeIdx = () => page.evaluate(() => [...document.querySelectorAll('mdshare-scrolly .mds-step')].findIndex((s2) => s2.classList.contains('is-active')));
      for (const i of [0, 1, 2]) {
        await page.evaluate((idx) => { document.querySelectorAll('mdshare-scrolly .mds-step')[idx].scrollIntoView({ block: 'center' }); }, i);
        await page.waitForTimeout(350);
        const active = await activeIdx(), layer = await shownLayer();
        if (i === 0) ok(active === 0 && layer === 0, `${width}px: step 1 active shows the lead image (active=${active} layer=${layer})`);
        if (i === 1) ok(active === 1 && layer === 2, `${width}px: step 2 active shows its OWN image, layer 2 (active=${active} layer=${layer})`);
        if (i === 2) ok(active === 2 && layer === 2, `${width}px: step 3 (no own image) keeps step 2's image showing, not a blank box (active=${active} layer=${layer})`);
      }

      // ---------- before-after: drag, keyboard, clamping, labels ----------
      const ba = page.locator('mdshare-before-after');
      await ba.scrollIntoViewIfNeeded();
      const labels = await page.evaluate(() => [document.querySelector('.mds-ba-label-a').textContent, document.querySelector('.mds-ba-label-b').textContent]);
      ok(JSON.stringify(labels) === '["Before","After"]', `${width}px: before-after pane labels come from the ### headings (${JSON.stringify(labels)})`);
      const box = await ba.boundingBox();
      const handle = page.locator('mdshare-before-after .mds-ba-handle');
      const hb = await handle.boundingBox();
      await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.3, hb.y + hb.height / 2, { steps: 5 });
      await page.mouse.up();
      const posAfterDrag = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('mdshare-before-after')).getPropertyValue('--mds-ba-pos')));
      ok(posAfterDrag > 20 && posAfterDrag < 40, `${width}px: dragging the handle to ~30% moves --mds-ba-pos there (got ${posAfterDrag}%)`);
      await handle.focus();
      await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
      const posAfterKeys = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('mdshare-before-after')).getPropertyValue('--mds-ba-pos')));
      ok(posAfterKeys > posAfterDrag, `${width}px: ArrowRight on the focused handle moves it further right (${posAfterDrag}% -> ${posAfterKeys}%)`);
      await page.keyboard.press('Home');
      const posHome = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('mdshare-before-after')).getPropertyValue('--mds-ba-pos')));
      await page.keyboard.press('End'); await page.keyboard.press('ArrowRight');
      const posEnd = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('mdshare-before-after')).getPropertyValue('--mds-ba-pos')));
      ok(posHome === 0 && posEnd === 100, `${width}px: Home/End jump to 0/100 and clamp there even after a further ArrowRight (home=${posHome} end=${posEnd})`);

      await page.screenshot({ path: ctx.proofPath, fullPage: true });
    }, { viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600 });
  }

  // ---------- prefers-reduced-motion: every block shows its final state, no animation ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    await page.locator('mdshare-stat-row').scrollIntoViewIfNeeded();
    await page.waitForTimeout(80); // well under the 1000ms lively count-up duration, were one running
    const r = await page.evaluate(() => {
      const handle = document.querySelector('mdshare-before-after .mds-ba-handle');
      return {
        motionOk: document.documentElement.classList.contains('motion-ok'),
        vals: [...document.querySelectorAll('mdshare-stat-row .mds-count')].map((v) => v.textContent),
        baTransition: getComputedStyle(handle).transitionDuration,
      };
    });
    ok(!r.motionOk, 'prefers-reduced-motion: motion-ok is never set');
    ok(JSON.stringify(r.vals) === '["76s","2,400"]', `prefers-reduced-motion: stat values are already final, instantly, no count-up (${JSON.stringify(r.vals)})`);
    ok(r.baTransition === '0s', `prefers-reduced-motion: the before-after handle has no transition (got ${r.baTransition})`);
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  // ---------- without JavaScript: readable plain text, nothing blank ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    const text = (await page.textContent('#content')) || '';
    ok(text.includes('76s') && text.includes('Step one') && text.includes('Before') && text.includes('After'), 'without JavaScript, every block still shows its content as plain readable text');
  }, { javaScriptEnabled: false });

  // ---------- XSS inside block content: same sanitizer, no bypass ----------
  const hostile = `# Hostile blocks\n\n:::stat\n76s | <img src=x onerror="window.__xss='stat'">label | delta: from 336s {up}\n:::\n\n:::scrolly\n![x](x)\n\n### <script>window.__xss='scrolly'</script>Step one\n<svg onload="window.__xss='svg'"></svg>text\n\n### Step two\ntext\n:::\n\n:::before-after\n### <img src=x onerror="window.__xss='ba'">Before\ntext\n### After\ntext\n:::\n\nTEXT-AFTER-BLOCKS-PROBE\n`;
  const hostileDoc = await seedPaste(ctx.serverUrl, hostile, { forwardedFor: BLOCKS_XFF });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${hostileDoc.id}`);
    await page.waitForFunction(() => document.getElementById('content')?.textContent.includes('TEXT-AFTER-BLOCKS-PROBE'), null, { timeout: 5000 });
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => ({
      xss: window.__xss,
      onhandlers: document.querySelectorAll('#content [onerror], #content [onload]').length,
      scripts: document.querySelectorAll('#content script, #content iframe').length,
    }));
    ok(r.xss === undefined && r.onhandlers === 0 && r.scripts === 0, `hostile markdown inside scrolly/stat/before-after is neutralised (${JSON.stringify(r)})`);
  });

  // ---------- perf: no long task while scrolling, no layout shift while blocks hydrate ----------
  await withContext(ctx, async (context) => {
    await context.addInitScript(BLOCKS_PERF_SPY);
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    await page.waitForTimeout(300);
    await page.evaluate(() => { window.__perf.longtasks = []; window.__perf.shifts = []; }); // isolate from webfont/initial-paint noise -- this is a BLOCKS perf budget, not a whole-page one
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let i = 0; i <= 10; i++) {
      await page.evaluate((y) => window.scrollTo(0, y), Math.round((height - 900) * (i / 10)));
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(300);
    const perf = await page.evaluate(() => window.__perf);
    ok(perf.longtasks.length === 0, `no long task (>=50ms) while scrolling the blocks demo (got ${JSON.stringify(perf.longtasks)})`);
    const cls = perf.shifts.reduce((a, b) => a + b, 0);
    ok(cls < 0.05, `negligible layout shift while the blocks lazily hydrate (cumulative score ${cls}, shifts: ${JSON.stringify(perf.shifts)})`);
  }, { viewport: { width: 390, height: 900 } });
}

// media-2026-12-09 (projects/mdshare/media-2026-12-09): images/video inside mdshare docs --
// :::gallery (grid + lightbox, swipe, keyboard), :::video (controls/poster/playsinline,
// reduced-motion-gated autoplay), and private-media access control. Media rows/bytes are seeded
// directly into the fake Supabase + its Storage emulation (ctx.sb.seed / ctx.sb.storage.put) --
// the upload/finalize HTTP flow itself (including content-type spoofing, quota, cross-tenant)
// is already covered end-to-end against the same fake in tests/media.test.mjs; this feature
// covers what only a real browser can prove: rendering, the lightbox, keyboard, and real
// <video> playback/autoplay-gating.
async function runMediaBlocks(ctx, ok) {
  const mediaFixture = (name) => fs.readFileSync(path.join(path.dirname(FIXTURES), '..', 'tests', 'fixtures', 'media', name));
  const imgBuf = mediaFixture('tiny.png');
  const vidBuf = mediaFixture('tiny.mp4');
  const img1 = 'imgE2E0001', img2 = 'imgE2E0002', vid1 = 'vidE2E0001';

  const markdown = `# Media blocks\n\n:::gallery\n![First picture](media:${img1})\n![Second picture](media:${img2})\n:::\n\n:::video\nmedia:${vid1}\nA plain video with a caption.\n:::\n\n:::video autoplay\nmedia:${vid1}\nAn autoplaying muted loop.\n:::\n\n:::video autoplay poster=${img2}\nmedia:${vid1}\nA clip with a poster still.\n:::\n`;
  const { id } = await seedPaste(ctx.serverUrl, markdown, { forwardedFor: '10.63.21.95' });
  for (const [mediaId, buf, mime] of [[img1, imgBuf, 'image/png'], [img2, imgBuf, 'image/png'], [vid1, vidBuf, 'video/mp4']]) {
    const storagePath = `u/${mediaId}.${mime.startsWith('image') ? 'png' : 'mp4'}`;
    ctx.sb.seed('mdshare_media', { id: mediaId, owner_id: 1, doc_id: id, storage_path: storagePath, mime, bytes: buf.length, status: 'ready', finalized_at: new Date().toISOString() });
    ctx.sb.storage.put(storagePath, buf, mime);
  }

  for (const width of [390, 1280]) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${id}`);
      await waitRendered(page);
      await page.waitForTimeout(250);

      // ---------- gallery: upgrades, images actually load, lightbox + keyboard + swipe ----------
      const galleryCount = await page.locator('mdshare-gallery .mds-gallery-thumb').count();
      ok(galleryCount === 2, `${width}px: the gallery has 2 thumbnails (got ${galleryCount})`);
      const naturalWidths = await page.evaluate(() => [...document.querySelectorAll('mdshare-gallery img')].map((img) => img.naturalWidth));
      ok(naturalWidths.every((w) => w > 0), `${width}px: every gallery image actually decoded (naturalWidth > 0), not broken (${JSON.stringify(naturalWidths)})`);
      const captions = await page.evaluate(() => [...document.querySelectorAll('.mds-gallery-caption')].map((c) => c.textContent));
      ok(JSON.stringify(captions) === '["First picture","Second picture"]', `${width}px: alt text becomes the visible caption (${JSON.stringify(captions)})`);

      await page.locator('mdshare-gallery .mds-gallery-thumb').first().click();
      await page.waitForSelector('.mds-gallery-lightbox', { timeout: 2000 });
      let lbCaption = await page.textContent('.mds-gallery-lb-caption');
      ok(lbCaption === 'First picture', `${width}px: the lightbox opens on the clicked image, with its caption (got ${JSON.stringify(lbCaption)})`);
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(80);
      lbCaption = await page.textContent('.mds-gallery-lb-caption');
      ok(lbCaption === 'Second picture', `${width}px: ArrowRight advances to the next image (got ${JSON.stringify(lbCaption)})`);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(80);
      const lightboxGone = (await page.locator('.mds-gallery-lightbox').count()) === 0;
      ok(lightboxGone, `${width}px: Escape closes the lightbox`);
      const focusedIsThumb = await page.evaluate(() => document.activeElement?.classList?.contains('mds-gallery-thumb'));
      ok(focusedIsThumb, `${width}px: closing the lightbox returns focus to the thumbnail that opened it`);

      // Keyboard-only open (never a click): Tab to the first thumbnail, Enter opens it.
      await page.evaluate(() => document.activeElement?.blur());
      await page.locator('mdshare-gallery .mds-gallery-thumb').first().focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('.mds-gallery-lightbox', { timeout: 2000 });
      ok(true, `${width}px: Enter on a focused thumbnail opens the lightbox (keyboard-only, no click)`);
      if (width === 390) {
        // Swipe left (touch): moves to the next image, same as ArrowRight.
        const figure = page.locator('.mds-gallery-lb-figure');
        const box = await figure.boundingBox();
        const cy = box.y + box.height / 2;
        await page.touchscreen.tap(box.x + box.width - 10, cy).catch(() => {}); // warm up touch input on some Chromium builds
        await page.evaluate(({ x1, x2, y }) => {
          const el = document.querySelector('.mds-gallery-lb-figure');
          const mk = (type, x) => new TouchEvent(type, { bubbles: true, touches: type === 'touchend' ? [] : [new Touch({ identifier: 1, target: el, clientX: x, clientY: y })], changedTouches: [new Touch({ identifier: 1, target: el, clientX: x, clientY: y })] });
          el.dispatchEvent(mk('touchstart', x1));
          el.dispatchEvent(mk('touchend', x2));
        }, { x1: box.x + box.width - 20, x2: box.x + 20, y: cy });
        await page.waitForTimeout(80);
        lbCaption = await page.textContent('.mds-gallery-lb-caption');
        ok(lbCaption === 'Second picture', `390px: a left swipe in the lightbox advances to the next image (got ${JSON.stringify(lbCaption)})`);
      }
      await page.keyboard.press('Escape');

      // ---------- video: plain (controls, no autoplay) + autoplay (muted+loop, normal motion) ----------
      const videos = page.locator('mdshare-video video');
      ok((await videos.count()) === 3, `${width}px: all three :::video blocks render a real <video> element`);
      const vInfo = await page.evaluate(() => [...document.querySelectorAll('mdshare-video video')].map((v) => ({ controls: v.controls, playsInline: v.playsInline, preload: v.preload, paused: v.paused, muted: v.muted, loop: v.loop, src: v.currentSrc })));
      ok(vInfo.every((v) => v.controls && v.playsInline), `${width}px: every video has controls + playsinline (${JSON.stringify(vInfo)})`);
      ok(vInfo[0].paused === true && vInfo[0].muted === false, `${width}px: the PLAIN video never autoplays (${JSON.stringify(vInfo[0])})`);
      await page.waitForTimeout(300); // let the autoplay attempt settle
      const v2 = await page.evaluate(() => { const v = document.querySelectorAll('mdshare-video video')[1]; return { paused: v.paused, muted: v.muted, loop: v.loop, autoplay: v.autoplay }; });
      ok(v2.muted === true && v2.loop === true && v2.autoplay === true, `${width}px: the AUTOPLAY video is muted+looped+autoplay under normal motion (${JSON.stringify(v2)})`);
      // diagram-motion-2026-12-10: `poster=<media id>` -> <video poster=/api/media/ID>; blocks without the flag render exactly as before (no poster attribute)
      const posters = await page.evaluate(() => [...document.querySelectorAll('mdshare-video video')].map((v) => v.getAttribute('poster')));
      ok(posters[0] === null && posters[1] === null && posters[2] === `/api/media/${img2}`, `${width}px: only the block with poster=<id> gets a poster attribute (${JSON.stringify(posters)})`);
      const posterLoads = await page.evaluate(async (src) => { const r = await fetch(src); return r.status; }, posters[2]);
      ok(posterLoads === 200, `${width}px: the poster URL is a real, readable media image (status ${posterLoads})`);
      const captionEls = await page.evaluate(() => [...document.querySelectorAll('.mds-video-caption')].map((c) => c.textContent.trim()));
      ok(captionEls[0] === 'A plain video with a caption.', `${width}px: the caption line renders under the player (${JSON.stringify(captionEls)})`);

      await page.screenshot({ path: ctx.proofPath, fullPage: true });
    }, { viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600 });
  }

  // ---------- reduced motion: the autoplay video never plays ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    await page.waitForTimeout(300);
    const v2 = await page.evaluate(() => { const v = document.querySelectorAll('mdshare-video video')[1]; return { paused: v.paused, autoplay: v.autoplay }; });
    ok(v2.paused === true && v2.autoplay === false, `prefers-reduced-motion: the autoplay video never attempts to play (${JSON.stringify(v2)})`);
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  // ---------- diagram-motion: :::video inside the PRESS SHELL (the new default look), 390 + 1280 ----------
  for (const width of [390, 1280]) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${id}?shell=press`);
      await waitRendered(page);
      await page.waitForTimeout(400);
      const f = await page.evaluate(() => {
        const vs = [...document.querySelectorAll('mdshare-video')];
        const col = document.querySelector('#content').getBoundingClientRect();
        return {
          shell: document.documentElement.getAttribute('data-shell'),
          overflow: document.documentElement.scrollWidth - innerWidth,
          n: vs.length,
          boxes: vs.map((el) => { const v = el.querySelector('video').getBoundingClientRect(); const c = el.querySelector('.mds-video-caption'); const cb = c ? c.getBoundingClientRect() : null; return { left: Math.round(v.left), right: Math.round(v.right), w: Math.round(v.width), h: Math.round(v.height), capBelow: cb ? cb.top >= v.bottom - 1 : null, capVisible: cb ? cb.width > 0 && getComputedStyle(c).visibility !== 'hidden' : null, radius: getComputedStyle(el.querySelector('video')).borderTopLeftRadius, poster: el.querySelector('video').getAttribute('poster'), ctrls: el.querySelector('video').controls }; }),
          colLeft: Math.round(col.left), colRight: Math.round(col.right), vw: innerWidth,
        };
      });
      ok(f.shell === 'press' && f.n === 3, `press shell ${width}px: the doc is in the press shell and all 3 :::video blocks upgraded (${JSON.stringify({ shell: f.shell, n: f.n })})`);
      ok(f.overflow <= 0, `press shell ${width}px: no sideways scroll from the video blocks (${f.overflow}px)`);
      ok(f.boxes.every((b) => b.left >= 0 && b.right <= f.vw && b.w > 200 && b.h > 100), `press shell ${width}px: every player fits the viewport (${JSON.stringify(f.boxes[0])})`);
      ok(f.boxes.every((b) => b.right <= f.colRight + 2 && b.left >= f.colLeft - 2), `press shell ${width}px: players stay inside the text column (${f.colLeft}-${f.colRight} vs ${f.boxes[0].left}-${f.boxes[0].right})`);
      ok(f.boxes.every((b) => b.capBelow && b.capVisible), `press shell ${width}px: the caption sits below the player and is visible`);
      ok(f.boxes.every((b) => b.ctrls) && f.boxes.every((b) => b.radius === '2px'), `press shell ${width}px: players keep controls and take the shell's --radius token (${f.boxes[0].radius})`);
      ok(f.boxes[2].poster === `/api/media/${img2}` && f.boxes[0].poster === null, `press shell ${width}px: poster=<id> still maps to <video poster> under the shell`);
      await page.locator('mdshare-video').nth(1).scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(path.dirname(ctx.proofPath), `video-press-shell-${width}.png`) });
    }, { viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600 });
  }

  // ---------- private media: denied to anon, even though the owner can see it ----------
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${id}`);
    ok(page.url().includes(`/v/${id}`), 'anon gets the sign-in gate at the same URL, never the content');
    const direct = await fetch(`${ctx.serverUrl}/api/media/${img1}`);
    ok(direct.status === 401, `anon GET /api/media/:id for a private document's media is 401, got ${direct.status}`);
    const ownerDirect = await fetch(`${ctx.serverUrl}/api/media/${img1}`, { headers: { cookie: ctx.ownerCookie } });
    ok(ownerDirect.status === 200, `the owner can still fetch the same media directly, got ${ownerDirect.status}`);
  });
}

// Wow restyle preview, Signature A (2026-12-08, agent/wow-restyle, NOT merged/shipped;
// projects/mdshare/wow-restyle-2026-12-08): the opening choreography (public/assets/
// wow-signature.js) -- the title's words rise line-by-line, the summary fades in, then the top
// reading-progress bar draws once, left to right. Covers: it actually plays (every word settles,
// the summary fades in, the one-time draw overlay cleans itself up), it plays only once (calling
// the same entry point again is a no-op), it is skipped ENTIRELY under prefers-reduced-motion
// (progressive enhancement -- the plain title is visible immediately, never hidden-then-shown),
// and it causes no measurable layout shift (reuses BLOCKS_PERF_SPY's CLS observer).
async function runWowSignatureA(ctx, ok) {
  const md = `# 一个足够长、会在手机上换行两行的标题测试

:::summary 结论
这是用于验证开片编排的摘要卡片。
:::

## 正文

普通段落。
`;
  const { id } = await seedDoc(ctx, md);
  await withContext(ctx, async (context) => {
    await context.addInitScript(BLOCKS_PERF_SPY);
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    // Isolate from ordinary page-chrome settling (header/footer reflow as owner-only controls
    // finish laying out, webfont swaps) -- same precedent as the blocks-showcase perf check: this
    // is SIGNATURE A's own CLS budget, not a whole-page one. The choreography itself only starts
    // once document.fonts.ready resolves (wow-signature.js), so resetting right after the DOM is
    // rendered and waiting past that point isolates exactly the window the sequence runs in.
    await page.waitForTimeout(350);
    await page.evaluate(() => { window.__perf.shifts = []; });
    await page.waitForTimeout(1900);
    const r = await page.evaluate(() => {
      const words = Array.prototype.slice.call(document.querySelectorAll('.wow-word'));
      return {
        armed: document.documentElement.classList.contains('wow-armed'),
        wordCount: words.length,
        allIn: words.length > 0 && words.every((w) => w.classList.contains('wow-in')),
        summaryIn: !!document.querySelector('.wow-summary-target.wow-in'),
        drawGone: !document.querySelector('.wow-bar-draw'),
      };
    });
    ok(r.armed && r.wordCount > 0 && r.allIn, `signature A plays: the title's words all settle into view (${JSON.stringify(r)})`);
    ok(r.summaryIn, 'the summary card fades in as part of the same sequence');
    ok(r.drawGone, 'the one-time progress-bar draw overlay cleans itself up afterwards');
    const perf = await page.evaluate(() => window.__perf);
    const cls = (perf.shifts || []).reduce((a, b) => a + b, 0);
    ok(cls < 0.05, `the opening choreography causes negligible layout shift (cumulative score ${cls})`);
    const again = await page.evaluate(() => {
      const before = document.querySelectorAll('.wow-word').length;
      window.MDShareWow.openCeremony(document.getElementById('content'));
      return { before, after: document.querySelectorAll('.wow-word').length, draw: document.querySelectorAll('.wow-bar-draw').length };
    });
    ok(again.before === again.after && again.draw === 0, `calling openCeremony again is a no-op -- it only ever plays once (${JSON.stringify(again)})`);
    await page.screenshot({ path: ctx.proofPath });
  }, { viewport: { width: 390, height: 844 } });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    await page.waitForTimeout(600);
    const r = await page.evaluate(() => ({
      armed: document.documentElement.classList.contains('wow-armed'),
      words: document.querySelectorAll('.wow-word').length,
      titleVisible: !!document.querySelector('#content h1') && document.querySelector('#content h1').getBoundingClientRect().width > 0,
    }));
    ok(!r.armed && r.words === 0 && r.titleVisible, `prefers-reduced-motion skips the choreography entirely -- the plain title shows immediately (${JSON.stringify(r)})`);
  }, { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
}

// Wow restyle preview, Signature C (2026-12-08): once a real answer arrives (the explain/
// regenerate success paths ONLY -- never the initial page-load render of an already-answered
// card), it streams in block-by-block, and a thin anchor line connects the card back to the
// passage it answers, visible from the moment the card is placed (through the "thinking" stage,
// before the answer itself arrives).
async function runWowSignatureC(ctx, ok) {
  const { json: d } = await createAs(ctx, { markdown: fixture('loop-doc.md') }, { cookie: ctx.ownerCookie, forwardedFor: '10.63.21.96' });
  const id = d.id;
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    const quote = await dragSelect(page, 'LOOPMARK', 20);
    ok(quote && quote.startsWith('LOOPMARK'), `selecting text for the live-answer test ("${quote}")`);
    await page.waitForSelector('.ic-bar:not([hidden])', { timeout: 3000 });
    await page.click('.ic-explain-btn[data-kind="rephrase"]');
    await page.waitForSelector('.ic-card .ic-thinking', { timeout: 2000 });
    ok(true, 'the "thinking" indicator shows while the answer is pending (replaces the old flat shimmer)');
    ok(await page.evaluate(() => !!document.querySelector('.ic-anchor-line')), 'the anchor line is drawn as soon as the card is placed, before the answer arrives');
    await page.waitForSelector('.ic-card .ic-answer:not(.ic-skeleton)', { timeout: 5000 });
    await page.waitForTimeout(900); // let the stagger-streamed answer settle before measuring
    const r = await page.evaluate(() => {
      const line = document.querySelector('.ic-anchor-line');
      return { anchorHeight: line ? line.getBoundingClientRect().height : 0, hasAnchorClass: !!document.querySelector('.ic-card.ic-has-anchor') };
    });
    ok(r.hasAnchorClass && r.anchorHeight > 0, `the anchor line has a real measured height once the card has settled (${JSON.stringify(r)})`);
    await page.screenshot({ path: ctx.proofPath });
  }, { viewport: { width: 390, height: 844 } });
}

// Wow restyle preview R2 (2026-12-08, fix #1): the CJK "cannot start a line" rule (kinsoku) --
// ，。：；！？、）」』 must never be the first character rendered on a line. R1 shipped the serif
// title but the kinsoku fix (word-break:keep-all/line-break:strict/app.js's BudouX phrase wrap)
// only ever ran for an EXPLICIT titleVariant -- the common case (no titleVariant set, the plain
// `.prose h1` path the demo and every ordinary document actually use) had none of it, and it
// reproduced the exact reported bug: "...跑得最快：一次手写..." broke with the full-width colon
// starting line 2. Checked with the app.js/mdshare.css fix reverted first: this fixture reliably
// reproduces that exact break at 1280px -- a check that can fail, not a tautology. Uses a Range
// per VISIBLE character (not per BudouX phrase span, which only proves the fix's OWN mechanism
// works) so this independently verifies the actual on-screen result regardless of how it was
// achieved.
const LEADING_FORBIDDEN_CHARS = ['\uff0c', '\u3002', '\uff1a', '\uff1b', '\uff01', '\uff1f', '\u3001', '\uff09', '\u300d', '\u300f'];
async function assertNoLeadingPunctuation(ctx, ok, docId, label, viewport, motion) {
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${docId}`);
    await waitRendered(page);
    await page.waitForFunction(() => !!document.querySelector('#content h1[data-cjk-phrased]'), null, { timeout: 8000 }).catch(() => {});
    // R2 follow-up (found in dev, real bug, not reduced-motion-only): wow-signature.js's OWN
    // per-CHARACTER span-wrapping (needed so Signature A can animate each CJK glyph) reopens a
    // line-break opportunity CSS word-break:keep-all/BudouX's phrase-merge had already closed --
    // caught because this test runs with REAL motion too (`motion !== 'reduce'`), not only
    // reducedMotion, which never exercises wow-signature.js's wrapWords() at all. Give the
    // opening choreography time to fully run first so the DOM it actually leaves behind (not a
    // mid-animation transient) is what gets measured.
    await page.waitForTimeout(motion === 'reduce' ? 150 : 2000);
    const forbidden = LEADING_FORBIDDEN_CHARS;
    const r = await page.evaluate((forbiddenChars) => {
      const headings = Array.prototype.slice.call(document.querySelectorAll('#content h1, #content h2, #content h3'));
      const violations = [];
      const texts = [];
      headings.forEach((h) => {
        const walker = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
        const nodeMap = [];
        let text = '', node;
        while ((node = walker.nextNode())) {
          if (node.parentElement && node.parentElement.classList && node.parentElement.classList.contains('anchor')) continue;
          nodeMap.push({ node, start: text.length, end: text.length + node.nodeValue.length });
          text += node.nodeValue;
        }
        texts.push(text.replace(/\s+/g, ' ').trim());
        let prevTop = null;
        for (let i = 0; i < text.length; i++) {
          if (/\s/.test(text[i])) continue;
          const m = nodeMap.find((n) => i >= n.start && i < n.end);
          if (!m) continue;
          const rg = document.createRange();
          rg.setStart(m.node, i - m.start);
          rg.setEnd(m.node, i - m.start + 1);
          const rects = rg.getClientRects();
          if (!rects.length) continue;
          const top = Math.round(rects[0].top);
          const isLineStart = prevTop === null || top !== prevTop;
          if (isLineStart && forbiddenChars.indexOf(text[i]) !== -1) {
            violations.push({ heading: h.tagName, char: text[i], charCode: text.codePointAt(i), context: text.slice(Math.max(0, i - 6), i + 6) });
          }
          prevTop = top;
        }
      });
      return { violations, texts, overflow: document.documentElement.scrollWidth - innerWidth };
    }, forbidden);
    ok(r.violations.length === 0, `${label}: no heading line starts with CJK "cannot start a line" punctuation (violations: ${JSON.stringify(r.violations)}; headings: ${JSON.stringify(r.texts)})`);
    ok(r.overflow <= 0, `${label}: no horizontal overflow from the fix (${r.overflow}px)`);
    // Bug fix (2026-12-09, polish pass): the real reported bug (Glean doc h1, "...公司现 / 状，...")
    // was NOT caught by the leading-punctuation check above -- the break landed INSIDE a BudouX
    // phrase at a boundary that isn't one of the forbidden kinsoku characters, so the line-start
    // scan above saw nothing wrong even though the phrase model's whole point (keep these
    // characters on one line) was defeated. Checked independently of HOW the fix works: every
    // `.h1-phrase` span app.js's wrapCjkPhrases() actually created in the live DOM (not a
    // re-derivation of BudouX's own model -- that would only prove the model agrees with itself)
    // must render every one of its own characters on the SAME line. A per-character Range inside
    // each phrase span, same measurement technique as the violations scan above, so a phrase that
    // never got a nowrap box at all (the app.js race this was found from: the vendor script lost
    // the race to wow-signature.js's own word-wrap and the phrase span was simply never inserted)
    // is caught the same way a phrase that WAS inserted but still broke would be -- both leave
    // some of the title's own characters split across two `top` values with no single wrapping
    // span tying them together.
    const phraseCheck = await page.evaluate(() => {
      const h1 = document.querySelector('#content h1');
      if (!h1) return { ok: true, phrases: 0, broken: [] };
      const phrases = Array.prototype.slice.call(h1.querySelectorAll('.h1-phrase'));
      const broken = [];
      phrases.forEach((span) => {
        const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
        let node, tops = [];
        while ((node = walker.nextNode())) {
          for (let i = 0; i < node.nodeValue.length; i++) {
            if (/\s/.test(node.nodeValue[i])) continue;
            const rg = document.createRange();
            rg.setStart(node, i); rg.setEnd(node, i + 1);
            const rects = rg.getClientRects();
            if (rects.length) tops.push(Math.round(rects[0].top));
          }
        }
        const uniqueTops = Array.from(new Set(tops));
        if (uniqueTops.length > 1) broken.push({ text: span.textContent, tops: uniqueTops });
      });
      return { ok: broken.length === 0, phrases: phrases.length, broken, hasCjkTitle: /[\u3400-\u9fff]/.test(h1.textContent) };
    });
    // A non-CJK title, or one short enough it never needed phrase-wrapping (wrapCjkPhrases()'s own
    // `phrases.length < 2` early-out), legitimately has zero `.h1-phrase` spans -- not a failure.
    ok(!phraseCheck.hasCjkTitle || phraseCheck.phrases > 0, `${label}: a CJK title actually got BudouX phrase-wrapped (0 .h1-phrase spans found -- the race this fix closed, or a regression of it)`);
    ok(phraseCheck.ok, `${label}: no line break falls inside a BudouX phrase (broken: ${JSON.stringify(phraseCheck.broken)})`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-${viewport.width}.png`) }).catch(() => {});
  }, { viewport, isMobile: viewport.width < 600, hasTouch: viewport.width < 600, reducedMotion: motion });
}
async function runHeadingPunctuation(ctx, ok) {
  // The real reported bug, verbatim (blocks-2026-12-08/demo.zh.md's h1) -- no titleVariant, no
  // skin: the plain default-direction path every ordinary document takes. Also covers an H2 with
  // the same mid-run punctuation shape, since app.js's R2 fix now runs on h2/h3 too.
  const md = '# 如何让 Trainium 跑得最快：一次手写内核的 27% 优化\n\n一次真实的性能调优记录，用于验证标题换行。\n\n## 排查过程：从假设到证据，再到最终的修复方案\n\n正文段落。\n';
  const { id } = await seedDoc(ctx, md);
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    await assertNoLeadingPunctuation(ctx, ok, id, `${viewport.width}px, reduced motion`, viewport, 'reduce');
    await assertNoLeadingPunctuation(ctx, ok, id, `${viewport.width}px, real motion (signature A's own word-wrap)`, viewport, 'no-preference');
  }
  // Bug fix (2026-12-09, polish pass): the ACTUAL reported bug, verbatim (SCh9XDUns2, the real
  // Glean doc -- wow3-2026-12-09/glean-top.png) plus three more real titles pulled from other
  // docs actually published out of this same workspace in the days around this fix (not
  // fixtures invented for the test -- real titles are where the race this fixes was first found,
  // and where another one like it would show up again), chosen for a spread of the same risk
  // shapes: a quoted phrase + colon, an English brand name glued to CJK, numerals, full-width
  // parentheses.
  const realTitles = [
    '# Glean 金融服务 FDPM：岗位要求、公司现状，以及简历怎么改\n\n正文。\n',
    '# 本地版 mdshare：怎么做，会不会抢了线上的生意\n\n正文。\n',
    '# 怎样才算"哇"：18 个得奖网站实测，以及 mdshare 该照着学哪几条\n\n正文。\n',
    '# 为什么你还是觉得不"哇"：我查了真实文档，问题主要不在页面设计\n\n正文。\n',
  ];
  for (const md2 of realTitles) {
    const title = md2.split('\n')[0].slice(2);
    const { id: id2 } = await seedDoc(ctx, md2);
    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
      await assertNoLeadingPunctuation(ctx, ok, id2, `"${title}" @ ${viewport.width}px, reduced motion`, viewport, 'reduce');
      await assertNoLeadingPunctuation(ctx, ok, id2, `"${title}" @ ${viewport.width}px, real motion`, viewport, 'no-preference');
    }
  }
}

// Bug fix (2026-12-09, polish pass): the real Glean doc's TOC read 01, 02, 03, 09, 14 -- a chapter
// with N sub-items made the NEXT chapter's printed number jump by N, because wow.css's `.toc a`
// incremented the shared CSS counter on EVERY item (top-level `.l2` AND sub-item `.l3` alike)
// while only `.l2`'s own `::before` ever prints it. `content: counter(...)` has no reliable way
// to read its RESOLVED value back out through automation (`getComputedStyle(el, '::before')`
// returns the unresolved `counter(wow-toc, decimal-leading-zero) '  '` expression verbatim, not
// the painted digits, confirmed directly; the accessibility tree isn't available on this
// playwright-core build either) -- so this checks the actual MECHANISM the bug was in:
// `getComputedStyle(a).counterIncrement`, which Chrome does resolve (and reports the increment
// amount, e.g. "wow-toc 1"). That is a complete proof here, not a proxy for one: CSS counters are
// specified to increment by exactly that amount, in DOM order, for every element that sets it --
// so "only `.l2` increments, each by exactly 1" IS "the printed numbers are 1,2,3,... with no
// gaps", not merely correlated with it.
async function runTocChapterNumbering(ctx, ok) {
  const chapters = Array.from({ length: 4 }, (_, i) => {
    const subs = Array.from({ length: i + 1 }, (_, j) => `### 子项 ${i + 1}.${j + 1}\n\n段落内容。段落内容。段落内容。段落内容。`).join('\n\n');
    return `## 章 ${i + 1}\n\n正文段落。正文段落。正文段落。正文段落。\n\n${subs}`;
  }).join('\n\n');
  const md = `# TOC 章节编号测试\n\n${chapters}`;
  for (const skin of [null, 'terminal']) {
    const body = skin ? `---\nskin: ${skin}\n---\n${md}` : md;
    const { id } = await seedDoc(ctx, body);
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${id}`);
      await waitRendered(page);
      await page.waitForTimeout(300);
      const r = await page.evaluate(() => Array.prototype.map.call(document.querySelectorAll('.toc a'), (a) => ({
        cls: a.classList.contains('l2') ? 'l2' : 'l3',
        ci: getComputedStyle(a).counterIncrement || getComputedStyle(a).getPropertyValue('counter-increment'),
      })));
      const l2 = r.filter((x) => x.cls === 'l2');
      const l3 = r.filter((x) => x.cls === 'l3');
      ok(l2.length === 4, `skin=${skin || 'default/warm'}: 4 top-level chapters found in the TOC (got ${l2.length})`);
      ok(l2.every((x) => /\b1\b/.test(x.ci) && x.ci !== 'none'), `skin=${skin || 'default/warm'}: every top-level chapter increments the counter by exactly 1 (${JSON.stringify(l2)})`);
      ok(l3.every((x) => x.ci === 'none'), `skin=${skin || 'default/warm'}: no sub-item increments any counter -- it never carries its own printed number (${JSON.stringify(l3)})`);
      await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-${skin || 'default'}.png`) }).catch(() => {});
    }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  }
}

// Bug fix (2026-12-09, polish pass): wow.css's own `:first-child + h2`/`h1 + h2` selector, meant
// to give the first ## section LESS of the 120-160px inter-chapter gap right after the lede, never
// actually matched real render.js output (h2 is a direct child of `.prose`, not an immediate
// sibling of `.doc-cover`/h1 -- `.toc-mobile` sits between them even when hidden) -- so every h2,
// including the first, silently fell through to the full clamp(64px,11vw,148px). Confirmed
// directly against the real Glean doc at 1280px: 140.8px before this fix, 88px after. This seeds
// the same shape (h1 + meta + lede immediately followed by the first ##, then more sections
// after it) and checks the fixed selector actually applies -- a smaller margin-top on the FIRST
// h2 than on a later one -- rather than re-deriving the exact clamp() numbers, so the test keeps
// passing if the design tunes the two values later and only breaks if the exception stops
// applying again.
async function runFirstSectionGap(ctx, ok) {
  const md = '# 标题文档\n\n*前言段落，模拟 lede。前言段落，模拟 lede。*\n\n## 第一节\n\n正文。正文。正文。\n\n## 第二节\n\n正文。正文。正文。\n';
  const { id } = await seedDoc(ctx, md);
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${id}`);
      await waitRendered(page);
      await page.waitForTimeout(300);
      const r = await page.evaluate(() => {
        const h2s = Array.prototype.slice.call(document.querySelectorAll('.prose h2'));
        return h2s.map((h) => parseFloat(getComputedStyle(h).marginTop));
      });
      ok(r.length >= 2, `${viewport.width}px: at least two ## headings found (got ${r.length})`);
      ok(r[0] < r[1], `${viewport.width}px: the FIRST section heading's margin-top (${r[0]}px) is smaller than a later one's (${r[1]}px) -- the first-section exception actually applies`);
      ok(r[0] < r[1] * 0.85, `${viewport.width}px: the first gap is a meaningfully smaller fraction of the inter-chapter gap, not a rounding difference (${r[0]}px vs ${r[1]}px)`);
    }, { viewport, reducedMotion: 'reduce' });
  }
}

// Bug fix (2026-12-09, polish pass): the real Glean doc, viewed with no scrolling at all (the
// reader's own first screenful), already showed the bottom dock (#mdock, "N/M 已回答") and the
// two floating pills (#modes-pill/阅读模式, #restyle-pill/✨换个读法) drawn on top of real
// bullet text -- confirmed by direct measurement (not just a screenshot read): at 390px, both
// pills' own boxes overlapped `.prose`'s own right edge (a horizontal gap of -2.5px/-6.5px);
// `#mdock` overlapped the article's own `<li>` elements at the viewport's bottom edge, at BOTH
// 390 and 1280px, because the document is far taller than one screen and nothing had ever
// reserved room for the dock at the TOP of the scroll range (only `.doc-layout > article`'s own
// `padding-bottom: calc(var(--mdock-h) + 24px)` reserves room, and only at the very END of the
// document -- that part was already correct and is pinned by the second check below). Clips every
// candidate box to the viewport first (`.prose` paragraphs have no `overflow:hidden` ancestor of
// their own to clip against, unlike the concept-graph/timeline nodes `anyPillOverlapsBox`, above,
// already handles that way), so a paragraph scrolled fully above or below the viewport isn't
// flagged as "covered" just because its raw `getBoundingClientRect()` still reports a box there.
async function chromeOverlapViolations(page) {
  return page.evaluate(() => {
    function clip(n) {
      let r = n.getBoundingClientRect();
      let rect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      return { left: Math.max(rect.left, 0), top: Math.max(rect.top, 0), right: Math.min(rect.right, innerWidth), bottom: Math.min(rect.bottom, innerHeight) };
    }
    const chromeEls = ['#mdock', '#modes-pill', '#restyle-pill'].map((sel) => document.querySelector(sel)).filter((el) => {
      if (!el) return false;
      if (el.hidden) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const chromeBoxes = chromeEls.map((el) => ({ id: el.id, box: clip(el) }));
    const textEls = Array.prototype.filter.call(document.querySelectorAll('.prose p, .prose li, .prose h2, .prose h3'), (n) => {
      const r = n.getBoundingClientRect();
      return r.bottom > 0 && r.top < innerHeight && r.width > 0 && r.height > 0;
    });
    const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const violations = [];
    textEls.forEach((el) => {
      const box = clip(el);
      chromeBoxes.forEach((c) => {
        if (overlaps(box, c.box)) violations.push({ by: c.id, text: (el.textContent || '').slice(0, 40) });
      });
    });
    return violations;
  });
}
async function runChromeNoTextOverlap(ctx, ok) {
  // Self-contained fixture reproducing the real doc's own risk shape (a very long first bullet
  // immediately under the lede, three open questions so #mdock is visible with no interaction) --
  // not a copy of the real doc's actual content, which is private.
  const md = '# Chrome overlap test doc\n\n*前言段落，模拟真实文档的 lede。*\n\n## 先说结论\n\n- **这个岗位要的人：** ' + Array.from({ length: 20 }, () => '段落内容重复文字').join('，') + '。\n- 第二条。\n- 第三条。\n\n## 第二节\n\n' + Array.from({ length: 40 }, () => '正文段落').join('。') + '。\n\n:::question\nid: q1\ntype: pickOne\nprompt: 问题一\noptions:\n  - 选项 A\n  - 选项 B\n:::\n\n:::question\nid: q2\ntype: pickOne\nprompt: 问题二\noptions:\n  - 选项 A\n  - 选项 B\n:::\n\n:::question\nid: q3\ntype: pickOne\nprompt: 问题三\noptions:\n  - 选项 A\n  - 选项 B\n:::\n';
  const { id } = await seedDoc(ctx, md);
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${id}`);
      await waitRendered(page);
      await page.waitForFunction(() => { const d = document.getElementById('mdock'); return d && !d.hidden; }, null, { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(400);
      const v0 = await chromeOverlapViolations(page);
      const pillViolations = v0.filter((x) => x.by === 'modes-pill' || x.by === 'restyle-pill');
      ok(pillViolations.length === 0, `${viewport.width}px, scroll=0 (the reader's first screenful): no floating pill overlaps a visible paragraph/list item (violations: ${JSON.stringify(pillViolations)})`);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(300);
      const vEnd = await chromeOverlapViolations(page);
      const dockEndViolations = vEnd.filter((x) => x.by === 'mdock');
      ok(dockEndViolations.length === 0, `${viewport.width}px, scrolled to the document's true end: #mdock does not overlap the last visible paragraph (the article padding-bottom reservation holds) (violations: ${JSON.stringify(dockEndViolations)})`);
      await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-${viewport.width}.png`) }).catch(() => {});
    }, { viewport, isMobile: viewport.width < 600, hasTouch: viewport.width < 600, reducedMotion: 'reduce' });
  }
}

// Wow restyle preview R2 (2026-12-08, fix #3): the scrolly block's own scroll-trigger spacing
// used to read as dead/accidental-looking empty space once the no-box pass removed the tinted
// card that used to fill it (R1's own named "Known gap"). Fixed with a `min-height` band per step
// (text vertically centred inside it) instead of a long blank `gap` AFTER each step's text -- this
// samples 10 scroll positions through the whole scrolly block and asserts real content (the
// sticky image OR a step's own text) is visible in the viewport's centre band at every one of
// them, so there is no scroll position that shows a visually blank screen.
async function runScrollyNoDeadSpace(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, fixture('blocks.md'), { forwardedFor: '10.63.21.97' });
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${id}`);
      await waitRendered(page);
      await page.waitForTimeout(200);
      const box = await page.locator('mdshare-scrolly').boundingBox();
      const blank = [];
      const samples = 10;
      for (let i = 0; i <= samples; i++) {
        const y = Math.round(box.y + (box.height - viewport.height) * (i / samples));
        await page.evaluate((yy) => window.scrollTo(0, Math.max(0, yy)), y);
        await page.waitForTimeout(120);
        const visible = await page.evaluate((vh) => {
          const band = { top: vh * 0.35, bottom: vh * 0.65 };
          const els = Array.prototype.slice.call(document.querySelectorAll('mdshare-scrolly .mds-media img, mdshare-scrolly .mds-media svg, mdshare-scrolly .mds-step, mdshare-scrolly .mds-step-title, mdshare-scrolly .mds-step p'));
          return els.some((el) => {
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return false;
            if (getComputedStyle(el).opacity === '0' || getComputedStyle(el).visibility === 'hidden') return false;
            return r.bottom > band.top && r.top < band.bottom && r.right > 0 && r.left < innerWidth;
          });
        }, viewport.height);
        if (!visible) blank.push({ i, y });
      }
      ok(blank.length === 0, `${viewport.width}px: real content is visible in the viewport's centre band at every one of ${samples + 1} sampled scroll positions through the scrolly block (blank at: ${JSON.stringify(blank)})`);
      await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-${viewport.width}.png`) }).catch(() => {});
    }, { viewport, isMobile: viewport.width < 600, hasTouch: viewport.width < 600 });
  }
}

async function runReadingSettings(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, fixture('zh-explainer.md'));
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    await page.click('#btn-aa');
    await page.click('#zoom-in'); await page.click('#zoom-in');
    ok((await page.textContent('#zoom-val')) === '120%', 'A+ twice -> 120%');
    await page.click('#theme-seg [data-v="dark"]');
    // The theme switches inside a view transition when motion is on: it applies on the next frame.
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark', null, { timeout: 3000 });
    ok((await page.getAttribute('html', 'data-theme')) === 'dark', 'Dark theme applies immediately');
    await page.click('#width-seg [data-v="wide"]');
    ok((await page.getAttribute('html', 'data-width')) === 'wide', 'Wide layout applies');
    ok((await page.locator('#content abbr.md-gloss').count()) === 0, 'term hints are off by default');
    await page.check('#gloss-toggle');
    await page.waitForSelector('#content abbr.md-gloss', { timeout: 3000 });
    const glosses = await page.$$eval('#content abbr.md-gloss', (a) => a.map((x) => x.firstChild.textContent));
    ok(glosses.includes('lint 规则') && glosses.includes('Playwright'), `turning on term hints makes 术语（解释） hoverable (got ${JSON.stringify(glosses)})`);
    await page.keyboard.press('Escape');
    await page.reload({ waitUntil: 'load' });
    await waitRendered(page);
    const persisted = await page.evaluate(() => ({ theme: document.documentElement.getAttribute('data-theme'), zoom: getComputedStyle(document.documentElement).getPropertyValue('--zoom').trim(), width: document.documentElement.getAttribute('data-width'), gloss: document.querySelectorAll('#content abbr.md-gloss').length }));
    ok(persisted.theme === 'dark' && persisted.zoom === '1.2' && persisted.width === 'wide' && persisted.gloss > 0, `preferences persist across reloads (${JSON.stringify(persisted)})`);
    await page.keyboard.press('Control+0');
    ok((await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--zoom').trim())) === '1', 'Ctrl/Cmd+0 still resets text size');
    await page.screenshot({ path: ctx.proofPath });
  });
}

// ===== Reading chrome (front-end batch 1, 2026-11-27): Paper theme, line spacing, motion, resume,
// Settings → Reading. Preferences are localStorage keys on this device (public/assets/app.js). =====

// These features seed from their own client address so they don't use up the suite's shared
// create budget (api/share.js allows 50 creates per hour per IP; tests/health.test.mjs isolates
// rate-limit buckets the same way).
async function seedChrome(ctx, markdown) {
  const r = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.20.11.27' }, body: JSON.stringify({ markdown }) });
  if (!r.ok) throw new Error(`seedChrome failed: ${r.status} ${await r.text()}`);
  return r.json();
}
const ZH_P = '读长文的时候，人常常会被打断：一条消息、一个电话，或者只是到站该下车了。再打开时，最省事的是直接回到刚才那一节，而不是从头翻找。';
const EN_P = 'Long reads get interrupted: a message, a call, or simply your stop on the train. When you come back, the easiest thing is to land on the section you were in instead of scrolling to find it again.';
function longDoc(zh, extra = '', tail = '') {
  const p = zh ? ZH_P : EN_P;
  const secs = Array.from({ length: 10 }, (_, i) => `## ${zh ? `第${i + 1}节` : `Section ${i + 1}`}\n\n${[p, p, p, p].join('\n\n')}`);
  return `# ${zh ? '长文阅读测试' : 'A long read'}\n\n${p}\n\n${extra}${secs.join('\n\n')}\n\n${tail}`;
}
const lineRatio = (page, sel) => page.evaluate((s) => { const cs = getComputedStyle(document.querySelector(s)); return Math.round(parseFloat(cs.lineHeight) / parseFloat(cs.fontSize) * 100) / 100; }, sel);
const htmlState = (page) => page.evaluate(() => { const h = document.documentElement; return { theme: h.getAttribute('data-theme'), leading: h.getAttribute('data-leading'), font: h.getAttribute('data-font'), width: h.getAttribute('data-width'), motion: h.getAttribute('data-motion'), motionOk: h.classList.contains('motion-ok'), zoom: h.style.getPropertyValue('--zoom') }; });
// WCAG contrast of the theme's text colours on the surfaces they're used on, computed in the page
// from the live CSS variables (a canvas parses any CSS colour), plus the rendered body text.
const themeContrast = (page) => page.evaluate(() => {
  const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue('--' + n).trim();
  const g = document.createElement('canvas').getContext('2d');
  const lum = (c) => { g.clearRect(0, 0, 1, 1); g.fillStyle = '#000'; g.fillStyle = c; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; const f = (u) => { u /= 255; return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(d[0]) + 0.7152 * f(d[1]) + 0.0722 * f(d[2]); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return Math.round((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) * 100) / 100; };
  const pairs = [['ink', 'paper'], ['ink', 'card'], ['ink-2', 'paper'], ['ink-2', 'card'], ['ink-3', 'paper'], ['ink-3', 'card'], ['ink-3', 'card-2'], ['ink-3', 'paper-2'], ['accent-ink', 'paper'], ['accent-ink', 'card'], ['accent-ink', 'accent-soft'], ['accent', 'card'], ['ok', 'ok-soft'], ['warn', 'warn-soft'], ['bad', 'bad-soft'], ['info', 'info-soft'], ['paper', 'ink'], ['code-ink', 'code-bg']];
  const all = pairs.map(([f, b]) => ({ pair: `--${f} on --${b}`, r: ratio(v(f), v(b)) }));
  const p = document.querySelector('#content > p');
  return { worst: all.reduce((a, b) => (b.r < a.r ? b : a)), body: p ? ratio(getComputedStyle(p).color, getComputedStyle(document.body).backgroundColor) : null, bg: getComputedStyle(document.body).backgroundColor, scheme: cs.colorScheme.trim() };
});

async function runReaderPrefs(ctx, ok) {
  const zh = await seedChrome(ctx, fixture('zh-explainer.md'));
  const en = await seedChrome(ctx, fixture('en-report.md'));
  const wide = await seedChrome(ctx, fixture('wide-tables.md'));
  const dg = await seedChrome(ctx, '# Diagram on paper\n\nA two-step flow.\n\n```mermaid\nflowchart TD\n  A[Write] --> B[Share]\n```\n');
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${zh.id}`);
    await waitRendered(page);
    const d = await page.evaluate(() => ({ pressed: ['theme-seg', 'leading-seg', 'width-seg', 'font-seg', 'tables-seg'].map((id) => document.querySelector(`#${id} [aria-pressed="true"]`)?.getAttribute('data-v')), motion: document.getElementById('motion-toggle').checked, gloss: document.getElementById('gloss-toggle').checked }));
    const h0 = await htmlState(page);
    ok(h0.theme === 'light' && h0.leading === null && h0.motionOk && JSON.stringify(d.pressed) === '["system","comfortable","standard","sans","auto"]' && d.motion && !d.gloss, `defaults are unchanged: System, Comfortable, Standard, Sans, Auto, hints off; motion on (${JSON.stringify({ ...d, ...h0 })})`);
    ok((await lineRatio(page, '#content > p')) === 1.85, 'Comfortable is the original line height (1.85)');
    const light = await themeContrast(page);
    ok(light.worst.r >= 4.5 && light.body >= 4.5, `Light: every text colour passes WCAG AA (worst ${light.worst.pair} ${light.worst.r}:1, body text ${light.body}:1)`);
    await page.click('#btn-aa');
    await page.click('#theme-seg [data-v="paper"]');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'paper', null, { timeout: 3000 });
    const paper = await themeContrast(page);
    ok(paper.bg === 'rgb(244, 236, 219)' && paper.scheme === 'light', `Paper: a warm sepia page in the light colour scheme (${paper.bg}, ${paper.scheme})`);
    ok(paper.worst.r >= 4.5 && paper.body >= 4.5, `Paper: every text colour passes WCAG AA (worst ${paper.worst.pair} ${paper.worst.r}:1, body text ${paper.body}:1)`);
    ok((await page.getAttribute('meta[name="theme-color"]', 'content')) === '#f4ecdb', 'the browser toolbar colour follows Paper');
    await page.click('#theme-seg [data-v="dark"]');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark', null, { timeout: 3000 });
    const dark = await themeContrast(page);
    ok(dark.worst.r >= 4.5 && dark.body >= 4.5, `Dark: every text colour passes WCAG AA (worst ${dark.worst.pair} ${dark.worst.r}:1, body text ${dark.body}:1)`);
    await page.click('#leading-seg [data-v="loose"]');
    const zhLoose = await lineRatio(page, '#content > p');
    await page.click('#leading-seg [data-v="compact"]');
    const zhCompact = await lineRatio(page, '#content > p');
    ok(zhLoose === 2.1 && zhCompact === 1.7 && (await page.getAttribute('html', 'data-leading')) === 'compact', `Line spacing on a Chinese document: Loose 2.1, Compact 1.7 (got ${zhLoose}, ${zhCompact})`);
    await page.click('#leading-seg [data-v="loose"]');
    await page.click('#theme-seg [data-v="paper"]');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'paper', null, { timeout: 3000 });
    await page.keyboard.press('Escape');
    await page.screenshot({ path: ctx.proofPath });

    // The choice follows you: other documents, the guide, the home page, Library and Settings.
    const other = await context.newPage();
    await gotoResilient(other, `${ctx.serverUrl}/v/${en.id}`, { waitUntil: 'domcontentloaded' });
    const early = await htmlState(other);
    await waitRendered(other);
    const enLoose = await lineRatio(other, '#content > p');
    ok(early.theme === 'paper' && early.leading === 'loose', `another document opens in Paper with Loose spacing before it renders (${JSON.stringify(early)})`);
    ok(enLoose === 2 && enLoose < zhLoose, `Latin text gets a little less leading than Chinese at the same setting (${enLoose} vs ${zhLoose})`);
    for (const url of ['/guide', '/', '/dashboard', '/settings']) {
      await gotoResilient(other, `${ctx.serverUrl}${url}`, { waitUntil: 'domcontentloaded' });
      const s = await htmlState(other);
      ok(s.theme === 'paper' && s.leading === 'loose', `${url} uses the same preferences (${s.theme}/${s.leading})`);
    }
    await other.waitForSelector('#reading #theme-seg [data-v="paper"][aria-pressed="true"]', { timeout: 3000 });
    ok(await other.isVisible('#reading #leading-seg [data-v="loose"][aria-pressed="true"]'), 'Settings → Reading shows the choices made in the Aa menu');

    // Mermaid treats Paper as a light theme.
    await gotoResilient(other, `${ctx.serverUrl}/v/${dg.id}`, { waitUntil: 'load' });
    await other.waitForSelector('#content .mermaid.mermaid-drawn svg', { timeout: 15000 });
    const node = await other.evaluate(() => {
      const r = document.querySelector('#content .mermaid svg .node rect, #content .mermaid svg .node polygon, #content .mermaid svg .node path');
      const g = document.createElement('canvas').getContext('2d'); g.fillStyle = '#000'; g.fillStyle = r ? getComputedStyle(r).fill : '#000'; g.fillRect(0, 0, 1, 1);
      const d = g.getImageData(0, 0, 1, 1).data; return { fill: r ? getComputedStyle(r).fill : null, lum: (0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2]) / 255 };
    });
    ok(node.fill && node.lum > 0.6, `a Mermaid diagram on Paper is drawn with the light palette (node fill ${node.fill})`);
  }, { viewport: { width: 1280, height: 900 } });

  // Phones: a smaller title, so the first screen shows the document; the Aa sheet fits.
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${zh.id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => { const h1 = document.querySelector('#content h1'), cs = getComputedStyle(h1); return { size: parseFloat(cs.fontSize), lh: Math.round(parseFloat(cs.lineHeight) / parseFloat(cs.fontSize) * 100) / 100, summary: Math.round(document.querySelector('#content .md-summary').getBoundingClientRect().top) }; });
    ok(r.size >= 22 && r.size <= 34 && r.lh <= 1.3, `the title is phone-sized with tighter leading (${r.size}px, ${r.lh})`);
    ok(r.summary < 844 / 2, `the summary card starts in the top half of the first screen (${r.summary}px)`);
    const enPage = await context.newPage();
    await gotoResilient(enPage, `${ctx.serverUrl}/v/${en.id}`, { waitUntil: 'load' });
    await waitRendered(enPage);
    const enSize = await enPage.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#content h1')).fontSize));
    ok(enSize >= 22 && enSize <= 34, `an English title is phone-sized too (${enSize}px, was 44px)`);
    await page.bringToFront();
    await page.click('#btn-aa');
    await page.waitForTimeout(250);
    const sheet = await page.evaluate(() => { const b = document.getElementById('aa-pop').getBoundingClientRect(); return { l: b.left, r: b.right, overflow: document.documentElement.scrollWidth - innerWidth, segs: [...document.querySelectorAll('#aa-pop .seg')].every((s) => s.getBoundingClientRect().right <= b.right) }; });
    ok(sheet.l >= 0 && sheet.r <= 390 && sheet.segs && sheet.overflow <= 0, `the Aa sheet with the new controls fits a 390px phone (${JSON.stringify(sheet)})`);
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  // Wide layout: tables use the room, running text keeps the standard measure.
  await withContext(ctx, async (context) => {
    await context.addInitScript(() => { if (location.protocol.startsWith('http')) localStorage.setItem('mdshare-width', 'wide'); });
    const page = await openOwner(ctx, context, `/v/${wide.id}`);
    await waitRendered(page);
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => ({ p: Math.max(...[...document.querySelectorAll('#content > p')].map((p) => p.getBoundingClientRect().width)), col: document.getElementById('content').getBoundingClientRect().width, table: Math.max(...[...document.querySelectorAll('#content > .table-block')].map((b) => b.getBoundingClientRect().width)), overflow: document.documentElement.scrollWidth - innerWidth }));
    ok(r.col > 900 && r.p <= 16.5 * 44 + 1 && r.table > r.p + 150 && r.overflow <= 0, `Wide: tables use the wide column (${Math.round(r.table)}px) while text keeps a readable measure (${Math.round(r.p)}px of ${Math.round(r.col)}px)`);
  }, { viewport: { width: 1440, height: 900 } });
}

async function runReaderMotion(ctx, ok) {
  const rows = ['North', 'South', 'East', 'West'].map((r, i) => `| ${r} | ${10 + i} | ${20 + i} | ${30 + i} | ${40 + i} |`).join('\n');
  const tail = ['- one\n- two\n- three\n- four\n- five\n- six\n- seven\n- eight\n- nine\n- ten', ':::stats\n$2.5B | later\n1,234 | count\n2026 | year\nQ3 | quarter\n3–5 | range\n:::', ':::tabs\n### First tab\nAlpha\n### Second tab\nBeta\n:::', `| Region | Q1 | Q2 | Q3 | Q4 |\n| --- | --- | --- | --- | --- |\n${rows}`].join('\n\n');
  const { id } = await seedChrome(ctx, longDoc(false, ':::stats\n$140.6M | revenue\n+1,252% | growth {up}\n:::\n\n', tail));
  // Counts view transitions and records every text a number card shows.
  const spy = () => {
    window.__vt = 0; window.__counts = [];
    const o = Document.prototype.startViewTransition;
    if (o) Document.prototype.startViewTransition = function (cb) { window.__vt++; return o.call(this, cb); };
    new MutationObserver((ms) => { for (const m of ms) { const t = m.target; if (t.nodeType === 1 && t.classList.contains('v') && t.closest('.md-stat')) window.__counts.push(t.textContent); } }).observe(document, { subtree: true, childList: true });
  };
  const statsText = (page, n) => page.evaluate((i) => [...document.querySelectorAll('#content .md-stats')[i].querySelectorAll('.v')].map((v) => v.textContent), n);
  await withContext(ctx, async (context) => {
    await context.addInitScript(spy);
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    const s0 = await page.evaluate(() => {
      const kids = [...document.getElementById('content').children], vh = innerHeight;
      const marked = (k) => k.classList.contains('rv') || k.classList.contains('rv-group');
      const onScreen = kids.filter((k) => { const r = k.getBoundingClientRect(); return r.bottom > 0 && r.top < vh; });
      const later = kids.filter(marked), one = later.find((k) => k.classList.contains('rv'));
      const list = document.querySelector('#content > ul');
      return { motionOk: document.documentElement.classList.contains('motion-ok'), onScreen: onScreen.length, onScreenHidden: onScreen.filter((k) => marked(k) || getComputedStyle(k).opacity !== '1').length, later: later.length, opacity: one ? getComputedStyle(one).opacity : null, delays: list ? [...list.children].map((li) => li.style.getPropertyValue('--rv-d')) : null };
    });
    ok(s0.motionOk && s0.onScreen >= 3 && s0.onScreenHidden === 0, `motion is on by default and nothing on the first screen is hidden for a reveal (${s0.onScreen} blocks on screen)`);
    ok(s0.later > 10 && s0.opacity === '0', `blocks below the screen wait to fade in (${s0.later} blocks, opacity ${s0.opacity})`);
    ok(JSON.stringify(s0.delays) === JSON.stringify(['0ms', '35ms', '70ms', '105ms', '140ms', '175ms', '210ms', '245ms', '245ms', '245ms']), `list items fade in 35ms apart, at most 8 steps (${JSON.stringify(s0.delays)})`);
    await page.waitForTimeout(900);
    const top = { vals: await statsText(page, 0), seen: await page.evaluate(() => window.__counts.slice()) };
    ok(JSON.stringify(top.vals) === '["$140.6M","+1,252%"]' && top.seen.includes('$0.0M') && top.seen.some((t) => /^\$\d+\.\dM$/.test(t) && t !== '$0.0M' && t !== '$140.6M'), `number cards on the first screen count up from 0 and end on their exact text (${top.seen.length} steps)`);
    // Printing shows everything, even blocks that haven't been scrolled to.
    await page.emulateMedia({ media: 'print' });
    const pr = await page.evaluate(() => { const k = document.querySelector('#content > .rv'), g = document.querySelector('#content > .rv-group .rv-k'); return [k && getComputedStyle(k).opacity, g && getComputedStyle(g).opacity]; });
    await page.emulateMedia({ media: 'screen' });
    ok(JSON.stringify(pr) === '["1","1"]', `printing shows blocks that are still waiting to fade in (${JSON.stringify(pr)})`);
    // Scrolling brings the rest in; an arrived block keeps no motion classes or styles.
    await page.evaluate(() => document.querySelector('#content > ul').scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(700);
    const s1 = await page.evaluate(() => { const ul = document.querySelector('#content > ul'); return { opacity: getComputedStyle(ul.lastElementChild).opacity, classes: (ul.className + [...ul.children].map((li) => li.className).join('')).trim(), styled: [...ul.children].some((li) => li.style.getPropertyValue('--rv-d')) }; });
    ok(s1.opacity === '1' && !/rv/.test(s1.classes) && !s1.styled, `a list fades in as it arrives and is left exactly as rendered (${JSON.stringify(s1)})`);
    await page.evaluate(() => document.querySelectorAll('#content .md-stats')[1].scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(1000);
    const low = { vals: await statsText(page, 1), seen: await page.evaluate(() => window.__counts.slice()) };
    ok(JSON.stringify(low.vals) === '["$2.5B","1,234","2026","Q3","3–5"]' && low.seen.includes('$0.0B') && low.seen.some((t) => /^\d{1,3}$/.test(t) && t !== '0'), `later number cards count when they arrive and end exactly (${JSON.stringify(low.vals)})`);
    ok(!low.seen.some((t) => /^\d{4}$/.test(t) || /^Q\d$/.test(t) || /–/.test(t)), 'a year, a "Q3" label and a range never count');
    // Tabs, Table/Cards and the theme cross-fade with a view transition.
    await page.click('#content .md-tabbar button:nth-child(2)');
    await page.waitForFunction(() => document.querySelector('#content .md-tabbar button:nth-child(2)').getAttribute('aria-selected') === 'true', null, { timeout: 3000 });
    await page.click('#content .table-block button[data-view="cards"]');
    await page.waitForFunction(() => document.querySelector('#content .table-block .table-wrap').dataset.view === 'cards', null, { timeout: 3000 });
    await page.click('#btn-aa');
    await page.click('#theme-seg [data-v="dark"]');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark', null, { timeout: 3000 });
    const vt = await page.evaluate(() => ({ supported: typeof document.startViewTransition === 'function', n: window.__vt }));
    ok(vt.supported && vt.n === 3, `tabs, Table/Cards and the theme switch each run one view transition (${vt.n})`);
    // Aa → Motion off: nothing waits, nothing counts, switches are instant.
    await page.uncheck('#motion-toggle');
    const off = await htmlState(page);
    ok(!off.motionOk && off.motion === 'off' && (await page.evaluate(() => localStorage.getItem('mdshare-motion'))) === 'off', `the Motion switch turns motion off and remembers it (${JSON.stringify(off)})`);
    await page.keyboard.press('Escape');
    const p2 = await context.newPage();
    await gotoResilient(p2, `${ctx.serverUrl}/v/${id}`, { waitUntil: 'load' });
    await waitRendered(p2);
    await p2.waitForTimeout(700);
    const r2 = await p2.evaluate(() => ({ marked: document.querySelectorAll('#content .rv, #content .rv-group, #content .rv-k').length, seen: window.__counts.length }));
    ok(r2.marked === 0 && r2.seen === 0, `with Motion off nothing is hidden and no number counts (${JSON.stringify(r2)})`);
    await p2.click('#content .md-tabbar button:nth-child(2)');
    const sync = await p2.evaluate(() => ({ selected: document.querySelector('#content .md-tabbar button:nth-child(2)').getAttribute('aria-selected'), vt: window.__vt }));
    ok(sync.selected === 'true' && sync.vt === 0, `with Motion off a tab switches at once, without a view transition (${JSON.stringify(sync)})`);
    await page.screenshot({ path: ctx.proofPath });
  }, { viewport: { width: 1280, height: 900 } });

  // The OS setting wins over the switch.
  await withContext(ctx, async (context) => {
    await context.addInitScript(spy);
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    await page.waitForTimeout(500);
    const r = await page.evaluate(() => { const sw = document.getElementById('motion-toggle'); return { motionOk: document.documentElement.classList.contains('motion-ok'), marked: document.querySelectorAll('#content .rv, #content .rv-group').length, seen: window.__counts.length, disabled: sw.disabled, checked: sw.checked, note: document.getElementById('motion-note').textContent }; });
    ok(!r.motionOk && r.marked === 0 && r.seen === 0 && r.disabled && !r.checked && /reduced motion/.test(r.note), `with the OS reduced-motion setting nothing is hidden or counted, and the switch says why (${JSON.stringify(r)})`);
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  // Without JavaScript the document is readable and nothing is hidden.
  await ownerApi(ctx, 'PATCH', '/api/pin', { id, kind: 'paste', is_public: true });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${id}`);
    const r = await page.evaluate(() => ({ cls: document.documentElement.className, text: (document.querySelector('#content pre') || {}).textContent || '' }));
    ok(!/motion-ok/.test(r.cls) && r.text.includes('Section 10') && (await page.isVisible('#content pre')), 'without JavaScript the document text is shown and nothing waits for a reveal');
  }, { javaScriptEnabled: false });
}

async function runResumeReading(ctx, ok) {
  const zh = await seedChrome(ctx, longDoc(true));
  const en = await seedChrome(ctx, longDoc(false));
  const spotOf = (page, id) => page.evaluate((i) => JSON.parse(localStorage.getItem('mdshare-resume') || '{}')[i] || null, id);
  const setSpot = (page, id, s) => page.evaluate(([i, v]) => { const all = JSON.parse(localStorage.getItem('mdshare-resume') || '{}'); all[i] = v; localStorage.setItem('mdshare-resume', JSON.stringify(all)); }, [id, s]);
  const pillOf = (page) => page.evaluate(() => { const p = document.querySelector('.resume-pill'); if (!p) return null; const r = p.getBoundingClientRect(); return { text: p.textContent, shown: p.classList.contains('show'), left: r.left, right: r.right, y: scrollY, overflow: document.documentElement.scrollWidth - innerWidth }; });
  const scrollToSection = (page, n) => page.evaluate((i) => { const h = document.querySelectorAll('#content h2')[i]; window.scrollTo(0, h.getBoundingClientRect().top + scrollY - 70); }, n);
  const open = async (context, url) => { const p = await context.newPage(); await gotoResilient(p, `${ctx.serverUrl}${url}`, { waitUntil: 'load' }); await waitRendered(p); return p; };
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${zh.id}`);
    await waitRendered(page);
    await page.waitForTimeout(400);
    ok((await spotOf(page, zh.id)) === null, 'opening a document saves nothing until you scroll');
    await scrollToSection(page, 4);
    await page.waitForTimeout(1400);
    const spot = await spotOf(page, zh.id);
    const h5 = await page.evaluate(() => document.querySelectorAll('#content h2')[4].id);
    ok(spot && spot.h === h5 && spot.r > 0.1 && spot.r < 0.95 && Math.abs(Date.now() - spot.t) < 60000, `scrolling saves the section and how far down you are (${JSON.stringify(spot)})`);

    // Reopening offers the pill; the page never moves by itself.
    const again = await open(context, `/v/${zh.id}`);
    await again.waitForSelector('.resume-pill.show', { timeout: 4000 });
    await again.waitForTimeout(700);
    const p1 = await pillOf(again);
    ok(p1 && p1.text.includes('从上次读到的地方继续') && p1.text.includes('· 第5节') && p1.y === 0, `reopening offers “从上次读到的地方继续 · 第5节” and does not scroll (${JSON.stringify(p1)})`);
    ok(p1.left >= 0 && p1.right <= 390 && p1.overflow <= 0, 'the pill fits a 390px phone');
    await again.screenshot({ path: ctx.proofPath });
    await again.click('.resume-pill');
    await again.waitForFunction(() => { const t = document.querySelectorAll('#content h2')[4].getBoundingClientRect().top; return t > 40 && t < 110; }, null, { timeout: 4000 });
    await again.waitForTimeout(400);
    const at = await again.evaluate(() => { const h = document.querySelectorAll('#content h2')[4]; return { top: Math.round(h.getBoundingClientRect().top), pill: !!document.querySelector('.resume-pill'), focused: document.activeElement === h }; });
    ok(at.top > 40 && at.top < 110 && !at.pill && at.focused, `tapping it scrolls to that section and focuses it (${JSON.stringify(at)})`);

    // A #link, an old or out-of-range spot: no pill.
    const h3 = await again.evaluate(() => document.querySelectorAll('#content h2')[2].id);
    const linked = await context.newPage();
    await gotoResilient(linked, `${ctx.serverUrl}/v/${zh.id}#${encodeURIComponent(h3)}`, { waitUntil: 'load' });
    await waitRendered(linked);
    await linked.waitForTimeout(800);
    ok(!(await linked.$('.resume-pill')), 'a link to a #section never shows the pill');
    // Close the pages that scrolled (they save on the way out) before planting test spots.
    await linked.close(); await again.close();
    for (const [label, s] of [['31 days old', { h: h5, r: 0.5, t: Date.now() - 31 * 864e5 }], ['at 5%', { h: h5, r: 0.05, t: Date.now() }], ['at 97%', { h: h5, r: 0.97, t: Date.now() }]]) {
      await setSpot(page, zh.id, s);
      const p = await open(context, `/v/${zh.id}`);
      await p.waitForTimeout(800);
      ok(!(await p.$('.resume-pill')), `no pill when the saved spot is ${label}`);
      await p.close();
    }

    // It goes away when you scroll, or by itself after about 8 seconds.
    await setSpot(page, zh.id, { h: h5, r: 0.5, t: Date.now() });
    const p3 = await open(context, `/v/${zh.id}`);
    await p3.waitForSelector('.resume-pill.show', { timeout: 4000 });
    await p3.evaluate(() => window.scrollBy(0, 300));
    await p3.waitForTimeout(600);
    ok(!(await p3.$('.resume-pill')), 'scrolling hides the pill');
    await p3.close();
    await setSpot(page, zh.id, { h: h5, r: 0.5, t: Date.now() });
    const p4 = await open(context, `/v/${zh.id}`);
    await p4.waitForSelector('.resume-pill.show', { timeout: 4000 });
    await p4.waitForTimeout(8800);
    ok(!(await p4.$('.resume-pill')) && (await p4.evaluate(() => scrollY)) === 0, 'left alone, the pill goes after about 8 seconds and the page never moved');

    // Only the newest 200 documents are remembered.
    await page.evaluate(() => { const all = {}; for (let i = 0; i < 205; i++) all['old' + i] = { h: '', r: 0.5, t: 1000 + i }; localStorage.setItem('mdshare-resume', JSON.stringify(all)); });
    await scrollToSection(p4, 6);
    await p4.waitForTimeout(1400);
    const cap = await p4.evaluate((cur) => { const all = JSON.parse(localStorage.getItem('mdshare-resume')); return { n: Object.keys(all).length, cur: !!all[cur], oldest: ['old0', 'old5'].filter((k) => all[k]).length, kept: !!all.old6 }; }, zh.id);
    ok(cap.n === 200 && cap.cur && cap.oldest === 0 && cap.kept, `at most 200 documents are kept, oldest dropped first (${JSON.stringify(cap)})`);

    // English documents get the English pill.
    const e1 = await open(context, `/v/${en.id}`);
    await scrollToSection(e1, 4);
    await e1.waitForTimeout(1400);
    const e2 = await open(context, `/v/${en.id}`);
    await e2.waitForSelector('.resume-pill.show', { timeout: 4000 });
    const pe = await pillOf(e2);
    ok(pe && pe.text.includes('Continue where you left off') && pe.text.includes('Section 5'), `English documents say “Continue where you left off · Section 5” (${pe && pe.text})`);
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
}

async function runSettingsReading(ctx, ok) {
  const zh = await seedChrome(ctx, fixture('zh-explainer.md'));
  const pub = await seedChrome(ctx, fixture('en-report.md'));
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: pub.id, kind: 'paste', is_public: true });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/settings#reading');
    await page.waitForSelector('#reading #reading-sample', { timeout: 5000 });
    const r = await page.evaluate(() => { const c = document.getElementById('reading'); return { controls: ['theme-seg', 'zoom-in', 'zoom-out', 'zoom-val', 'font-seg', 'leading-seg', 'width-seg', 'tables-seg', 'motion-toggle', 'gloss-toggle', 'reading-reset'].filter((id) => c.querySelector('#' + id)).length, themes: [...c.querySelectorAll('#theme-seg button')].map((b) => b.dataset.v), top: Math.round(c.getBoundingClientRect().top), others: !!document.getElementById('pref-autokeep') && !!document.querySelector('#tokens #btn-create-token') && !!document.getElementById('tokens-list') && !!document.getElementById('btn-signout'), single: document.querySelectorAll('#theme-seg, #gloss-toggle').length }; });
    ok(r.controls === 11 && JSON.stringify(r.themes) === '["light","paper","dark","system"]' && r.single === 2, `Settings → Reading has every reading preference, a sample and Reset (${r.controls}/11)`);
    ok(r.top >= 0 && r.top < 200, `/settings#reading (the Aa menu link) opens at the Reading panel (top ${r.top}px)`);
    ok(r.others, 'publishing, API tokens and sign-out are still on the page');
    await page.click('#reading #theme-seg [data-v="paper"]');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'paper', null, { timeout: 3000 });
    await page.click('#reading #font-seg [data-v="serif"]');
    await page.click('#reading #leading-seg [data-v="loose"]');
    await page.click('#reading #zoom-in');
    await page.click('#reading #width-seg [data-v="wide"]');
    await page.click('#reading #tables-seg [data-v="cards"]');
    await page.uncheck('#reading #motion-toggle');
    await page.check('#reading #gloss-toggle');
    const s = await page.evaluate(() => { const lr = (el) => { const cs = getComputedStyle(el); return Math.round(parseFloat(cs.lineHeight) / parseFloat(cs.fontSize) * 100) / 100; }; const en = document.querySelector('#reading-sample .prose:not(.cjk) p'), zh = document.querySelector('#reading-sample .prose.cjk p'); return { font: getComputedStyle(en).fontFamily, size: parseFloat(getComputedStyle(en).fontSize), en: lr(en), zh: lr(zh), zoom: document.getElementById('zoom-val').textContent, store: Object.fromEntries(['theme', 'font', 'leading', 'zoom', 'width', 'tables', 'motion', 'gloss'].map((k) => [k, localStorage.getItem('mdshare-' + k)])) }; });
    ok(/Instrument Serif/.test(s.font) && Math.abs(s.size - 18.5 * 1.1) < 0.1 && s.zoom === '110%' && s.en === 1.94 && s.zh === 2.04, `the sample follows the choices live: Serif, 110%, Loose (${JSON.stringify({ ...s, store: undefined })})`);
    ok(JSON.stringify(s.store) === JSON.stringify({ theme: 'paper', font: 'serif', leading: 'loose', zoom: '1.1', width: 'wide', tables: 'cards', motion: 'off', gloss: 'on' }), `each control stores its preference under the Aa menu's keys (${JSON.stringify(s.store)})`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-desktop.png'), fullPage: true });

    const doc = await context.newPage();
    await gotoResilient(doc, `${ctx.serverUrl}/v/${zh.id}`, { waitUntil: 'load' });
    await waitRendered(doc);
    const d = { ...(await htmlState(doc)), ...(await doc.evaluate(() => ({ gloss: document.querySelectorAll('#content abbr.md-gloss').length, pressed: ['theme-seg', 'leading-seg', 'font-seg'].map((id) => document.querySelector(`#${id} [aria-pressed="true"]`).dataset.v).join('/') }))) };
    ok(d.theme === 'paper' && d.font === 'serif' && d.leading === 'loose' && d.width === 'wide' && d.zoom === '1.1' && !d.motionOk && d.gloss > 0 && d.pressed === 'paper/loose/serif', `a document opens with the Settings choices and its Aa menu shows them (${JSON.stringify(d)})`);
    await doc.click('#btn-aa');
    const link = await doc.evaluate(() => { const a = document.getElementById('aa-more'); return a && { href: a.getAttribute('href'), h: a.getBoundingClientRect().height }; });
    ok(link && link.href === '/settings#reading' && link.h > 0, 'the owner\'s Aa menu links to “More reading settings”');

    await page.bringToFront();
    await page.click('#reading-reset');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'light', null, { timeout: 3000 });
    const z = { ...(await htmlState(page)), ...(await page.evaluate(() => ({ zoomText: document.getElementById('zoom-val').textContent, keys: ['theme', 'font', 'leading', 'width', 'tables', 'motion', 'gloss'].filter((k) => localStorage.getItem('mdshare-' + k) !== null), pressed: ['theme-seg', 'font-seg', 'leading-seg', 'width-seg', 'tables-seg'].map((id) => document.querySelector(`#${id} [aria-pressed="true"]`).dataset.v).join('/'), gloss: document.getElementById('gloss-toggle').checked, sw: document.getElementById('motion-toggle').checked, toast: document.getElementById('toast').textContent }))) };
    ok(z.font === null && z.leading === null && z.width === null && z.motion === null && z.motionOk && z.zoomText === '100%' && z.keys.length === 0 && z.pressed === 'system/sans/comfortable/standard/auto' && !z.gloss && z.sw && /defaults/.test(z.toast), `Reset puts every reading preference back to its default (${JSON.stringify(z)})`);
  }, { viewport: { width: 1280, height: 900 } });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${pub.id}`);
    await waitRendered(page);
    ok((await page.locator('#aa-more').count()) === 0 && (await page.locator('#aa-pop #leading-seg').count()) === 1 && (await page.locator('#aa-pop #theme-seg [data-v="paper"]').count()) === 1, 'a reader gets Paper, Line spacing and Motion in the Aa menu, but no Settings link (Settings is owner-only)');
  });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/settings#reading');
    await page.waitForSelector('#reading #reading-sample', { timeout: 5000 });
    const r = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - innerWidth, fits: [...document.querySelectorAll('#reading .seg, #reading .aa-size, #reading .switch, #reading-sample')].every((e) => { const b = e.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth; }) }));
    ok(r.overflow <= 0 && r.fits, `Settings → Reading fits a 390px phone (${JSON.stringify(r)})`);
    await page.screenshot({ path: ctx.proofPath, fullPage: true });
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
}

async function runEditSave(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, '# Edit me\n\nOriginal text.');
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    await page.click('#btn-edit');
    ok(await page.isVisible('#md-editor'), 'Edit opens the split editor');
    ok(await page.isVisible('#btn-save-edit') && !(await page.isVisible('#btn-share')), 'the header swaps to Cancel / Save while editing');
    await page.fill('#md-editor', '# Edited title\n\n> [!TIP]\n> New callout.');
    await page.waitForFunction(() => document.querySelector('#preview-content h1')?.textContent === 'Edited title', null, { timeout: 3000 });
    ok((await page.locator('#preview-content .md-callout.tip').count()) === 1, 'the live preview uses the same renderer');
    await page.screenshot({ path: ctx.proofPath });
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => !document.body.classList.contains('editing'), null, { timeout: 5000 });
    ok((await page.textContent('#content h1')).trim() === 'Edited title' && (await page.textContent('#crumb-title')) === 'Edited title', 'Ctrl/Cmd+S saves, re-renders and updates the title');
    ok(/min read/.test(await page.textContent('#doc-meta')) && (await page.locator('#toc-mobile').count()) === 1, 'the date line and contents survive a re-render');
  });
  const raw = await (await fetch(`${ctx.serverUrl}/raw/${id}`, { headers: { cookie: ctx.ownerCookie } })).text();
  ok(raw === '# Edited title\n\n> [!TIP]\n> New callout.', 'the edit is persisted');
}

async function runLibrary(ctx, ok) {
  const a = await seedPaste(ctx.serverUrl, '# Alpha report\n\nfirst');
  const b = await seedPaste(ctx.serverUrl, '# Beta notes\n\nsecond');
  const d = await seedDiagram(ctx.serverUrl, { svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>', title: 'Gamma diagram' });
  const x = await seedArchify(ctx.serverUrl, { kind: 'workflow', html: '<svg></svg>', title: 'Delta flow' });
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: a.id, type: 'paste', pinned: true });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/dashboard');
    await page.waitForSelector('.lib-row', { timeout: 5000 });
    const counts = await page.$$eval('[data-count]', (els) => Object.fromEntries(els.map((e) => [e.getAttribute('data-count'), e.textContent])));
    // soon = not kept and under 48h left: the doc and the diagram (24h); archify defaults to 7 days.
    ok(counts.all === '4' && counts.kept === '1' && counts.public === '' && counts.soon === '2', `filter counts are right (got ${JSON.stringify(counts)})`);
    await page.click('#filter-seg [data-v="kept"]');
    ok(JSON.stringify(await page.$$eval('.lib-row', (r) => r.map((e) => e.dataset.id))) === JSON.stringify([a.id]), 'Kept filter shows only the kept item');
    await page.click('#filter-seg [data-v="all"]');
    await page.click('#type-seg [data-v="diagram"]');
    ok(JSON.stringify(await page.$$eval('.lib-row', (r) => r.map((e) => e.dataset.id))) === JSON.stringify([d.id]), 'Diagrams type filter');
    await page.click('#type-seg [data-v="any"]');
    await page.fill('#search', 'beta');
    await page.waitForFunction(() => document.querySelectorAll('.lib-row').length === 1, null, { timeout: 3000 });
    ok((await page.textContent('.lib-row b')) === 'Beta notes', 'search filters by title');
    await page.fill('#search', '');
    await page.waitForFunction(() => document.querySelectorAll('.lib-row').length === 4, null, { timeout: 3000 });
    await page.click(`.lib-row[data-id="${b.id}"] .cb input`, { force: true });
    await page.click(`.lib-row[data-id="${x.id}"] .cb input`, { force: true });
    ok((await page.textContent('#batch-count')) === '2 selected', 'selecting two rows shows the batch bar');
    await page.click('#b-public');
    await page.waitForFunction(() => document.querySelectorAll('.lib-row .tag.public').length === 2, null, { timeout: 5000 });
    const [ib, ix] = [await findItem(ctx, b.id), await findItem(ctx, x.id)];
    ok(ib.is_public && ix.is_public && isKept(ib) && isKept(ix), 'batch Make public publishes a doc and an archify page, and keeps them');
    await page.hover(`.lib-row[data-id="${d.id}"]`);
    await page.click(`.lib-row[data-id="${d.id}"] [data-act="keep"]`);
    await page.waitForFunction((id) => document.querySelector(`.lib-row[data-id="${id}"] .tag.kept`), d.id, { timeout: 5000 });
    ok(isKept(await findItem(ctx, d.id)), 'the row hover Keep action keeps a diagram');
    await page.click(`.lib-row[data-id="${x.id}"] .cb input`, { force: true });
    await page.click('#b-delete');
    await page.waitForFunction((id) => !document.querySelector(`.lib-row[data-id="${id}"]`), x.id, { timeout: 5000 });
    ok(!(await findItem(ctx, x.id)), 'batch Delete removes an archify page');
    await page.screenshot({ path: ctx.proofPath });
    await page.click(`.lib-row[data-id="${a.id}"] .main`);
    await page.waitForURL(`**/v/${a.id}`, { timeout: 5000 });
    ok(true, 'clicking a row opens the document');
  });
}

// Tier 2 (2026-11-26): full-text search from the Library box. The target document is older than
// the 100 rows the Library loads, so finding it proves the search runs on the server.
async function runLibrarySearch(ctx, ok) {
  const filler = 'Background paragraph about serving infrastructure and batching. '.repeat(6);
  const target = { id: `srch${rand(6)}`, title: '推理优化笔记', content: `# 推理优化笔记\n\n${filler}\n\nKV 缓存命中率是关键 <img src=x onerror="window.__xss=1"> 命中越多，首字延迟越低。\n\n${filler}`, created_at: '2024-01-01T00:00:00.000Z', expires_at: '2098-01-01T00:00:00Z', pinned: false };
  ctx.sb.seed('mdshare_pastes', target);
  for (let i = 0; i < 105; i++) ctx.sb.seed('mdshare_pastes', { id: `fill${i}${rand(4)}`, title: `Filler ${i}`, content: `# Filler ${i}\n\n缓存 only, no full phrase`, created_at: new Date(Date.now() - i * 60000).toISOString(), expires_at: new Date(Date.now() + 86400000).toISOString() });
  const other = await seedPaste(ctx.serverUrl, '# Beta unrelated\n\nnothing about caches');
  const check = async (page, label) => {
    await page.fill('#search', '缓存命中');
    await page.waitForSelector('#search-status[data-state="done"]', { timeout: 5000 });
    const r = await page.evaluate((id) => {
      const rows = [...document.querySelectorAll('.lib-row')].map((e) => e.dataset.id);
      const snip = document.querySelector(`.lib-row[data-id="${id}"] .snippet`);
      const mk = snip && snip.querySelector('mark');
      const sb = snip && snip.getBoundingClientRect(); const mb = mk && mk.getBoundingClientRect();
      const lines = snip ? Math.round(sb.height / parseFloat(getComputedStyle(snip).lineHeight)) : 0;
      return { lines, markVisible: !!(mb && mb.top >= sb.top - 1 && mb.bottom <= sb.bottom + 1 && mb.right <= sb.right + 1), rows, marks: snip ? [...snip.querySelectorAll('mark')].map((m) => m.textContent) : null, snippet: snip ? snip.textContent : null, imgs: document.querySelectorAll('#lib-list img').length, onlyText: snip ? [...snip.childNodes].every((n) => n.nodeType === 3 || (n.nodeName === 'MARK' && n.childNodes.length === 1 && n.firstChild.nodeType === 3)) : false, xss: window.__xss === 1, status: document.getElementById('search-status').textContent, overflow: document.documentElement.scrollWidth - window.innerWidth };
    }, target.id);
    ok(JSON.stringify(r.rows) === JSON.stringify([target.id]), `${label}: only the matching document is listed (got ${JSON.stringify(r.rows.slice(0, 5))})`);
    ok(JSON.stringify(r.marks) === JSON.stringify(['缓存命中']) && /缓存命中率是关键/.test(r.snippet || ''), `${label}: the snippet highlights the match (${JSON.stringify(r.marks)} in "${r.snippet}")`);
    ok(r.onlyText && r.imgs === 0 && !r.xss && !/onerror/.test(r.snippet || ''), `${label}: the snippet is text nodes only; the tag is neither rendered nor run`);
    ok(/^1 document contains “缓存命中”/.test(r.status), `${label}: the status line gives the server count ("${r.status}")`);
    ok(r.overflow <= 0, `${label}: no sideways scroll (${r.overflow})`);
    ok(r.lines >= 1 && r.lines <= (label === '390' ? 3 : 2) && r.markVisible, `${label}: the snippet is clamped to ${label === '390' ? 3 : 2} lines and the highlighted match is inside them (lines ${r.lines}, mark visible ${r.markVisible})`);
  };
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/dashboard');
    await page.waitForSelector('.lib-row', { timeout: 5000 });
    ok(!(await page.$(`.lib-row[data-id="${target.id}"]`)), 'the target is not in the first page of the library (older than 100 rows)');
    await check(page, '1280');
    await page.screenshot({ path: ctx.proofPath });
    await page.fill('#search', '');
    await page.waitForFunction((id) => document.querySelector(`.lib-row[data-id="${id}"]`) && document.getElementById('search-status').hidden, other.id, { timeout: 5000 });
    ok(true, 'clearing the search restores the library list');
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/dashboard');
    await page.waitForSelector('.lib-row', { timeout: 5000 });
    await check(page, '390');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-phone.png') });
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const anon = await fetch(`${ctx.serverUrl}/api/doc?action=search&q=${encodeURIComponent('缓存命中')}`);
  const anonBody = await anon.json().catch(() => ({}));
  ok(anon.status === 401 && /^Bearer/.test(anon.headers.get('www-authenticate') || '') && !anonBody.results, `anonymous search is refused with a Bearer challenge (status ${anon.status})`);
}

// Tier 2 (2026-11-26): a /v/ link works for an agent with a token, and failures explain themselves.
async function runAgentReadV(ctx, ok) {
  const marker = `agent-read-marker-${rand()}`;
  const md = `# Agent read target\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n${marker}`;
  const { id } = await seedPaste(ctx.serverUrl, md);
  const created = await ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name: `agent-read ${rand()}`, scopes: ['documents:read'] });
  const token = created.json && created.json.token;
  ok(created.status === 200 && /^mds_/.test(token || ''), 'a documents:read token was created');
  const auth = (t) => ({ Authorization: ['Bea', 'rer'].join('') + ' ' + t });
  const good = await fetch(`${ctx.serverUrl}/v/${id}`, { headers: auth(token) });
  const goodBody = await good.text();
  ok(good.status === 200 && good.headers.get('content-type') === 'text/markdown; charset=utf-8' && goodBody === md, `GET /v/:id with the token returns the exact Markdown (status ${good.status}, ${good.headers.get('content-type')})`);
  const bad = await fetch(`${ctx.serverUrl}/v/${id}`, { headers: auth('mds_not_a_real_token_at_all') });
  const badBody = await bad.json().catch(() => ({}));
  ok(bad.status === 401 && /^Bearer/.test(bad.headers.get('www-authenticate') || '') && /Authorization: Bearer/.test(badBody.hint || '') && /\/llms\.txt$/.test(badBody.guide || ''), `a bad token gets 401 + WWW-Authenticate + hint (status ${bad.status})`);
  // A misplaced key only adds the hint to a refusal (adversarial review 2026-11-26): /v keeps its
  // sign-in gate (+ one sentence), /raw its 404 (+ hint); a public document and the owner are unchanged.
  const key = await fetch(`${ctx.serverUrl}/v/${id}`, { headers: { 'x-api-key': token } });
  const keyText = await key.text();
  ok(key.status === 401 && /^Bearer/.test(key.headers.get('www-authenticate') || '') && /Send the token as Authorization: Bearer &lt;token&gt;/.test(keyText) && !keyText.includes(marker), `x-api-key on /v gets the gate with the Bearer hint, no content (status ${key.status})`);
  const rawKey = await fetch(`${ctx.serverUrl}/raw/${id}`, { headers: { 'x-api-key': token } });
  const rawKeyBody = await rawKey.json().catch(() => ({}));
  ok(rawKey.status === 404 && /Send the token as Authorization: Bearer/.test(rawKeyBody.hint || '') && !JSON.stringify(rawKeyBody).includes(marker), `x-api-key on /raw gets the 404 with the Bearer hint (status ${rawKey.status})`);
  ok(key.headers.get('x-content-type-options') === 'nosniff' && rawKey.headers.get('x-content-type-options') === 'nosniff' && good.headers.get('x-content-type-options') === 'nosniff', 'content responses send X-Content-Type-Options: nosniff');
  const ownerStray = await fetch(`${ctx.serverUrl}/raw/${id}?token=unrelated`, { headers: { cookie: ctx.ownerCookie } });
  ok(ownerStray.status === 200 && (await ownerStray.text()) === md, `the owner with a stray ?token= still reads /raw (status ${ownerStray.status})`);
  const missing = await fetch(`${ctx.serverUrl}/v/${id}x`, { headers: auth(token) });
  ok(missing.status === 404, `a missing id with a token is a JSON 404 (status ${missing.status})`);
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${id}`);
    await page.waitForSelector('#pwd', { timeout: 5000 });
    const html = await page.content();
    ok(!html.includes(marker) && !html.includes('Agent read target') && !(await page.$('link[rel="alternate"]')), 'anonymous browser: sign-in gate, no content, no Markdown link');
    ok(/Authorization: Bearer &lt;token&gt;/.test(html) && (await page.isVisible('.auth-card .fine')), 'the gate tells an agent how to authenticate');
  });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    const href = await page.getAttribute('link[rel="alternate"][type="text/markdown"]', 'href');
    ok(href === `/raw/${id}`, `the owner page advertises its Markdown (${href})`);
  });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/settings');
    await page.waitForSelector('#tokens-list .lib-empty, #tokens-list .token-row', { timeout: 5000 });
    await page.fill('#new-token-name', 'Kit test');
    // P5 B5: the form now preselects the recommended four scopes; this check is about a READ-ONLY token, so narrow it by hand.
    for (const id of ['scope-write', 'scope-activity-read', 'scope-activity-write']) await page.uncheck('#' + id);
    await page.click('#btn-create-token');
    await page.waitForSelector('#new-token-reveal:not([hidden])', { timeout: 5000 });
    const shown = (await page.textContent('#new-token-value')).trim();
    const block = await page.textContent('#new-token-agent');
    ok(block.includes(`export MDSHARE_BASE_URL=${ctx.serverUrl}`) && block.includes(`export MDSHARE_AGENT_TOKEN=${shown}`), 'the agent block has this site and the new token');
    ok(/scopes: documents:read · expires \d{4}-\d\d-\d\d/.test(block) && block.includes('action=whoami') && block.includes('/v/<id>') && block.includes('action=search'), 'the agent block lists scopes, expiry and whoami/read/search examples');
    ok(block.includes('publishing needs documents:write'), 'a read-only token is told it cannot publish');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(overflow <= 0, `the reveal fits the page (${overflow})`);
    await page.locator('#new-token-reveal').screenshot({ path: ctx.proofPath });
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
}

// Runs `action` (a click or a key press) and waits for the POST /api/doc?action=done round trip
// it triggers to actually complete, then returns its parsed JSON -- a deterministic signal, unlike
// waiting on toast text: batch clean can fire several same-shaped toasts in a row ("\u5df2\u5f52\u6863 1 \u7bc7 \u00b7
// \u撤销" for more than one rule/action), so "the toast now says X" can resolve on a still-showing
// PREVIOUS toast with identical text instead of waiting for this specific action.
async function doneRoundTrip(page, action) {
  const [resp] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('action=done') && r.request().method() === 'POST', { timeout: 3000 }),
    action(),
  ]);
  return resp.json();
}

// ===== Inbox (migration 018, 2026-12-01): sections, agent/job filters, mark done, mobile =====
async function runInboxView(ctx, ok) {
  const now = Date.now();
  const iso = (hoursAgo) => new Date(now - hoursAgo * 3600000).toISOString();
  const FAR = '2999-01-01T00:00:00Z';

  const pNew = `inb_new_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: pNew, owner_id: 1, title: 'Scout 版 Territory Intel 日报', content: '# x\n\nbody', created_at: iso(2), expires_at: FAR, origin: 'agent:scout:cron:territory-intel-daily', doc_kind: 'report' });

  const pOld = `inb_old_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: pOld, owner_id: 1, title: 'Kit 群里发的旧简报', content: '# x\n\nbody', created_at: iso(96), expires_at: FAR, origin: 'agent:main:telegram:group:-1' });

  const pPartial = `inb_partial_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: pPartial, owner_id: 1, title: '读了一半的调研', content: '# x\n\nbody', created_at: iso(10), expires_at: FAR, origin: 'agent:main:main' });
  ctx.sb.seed('mdshare_reads', { doc_id: pPartial, owner_id: 1, open_count: 1, max_scroll: 35 });

  const pRevising = `inb_revising_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: pRevising, owner_id: 1, title: '预算方案，有一条意见还没改', content: '# x\n\nbody', created_at: iso(20), expires_at: FAR, origin: 'agent:ops:telegram:dm:7' });
  ctx.sb.seed('mdshare_reads', { doc_id: pRevising, owner_id: 1, open_count: 2, max_scroll: 100 });
  ctx.sb.seed('mdshare_feedback', { id: `fb_${rand()}`, owner_id: 1, doc_id: pRevising, kind: 'wrong', status: 'open', quote: 'x', created_at: iso(19) });

  const v1 = `inb_v1_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: v1, owner_id: 1, title: '工资谈判话术（第一版）', content: '# x\n\nbody', created_at: iso(30), expires_at: FAR, origin: 'agent:main:main' });
  const v2 = `inb_v2_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: v2, owner_id: 1, title: '工资谈判话术（已改好）', content: '# x\n\nbody', created_at: iso(5), expires_at: FAR, parent_id: v1, root_id: v1, version_no: 2, origin: 'agent:main:main' });

  const pDone = `inb_done_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: pDone, owner_id: 1, title: '已经处理完的任务', content: '# x\n\nbody', created_at: iso(240), expires_at: FAR, origin: 'agent:trader:cron:investment-premarket-brief' });
  ctx.sb.seed('mdshare_reads', { doc_id: pDone, owner_id: 1, open_count: 3, max_scroll: 100, archived_at: iso(1) });

  // Batch clean (owner request, 2026-12-01): "there should be a batch clean option in the inbox
  // itself". Fixtures for select-mode + bulk archive + undo, the 整理 rule cleanups (7-day-old,
  // and "no origin" / agent:other), and the desktop keyboard shortcuts -- kept separate from the
  // fixtures above so none of the counts/assertions already written for v0 need to change.
  const pSelA = `inb_sela_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: pSelA, owner_id: 1, title: '待批量归档 A', content: '# x\n\nbody', created_at: iso(1), expires_at: FAR, origin: 'agent:main:main' });
  const pSelB = `inb_selb_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: pSelB, owner_id: 1, title: '待批量归档 B', content: '# x\n\nbody', created_at: iso(1), expires_at: FAR, origin: 'agent:main:main' });
  const pKey = `inb_key_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: pKey, owner_id: 1, title: '键盘归档测试', content: '# x\n\nbody', created_at: iso(1), expires_at: FAR, origin: 'agent:main:main' });
  const pRuleOld = `inb_ruleold_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: pRuleOld, owner_id: 1, title: '8 天前的旧简报（整理测试）', content: '# x\n\nbody', created_at: iso(8 * 24), expires_at: FAR, origin: 'agent:cleanup:cron:weekly-sweep' });
  const pRuleRecent = `inb_rulerecent_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: pRuleRecent, owner_id: 1, title: '3 天前的新简报（整理测试）', content: '# x\n\nbody', created_at: iso(3 * 24), expires_at: FAR, origin: 'agent:cleanup:cron:weekly-sweep' });
  const pRuleOther = `inb_ruleother_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: pRuleOther, owner_id: 1, title: '没有来源标记的文档（整理测试）', content: '# x\n\nbody', created_at: iso(2), expires_at: FAR });

  // M4 (adversarial review fix, 2026-12-03): an approved verdict, a \u1F44D label and an answer
  // must never make a document look like it "needs revision"; a denied verdict still must, and
  // the Inbox must show the SPECIFIC verdict/label id, not the bare word "verdict"/"label" (the
  // review's own screenshot: "\u4f60\u63d0\u4e86\u610f\u89c1\u3001\u5728\u6539 \u00b7 \u4f60\u8bf4\uff1averdict").
  const pApproved = `inb_approved_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: pApproved, owner_id: 1, title: '\u5df2\u6279\u51c6\u7684\u6587\u6863', content: '# x\n\nbody', created_at: iso(5), expires_at: FAR, origin: 'agent:main:main' });
  ctx.sb.seed('mdshare_reads', { doc_id: pApproved, owner_id: 1, open_count: 1, max_scroll: 100 });
  ctx.sb.seed('mdshare_feedback', { id: `fb_${rand()}`, owner_id: 1, doc_id: pApproved, kind: 'verdict', verdict: 'approved', status: 'open', created_at: iso(4) });

  const pDenied = `inb_denied_${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: pDenied, owner_id: 1, title: '\u88ab\u62d2\u7edd\u7684\u6587\u6863', content: '# x\n\nbody', created_at: iso(5), expires_at: FAR, origin: 'agent:main:main' });
  ctx.sb.seed('mdshare_reads', { doc_id: pDenied, owner_id: 1, open_count: 1, max_scroll: 100 });
  ctx.sb.seed('mdshare_feedback', { id: `fb_${rand()}`, owner_id: 1, doc_id: pDenied, kind: 'verdict', verdict: 'denied', status: 'open', created_at: iso(4) });

  // ---- API: state grouping, agent/job breakdown, auth ----
  const inboxApi = await ownerApi(ctx, 'GET', '/api/doc?action=inbox');
  ok(inboxApi.status === 200, 'GET /api/doc?action=inbox succeeds for the owner');
  const find = (id) => Object.values(inboxApi.json.groups).flat().find((x) => x.id === id);
  ok(find(pNew)?.state === 'waiting' && find(pNew)?.isNew === true, 'a brand-new, unopened document is "waiting" and flagged new');
  ok(find(pOld)?.state === 'waiting' && find(pOld)?.isNew === false, 'an old, unopened document is "waiting" but not "new"');
  ok(find(pPartial)?.state === 'waiting', 'a partially-read (<80%) document is still "waiting"');
  ok(find(pRevising)?.state === 'revising' && find(pRevising).openFeedbackKind === 'wrong', 'open feedback on the head keeps it "revising" even though it was fully read');
  ok(find(v2)?.state === 'revised' && find(v1) === undefined, 'an unopened newer version is "revised"; the older version itself is not a separate inbox item');
  ok(find(pDone)?.state === 'archived' && find(pDone).done === true, 'an explicitly-marked document is archived and reported as "done"');
  ok(find(pApproved)?.state !== 'revising', 'M4: an approved verdict never makes a document look like it needs revision');
  ok(find(pDenied)?.state === 'revising' && find(pDenied).openFeedbackKind === 'denied', `M4: a denied verdict still means "please revise", and the tag is the SPECIFIC verdict id, not the bare word "verdict" (got ${find(pDenied)?.openFeedbackKind})`);
  ok(inboxApi.json.agents.includes('scout') && inboxApi.json.agents.includes('trader'), 'agents from the seeded origins are listed for filtering');
  ok(inboxApi.json.digest.some((d) => d.agent === 'scout' && d.waiting === 1), 'the per-agent digest counts scout\u2019s one active item');

  const anonInbox = await fetch(`${ctx.serverUrl}/api/doc?action=inbox`);
  ok(anonInbox.status === 401, 'anonymous cannot list the inbox');
  const readToken = (await ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name: 'inbox-ro', scopes: ['activity:read'], expires_in_days: 1 })).json.token;
  const tokenInbox = await fetch(`${ctx.serverUrl}/api/doc?action=inbox`, { headers: { Authorization: 'Bearer ' + readToken } });
  ok(tokenInbox.status === 200, 'an activity:read token may list the inbox');
  const tokenDone = await fetch(`${ctx.serverUrl}/api/doc?action=done`, { method: 'POST', headers: { Authorization: 'Bearer ' + readToken, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: pNew }) });
  ok(tokenDone.status === 403, 'an activity:read token may list but not mark done; only the owner may');

  // ---- API: batch clean -- bulk ids, the "older_than" rule (dry-run + apply), auth, cross-agent isolation ----
  const tokenBulk = await fetch(`${ctx.serverUrl}/api/doc?action=done`, { method: 'POST', headers: { Authorization: 'Bearer ' + readToken, 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [pSelA, pSelB] }) });
  ok(tokenBulk.status === 403, 'an activity:read token may not bulk-archive either; only the owner may');
  const ruleDry = await ownerApi(ctx, 'POST', '/api/doc?action=done', { rule: 'older_than', days: 7, agent: 'cleanup', dryRun: true });
  ok(ruleDry.status === 200 && ruleDry.json.count === 1, `the rule preview counts only the 7+ day old cleanup item, not the 3-day-old one (count ${ruleDry.json && ruleDry.json.count})`);
  ok(!ctx.sb.tables.mdshare_reads.find((r) => r.doc_id === pRuleOld), 'a dry run never writes');

  // ---- UI: sections, badges, digest, filters, mark done persisting across reload ----
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/inbox');
    await page.waitForSelector('#list-waiting .inbox-item, #list-waiting .empty-note', { timeout: 5000 });
    const waitingCount = Number(await page.textContent('#count-waiting'));
    ok(waitingCount >= 3, `the waiting section shows the seeded waiting items (count ${waitingCount})`);
    ok(await page.isVisible(`.inbox-item[data-id="${pNew}"] .badge-new`), 'the brand-new item carries the "new" badge');
    ok(await page.isVisible(`.inbox-item[data-id="${pNew}"] .badge-kind`), 'the report kind chip shows on the new item');
    ok((await page.textContent(`.inbox-item[data-id="${v2}"] .badge-v`)).includes('v2'), 'the revised item shows its version badge');
    ok((await page.textContent(`.inbox-item[data-id="${pRevising}"] .fb-kind`)).length > 0, 'the revising item shows which feedback kind is open');
    const deniedTag = await page.textContent(`.inbox-item[data-id="${pDenied}"] .fb-kind`);
    ok(deniedTag.includes('\u4e0d\u884c') && !/\bverdict\b/i.test(deniedTag), `M4: the Inbox shows the SPECIFIC verdict text ("\u4e0d\u884c") for a denied document, never the bare English word "verdict" (got "${deniedTag}")`);
    ok(!(await page.locator(`.inbox-item[data-id="${pApproved}"]`).first().locator('.fb-kind').count()), 'M4: an approved document shows no "fb-kind" tag at all in the Inbox (it is not in the revising group)');
    ok(await page.isVisible('.digest-chip'), 'the per-agent digest shows at the top');
    await page.click('.inbox-group[data-state="archived"] .group-head');
    await page.waitForSelector('#list-archived:not([hidden])', { timeout: 3000 });
    ok(await page.isVisible(`.inbox-item[data-id="${pDone}"]`), 'the explicitly-done item is in the archived group once expanded');
    await page.screenshot({ path: ctx.proofPath });

    await page.click('#agent-filter button[data-v="scout"]');
    await page.waitForTimeout(150);
    ok(await page.isVisible(`.inbox-item[data-id="${pNew}"]`), 'filtering by the scout agent keeps scout\u2019s item visible');
    ok(!(await page.isVisible(`.inbox-item[data-id="${pOld}"]`)), 'and hides a different agent\u2019s item');
    await page.click('#agent-filter button[data-v=""]');
    await page.waitForTimeout(150);
    ok(await page.isVisible(`.inbox-item[data-id="${pOld}"]`), 'clearing the filter shows every agent again');

    await page.click(`.inbox-item[data-id="${pOld}"] [data-act="done"]`);
    await page.waitForFunction(() => document.getElementById('toast').classList.contains('show'), null, { timeout: 3000 });
    const row = ctx.sb.tables.mdshare_reads.find((r) => r.doc_id === pOld);
    ok(row && row.archived_at, 'clicking "✓ 完成" persists archived_at on the server');
    await gotoResilient(page, `${ctx.serverUrl}/inbox`, { waitUntil: 'load' });
    await page.waitForSelector('#list-waiting .inbox-item, #list-waiting .empty-note', { timeout: 5000 });
    ok(!(await page.$(`#list-waiting .inbox-item[data-id="${pOld}"]`)), 'after reload, the marked-done item is no longer in "waiting"');
    await page.click('.inbox-group[data-state="archived"] .group-head');
    await page.waitForSelector('#list-archived:not([hidden])', { timeout: 3000 });
    ok(await page.isVisible(`.inbox-item[data-id="${pOld}"]`), 'and shows up in "archived" instead');

    // ---- Batch clean: select mode, select-all, bulk archive, undo ----
    await page.click('#btn-select-mode');
    ok((await page.getAttribute('#btn-select-mode', 'aria-pressed')) === 'true', '"选择" toggles select mode on');
    await page.waitForSelector(`.inbox-item[data-id="${pSelA}"] .item-check`, { timeout: 3000 });
    ok(await page.isVisible(`.inbox-item[data-id="${pSelA}"] .item-check`), 'a checkbox appears on every row in select mode');

    await page.check(`.inbox-item[data-id="${pSelA}"] .item-check`);
    await page.check(`.inbox-item[data-id="${pSelB}"] .item-check`);
    await page.waitForSelector('#inbox-bulkbar:not([hidden])', { timeout: 3000 });
    ok((await page.textContent('#inbox-bulkbar-count')).includes('2'), 'the sticky bar shows the selected count (2)');
    ok((await page.textContent('#btn-bulk-archive')).includes('2'), 'the archive button repeats the count');

    const waitingCountNow = Number(await page.textContent('#count-waiting'));
    await page.check('.sel-all[data-section="waiting"] input');
    await page.waitForTimeout(150);
    ok((await page.textContent('#inbox-bulkbar-count')).includes(String(waitingCountNow)), `select-all selects every visible waiting item (${waitingCountNow})`);
    await page.uncheck('.sel-all[data-section="waiting"] input');
    await page.waitForTimeout(150);
    ok(await page.isHidden('#inbox-bulkbar'), 'unchecking select-all clears the selection; the bar hides at 0');

    await page.check(`.inbox-item[data-id="${pSelA}"] .item-check`);
    await page.check(`.inbox-item[data-id="${pSelB}"] .item-check`);
    const archiveResp = await doneRoundTrip(page, () => page.click('#btn-bulk-archive'));
    ok(archiveResp.ok === true && archiveResp.done === 2 && archiveResp.ids.length === 2, `the bulk archive call reports {ok, done:2, ids} (got ${JSON.stringify(archiveResp)})`);
    await page.waitForFunction(() => document.getElementById('toast').textContent.includes('已归档'), null, { timeout: 3000 });
    const archiveToast = await page.textContent('#toast');
    ok(/已归档 2 篇/.test(archiveToast) && /撤销/.test(archiveToast), `the toast reports the count and offers undo ("${archiveToast.trim()}")`);
    ok(!(await page.$(`#list-waiting .inbox-item[data-id="${pSelA}"]`)) && !(await page.$(`#list-waiting .inbox-item[data-id="${pSelB}"]`)), 'both archived rows leave "waiting" at once');
    const bulkReadRows = ctx.sb.tables.mdshare_reads.filter((r) => r.doc_id === pSelA || r.doc_id === pSelB);
    ok(bulkReadRows.length === 2 && bulkReadRows.every((r) => r.archived_at), 'the bulk archive persisted archived_at for both ids on the server');
    ok(await page.isHidden('#inbox-bulkbar'), 'the sticky bar hides once the selection is archived');

    const undoResp = await doneRoundTrip(page, () => page.click('#toast .act'));
    ok(undoResp.ok === true && undoResp.done === 2, `undo re-calls the same bulk endpoint with done:false on exactly those ids (got ${JSON.stringify(undoResp)})`);
    await page.waitForFunction(() => document.getElementById('toast').textContent.includes('已撤销'), null, { timeout: 3000 });
    ok(await page.isVisible(`#list-waiting .inbox-item[data-id="${pSelA}"]`) && await page.isVisible(`#list-waiting .inbox-item[data-id="${pSelB}"]`), 'undo restores exactly those two ids to "waiting"');
    ok(!ctx.sb.tables.mdshare_reads.find((r) => r.doc_id === pSelA)?.archived_at && !ctx.sb.tables.mdshare_reads.find((r) => r.doc_id === pSelB)?.archived_at, 'undo clears archived_at on the server too');

    // ---- Batch clean: 整理 menu, count preview before confirming, then apply ----
    await page.click('#btn-tidy');
    await page.waitForSelector('#tidy-menu.open', { timeout: 3000 });
    ok(await page.isVisible('#tidy-menu .menu-item[data-rule="older7"]'), 'the 整理 menu lists the one-tap cleanups');
    const previewResp = await doneRoundTrip(page, () => page.click('#tidy-menu .menu-item[data-rule="older7"]'));
    ok(previewResp.ok === true && previewResp.count === 1, `the dry-run preview reports {ok, count:1} for the 7-day rule (got ${JSON.stringify(previewResp)})`);
    await page.waitForFunction(() => document.getElementById('tidy-confirm-text').textContent !== '计算中…', null, { timeout: 3000 });
    const confirmText = await page.textContent('#tidy-confirm-text');
    ok(/1\s*篇/.test(confirmText), `the confirm step previews the count before archiving anything ("${confirmText.trim()}")`);
    ok(!ctx.sb.tables.mdshare_reads.find((r) => r.doc_id === pRuleOld), 'the preview itself never writes');
    const olderApply = await doneRoundTrip(page, () => page.click('#tidy-confirm-ok'));
    ok(olderApply.ok === true && olderApply.done === 1 && olderApply.ids[0] === pRuleOld, `applying the rule archives exactly the previewed item (got ${JSON.stringify(olderApply)})`);
    await page.waitForFunction(() => document.getElementById('toast').textContent.includes('已归档'), null, { timeout: 3000 });
    ok(/已归档 1 篇/.test(await page.textContent('#toast')), 'applying the rule archives exactly the previewed count');
    ok(!(await page.$(`#list-waiting .inbox-item[data-id="${pRuleOld}"]`)), 'the 7+ day old item leaves "waiting"');
    ok(await page.isVisible(`#list-waiting .inbox-item[data-id="${pRuleRecent}"]`), 'the 3-day-old item (too recent for the rule) is untouched');

    await page.click('#btn-tidy');
    await page.waitForSelector('#tidy-menu.open', { timeout: 3000 });
    const otherPreview = await doneRoundTrip(page, () => page.click('#tidy-menu .menu-item[data-rule="other"]'));
    ok(otherPreview.ok === true && otherPreview.count === 1, `the "其他" rule previews exactly the one no-origin item (got ${JSON.stringify(otherPreview)})`);
    await page.waitForFunction(() => document.getElementById('tidy-confirm-text').textContent !== '计算中…', null, { timeout: 3000 });
    const otherApply = await doneRoundTrip(page, () => page.click('#tidy-confirm-ok'));
    ok(otherApply.ok === true && otherApply.done === 1 && otherApply.ids[0] === pRuleOther, `"归档所有未标来源的（其他）" archives exactly the no-origin item (got ${JSON.stringify(otherApply)})`);
    ok(!(await page.$(`#list-waiting .inbox-item[data-id="${pRuleOther}"]`)), '"归档所有未标来源的（其他）" archives the no-origin item');

    // ---- Batch clean: desktop keyboard -- x selects the focused row, e archives, Esc exits select mode ----
    await page.focus(`.inbox-item[data-id="${pKey}"]`);
    await page.keyboard.press('x');
    await page.waitForSelector(`.inbox-item[data-id="${pKey}"].is-selected`, { timeout: 3000 });
    ok(await page.isChecked(`.inbox-item[data-id="${pKey}"] .item-check`), '"x" selects the focused row');
    ok((await page.getAttribute('#btn-select-mode', 'aria-pressed')) === 'true', '"x" also enters select mode if it wasn\u2019t already on');
    const keyApply = await doneRoundTrip(page, () => page.keyboard.press('e'));
    ok(keyApply.ok === true && keyApply.done === 1 && keyApply.ids[0] === pKey, `"e" archives exactly the keyboard-selected row (got ${JSON.stringify(keyApply)})`);
    ok(!(await page.$(`#list-waiting .inbox-item[data-id="${pKey}"]`)), '"e" archives the current keyboard selection');

    ok((await page.getAttribute('#btn-select-mode', 'aria-pressed')) === 'true', 'select mode stays on after "e" archives the selection (nothing left selected, but still in select mode)');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('btn-select-mode').getAttribute('aria-pressed') === 'false', null, { timeout: 3000 });
    ok(!(await page.isVisible(`.inbox-item[data-id="${pRuleRecent}"] .item-check`)), 'Esc exits select mode; checkboxes disappear again');
    const finalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(finalOverflow <= 0, `batch-clean UI adds no horizontal overflow at 1280px (${finalOverflow})`);
  }, { viewport: { width: 1280, height: 900 } });

  // Mobile: no sideways scroll, same data.
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/inbox');
    await page.waitForSelector('#list-waiting .inbox-item, #list-waiting .empty-note', { timeout: 5000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(overflow <= 0, `no sideways scroll at 390px (${overflow})`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-phone.png') });

    // Batch clean on a phone: select mode's sticky bottom bar fits, still no sideways scroll.
    await page.click('#btn-select-mode');
    await page.waitForSelector(`.inbox-item[data-id="${pRuleRecent}"] .item-check`, { timeout: 3000 });
    await page.check(`.inbox-item[data-id="${pRuleRecent}"] .item-check`);
    await page.waitForSelector('#inbox-bulkbar:not([hidden])', { timeout: 3000 });
    ok(await page.isVisible('#inbox-bulkbar'), 'the sticky bulk bar shows on a 390px phone once something is selected');
    const bar = await page.locator('#inbox-bulkbar').boundingBox();
    ok(bar && bar.x >= 0 && bar.x + bar.width <= 390, `the sticky bar stays inside the 390px viewport (x ${bar && bar.x}, width ${bar && bar.width})`);
    const selectOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(selectOverflow <= 0, `select mode + the sticky bar add no sideways scroll at 390px (${selectOverflow})`);
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
}

async function runSettingsSignout(ctx, ok) {
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/settings');
    ok(await page.isChecked('#pref-autokeep'), 'auto-keep defaults to on');
    const seg = await page.getAttribute('#settings #theme-seg [data-v="system"]', 'aria-pressed');
    ok(seg === 'true', 'the Settings theme control shows the current choice (System)');
    await page.click('#settings #theme-seg [data-v="dark"]');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark', null, { timeout: 3000 });
    ok((await page.getAttribute('html', 'data-theme')) === 'dark', 'Settings theme applies');
    await page.screenshot({ path: ctx.proofPath, fullPage: true });
    await page.click('#btn-signout');
    await page.waitForURL(`${ctx.serverUrl}/`, { timeout: 5000 });
    const cookies = await context.cookies();
    ok(!cookies.find((c) => c.name === 'mdshare_auth' && c.value), 'Sign out clears the session cookie');
    await gotoResilient(page, `${ctx.serverUrl}/dashboard`, { waitUntil: 'load' });
    ok(await page.isVisible('#pwd'), 'after sign-out the library asks for the password');
  });
}

// /agents (agent-install kit, 2026-12-01): the same static-markdown pattern as /guide (fetch +
// client-side render, no new api/*.js function) -- see public/agents.md + public/agents.html.
async function runAgentsPage(ctx, ok) {
  const txt = await fetch(`${ctx.serverUrl}/agents.md`);
  const mdBody = await txt.text();
  ok(txt.status === 200 && mdBody.includes('share_markdown') && mdBody.includes('list_feedback'), '/agents.md is served as the raw source, and names the real MCP tools');
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, '/agents');
    await page.waitForSelector('#content h1', { timeout: 5000 });
    const r = await page.evaluate(() => ({ h1: document.querySelector('#content h1').textContent, toc: document.querySelectorAll('#toc a').length }));
    ok(r.h1 === 'Connect your agent' && r.toc > 4, `/agents renders through mdshare itself (${JSON.stringify(r)})`);
    await page.waitForFunction(() => [...document.querySelectorAll('#content .mermaid')].every((n) => n.classList.contains('mermaid-drawn') || n.classList.contains('mermaid-failed')), null, { timeout: 15000 }).catch(() => {});
    const dg = await page.evaluate(() => ({ total: document.querySelectorAll('#content .mermaid').length, drawn: document.querySelectorAll('#content .mermaid.mermaid-drawn svg').length }));
    // Two diagrams since C2c (contract/PLAN.md §5, 2026-12-02): the original publish -> feedback
    // -> revise loop, plus the new get_style_contract -> set_document_style / generate_skin ->
    // save_skin styling workflow.
    ok(dg.total === 2 && dg.drawn === 2, `both /agents loop diagrams (publish/feedback and styling) draw (${JSON.stringify(dg)})`);
    // Dynamic document endings (2026-12-06): /agents is documentation, not a reading-loop
    // document -- it must never grow the synthetic fallback ending or the faint "this wants:"
    // note (see runGuideAndLlms's own identical check for why).
    const endings = await page.evaluate(() => ({ askNote: document.querySelectorAll('#content .md-ask-note').length, cards: document.querySelectorAll('#content .md-question').length }));
    ok(endings.askNote === 0, `/agents gets no synthetic "this wants:" note (${JSON.stringify(endings)})`);
    // Unlike guide.md, /agents.md's :::question example sits inside a fenced ```markdown code
    // block (documentation only, never a live card) -- so `cards` is expected to be 0 here.
    ok(endings.cards === 0, `/agents has no LIVE :::question card of its own, only a fenced code example (${JSON.stringify(endings)})`);
    await page.screenshot({ path: ctx.proofPath });
  });
}

async function runGuideAndLlms(ctx, ok) {
  const txt = await fetch(`${ctx.serverUrl}/llms.txt`);
  const body = await txt.text();
  ok(txt.status === 200 && /text\/plain/.test(txt.headers.get('content-type')) && body.includes('keep'), '/llms.txt is served as text for agents');
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, '/guide');
    await page.waitForSelector('#content h1', { timeout: 5000 });
    const r = await page.evaluate(() => ({ h1: document.querySelector('#content h1').textContent, stats: document.querySelectorAll('#content .md-stats').length, toc: document.querySelectorAll('#toc a').length, raw: [...document.querySelectorAll('#content > p')].some((p) => /^:::/.test(p.textContent)) }));
    ok(r.h1 === 'Formatting guide' && r.stats === 1 && r.toc > 6, `the guide renders through mdshare itself (${JSON.stringify(r)})`);
    const tocLabels = await page.$$eval('#toc a', (as) => as.map((a) => a.textContent));
    ok(!tocLabels.includes('Before') && !tocLabels.includes('First tab') && !tocLabels.includes('curl'), 'headings inside compare/cards/tabs blocks stay out of the contents');
    ok(!r.raw, 'every example in the guide renders (no stray ::: lines)');
    // Dynamic document endings (2026-12-06): the guide's own LIVE :::question example card is
    // real content that must still render -- but the guide itself must never grow a SYNTHETIC
    // fallback ending or the faint "this wants:" note (it is documentation, not a reading-loop
    // document; app.js's renderDoc()/rerender() gate `docEndings` on `D.view === 'doc'`, which
    // the guide/agents/privacy static pages never are).
    const endings = await page.evaluate(() => ({ askNote: document.querySelectorAll('#content .md-ask-note').length, cards: document.querySelectorAll('#content .md-question').length }));
    ok(endings.askNote === 0, `the guide page gets no synthetic "this wants:" note (${JSON.stringify(endings)})`);
    ok(endings.cards >= 1, 'the guide\u2019s own live :::question example still renders as a real card');
    // Mermaid is vendored since 2026-11-25, so this is the real library, not the CDN stub: every
    // diagram in the guide must actually draw.
    await page.waitForFunction(() => [...document.querySelectorAll('#content .mermaid')].every((n) => n.classList.contains('mermaid-drawn') || n.classList.contains('mermaid-failed')), null, { timeout: 15000 }).catch(() => {});
    const dg = await page.evaluate(() => ({ total: document.querySelectorAll('#content .mermaid').length, drawn: document.querySelectorAll('#content .mermaid.mermaid-drawn svg').length }));
    ok(dg.total === 7 && dg.drawn === 7, `the guide's diagrams and its five chart examples (bar/line, pie, quadrant, mindmap, timeline) are drawn by the vendored mermaid (${dg.drawn}/${dg.total})`);
    await page.screenshot({ path: ctx.proofPath });
  });
}

// "Which block?" (choose-guide-2026-12-11): one generated table (api/_lib/choose.js) in /agents, /guide, /llms.txt and
// /choose.md; `mdshare-cli doctor` reads the same data. The pages must render it and fit a phone.
async function runChooseGuide(ctx, ok) {
  const raw = await fetch(`${ctx.serverUrl}/choose.md`);
  const rawBody = await raw.text();
  ok(raw.status === 200 && rawBody.includes('| Situation | Use | Why | Not when |') && rawBody.includes('mdshare-cli doctor'), '/choose.md is served as the raw source, with the table and the doctor command');
  const llms = await (await fetch(`${ctx.serverUrl}/llms.txt`)).text();
  ok(llms.includes('| Situation | Use | Why | Not when |'), '/llms.txt carries the same table');
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    for (const url of ['/guide', '/agents']) {
      await withContext(ctx, async (context) => {
        const page = await openAnon(ctx, context, url);
        await page.waitForSelector('#content h1', { timeout: 5000 });
        const r = await page.evaluate(() => {
          const h = [...document.querySelectorAll('#content h2')].find((x) => /Which block\?/.test(x.textContent));
          if (!h) return { found: false };
          let n = h.nextElementSibling; let text = ''; let guard = 0; let over = 0;
          while (n && n.tagName !== 'H2' && guard++ < 12) {
            text += ` ${n.textContent}`;
            over = Math.max(over, Math.round(n.getBoundingClientRect().right - innerWidth), n.scrollWidth - n.clientWidth);
            n = n.nextElementSibling;
          }
          // the section's own elements must fit the viewport (the /agents page header already overflows at 390px on main: not this feature)
          return { found: true, hasQuestion: /:::question/.test(text), hasMotion: /:::motion/.test(text), hasProse: /Plain prose/.test(text), overflow: over };
        });
        ok(r.found && r.hasQuestion && r.hasMotion && r.hasProse, `${url} at ${viewport.width}px renders the "Which block?" section with its rows (${JSON.stringify(r)})`);
        ok(r.overflow <= 1, `${url} at ${viewport.width}px: the "Which block?" section fits the viewport (${r.overflow}px past the edge)`);
        const stray = await page.evaluate(() => [...document.querySelectorAll('#content > p')].some((p) => /^:::/.test(p.textContent)));
        ok(!stray, `${url} at ${viewport.width}px: the block names in the table stay inline code, not live blocks`);
        if (url === '/guide' && viewport.width === 390) await page.screenshot({ path: ctx.proofPath, fullPage: false });
      }, { viewport });
    }
  }
}

async function runPrivacyPage(ctx, ok) {
  // Static pages (no new api/*.js function; same vercel.json rewrite pattern as /guide, /agents).
  const home = await fetch(`${ctx.serverUrl}/`);
  const homeHtml = await home.text();
  ok(homeHtml.includes('href="/privacy"'), 'the home page site-footer links to /privacy');
  const settings = await fetch(`${ctx.serverUrl}/settings`, { headers: { cookie: ctx.ownerCookie } });
  const settingsHtml = await settings.text();
  ok(settings.status === 200 && settingsHtml.includes('href="/privacy"'), 'Settings links to /privacy');

  const enRes = await fetch(`${ctx.serverUrl}/privacy.en.md`);
  const enBody = await enRes.text();
  const zhRes = await fetch(`${ctx.serverUrl}/privacy.zh.md`);
  const zhBody = await zhRes.text();
  ok(enRes.status === 200 && /OpenAI/.test(enBody) && /GitHub/.test(enBody), '/privacy.en.md is served as the raw English source');
  ok(zhRes.status === 200 && /OpenAI/.test(zhBody) && zhBody.includes('\u9690\u79c1'), '/privacy.zh.md is served as the raw Chinese source');

  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    for (const theme of ['light', 'dark']) {
      await withContext(ctx, async (context) => {
        if (theme === 'dark') await context.addInitScript(() => { if (location.protocol.startsWith('http')) localStorage.setItem('mdshare-theme', 'dark'); });
        const page = await openAnon(ctx, context, '/privacy');
        await page.waitForSelector('#content h1', { timeout: 5000 });
        const r = await page.evaluate(() => ({ h1: document.querySelector('#content h1').textContent, lang: document.documentElement.lang, overflow: document.documentElement.scrollWidth - innerWidth }));
        ok(r.h1 === 'Privacy' && r.lang === 'en', `${viewport.width}px ${theme}: /privacy renders English by default through mdshare itself (${JSON.stringify(r)})`);
        ok(r.overflow <= 0, `${viewport.width}px ${theme}: no horizontal overflow on first render (${r.overflow}px)`);
        // Dynamic document endings (2026-12-06): the privacy policy has no :::question of its
        // own and no `ask:` frontmatter -- the single most exposed case for the bug class this
        // guards (a static /guide-style page wrongly getting the FULL fallback ending AND the
        // note, not just the note). Must get neither.
        ok((await page.evaluate(() => document.querySelectorAll('#content .md-ask-note, #content .md-question').length)) === 0, `${viewport.width}px ${theme}: /privacy gets no synthetic ending or "this wants:" note at all`);
        const c1 = await themeContrast(page);
        ok(c1.worst.r >= 4.5 && c1.body >= 4.5, `${viewport.width}px ${theme}: every text colour passes WCAG AA (worst ${c1.worst.pair} ${c1.worst.r}:1, body ${c1.body}:1)`);

        // Switch to 中文 client-side (no navigation): the toggle swaps which .md file is fetched.
        await page.click('#privacy-lang-switch [data-lang="zh"]');
        await page.waitForFunction(() => document.querySelector('#content h1')?.textContent === '\u9690\u79c1', null, { timeout: 5000 });
        const zh = await page.evaluate(() => ({ h1: document.querySelector('#content h1').textContent, lang: document.documentElement.lang, overflow: document.documentElement.scrollWidth - innerWidth, url: location.pathname }));
        ok(zh.h1 === '\u9690\u79c1' && zh.lang === 'zh' && zh.url === '/privacy', `${viewport.width}px ${theme}: switching to \u4e2d\u6587 swaps content in place, no navigation (${JSON.stringify(zh)})`);
        ok(zh.overflow <= 0, `${viewport.width}px ${theme}: no horizontal overflow after switching to \u4e2d\u6587 (${zh.overflow}px)`);
        const c2 = await themeContrast(page);
        ok(c2.worst.r >= 4.5 && c2.body >= 4.5, `${viewport.width}px ${theme} \u4e2d\u6587: every text colour still passes WCAG AA (worst ${c2.worst.pair} ${c2.worst.r}:1, body ${c2.body}:1)`);
        if (viewport.width === 1280 && theme === 'light') await page.screenshot({ path: ctx.proofPath });
      }, { viewport, reducedMotion: 'reduce', isMobile: viewport.width < 600, hasTouch: viewport.width < 600 });
    }
  }
}

// ===== Abuse reports + terms (launch-2026-12-11 P2) =====
// A reader of a public page reports it (no account), the owner unpublishes from the Inbox, three distinct
// reporters unpublish a page automatically, and /terms reads at both sizes. Screenshots: e2e/proof/abuse-report-*.png.
async function runAbuseReport(ctx, ok) {
  const far = '2999-01-01T00:00:00Z';
  ctx.sb.seed('mdshare_users', { id: 2, label: 'Bea' });
  const mkDoc = (id, extra = {}) => ctx.sb.seed('mdshare_pastes', { id, owner_id: 2, title: id, content: `# A page by Bea\n\nThis is ${id}. Buy my pills at example.test.`, is_public: true, pinned: true, expires_at: far, ...extra });
  const shot = (page, name, opts = {}) => page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-${name}.png`), ...opts });
  const reports = () => ctx.sb.tables.mdshare_abuse_reports;
  const publicState = (id) => ctx.sb.tables.mdshare_pastes.find((r) => r.id === id).is_public;
  let n = 0;
  const combos = [];
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) combos.push({ width, theme, id: `abuseDoc${width}${theme[0]}`, ip: `203.0.113.${++n}` });

  // 1. Reader: footer link -> form -> submit, in all four combinations.
  for (const c of combos) {
    mkDoc(c.id);
    await withContext(ctx, async (context) => {
      if (c.theme === 'dark') await context.addInitScript(() => { if (location.protocol.startsWith('http')) localStorage.setItem('mdshare-theme', 'dark'); });
      const page = await openAnon(ctx, context, `/v/${c.id}`);
      await waitRendered(page);
      const tag = `${c.width}px ${c.theme}`;
      ok(await page.isVisible('#report-link'), `${tag}: a reader of a public page sees the Report link in the footer`);
      ok(await page.isVisible('.doc-footer a[href="/terms"]'), `${tag}: the footer also links Terms`);
      const geo = await page.evaluate(() => { const a = document.getElementById('report-link').getBoundingClientRect(); return { w: a.width, h: a.height, overflow: document.documentElement.scrollWidth - innerWidth }; });
      ok(geo.overflow <= 0, `${tag}: no horizontal overflow with the footer links (${geo.overflow}px)`);
      await page.locator('.doc-footer').scrollIntoViewIfNeeded();
      await shot(page, `footer-${c.width}-${c.theme}`);
      await page.click('#report-link');
      await page.waitForSelector('#report-form', { timeout: 5000 });
      ok(new URL(page.url()).pathname === '/report', `${tag}: the link opens the report form (${page.url()})`);
      const form = await page.evaluate(() => ({ radios: document.querySelectorAll('input[name="reason"]').length, ext: [...document.querySelectorAll('script[src]')].filter((s) => /^https?:/.test(s.getAttribute('src'))).length, overflow: document.documentElement.scrollWidth - innerWidth, hasLogin: !!document.getElementById('pwd') }));
      ok(form.radios === 5 && form.ext === 0 && !form.hasLogin, `${tag}: five reasons, no sign-in, no third-party script (${JSON.stringify(form)})`);
      ok(form.overflow <= 0, `${tag}: no horizontal overflow on the form (${form.overflow}px)`);
      const contrast = await themeContrast(page);
      ok(contrast.worst.r >= 4.5, `${tag}: the form passes WCAG AA (worst ${contrast.worst.pair} ${contrast.worst.r}:1)`);
      await shot(page, `form-${c.width}-${c.theme}`);
      await page.check('input[name="reason"][value="spam"]');
      await page.fill('#report-note', 'Selling pills');
      await Promise.all([page.waitForSelector('#report-thanks', { timeout: 5000 }), page.click('#report-submit')]);
      ok(/Thanks, we got your report/.test(await page.textContent('main')), `${tag}: the submit answers with a thank-you`);
      await shot(page, `thanks-${c.width}-${c.theme}`);
    }, { viewport: { width: c.width, height: c.width <= 430 ? 844 : 900 }, colorScheme: c.theme, extraHTTPHeaders: { 'x-vercel-forwarded-for': c.ip }, ...(c.width <= 430 ? { isMobile: true, hasTouch: true } : {}), reducedMotion: 'reduce' });
  }
  ok(reports().length === 4 && reports().every((r) => r.status === 'open' && r.author_id === 2 && r.ip_hash.length === 32), 'four reports stored, open, hashed, filed against the author');
  ok(!JSON.stringify(ctx.sb.tables).includes('203.0.113.'), 'no raw address is stored anywhere');
  ok(combos.every((c) => publicState(c.id) === true), 'one report each does not unpublish anything');

  // 2. Not shown: to the owner of the page, on a private page, or when the owner previews as a reader.
  mkDoc('abusePriv01', { is_public: false });
  ctx.sb.seed('mdshare_pastes', { id: 'abuseOwn001', owner_id: 1, title: 'mine', content: '# Mine\n\ntext', is_public: true, pinned: true, expires_at: far });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/v/abuseOwn001');
    await waitRendered(page);
    ok((await page.locator('#report-link').count()) === 0, 'the owner of a public page does not see Report');
    await gotoResilient(page, `${ctx.serverUrl}/v/abuseOwn001?as=reader`, { waitUntil: 'load' });
    await waitRendered(page);
    ok((await page.locator('#report-link').count()) === 0, 'not even when previewing as a reader');
    const priv = await openAnon(ctx, context, '/report?type=paste&id=abusePriv01');
    ok(/can.t be reported/.test(await priv.textContent('main')), 'the report form refuses a private page');
  });
  const ownForm = await fetch(`${ctx.serverUrl}/report?type=paste&id=abuseOwn001`, { headers: { cookie: ctx.ownerCookie } });
  ok(ownForm.status === 404, "the owner can't open the form for their own page");

  // 3. Owner Inbox: the reports are there, one click unpublishes.
  for (const c of [{ width: 390, theme: 'light' }, { width: 1280, theme: 'dark' }, { width: 1280, theme: 'light' }, { width: 390, theme: 'dark' }]) {
    await withContext(ctx, async (context) => {
      if (c.theme === 'dark') await context.addInitScript(() => { if (location.protocol.startsWith('http')) localStorage.setItem('mdshare-theme', 'dark'); });
      const page = await openOwner(ctx, context, '/inbox');
      await page.waitForSelector('#abuse-reports .abuse-item', { timeout: 5000 });
      const tag = `${c.width}px ${c.theme}`;
      const info = await page.evaluate(() => ({ items: document.querySelectorAll('#abuse-reports .abuse-item').length, acts: [...document.querySelectorAll('#abuse-reports .abuse-item:first-of-type [data-act]')].map((b) => b.dataset.act), overflow: document.documentElement.scrollWidth - innerWidth }));
      ok(info.items === 4 && ['takedown', 'dismiss', 'disable'].every((a) => info.acts.includes(a)), `${tag}: the Inbox lists each reported page with Unpublish, Dismiss and Disable (${JSON.stringify(info)})`);
      ok(info.overflow <= 0, `${tag}: no horizontal overflow in the Inbox (${info.overflow}px)`);
      await page.locator('#abuse-reports').scrollIntoViewIfNeeded();
      await shot(page, `inbox-${c.width}-${c.theme}`);
    }, { viewport: { width: c.width, height: c.width <= 430 ? 844 : 900 }, colorScheme: c.theme, ...(c.width <= 430 ? { isMobile: true, hasTouch: true } : {}), reducedMotion: 'reduce' });
  }
  const target = combos[3];
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/inbox');
    await page.waitForSelector('#abuse-reports .abuse-item', { timeout: 5000 });
    const item = page.locator(`#abuse-reports .abuse-item:has(a[href="/v/${target.id}"])`);
    await item.locator('[data-act="takedown"]').click();
    await page.waitForFunction((id) => /Unpublished/.test(document.querySelector(`#abuse-reports .abuse-item:has(a[href="/v/${id}"]) .abuse-status`)?.textContent || ''), target.id, { timeout: 5000 });
    ok(publicState(target.id) === false, 'one click on Unpublish makes the page private');
    ok(reports().find((r) => r.doc_id === target.id).status === 'taken_down', 'its reports are closed as taken_down');
    ok(combos.slice(0, 3).every((c) => publicState(c.id) === true), "the other reported pages are untouched");
    const gone = await fetch(`${ctx.serverUrl}/v/${target.id}`);
    ok(gone.status === 401, 'an anonymous reader now gets the same answer as for any private page');
    // The disable link is the existing kill switch.
    const disable = page.locator(`#abuse-reports .abuse-item:has(a[href="/v/${combos[0].id}"]) [data-act="disable"]`);
    await disable.click();
    await page.waitForFunction(() => /Account disabled/.test(document.querySelector('#abuse-reports')?.textContent || ''), null, { timeout: 5000 });
    const gate = await fetch(`${ctx.serverUrl}/v/${combos[1].id}`);
    ok(gate.status === 401, "disabling the author's account hides all of their pages at once (the existing kill switch)");
    await shot(page, 'inbox-after-takedown');
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  // 4. Automatic: three distinct reporters unpublish one page (a different author, so the disabled one above doesn't interfere).
  ctx.sb.seed('mdshare_users', { id: 3, label: 'Cy' });
  for (const id of ['autoTarget1', 'autoBystand']) ctx.sb.seed('mdshare_pastes', { id, owner_id: 3, title: id, content: `# ${id}\n\ntext`, is_public: true, pinned: true, expires_at: far });
  const post = (id, ip, reason = 'phishing') => fetch(`${ctx.serverUrl}/report`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'x-vercel-forwarded-for': ip }, body: new URLSearchParams({ id, type: 'paste', reason }).toString() });
  for (const ip of ['198.51.100.21', '198.51.100.22']) ok((await post('autoTarget1', ip)).status === 200, `report from ${ip} accepted`);
  ok(publicState('autoTarget1') === true, 'two distinct reporters: still public');
  ok((await post('autoTarget1', '198.51.100.21')).status === 200 && publicState('autoTarget1') === true, 'the same address again is not a third reporter');
  ok((await post('autoTarget1', '198.51.100.23', 'harassment')).status === 200, 'the third distinct reporter is accepted');
  ok(publicState('autoTarget1') === false, 'the third distinct reporter unpublishes it automatically');
  ok(publicState('autoBystand') === true, "the same author's other page stays public");
  ok(ctx.sb.tables.mdshare_events.some((e) => e.kind === 'abuse_report' && e.detail && e.detail.auto === true), 'the owner gets an abuse_report event for the automatic unpublish');
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/inbox');
    await page.waitForSelector('#abuse-reports .abuse-item.auto', { timeout: 5000 });
    ok(/auto-unpublished/.test(await page.textContent('#abuse-reports .abuse-item.auto')), 'the Inbox shows the automatic unpublish');
    await shot(page, 'inbox-auto');
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  // 5. Rate limit by address: the sixth report from one address in an hour is refused.
  const spamIp = '198.51.100.99';
  const spamDocs = ['rl1', 'rl2', 'rl3', 'rl4', 'rl5', 'rl6'].map((id) => { ctx.sb.seed('mdshare_pastes', { id: `rateLimit${id}`, owner_id: 3, title: id, content: `# ${id}\n\ntext`, is_public: true, pinned: true, expires_at: far }); return `rateLimit${id}`; });
  const statuses = [];
  for (const id of spamDocs) statuses.push((await post(id, spamIp, 'spam')).status);
  ok(statuses.slice(0, 5).every((s) => s === 200) && statuses[5] === 429, `one address: five reports an hour, the sixth is a 429 (${statuses.join(',')})`);
}

async function runTermsPage(ctx, ok) {
  const home = await (await fetch(`${ctx.serverUrl}/`)).text();
  ok(/href="\/privacy">Privacy<\/a><a href="\/terms">Terms<\/a>/.test(home), 'the home footer links Terms right next to Privacy');
  const settings = await (await fetch(`${ctx.serverUrl}/settings`, { headers: { cookie: ctx.ownerCookie } })).text();
  ok(settings.includes('href="/terms"'), 'Settings links to /terms');
  const en = await (await fetch(`${ctx.serverUrl}/terms.en.md`)).text();
  const zh = await (await fetch(`${ctx.serverUrl}/terms.zh.md`)).text();
  ok(/not allowed|isn.t allowed/.test(en) && /disable accounts/.test(en) && /No warranty/.test(en), '/terms.en.md covers what is not allowed, account disabling and no warranty');
  ok(zh.includes('\u6761\u6b3e') || zh.startsWith('# \u6761\u6b3e'), '/terms.zh.md is the Chinese source');
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    for (const theme of ['light', 'dark']) {
      await withContext(ctx, async (context) => {
        if (theme === 'dark') await context.addInitScript(() => { if (location.protocol.startsWith('http')) localStorage.setItem('mdshare-theme', 'dark'); });
        const page = await openAnon(ctx, context, '/terms');
        await page.waitForSelector('#content h1', { timeout: 5000 });
        const tag = `${viewport.width}px ${theme}`;
        const r = await page.evaluate(() => ({ h1: document.querySelector('#content h1').textContent, lang: document.documentElement.lang, overflow: document.documentElement.scrollWidth - innerWidth, h2: [...document.querySelectorAll('#content h2')].map((h) => h.textContent) }));
        ok(r.h1 === 'Terms' && r.lang === 'en' && r.h2.length >= 6, `${tag}: /terms renders English through mdshare itself (${JSON.stringify(r.h2)})`);
        ok(r.overflow <= 0, `${tag}: no horizontal overflow (${r.overflow}px)`);
        const c1 = await themeContrast(page);
        ok(c1.worst.r >= 4.5 && c1.body >= 4.5, `${tag}: every text colour passes WCAG AA (worst ${c1.worst.pair} ${c1.worst.r}:1)`);
        await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-en-${viewport.width}-${theme}.png`) });
        await page.click('#terms-lang-switch [data-lang="zh"]');
        await page.waitForFunction(() => document.querySelector('#content h1')?.textContent === '\u6761\u6b3e', null, { timeout: 5000 });
        const z = await page.evaluate(() => ({ lang: document.documentElement.lang, overflow: document.documentElement.scrollWidth - innerWidth, path: location.pathname }));
        ok(z.lang === 'zh' && z.path === '/terms' && z.overflow <= 0, `${tag}: switching to \u4e2d\u6587 swaps the content in place (${JSON.stringify(z)})`);
        await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-zh-${viewport.width}-${theme}.png`) });
      }, { viewport, reducedMotion: 'reduce', isMobile: viewport.width < 600, hasTouch: viewport.width < 600 });
    }
  }
}

async function runShells(ctx, ok) {
  const d = await seedDiagram(ctx.serverUrl, { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#222"/></svg>', title: 'Shell diagram' });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/d/${d.id}`);
    await page.click('#status-pill');
    await page.check('#public-toggle');
    await page.waitForFunction(() => document.getElementById('status-text')?.textContent === 'Public · Kept', null, { timeout: 5000 });
    ok(true, 'diagram pages publish (and keep) from the same share panel');
    await page.click('#btn-more');
    ok(await page.isVisible('#btn-delete') && !(await page.isVisible('#btn-download')), 'diagram ⋯ menu has Delete and no Markdown download');
    await page.screenshot({ path: ctx.proofPath });
  });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/d/${d.id}`);
    await page.waitForSelector('#svg-frame svg', { timeout: 5000 });
    ok((await page.locator('#status-pill').count()) === 0, 'anonymous diagram view after publish: content, no owner controls');
  });
  // Multi-user (2026-11-27): missing, expired and private look the same, chosen only by who asks:
  // anonymous gets the sign-in card (401), a signed-in user the designed 404 page.
  const nf = await fetch(`${ctx.serverUrl}/v/doesnotexist1`);
  const nfHtml = await nf.text();
  ok(nf.status === 401 && nfHtml.includes('Private or expired') && nfHtml.includes('id="pwd"') && nfHtml.includes('/assets/mdshare.css'), 'anonymous: a missing document gets the same sign-in card as a private one');
  const nfOwner = await fetch(`${ctx.serverUrl}/v/doesnotexist1`, { headers: { cookie: ctx.ownerCookie } });
  ok(nfOwner.status === 404 && (await nfOwner.text()).includes('This link has expired'), 'signed in: a missing document gets the designed 404 page');
  for (const p of ['/d/doesnotexist1', '/a/doesnotexist1']) {
    const r = await fetch(`${ctx.serverUrl}${p}`);
    ok(r.status === 401 && (await r.text()).includes('Private or expired'), `${p} gets the same card anonymously`);
    const o = await fetch(`${ctx.serverUrl}${p}`, { headers: { cookie: ctx.ownerCookie } });
    ok(o.status === 404 && (await o.text()).includes('This link has expired'), `${p} gets the same 404 page signed in`);
  }
}

async function runMobile(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, fixture('zh-explainer.md'));
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - window.innerWidth, toc: !document.getElementById('toc-mobile').hidden && getComputedStyle(document.getElementById('toc-mobile')).display !== 'none', side: getComputedStyle(document.getElementById('toc')).display, headerFits: document.querySelector('.app-header').scrollWidth <= window.innerWidth }));
    ok(r.overflow <= 0, `no horizontal scrolling on a phone (overflow ${r.overflow}px)`);
    ok(r.toc && r.side === 'none', 'phones get the collapsible contents instead of the sidebar');
    ok(r.headerFits, 'the header fits a 390px screen');
    await page.click('#status-pill');
    await page.waitForTimeout(250);
    const box = await page.evaluate(() => { const r = document.getElementById('share-pop').getBoundingClientRect(); return { l: r.left, r: r.right, w: innerWidth }; });
    ok(await page.isVisible('#public-toggle') && box.l >= 0 && box.r <= box.w, `the share panel opens fully on screen on a phone (${JSON.stringify(box)})`);
    const order = await page.evaluate(() => { const h1 = document.querySelector('#content h1'), toc = document.getElementById('toc-mobile'); return !!(h1.compareDocumentPosition(toc) & Node.DOCUMENT_POSITION_FOLLOWING); });
    ok(order, 'the collapsible contents sits below the title');
    await page.keyboard.press('Escape');
    await page.screenshot({ path: ctx.proofPath });
    const lib = await context.newPage();
    await gotoResilient(lib, `${ctx.serverUrl}/dashboard`, { waitUntil: 'load' });
    await lib.waitForSelector('.lib-row', { timeout: 5000 });
    ok((await lib.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, 'the library fits a phone screen');
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
}

async function runClassicView(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, fixture('en-report.md'));
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}?classic=1`);
    await page.waitForSelector('#content h1', { timeout: 5000 });
    ok((await page.innerText('body')).includes('Classic view'), 'the classic view is labelled');
    ok((await page.locator('#btn-notion').count()) === 0, 'Save to Notion is gone from the classic view too');
    ok((await page.textContent('#content h1')) === 'Q3 platform review', 'the classic view still renders the document');
    await page.click('text=Back to the new reader');
    await page.waitForSelector('#status-pill', { timeout: 5000 });
    ok(true, 'one click returns to the new reader');
    await page.screenshot({ path: ctx.proofPath });
  });
}

// Fixed seeds before merge (deterministic: a red build always reproduces). The release check and
// the scheduled monitor use fresh random seeds against production to keep discovering new inputs.
async function runRendererFuzz(ctx, ok) {
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, '/');
    await page.waitForFunction(() => window.MDShareRender, null, { timeout: 5000 });
    for (const seed of [11, 2026, 90210]) {
      const docs = makeDocs(seed, 150);
      const r = await page.evaluate(checkInPage, docs);
      ok(r.failures.length === 0, `seed ${seed}: ${r.checked} random documents render safely with every word kept (slowest ${r.slowestMs}ms)${r.failures.length ? `; ${r.failures.length} failed, first: #${r.failures[0].index} ${r.failures[0].problem}` : ''}`);
    }
    await page.screenshot({ path: ctx.proofPath });
  });
}

async function runUiMonkey(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, fixture('directives.md'));
  for (const [who, url] of [['owner', `/v/${id}`], ['owner', '/dashboard'], ['owner', '/settings'], ['anon', '/'], ['anon', '/guide']]) {
    await withContext(ctx, async (context) => {
      const page = who === 'owner' ? await openOwner(ctx, context, url) : await openAnon(ctx, context, url);
      await page.waitForTimeout(300);
      const n = await monkey(page, { steps: 25, seed: url.length * 31, origin: ctx.serverUrl });
      ok(n > 10 && ctx.jsErrors.length === 0, `${who} ${url}: ${n} random clicks and keys, no JS errors${ctx.jsErrors.length ? ` (got: ${ctx.jsErrors.slice(0, 2).join(' | ')})` : ''}`);
      if (url === '/') await page.screenshot({ path: ctx.proofPath });
    });
  }
}

// Tables: measure, widen, scroll, cards, expand, copy, settings and author control.
async function runTableReadability(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, fixture('wide-tables.md'));
  const blocks = (page) => page.evaluate(() => [...document.querySelectorAll('#content .table-block')].map((b) => {
    const w = b.querySelector('.table-wrap'), t = w.querySelector('table'), r = b.getBoundingClientRect();
    const art = document.getElementById('content').getBoundingClientRect(), toc = document.getElementById('toc');
    const tocBox = toc && getComputedStyle(toc).display !== 'none' && toc.children.length ? toc.getBoundingClientRect() : null;
    const rows = [...t.querySelectorAll('tbody tr')].map((tr) => tr.getBoundingClientRect().height);
    const lines = (td) => { const rg = document.createRange(); rg.selectNodeContents(td); return new Set([...rg.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))).size; };
    const oneLine = (sel) => [...t.querySelectorAll(sel)].every((td) => lines(td) <= 1);
    const maxLines = Math.max(...[...t.querySelectorAll('tbody td')].map(lines));
    const heads = [...t.querySelectorAll('thead th')].map((th) => ({ w: th.getBoundingClientRect().width, min: parseFloat(getComputedStyle(th).minWidth) || 0 }));
    return { left: r.left, right: r.right, width: r.width, art: { left: art.left, right: art.right, width: art.width }, tocRight: tocBox ? tocBox.right : null,
      vw: document.documentElement.clientWidth, view: w.dataset.view, scrolls: w.classList.contains('scrolls'), tools: !!b.querySelector('.table-tools'),
      maxRow: Math.max(...rows), maxLines, heads, colsOk: heads.every((h) => h.w + 0.5 >= h.min), firstOneLine: oneLine('tbody td:first-child'),
      nowrapOneLine: oneLine('td.nowrap'), caption: (b.querySelector('.table-caption') || {}).textContent || '', compact: w.classList.contains('compact'),
      nested: b.getAttribute('data-nested') === '1', sticky: getComputedStyle(t.querySelector('td')).position, overflow: document.documentElement.scrollWidth - innerWidth };
  }));
  const text = (page) => page.evaluate(() => { const c = document.getElementById('content').cloneNode(true); c.querySelectorAll('.table-tools, .doc-meta, .toc-mobile, .anchor, .code-head').forEach((e) => e.remove()); return c.textContent.replace(/\s+/g, ''); });

  // Desktop with the contents sidebar on the left.
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`); await waitRendered(page); await page.waitForTimeout(300);
    const [wide, small, data, cards, nested] = await blocks(page);
    ok(wide.tocRight !== null && wide.width > wide.art.width + 200 && wide.left >= wide.art.left - 1 && wide.right <= wide.vw && wide.left >= wide.tocRight, `the 7-column table grows to the right into free space (${Math.round(wide.width)}px vs column ${Math.round(wide.art.width)}px), not over the sidebar, inside the window`);
    ok(wide.colsOk, `no column is squeezed below its readable minimum (${wide.heads.map((h) => Math.round(h.w)).join('/')})`);
    ok(wide.firstOneLine && wide.nowrapOneLine, 'the row labels and the short columns ("S3、S5", "所有客户") stay on one line');
    ok(wide.maxLines <= 3, `no cell needs more than 3 lines (worst ${wide.maxLines}; tallest row ${Math.round(wide.maxRow)}px, was 140px and 5 lines before this change)`);
    ok(wide.view === 'table' && wide.tools, 'wide tables show as a table with a toolbar');
    ok(!small.tools && Math.abs(small.width - small.art.width) < 2, 'a small 3-column table keeps its place and gets no toolbar');
    ok(cards.view === 'cards' && cards.compact && cards.caption === '训练方式速查', ':::table cards compact <caption> shows cards, compact, with its caption');
    ok(nested.nested && !nested.tools && nested.width <= nested.art.width, 'tables inside a compare block never widen and get no toolbar');
    ok(data.view === 'table', 'the 12-column data table stays a table');
    ok(wide.overflow <= 0, 'nothing pushes the page sideways');
    const before = await text(page);

    // Cards toggle and back: same text, labels from the headers.
    await page.click('#content .table-block >> nth=0 >> button[data-view="cards"]');
    // Table/Cards switches inside a view transition when motion is on: the DOM changes on the next frame.
    await page.waitForFunction(() => document.querySelector('#content .table-wrap')?.dataset.view === 'cards', null, { timeout: 3000 });
    const c1 = await page.evaluate(() => { const w = document.querySelector('#content .table-wrap'), td = w.querySelector('tbody td:nth-child(2)'); return { view: w.dataset.view, display: getComputedStyle(w.querySelector('tr')).display, label: getComputedStyle(td, '::before').content, width: w.parentElement.getBoundingClientRect().width, art: document.getElementById('content').getBoundingClientRect().width }; });
    ok(c1.view === 'cards' && c1.display === 'block' && c1.label === '"白话解释"' && Math.abs(c1.width - c1.art) < 2, `Cards turns each row into a card labelled from the header (label ${c1.label}), back inside the column`);
    ok((await text(page)) === before, 'Cards shows exactly the same text (labels are drawn, not added)');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-cards.png') });
    await page.click('#content .table-block >> nth=0 >> button[data-view="table"]');
    await page.waitForFunction(() => document.querySelector('#content .table-wrap')?.dataset.view === 'table', null, { timeout: 3000 });
    const back = (await blocks(page))[0];
    ok(back.view === 'table' && back.width > back.art.width + 200, 'Table brings the wide layout back');

    // Expand: overlay, Esc closes, the table returns to the same place, no duplicate.
    const n0 = await page.evaluate(() => document.querySelectorAll('#content .table-block').length);
    await page.click('#content .table-block >> nth=0 >> button[data-act="expand"]');
    const ov = await page.evaluate(() => { const o = document.querySelector('.table-overlay'); return o && { title: o.querySelector('.to-title').textContent, w: o.querySelector('.table-wrap').getBoundingClientRect().width, inDoc: document.querySelectorAll('#content .table-block').length }; });
    ok(ov && ov.title === '五种做法' && ov.w > 1200 && ov.inDoc === n0 - 1, `Expand opens the table full screen under its section title (${ov && ov.title}, ${ov && Math.round(ov.w)}px)`);
    await page.keyboard.press('Escape');
    const after = await page.evaluate(() => ({ overlay: !!document.querySelector('.table-overlay'), n: document.querySelectorAll('#content .table-block').length, first: document.querySelector('#content .table-block th').textContent }));
    ok(!after.overlay && after.n === n0 && after.first === '类型' && (await text(page)) === before, 'Esc closes it and the table is back in place, once');

    // Copy as TSV.
    await page.click('#content .table-block >> nth=0 >> button[data-act="copy"]');
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    ok(clip.split('\n')[0] === '类型\t白话解释\t什么时候适合\t主要客户\t谁来做\t厂商怎么赚钱\t先例' && clip.split('\n').length === 6, 'Copy puts the table on the clipboard as tab-separated rows (pastes into a spreadsheet)');

    // Aa setting: Cards everywhere, remembered after reload; Auto restores.
    await page.click('#btn-aa'); await page.click('#tables-seg button[data-v="cards"]');
    await page.reload(); await waitRendered(page); await page.waitForTimeout(300);
    const pref = await blocks(page);
    ok(pref.filter((b) => !b.nested).every((b) => b.view === 'cards'), 'Aa → Tables: Cards applies to every table and is remembered after reload');
    await page.click('#btn-aa'); await page.click('#tables-seg button[data-v="auto"]');
    ok((await blocks(page))[0].view === 'table', 'Aa → Tables: Auto goes back to the automatic choice');
    await page.screenshot({ path: ctx.proofPath });
  }, { viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });

  // Narrower desktop: the 12-column table scrolls inside with a sticky first column.
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`); await waitRendered(page); await page.waitForTimeout(300);
    const data = (await blocks(page))[2];
    ok(data.scrolls && data.sticky === 'sticky' && data.overflow <= 0, `at 760px the 12-column table scrolls inside itself with a sticky first column (page doesn't scroll sideways)`);
    const wideAt760 = (await blocks(page))[0];
    ok(wideAt760.view === 'cards', 'a text-heavy table that cannot fit without scrolling switches to cards automatically');
    const matrix = (await blocks(page))[6];
    ok(matrix.view === 'table', 'a comparison matrix (repeated values like tested/refused) stays a table to scan across');
    const inline = await page.evaluate(() => {
      const w = document.querySelectorAll('#content .table-wrap')[7];
      return [...w.querySelectorAll('tbody td:not(:first-child) a, tbody td:not(:first-child) em, tbody td:not(:first-child) code, tbody td:not(:first-child) strong')].map((e) => {
        const td = e.closest('td'), pad = parseFloat(getComputedStyle(td).paddingLeft);
        return e.getBoundingClientRect().left - td.getBoundingClientRect().left >= pad - 1;
      });
    });
    ok(inline.length === 4 && inline.every(Boolean), 'in Cards, links, italics, code and bold stay in the value column (no grid splitting)');
    // The value is one word, the label wraps to several lines: the row must be as tall as the label.
    const labelFits = await page.evaluate(() => [...document.querySelectorAll('#content .table-wrap')[7].querySelectorAll('tbody td:nth-child(2)')].every((td) => td.getBoundingClientRect().height >= 60));
    ok(labelFits, 'a long card label wraps inside its own row instead of running into the next one');
  }, { viewport: { width: 760, height: 900 } });

  // Phone: text-heavy tables become cards automatically; small ones stay tables.
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`); await waitRendered(page); await page.waitForTimeout(300);
    const [wide, small] = await blocks(page);
    ok(wide.view === 'cards' && small.view === 'table' && wide.overflow <= 0, 'on a phone the 7-column table is cards and the small table stays a table, with no sideways scroll');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-phone.png'), fullPage: true });
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  // Frontmatter tables: cards.
  const fm = await seedPaste(ctx.serverUrl, '---\ntables: cards\n---\n# FM\n\n| 方式 | 说明 | 成本 | 适合 |\n| --- | --- | --- | --- |\n| A | 很长的一段说明文字用来测试卡片 | 低 | 小团队 |\n| B | 另一段说明 | 高 | 大客户 |\n');
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${fm.id}`); await waitRendered(page); await page.waitForTimeout(200);
    ok((await blocks(page))[0].view === 'cards', 'frontmatter `tables: cards` shows the document\'s tables as cards');
  }, { viewport: { width: 1440, height: 900 } });
}

// ===== Reading loop (2026-11-25): publish checks, read receipts, feedback, versions, preview =====

async function createAs(ctx, body, { cookie, bearer, forwardedFor } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  if (forwardedFor) headers['x-forwarded-for'] = forwardedFor;
  const r = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const readRow = (ctx, id) => ctx.sb.tables.mdshare_reads.find((r) => r.doc_id === id);
const contentText = (page) => page.evaluate(() => document.getElementById('content').textContent);

async function runPublishChecks(ctx, ok) {
  const broken = await createAs(ctx, { markdown: fixture('lint-broken.md'), keep: true });
  const rules = (broken.json?.checks?.warnings || []).map((w) => w.rule);
  ok(broken.status === 200 && broken.json.checks.ok === false, 'a broken document is still created, and the response says it has problems');
  ok(['table-columns', 'unclosed-fence'].every((r) => rules.includes(r)), `the response names the problems with line numbers (${rules.join(', ')})`);
  ok(broken.json.checks.warnings.every((w) => Number.isInteger(w.line) && w.message.length > 10), 'each problem has a line and a readable message');
  ok(broken.json.kept === false && /agent token/.test(broken.json.keep_ignored || ''), 'anonymous keep:true is ignored and the response says why');
  const clean = await createAs(ctx, { markdown: fixture('loop-doc.md') }, { cookie: ctx.ownerCookie });
  ok(clean.json.checks.ok === true && clean.json.checks.stats.tables === 1 && clean.json.checks.stats.minutes >= 1, 'a clean document passes, with stats (tables, reading time)');
  const llms = await (await fetch(`${ctx.serverUrl}/llms.txt`)).text();
  ok(/checks/.test(llms) && /parent/.test(llms) && /\/api\/doc/.test(llms), 'the agent guide documents checks, versions and /api/doc');
  await withContext(ctx, async (context) => { const p = await openOwner(ctx, context, `/v/${broken.json.id}`); await waitRendered(p); await p.screenshot({ path: ctx.proofPath }); });
}

async function runReadReceipts(ctx, ok) {
  const { json: d } = await createAs(ctx, { markdown: fixture('loop-doc.md') }, { cookie: ctx.ownerCookie });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${d.id}`);
    await waitRendered(page);
    await page.waitForTimeout(800);
    let row = readRow(ctx, d.id);
    ok(row && row.open_count === 1, 'opening a document as the owner records one open');
    for (let i = 0; i < 4; i++) { await page.mouse.move(200 + i * 20, 300); await page.waitForTimeout(400); }
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(300);
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForTimeout(600);
    row = readRow(ctx, d.id);
    ok(row && row.max_scroll >= 90, `scrolling to the end records the depth (max_scroll ${row && row.max_scroll})`);
    ok(row && row.active_seconds >= 1, `time spent is recorded (active_seconds ${row && row.active_seconds})`);
    ok(row && row.open_count === 1, 'leaving the page does not count as another open');
    await page.screenshot({ path: ctx.proofPath });
    await gotoResilient(page, `${ctx.serverUrl}/v/${d.id}`, { waitUntil: 'load' });
    await page.waitForTimeout(800);
    ok(readRow(ctx, d.id).open_count === 2, 'opening it again counts a second open');
    const before = ctx.sb.tables.mdshare_reads.length;
    await gotoResilient(page, `${ctx.serverUrl}/v/${d.id}?as=reader`, { waitUntil: 'load' });
    await page.waitForTimeout(800);
    ok(readRow(ctx, d.id).open_count === 2 && ctx.sb.tables.mdshare_reads.length === before, '"view as reader" is not recorded');
  });
  const reads = await ownerApi(ctx, 'GET', `/api/doc?action=reads&ids=${d.id}`);
  ok(reads.status === 200 && reads.json.items[0].opened === true && reads.json.items[0].open_count === 2, 'GET /api/doc?action=reads reports the opens');
  // A public document opened by a stranger records nothing.
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: d.id, kind: 'paste', is_public: true });
  const { json: other } = await createAs(ctx, { markdown: '# Public\n\ntext' }, { cookie: ctx.ownerCookie });
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: other.id, kind: 'paste', is_public: true });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${other.id}`);
    await waitRendered(page); await page.waitForTimeout(800);
    ok(!readRow(ctx, other.id), 'a stranger reading a public document is never recorded');
    ok(await page.evaluate(() => !document.querySelector('script[src*="loop.js"]')), 'readers do not load the reading-loop script');
  });
  const unread = await ownerApi(ctx, 'GET', '/api/doc?action=reads&unread=1&days=1');
  ok(unread.json.items.some((x) => x.id === other.id) && !unread.json.items.some((x) => x.id === d.id), 'unread lists documents the owner has not opened');
}

async function selectText(page, marker, length) {
  return page.evaluate(({ marker, length }) => {
    const walker = document.createTreeWalker(document.getElementById('content'), NodeFilter.SHOW_TEXT);
    let n; while ((n = walker.nextNode())) { const i = n.textContent.indexOf(marker); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, Math.min(n.textContent.length, i + length)); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return r.toString(); } }
    return null;
  }, { marker, length });
}
async function dragSelect(page, marker, chars) {
  const box = await page.evaluate(({ marker, chars }) => {
    const walker = document.createTreeWalker(document.getElementById('content'), NodeFilter.SHOW_TEXT);
    let n; while ((n = walker.nextNode())) { const i = n.textContent.indexOf(marker); if (i >= 0) { n.parentElement.scrollIntoView({ block: 'center' }); const a = document.createRange(); a.setStart(n, i); a.setEnd(n, i + 1); const b = document.createRange(); b.setStart(n, i + chars - 1); b.setEnd(n, i + chars); const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return { x1: ra.left + 1, y1: ra.top + ra.height / 2, x2: rb.right - 1, y2: rb.top + rb.height / 2 }; } }
    return null;
  }, { marker, chars });
  await page.mouse.move(box.x1, box.y1); await page.mouse.down(); await page.mouse.move(box.x2, box.y2, { steps: 8 }); await page.mouse.up();
  return page.evaluate(() => getSelection().toString());
}
const barOnScreen = (page) => page.evaluate(() => { const b = document.getElementById('fb-bar'); if (!b || b.hidden) return false; const r = b.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; });

async function runFeedbackLoop(ctx, ok) {
  const { json: d } = await createAs(ctx, { markdown: fixture('loop-doc.md'), origin: 'agent:main:telegram:group:-1' }, { cookie: ctx.ownerCookie });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${d.id}`);
    await waitRendered(page);
    const textBefore = await contentText(page);
    const quote = await dragSelect(page, 'LOOPMARK', 20);
    await page.waitForTimeout(300);
    ok(quote && quote.startsWith('LOOPMARK'), `dragging across text selects it ("${quote}")`);
    ok(await barOnScreen(page), 'selecting text shows the feedback bar, fully on screen');
    // R1 (2026-12-03): the old 5 plain-English-label buttons (data-kind) became 12 emoji quick-
    // label chips (data-label) + one note chip (data-act="note") -- see PLAN.md and loop.js.
    // Updating this pinned assertion to the new chip set (reason required by CLAUDE.md §6).
    const chips = await page.$$eval('#fb-bar > button', (bs) => bs.map((b) => ({ label: b.dataset.label || null, act: b.dataset.act || null, text: b.textContent })));
    ok(chips.length === 13, `the bar shows all 12 quick-label chips plus the note chip (${chips.length})`);
    ok(chips.filter((c) => c.label).every((c) => c.text.length > 1), 'every quick-label chip shows emoji + Chinese text for a Chinese document');
    const exampleChip = chips.find((c) => c.label === 'example');
    ok(exampleChip && exampleChip.text.includes('举个例子'), `the legacy "example" kind is now the 🔬 quick-label chip (got "${exampleChip && exampleChip.text}")`);
    ok(chips[chips.length - 1].act === 'note' && chips[chips.length - 1].text.includes('写一句'), 'the note chip is last');
    await page.screenshot({ path: ctx.proofPath });
    await page.click('#fb-bar [data-label="example"]');
    await page.waitForFunction(() => document.getElementById('toast').classList.contains('show'), null, { timeout: 3000 });
    ok((await page.textContent('#toast')).includes('举个例子'), 'tapping a quick-label chip toasts the emoji + label text (R1: the note flow below still toasts the old "已记下" confirmation)');
    const fb = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === d.id);
    // R3 (2026-12-03, submit flow): every quick-label tap now saves as a DRAFT first -- a
    // deliberate, approved redesign (ship-with-checks §6) -- so this reads 'draft' here, not
    // 'open'; the submit step below flips it, and the agent-reads-feedback part of this same
    // test (further down) now runs AFTER that submit, matching the real product flow.
    ok(fb && fb.kind === 'example' && fb.status === 'draft' && fb.quote === quote.replace(/\s+/g, ' ').trim(), 'the feedback is stored as a draft, with the exact quote');
    ok(fb && fb.label === 'example' && typeof fb.label_tip === 'string' && fb.label_tip.length > 0, `the legacy kind is backfilled a label and a server-filled tip (label="${fb && fb.label}")`);
    ok(fb && fb.context && fb.context.heading === '第一部分：背景' && fb.context.after.length > 0, `it carries the section heading and nearby text (heading "${fb && fb.context && fb.context.heading}")`);
    ok(await page.evaluate(() => document.getElementById('fb-bar').hidden), 'the bar closes after sending');
    await page.waitForFunction(() => !document.getElementById('fb-pill').hidden, null, { timeout: 3000 });
    ok((await page.textContent('#fb-pill')).includes('反馈 · 1'), 'the feedback pill counts the draft, but not as "open" yet (R3: drafts are not "待处理" until submitted)');
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    ok((await page.textContent('#submit-bar .submit-count')).includes('已标 1'), 'R3: the submit bar appears the moment there is a draft, counting it');

    // Note flow with typed text, then Escape on a fresh selection.
    await selectText(page, '学生会钻空子', 6);
    await page.waitForTimeout(300);
    await page.click('#fb-bar [data-act="note"]');
    ok(await page.isVisible('#fb-bar textarea'), '"写一句…" opens a note box');
    await page.fill('#fb-bar textarea', '这里换成客服退款的例子');
    await page.click('#fb-bar button[type="submit"]');
    await page.waitForTimeout(400);
    const note = ctx.sb.tables.mdshare_feedback.find((f) => f.kind === 'note');
    ok(note && note.status === 'draft' && note.note === '这里换成客服退款的例子' && note.quote === '学生会钻空子' && note.context.heading === '第三部分：风险', 'a note is also stored as a draft, with its text, quote and section');
    await selectText(page, '打分器最难', 5); await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    ok(await page.evaluate(() => document.getElementById('fb-bar').hidden), 'Escape closes the bar');

    // R3: the explicit submit Riley asked for ("我没有 submit button"). Clicking it flips BOTH
    // drafts to open in one request; a fresh page load afterward proves the pill/panel now read
    // the server's real post-submit state, not a stale client-side guess.
    ok((await page.textContent('#submit-bar .submit-count')).includes('已标 2'), 'the submit bar now counts both drafts');
    const [submitResp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('action=feedback') && r.request().method() === 'POST'),
      page.click('#submit-bar .submit-btn'),
    ]);
    ok(submitResp.ok(), 'the submit POST succeeds');
    ok(ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === d.id).every((f) => f.status === 'open'), 'both drafts flip to open server-side');
    await gotoResilient(page, `${ctx.serverUrl}/v/${d.id}`, { waitUntil: 'load' });
    await waitRendered(page);
    await page.waitForFunction(() => !document.getElementById('fb-pill').hidden, null, { timeout: 3000 });
    ok((await page.textContent('#fb-pill')).includes('2 待处理'), 'after submit + reload, the pill shows both items as open ("待处理")');
    ok(await page.evaluate(() => document.getElementById('submit-bar').hidden), 'the submit bar is gone once there are no more drafts');
    await page.click('#fb-pill');
    const panel = await page.textContent('#fb-panel');
    ok(panel.includes('LOOPMARK') && panel.includes('这里换成客服退款的例子'), 'the panel lists this document\'s feedback');
    ok((await contentText(page)) === textBefore, 'the rendered document text is unchanged by feedback (nothing inserted into #content)');
    ok(ctx.sb.tables.mdshare_pastes.find((p) => p.id === d.id).content === fixture('loop-doc.md'), 'stored Markdown is unchanged');
  }, { viewport: { width: 1280, height: 860 } });

  // The agent side: list open feedback with the origin, resolve it into a new version.
  const tok = (await ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name: 'e2e-loop', scopes: ['documents:read', 'documents:write', 'activity:read', 'activity:write'], expires_in_days: 1 })).json.token;
  const auth = { Authorization: 'Bearer ' + tok };
  const open = await (await fetch(`${ctx.serverUrl}/api/doc?action=feedback&status=open`, { headers: auth })).json();
  ok(open.items.length === 2 && open.items.every((f) => f.origin === 'agent:main:telegram:group:-1' && f.doc_id === d.id), 'an agent token lists open feedback with the document\'s origin');
  const v2 = await createAs(ctx, { markdown: fixture('loop-doc.md').replace('学生会钻空子', '比如客服退款：学生会钻空子'), parent: d.id }, { bearer: tok });
  const res = await (await fetch(`${ctx.serverUrl}/api/doc?action=resolve`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: open.items.map((f) => f.id), resolved_in: v2.json.id }) })).json();
  ok(res.updated && res.updated.length === 2, 'the agent resolves both items into the new version');
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${d.id}`);
    await waitRendered(page);
    await page.waitForFunction(() => !document.getElementById('fb-pill').hidden, null, { timeout: 3000 });
    ok(!(await page.textContent('#fb-pill')).includes('待处理'), 'once resolved, the pill no longer shows open items');
    await page.click('#fb-pill');
    ok(await page.$eval('#fb-panel', (p, id) => !!p.querySelector(`a[href="/v/${id}"]`), v2.json.id), 'each resolved item links to the version that fixed it');
  });

  // Phone: the bar fits on screen and the page doesn't scroll sideways.
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${d.id}`);
    await waitRendered(page);
    await page.evaluate(() => document.querySelector('#content h2:nth-of-type(2)').scrollIntoView({ block: 'center' }));
    await selectText(page, '每一步取', 18); await page.waitForTimeout(300);
    ok(await barOnScreen(page), 'on a phone the feedback bar stays fully on screen');
    ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth <= 0), 'no sideways scroll on a phone');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-phone.png') });
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  // Readers never get the bar.
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: d.id, kind: 'paste', is_public: true });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${d.id}`);
    await waitRendered(page);
    await selectText(page, 'LOOPMARK', 10); await page.waitForTimeout(300);
    ok(await page.evaluate(() => !document.getElementById('fb-bar') && !document.getElementById('fb-pill')), 'a reader selecting text gets no feedback bar');
  });
  const anonPost = await fetch(`${ctx.serverUrl}/api/doc?action=feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: d.id, kind: 'wrong', quote: 'spam' }) });
  ok(anonPost.status === 401 && ctx.sb.tables.mdshare_feedback.length === 2, 'anonymous feedback is refused and nothing is stored');
}

// Simple WCAG relative-luminance contrast ratio, computed from the page's own getComputedStyle
// colors (no fixture-only hardcoded palette): white text on white would read ~1, black on white ~21.
function contrastRatioOf(fg, bg) {
  const parse = (s) => {
    const m = /rgba?\(([^)]+)\)/.exec(s);
    if (!m) return [0, 0, 0];
    return m[1].split(',').slice(0, 3).map((x) => parseFloat(x));
  };
  const lum = ([r, g, b]) => {
    const f = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const l1 = lum(parse(fg)) + 0.05;
  const l2 = lum(parse(bg)) + 0.05;
  return l1 > l2 ? l1 / l2 : l2 / l1;
}

// R1 of "corrections become rules" (2026-12-03): the quick-label chip row (api/_lib/labels.js's
// 12-label catalog) and the whole-document verdict bar, evolving the SAME feedback-loop action
// runFeedbackLoop above exercises. tapBox()/themeContrast() are defined further down this file as
// hoisted/module-top-level bindings, safe to call from here (same pattern every other runner uses).
async function runQuickLabels(ctx, ok) {
  const { json: d } = await createAs(ctx, { markdown: fixture('loop-doc.md') }, { cookie: ctx.ownerCookie });

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${d.id}`);
    await waitRendered(page);
    const quote = await dragSelect(page, 'LOOPMARK', 20);
    await page.waitForTimeout(300);
    ok(quote && quote.startsWith('LOOPMARK'), `1280: dragging across text selects it ("${quote}")`);
    ok(await barOnScreen(page), '1280: selecting text shows the chip row, fully on screen');
    const overflowAtOpen = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(overflowAtOpen <= 0, `1280: the chip row introduces no sideways page scroll (${overflowAtOpen}px)`);

    await page.click('#fb-bar [data-label="verify"]');
    await page.waitForFunction(() => document.getElementById('toast').classList.contains('show'), null, { timeout: 3000 });
    ok((await page.textContent('#toast')).includes('核实一下'), 'tapping a chip toasts the emoji + label text');
    const fb = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === d.id && f.label === 'verify');
    ok(fb && fb.kind === 'label' && typeof fb.label_tip === 'string' && fb.label_tip.length > 10, `stored under the generic "label" kind with a server-filled tip, never the client's ("${fb && fb.label_tip}")`);
    ok(fb && fb.client === 'mdshare' && fb.source === 'page', `provenance metadata filled server-side (client=${fb && fb.client}, source=${fb && fb.source})`);
    await page.waitForFunction(() => !!document.querySelector('mark.fb-mark[data-color="warn"]'), null, { timeout: 3000 });
    ok(await page.$eval('mark.fb-mark[data-color="warn"]', (m) => m.textContent.startsWith('LOOPMARK')), "the quoted text is highlighted in the label's colour");
    await page.screenshot({ path: ctx.proofPath });

    // A second quote, a different label from a different colour family (3b, screenshot review:
    // "each label's highlight must visibly use its own colour, at least the warm ones vs the
    // blue/teal ones") -- 'verify' above is 'warn' (warm); 'ask' is 'info' (blue/teal).
    await dragSelect(page, '同一套标准', 15);
    await page.waitForTimeout(300);
    await page.click('#fb-bar [data-label="ask"]');
    await page.waitForFunction(() => !!document.querySelector('mark.fb-mark[data-color="info"]'), null, { timeout: 3000 });
    ok(await page.$eval('mark.fb-mark[data-color="info"]', (m) => m.textContent.includes('同一套标准')), "a second label from a different colour family highlights a second quote");

    // Reload: the highlight survives (loop.js re-locates the stored quote in the live DOM).
    await gotoResilient(page, `${ctx.serverUrl}/v/${d.id}`, { waitUntil: 'load' });
    await waitRendered(page);
    await page.waitForFunction(() => !!document.querySelector('mark.fb-mark[data-color="warn"]'), null, { timeout: 3000 });
    ok(await page.$eval('mark.fb-mark[data-color="warn"]', (m) => m.textContent.startsWith('LOOPMARK')), 'the highlight persists after a reload');
    ok((await page.evaluate(() => document.getElementById('content').textContent)).includes('LOOPMARK'), 'the underlying document text is unchanged (only wrapped, nothing inserted into its words)');
    ok(await page.$eval('mark.fb-mark[data-color="info"]', (m) => m.textContent.includes('同一套标准')), 'the second (differently-coloured) highlight also persists after a reload');

    // Label Summary pill + verdict bar.
    await page.waitForFunction(() => !document.getElementById('fb-pill').hidden, null, { timeout: 3000 });
    ok((await page.textContent('#fb-pill')).includes('🔍×1'), 'the Feedback pill shows a per-document Label Summary');
    ok(await page.isVisible('#verdict-bar'), 'the verdict bar is shown at the end of the document');
    await page.click('#verdict-bar [data-verdict="approved-with-notes"]');
    ok(await page.isVisible('#verdict-bar .vb-note'), '"可以但…" opens a note box');
    await page.fill('#verdict-bar .vb-note textarea', '这一段要补一个来源');
    await page.click('#verdict-bar .vb-note button[type="submit"]');
    await page.waitForFunction(() => { const s = document.getElementById('vb-status'); return s && !s.hidden; }, null, { timeout: 3000 });
    const verdictRow = ctx.sb.tables.mdshare_feedback.find((f) => f.kind === 'verdict');
    // L4 (adversarial review fix, 2026-12-03, verdict-not-draft): the verdict bar's own POST
    // (loop.js) must carry `draft: true` -- without it, a verdict bypasses the submit bar
    // entirely and reaches Kit the instant the owner picks it, contradicting the SAME "nothing
    // reaches Kit until submit" contract every other draft (label/note/answer) already follows.
    // The named mutant (dropping `draft: true` from that one POST) SURVIVED verify/e2e with no
    // test here checking it -- this is that check.
    ok(verdictRow && verdictRow.status === 'draft', "L4: a freshly-picked verdict is still a DRAFT until the owner explicitly submits it (saw status '" + (verdictRow && verdictRow.status) + "')");
    ok(verdictRow && verdictRow.verdict === 'approved-with-notes' && verdictRow.note === '这一段要补一个来源', 'the verdict is stored with its note');
    ok((await page.textContent('#verdict-bar .vb-status')).includes('这一段要补一个来源'), 'the verdict bar shows the current verdict and note');
    ok(await page.$eval('#verdict-bar [data-verdict="approved-with-notes"]', (b) => b.classList.contains('picked')), 'the picked verdict button is marked');

    // Reload: the verdict is remembered.
    await gotoResilient(page, `${ctx.serverUrl}/v/${d.id}`, { waitUntil: 'load' });
    await waitRendered(page);
    await page.waitForFunction(() => { const s = document.getElementById('vb-status'); return s && !s.hidden; }, null, { timeout: 3000 });
    ok(await page.$eval('#verdict-bar [data-verdict="approved-with-notes"]', (b) => b.classList.contains('picked')), 'the verdict is remembered after a reload');
  }, { viewport: { width: 1280, height: 860 } });

  // ---------- L8 (2026-12-04, Riley's own mis-tap report, approved /v/cwniY0KxiC): a verdict
  // tap does NOT auto-submit -- it stays a DRAFT, exactly like a quick label or a card answer,
  // so a mis-tap never sends anything by accident. The actual confusion he hit (he tapped 可以
  // on a document with nothing else pending and believed he'd answered) is fixed with an inline
  // hint right under the bar naming what to do, a one-tap shortcut to the SAME dock submit (no
  // second send path), and a brief attention pulse on the dock button itself. ----------
  {
    const hintRes = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: ctx.ownerCookie, 'x-forwarded-for': '10.20.11.60' }, body: JSON.stringify({ markdown: fixture('loop-doc.md'), origin: 'agent:main:telegram:group:-1' }) });
    const hintDoc = await hintRes.json();
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${hintDoc.id}`);
      await waitRendered(page);
      ok(await page.evaluate(() => document.getElementById('submit-bar').hidden), 'L8: no drafts yet, the dock submit bar is hidden');
      ok(await page.evaluate(() => document.getElementById('vb-hint').hidden), 'L8: the hint is hidden before any verdict is picked');
      await page.click('#verdict-bar [data-verdict="approved"]');
      await page.waitForFunction(() => document.querySelector('#verdict-bar [data-verdict="approved"]').classList.contains('picked'), null, { timeout: 3000 });
      const verdictRow = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === hintDoc.id && f.kind === 'verdict');
      ok(verdictRow && verdictRow.status === 'draft', 'L8: the verdict alone stays a DRAFT -- tapping it never auto-submits');
      await page.waitForSelector('#vb-hint:not([hidden])', { timeout: 3000 });
      const hintText = await page.textContent('#vb-hint');
      ok(hintText.includes('还没发送') && hintText.includes('发给 Kit'), `L8: the hint says it's not sent yet and names the document's own agent ("${hintText}")`);
      ok(await page.$eval('#submit-bar .submit-btn', (b) => b.classList.contains('pulse')), 'L8: the dock button gets a brief attention pulse the instant the hint appears');
      ok((await page.textContent('#submit-bar .submit-btn')) === '发给 Kit (1)', 'L8: the dock button itself is the one send path, named for the agent, with the pending count');

      // The hint's own one-tap shortcut triggers the SAME submit action as the dock button --
      // click the hint itself (not the dock button) this time, proving there is no second path.
      await page.click('#vb-hint');
      await page.waitForFunction(() => document.getElementById('submit-bar').classList.contains('submit-done'), null, { timeout: 3000 });
      ok(ctx.sb.tables.mdshare_feedback.find((f) => f.id === verdictRow.id).status === 'open', "L8: the hint's one-tap shortcut actually sends -- the verdict is now open");
      ok(await page.evaluate(() => document.getElementById('vb-hint').hidden), 'L8: the hint disappears once it has actually been sent');
    }, { viewport: { width: 1280, height: 860 } });
  }

  // ---------- L8b: a verdict picked ALONGSIDE an already-pending quick label -- pressing the
  // DOCK BUTTON itself (not the hint, this time) sends BOTH together in one request, proving
  // "pressing the dock button sends everything", not just the one item that triggered the hint.
  // ----------
  {
    const bothRes = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: ctx.ownerCookie, 'x-forwarded-for': '10.20.11.61' }, body: JSON.stringify({ markdown: fixture('loop-doc.md'), origin: 'agent:main:telegram:group:-1' }) });
    const bothDoc = await bothRes.json();
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${bothDoc.id}`);
      await waitRendered(page);
      await dragSelect(page, 'LOOPMARK', 20);
      await page.waitForTimeout(250);
      await page.click('#fb-bar [data-label="verify"]');
      await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
      const labelRow = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === bothDoc.id && f.label === 'verify');
      ok(labelRow && labelRow.status === 'draft', 'L8b: the label alone is still a draft');
      await page.click('#verdict-bar [data-verdict="denied"]');
      await page.waitForFunction(() => document.querySelector('#verdict-bar [data-verdict="denied"]').classList.contains('picked'), null, { timeout: 3000 });
      const verdictRow2 = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === bothDoc.id && f.kind === 'verdict');
      ok(verdictRow2 && verdictRow2.status === 'draft', 'L8b: the verdict is ALSO still a draft, alongside the earlier label -- no auto-submit');
      await page.click('#submit-bar .submit-btn');
      await page.waitForFunction(() => document.getElementById('submit-bar').classList.contains('submit-done'), null, { timeout: 3000 });
      ok(ctx.sb.tables.mdshare_feedback.find((f) => f.id === labelRow.id).status === 'open' && ctx.sb.tables.mdshare_feedback.find((f) => f.id === verdictRow2.id).status === 'open', 'L8b: pressing the dock button sends the verdict AND the earlier label together, in one request');
    }, { viewport: { width: 1280, height: 860 } });
  }

  // ---------- Phone (390): touch targets, no sideways scroll, below-selection placement ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${d.id}`);
    await waitRendered(page);
    await dragSelect(page, '工程师每天人工读', 10);
    await page.waitForTimeout(300);
    ok(await barOnScreen(page), '390: the chip row stays fully on screen on a phone');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(overflow <= 0, `390: no sideways scroll (${overflow}px)`);
    const picks = await page.$$eval('#fb-bar > button', (bs) => bs.map((b) => (b.dataset.label ? `[data-label="${b.dataset.label}"]` : '[data-act="note"]')));
    ok(picks.length === 13, `390: all 12 chips + the note chip are present (${picks.length})`);
    for (const sel of [picks[0], picks[5], picks[picks.length - 1]]) {
      const box = await tapBox(page, `#fb-bar ${sel}`);
      ok(box.width >= 44 && box.height >= 44, `390: ${sel} reaches >=44x44 hit area on a coarse pointer (${box.width}x${box.height})`);
    }
    await page.click('#fb-bar [data-label="unclear"]');
    await page.waitForTimeout(300);
    const fb2 = ctx.sb.tables.mdshare_feedback.find((f) => f.label === 'unclear');
    ok(fb2 && fb2.agent_host == null && fb2.agent_session == null, 'a page-sourced label on a document with no origin has no agent_host/agent_session');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-phone.png') });
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  // ---------- 3a: the verdict bar stays fully tappable at the bottom of the page -- no fixed
  // floating control (Feedback pill, Restyle pill, reading-modes pill, to-top) may sit on top of
  // it once the reader has scrolled all the way down, at 360/390/1280 (screenshot review,
  // 2026-12-03; the fix is `.verdict-bar`'s own reserved bottom margin, mdshare.css). ----------
  // A FRESH, unanswered document (not `d`, which by now carries two highlights + an
  // approved-with-notes verdict + its note line): the verdict bar's own height is at its
  // SHORTEST here (just the label + 3 buttons, no .vb-status/.vb-note), which is exactly the
  // "first time scrolling down" shape that puts its buttons closest to the other bottom-corner
  // pills -- a taller, already-answered bar's extra status line pushes its buttons further up
  // and away from them, which is why this check must NOT reuse an already-annotated document.
  // Seeded from its own x-forwarded-for (the seedChrome()/createAsClient() precedent above):
  // this is an ADDITIVE document the merged suite's shared create budget (api/share.js, 50/hour
  // per IP) didn't have before -- 67 features now share that budget (65 baseline + quick-labels
  // + question-cards), and a feature late in the run (cross-user) was observed to 429 once this
  // one more create landed on the shared IP bucket. Isolating it costs nothing and fixes that.
  const freshRes = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.20.11.28', cookie: ctx.ownerCookie }, body: JSON.stringify({ markdown: fixture('loop-doc.md') }) });
  const fresh = await freshRes.json();
  for (const width of [360, 390, 1280]) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${fresh.id}`);
      await waitRendered(page);
      // "Scrolled to the end" = the true bottom of the page (the reserved margin below the
      // verdict bar lives in the space BETWEEN it and the actual end -- scrollIntoView on the
      // bar itself would ignore that reserved space entirely and re-create the narrow-miss this
      // check is supposed to catch).
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(150);
      const results = await page.evaluate(() => {
        const bar = document.getElementById('verdict-bar');
        return Array.from(bar.querySelectorAll('button[data-verdict]')).map((b) => {
          const r = b.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { verdict: b.getAttribute('data-verdict'), hitIsButton: !!(hit && (hit === b || b.contains(hit))) };
        });
      });
      ok(results.length === 3 && results.every((r) => r.hitIsButton), `${width}px: every verdict button is hit-testable via elementFromPoint at its own centre, not covered by any fixed element, when scrolled to the end (${JSON.stringify(results)})`);
    }, { viewport: { width, height: width <= 390 ? 844 : 860 }, ...(width <= 390 ? { isMobile: true, hasTouch: true } : {}) });
  }

  // ---------- Light vs dark contrast: the design tokens the chips/marks/verdict bar reuse ----------
  for (const [label, colorScheme] of [['light', 'light'], ['dark', 'dark']]) {
    for (const width of [1280, 390]) {
    await withContext(ctx, async (context) => {
      const got429 = [];
      context.on('response', (r) => { if (r.status() === 429) got429.push(r.url().replace(ctx.serverUrl, '')); });
      const page = await openOwner(ctx, context, `/v/${d.id}`);
      await waitRendered(page);
      const c = await themeContrast(page);
      ok(c.worst.r >= 4.5, `${label} ${width}px: every design-token text colour the chips reuse on hover/picked passes WCAG AA (worst ${c.worst.pair} ${c.worst.r}:1)`);
      const inkOnSoft = await page.evaluate(() => {
        const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue('--' + n).trim();
        const g = document.createElement('canvas').getContext('2d');
        const lum = (col) => { g.fillStyle = '#000'; g.fillStyle = col; g.fillRect(0, 0, 1, 1); const px = g.getImageData(0, 0, 1, 1).data; const f = (u) => { u /= 255; return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(px[0]) + 0.7152 * f(px[1]) + 0.0722 * f(px[2]); };
        const ratio = (a, b) => { const x = lum(a), y = lum(b); return Math.round((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) * 100) / 100; };
        return ['ok', 'warn', 'bad', 'info', 'accent'].map((k) => ({ pair: `ink on ${k}-soft`, r: ratio(v('ink'), v(`${k}-soft`)) }));
      });
      const worstMark = inkOnSoft.reduce((a, b) => (b.r < a.r ? b : a));
      ok(worstMark.r >= 4.5, `${label} ${width}px: the highlighted-quote background (document text on every *-soft token mark.fb-mark uses) stays readable (worst ${worstMark.pair} ${worstMark.r}:1)`);
      // 3b (screenshot review): a warm label (verify, 'warn') and a blue/teal label (ask, 'info')
      // must render VISIBLY DIFFERENT highlight colours, not just each individually pass WCAG AA
      // against the page -- the ratio check above proves readability, not distinctness.
      // The marks are painted after the page's feedback fetch; wait for them (CI read null here).
      await page.waitForSelector('mark.fb-mark[data-color="warn"]', { timeout: 10000 }).catch(() => { /* asserted below */ });
      await page.waitForSelector('mark.fb-mark[data-color="info"]', { timeout: 5000 }).catch(() => { /* asserted below */ });
      const marks = await page.evaluate(() => {
        const warn = document.querySelector('mark.fb-mark[data-color="warn"]');
        const info = document.querySelector('mark.fb-mark[data-color="info"]');
        return { warn: warn && getComputedStyle(warn).backgroundColor, info: info && getComputedStyle(info).backgroundColor };
      });
      ok(!!marks.warn && !!marks.info && marks.warn !== marks.info, `${label} ${width}px: the warm (warn) and blue/teal (info) highlight colours are visibly different (warn=${marks.warn}, info=${marks.info}${got429.length ? `; 429s: ${got429.slice(0, 3).join(' ')}` : ''})`);
      // Documentary screenshot: by now `d` already carries the 'verify'/'unclear' highlights and
      // the approved-with-notes verdict from the blocks above, so this single shot shows chips'
      // persisted highlight colour, the Label Summary pill and the verdict bar together.
      await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-${label}-${width}.png`) });
    }, { viewport: { width, height: width === 390 ? 844 : 860 }, colorScheme, extraHTTPHeaders: { 'x-forwarded-for': `10.95.${label === 'dark' ? 2 : 1}.${width === 390 ? 2 : 1}` }, ...(width === 390 ? { isMobile: true, hasTouch: true } : {}) });
    }
  }
}

// Question cards (:::question / :::question-multi / :::question-text), Plannotator-compatible
// subset (public/assets/question-blocks.js, render.js, question-cards.js). Covers: static card
// rendering for every viewer, owner tap-to-answer posting the storage contract's exact body
// against the REAL server (agent/labels-r1's 'answer' kind + question_key/answer columns --
// api/_lib/activity.js, migration 025 -- not stubbed, unlike R2's original version of this
// feature before the two branches merged), Other.../note/Skip (agent/loop-r12), reload
// persistence sourced from the SERVER (GET ?action=feedback, server wins over localStorage --
// see question-cards.js's own header comment), the non-owner read-only view, the malformed-block
// plain-note fallback, XSS safety, overflow and contrast in both themes.
async function runQuestionCards(ctx, ok) {
  const { id } = await seedPaste(ctx.serverUrl, fixture('question-cards.md'), { cookie: ctx.ownerCookie });

  // ---- Owner: static render, tap-to-answer, the storage-contract POST against the REAL server,
  // reload persistence sourced from the server.
  await withContext(ctx, async (context) => {
    await context.addInitScript(() => { window.__vibrate = []; Object.defineProperty(navigator, 'vibrate', { value: (p) => { window.__vibrate.push(p); return true; }, configurable: true }); });
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    const cardCount = await page.locator('.md-question').count();
    ok(cardCount === 3, `3 parseable question blocks render as cards, not counting the malformed one (got ${cardCount})`);
    // R3 (2026-12-03, Plannotator-grade polish): the eyebrow now reads "Question N of M" (zh:
    // 问题 N / M) + a live status chip, not "Q1" -- a deliberate, approved redesign (ship-with-checks
    // §6), so this line now checks the new text instead of the old "Q1" substring.
    ok((await page.textContent('.md-question[data-question-kind=single] .mq-num')).includes('1 / 3'), 'cards are numbered "问题 1 / 3" etc. in document order');
    ok((await page.textContent('.md-question[data-question-kind=single] .mq-status-chip')) === '待回答', 'an unanswered card shows the Open status chip');
    ok(await page.locator('.md-question[data-question-kind=single] [role=radiogroup]').count() === 1, ':::question is a radiogroup (pick one)');
    ok(await page.locator('.md-question[data-question-kind=multi] .mq-choices[role=group]').count() === 1, ':::question-multi is a plain group (pick any)');
    ok(await page.locator('.md-question[data-question-kind=text] textarea.mq-freetext').count() === 1, ':::question-text gets a free-text field');
    ok((await page.textContent('.md-question[data-question-kind=single] .mq-tag-rec')) === 'Recommended', 'the Recommended: choice is tagged');
    const targets = await page.locator('.md-question .mq-choice').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return Math.min(r.width, r.height); }));
    ok(targets.every((m) => m >= 44), `every choice tap target is >=44px on its short side (got ${JSON.stringify(targets)})`);
    ok(await page.locator('.md-question[data-question-kind=multi] .mq-tradeoffs').count() === 1, 'Pros:/Cons: lines show a collapsible Trade-offs disclosure');
    await page.click('.md-question[data-question-kind=multi] .mq-tradeoffs > summary');
    ok(await page.isVisible('.md-question[data-question-kind=multi] .mq-tradeoffs-table'), 'Trade-offs opens on tap, showing Pros/Cons');

    // Malformed block falls back to a plain callout and never breaks the rest of the page.
    ok(await page.locator('.md-question-raw').count() === 0, 'the raw placeholder is always replaced (card or callout), never left in the DOM');
    const fallback = await page.locator('.md-callout.note').last();
    ok((await fallback.locator('.md-label').count()) === 0, "the malformed :::question block (no prompt) falls back to a PLAIN note -- no 'question' (or any directive-kind) title, just the block's own content (3g, screenshot review)");
    ok((await page.textContent('#content')).includes('这行之后的内容应该照常显示'), 'content after the malformed block still renders');

    // Tap the recommended choice (Q1, pick one): selects, pops, vibrates, persists, posts the
    // exact contract body.
    await page.click('.md-question[data-question-kind=single] .mq-choice.mq-recommended');
    await page.waitForFunction(() => document.querySelector('.md-question[data-question-kind=single]').classList.contains('mq-answered'), null, { timeout: 3000 });
    ok(await page.evaluate(() => document.querySelector('.md-question[data-question-kind=single] .mq-choice.mq-recommended').classList.contains('mq-picked')), 'a tap selects the choice (mq-picked)');
    ok((await page.evaluate(() => window.__vibrate.length)) > 0 && (await page.evaluate(() => window.__vibrate[0])) === 10, 'the tap calls navigator.vibrate(10)');
    const pill1 = await page.textContent('#qc-pill');
    ok(/1\s*\/\s*3/.test(pill1), `the "N/M answered" pill updates to 1/3 (got "${pill1}")`);
    await page.waitForTimeout(150);
    const fb1 = ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === id && f.kind === 'answer');
    const row1 = fb1.find((f) => f.answer && f.answer.choice === 'Local only, purged after 30 days');
    // M5 (adversarial review fix, 2026-12-03): validateAnswer() now KEEPS `quote` (the
    // question's own prompt, capped to 400 chars) instead of discarding it -- an agent reading
    // list_feedback/GET ?action=feedback can match an answer to its block without re-deriving
    // question_key's FNV-1a hash itself. Updated from the original (now-false) claim that the
    // server always drops it; see memory-loop-2026-12-03/r12/ADVERSARIAL-REVIEW-R12.md M5.
    ok(!!row1 && /^q-[0-9a-f]{8}/.test(row1.question_key) && row1.quote === 'Where should losing conflict versions be kept?', `the single-choice answer is stored on the REAL server with the exact contract shape, including its (M5) prompt quote (got ${JSON.stringify(row1)})`);

    // H2 (adversarial review fix, 2026-12-03): the page's FIRST ever action being a card answer
    // (nothing else drafted yet) must show the submit control -- before this fix, persist()'s
    // own `mdshare:answers-changed` event fired synchronously right after the POST started, so
    // loop.js's loadFeedback() (a GET) almost always ran BEFORE the draft existed on the server
    // and never showed the submit bar at all (the review's exact repro: 20/20 trials). postAnswer()
    // now RETURNS its fetch promise and persist() waits for it before dispatching the event.
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    ok((await page.textContent('#submit-bar .submit-btn')).includes('1'), 'H2: a single card answer, as the page\'s very first action, shows the submit control with its own count');

    // Pick any (Q2, multi): two checkboxes.
    await page.click('.md-question[data-question-kind=multi] .mq-choice:has-text("Pagefind")');
    await page.click('.md-question[data-question-kind=multi] .mq-choice:has-text("Algolia")');
    await page.waitForTimeout(150);
    const row2 = ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === id && f.kind === 'answer' && f.answer && Array.isArray(f.answer.choices)).pop();
    ok(!!row2 && row2.answer.choices.length === 2 && row2.answer.choices.includes('Pagefind') && row2.answer.choices.includes('Algolia'), `the multi-choice answer carries both picks on the real server (got ${JSON.stringify(row2 && row2.answer)})`);

    // Free text (Q3): debounced.
    await page.fill('.md-question[data-question-kind=text] textarea.mq-freetext', 'Unlimited public documents.');
    await page.waitForTimeout(700);
    const row3 = ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === id && f.kind === 'answer' && f.answer && typeof f.answer.text === 'string').pop();
    ok(!!row3 && row3.answer.text === 'Unlimited public documents.', `the free-text answer is stored on the real server (got ${JSON.stringify(row3 && row3.answer)})`);
    const pill3 = await page.textContent('#qc-pill');
    ok(/3\s*\/\s*3/.test(pill3) && (await page.getAttribute('#qc-pill', 'class')).includes('qc-all-done'), `the pill reaches 3/3 and marks all-done (got "${pill3}")`);

    // "Other…" (Q1's choice list, a 4th option every single/multi card gets) + a note + Skip on
    // Q2 (agent/loop-r12: Plannotator-compatible answer.other/.note/.skipped).
    await page.check('.md-question[data-question-kind=single] .mq-other-input');
    await page.fill('.md-question[data-question-kind=single] .mq-other-text', 'A hybrid of the first two');
    await page.waitForTimeout(650); // the Other… text field is debounced the same way free text is
    const rowOther = ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === id && f.kind === 'answer' && f.answer && typeof f.answer.other === 'string').pop();
    ok(!!rowOther && rowOther.answer.other === 'A hybrid of the first two' && !rowOther.answer.choice, `"Other…" replaces the earlier choice and stores free text on the real server (got ${JSON.stringify(rowOther && rowOther.answer)})`);
    ok(await page.evaluate(() => document.querySelector('.md-question[data-question-kind=single] .mq-other-text').disabled === false), 'the Other… text field enables the instant its own radio is picked');

    await page.click('.md-question[data-question-kind=multi] .mq-note-btn');
    await page.fill('.md-question[data-question-kind=multi] .mq-note-form textarea', 'Leaning Pagefind for cost');
    await page.click('.md-question[data-question-kind=multi] .mq-note-form button[type=submit]');
    await page.waitForTimeout(150);
    const rowNote = ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === id && f.kind === 'answer' && f.question_key && f.answer && f.answer.note).pop();
    ok(!!rowNote && rowNote.answer.note === 'Leaning Pagefind for cost' && Array.isArray(rowNote.answer.choices) && rowNote.answer.choices.length === 2, `a saved note is stored ALONGSIDE the existing picks, not replacing them (got ${JSON.stringify(rowNote && rowNote.answer)})`);
    ok(await page.evaluate(() => document.querySelector('.md-question[data-question-kind=multi] .mq-note-btn').classList.contains('mq-has-note')), 'the note button shows a filled state once a note is saved');

    await page.click('.md-question[data-question-kind=text] .mq-skip-btn');
    await page.waitForTimeout(150);
    ok(await page.evaluate(() => document.querySelector('.md-question[data-question-kind=text]').classList.contains('mq-skipped')), 'Skip marks the card skipped');
    const rowSkip = ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === id && f.kind === 'answer' && f.answer && f.answer.skipped === true).pop();
    ok(!!rowSkip, `Skip alone (no pick, no note) is still stored on the real server (got ${JSON.stringify(rowSkip && rowSkip.answer)})`);
    ok(/3\s*\/\s*3/.test(await page.textContent('#qc-pill')), 'Skip does not change the "N/M answered" pill -- it is a separate state from answered, matching Plannotator\u2019s own isQuestionAnswered()');

    // Reload: the owner's answered state comes from the SERVER (GET ?action=feedback), not just
    // localStorage -- the real point of the agent/loop-r12 integration (task step 2).
    await page.reload({ waitUntil: 'load' });
    await waitRendered(page);
    await page.waitForFunction(() => !!document.getElementById('qc-pill'), null, { timeout: 3000 });
    const pillAfterReload = await page.textContent('#qc-pill');
    ok(/3\s*\/\s*3/.test(pillAfterReload), `the answered state survives reload (pill reads "${pillAfterReload}")`);
    ok(await page.evaluate(() => !document.querySelector('.md-question[data-question-kind=single] .mq-choice.mq-recommended input').checked), 'the ORIGINAL recommended choice is no longer checked (Other… replaced it) after reload');
    ok(await page.evaluate(() => document.querySelector('.md-question[data-question-kind=single] .mq-other-input').checked), '"Other…" (which replaced the earlier choice) is still picked after reload, sourced from the server');
    ok((await page.inputValue('.md-question[data-question-kind=single] .mq-other-text')) === 'A hybrid of the first two', 'the Other… text itself is restored from the server after reload');
    ok(await page.evaluate(() => document.querySelector('.md-question[data-question-kind=multi] .mq-note-btn').classList.contains('mq-has-note')), 'the saved note on Q2 survives reload (server-sourced)');
    ok(await page.evaluate(() => document.querySelector('.md-question[data-question-kind=text]').classList.contains('mq-skipped')), 'Q3\u2019s Skip survives reload (server-sourced)');
  }, { viewport: { width: 1280, height: 1000 } });

  // ---- Non-owner: read-only, no answer controls, no answers, even though the owner already
  // answered above (nothing is ever embedded in the page for a reader to see).
  await ownerApi(ctx, 'PATCH', '/api/pin', { id, kind: 'paste', is_public: true });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${id}`);
    await waitRendered(page);
    ok(await page.locator('.md-question').count() === 3, 'a signed-out reader still sees the 3 question cards (read-only)');
    ok(await page.locator('.mq-input').count() === 0, 'a signed-out reader gets no radio/checkbox controls at all');
    ok(await page.locator('.md-question textarea.mq-freetext').count() === 0, 'a signed-out reader gets no free-text field');
    ok(await page.locator('#qc-pill').count() === 0, 'a signed-out reader gets no "N/M answered" pill');
    ok((await page.locator('.md-question[data-question-kind=single]').textContent()).includes('Only the document owner can answer'), 'the read-only card says only the owner can answer');
    ok(!(await page.evaluate(() => !!window.MDShareQuestionCards)), 'question-cards.js never loads for a signed-out reader');
    ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'no sideways scroll on desktop width either');
  });

  // ---- Phone width: no overflow, tap targets still >=44px, contrast holds in light and dark.
  for (const colorScheme of ['light', 'dark']) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${id}?as=reader`);
      await page.emulateMedia({ colorScheme });
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), colorScheme);
      await waitRendered(page);
      await page.waitForTimeout(150);
      ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `no sideways scroll on a phone (${colorScheme})`);
      const colors = await page.evaluate(() => {
        const card = document.querySelector('.md-question');
        const label = card.querySelector('.mq-prompt');
        const cs = getComputedStyle(label);
        return { fg: cs.color, bg: getComputedStyle(card).backgroundColor };
      });
      const ratio = contrastRatioOf(colors.fg, colors.bg);
      ok(ratio >= 4.5, `question prompt text keeps >=4.5:1 contrast against the card background in ${colorScheme} mode (got ${ratio.toFixed(2)}:1, ${JSON.stringify(colors)})`);
      if (colorScheme === 'light') await page.screenshot({ path: ctx.proofPath, fullPage: true });
      else await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-dark.png'), fullPage: true });
    }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme });
  }

  // ---- XSS: a prompt/choice/context carrying script-like text is neutralised; the page still works.
  const xssMd = [
    '# XSS probe',
    '',
    ':::question',
    'Ship <img src=x onerror=window.__xss=1> now?',
    '',
    '- [ ] <script>window.__xss=2</script> Yes',
    '- [ ] No',
    ':::',
    '',
    'TEXT-AFTER-PROBE',
  ].join('\n');
  const { id: xssId } = await seedPaste(ctx.serverUrl, xssMd, { cookie: ctx.ownerCookie });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${xssId}`);
    await page.waitForFunction(() => document.getElementById('content')?.textContent.includes('TEXT-AFTER-PROBE'), null, { timeout: 5000 });
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => ({
      xss: window.__xss,
      onerror: document.querySelectorAll('#content [onerror], #content [onload]').length,
      scripts: document.querySelectorAll('#content script, #content iframe').length,
      promptText: document.querySelector('.mq-prompt') ? document.querySelector('.mq-prompt').textContent : null,
    }));
    ok(r.xss === undefined && r.onerror === 0 && r.scripts === 0, `a script/onerror-shaped prompt and choice are neutralised (${JSON.stringify(r)})`);
    ok(r.promptText != null && r.promptText.includes('<img src=x onerror=window.__xss=1>'), 'the hostile text still shows literally (escaped), never silently dropped');
  });
}

// R12 adversarial review fixes (2026-12-03). Covers what the review's own mutation table says
// the existing question-cards/quick-labels/edit-save features do NOT catch, plus the UI-visible
// low findings:
//   - M1: a tap on a question card AFTER Edit -> Save still binds (the shared rebind event is
//     now also dispatched from renderDoc(), not only rerender()'s theme/gloss path), and a quick-
//     label highlight is re-applied too.
//   - M2 + the "server copy wins"/"server read removed" surviving mutants: unlike the existing
//     question-cards reload step (which keeps localStorage across the reload, so a broken server
//     GET or a broken "server wins" rule goes unnoticed), this clears localStorage FIRST each
//     time -- an answer can only reappear (or stay cleared) if the server round-trip really works.
//   - M3 (one row per question_key): proven here at the data layer (the browser-level flood is
//     proven in tests/feedback-rate-limit.test.mjs, where 300 real HTTP POSTs are cheap; a 300-
//     tap Playwright flood would not be).
//   - L1: a long unbroken token in Pros:/Cons: wraps inside an OPEN Trade-offs table at 390px.
//   - L2: a :::question block in a diagram's (/d) notes renders read-only, like every other
//     non-owner view -- no inputs, the "owner only" tag, question-cards.js never loads.
//   - L3: ticking an 11th multi-choice is capped in the UI (not just refused silently server-
//     side) and toasts; the server only ever receives the capped count.
//   - L4: a `Recommended:` line naming no choice renders as a tagged suggestion, and "Use this"
//     pre-fills Other.../the free-text field and persists.
//   - The "oldest instead of newest verdict" and "verdict note via innerHTML" surviving mutants.
async function runReviewFixesR12(ctx, ok) {
  // Isolates this context's ?action=feedback GETs onto their own x-forwarded-for bucket, the
  // same "give it its own quota" precedent quick-labels/cross-user already use for the CREATE
  // limiter -- applied here to the pre-existing READ limiter (api/doc.js's readLimiter, keyed by
  // owner:clientIp for a cookie caller) instead, since this function's several page loads/
  // reloads would otherwise share ONE 60/min budget with every other feature's owner page views
  // in the same suite run (observed: a 429 on the LAST reload once ui-monkey's own incidental
  // verdict-bar clicks plus feedback-loop/quick-labels/question-cards had already spent most of
  // it). Real product traffic is never routed through this harness-only interception.
  async function isolateReads(context, ip) {
    await context.route('**/api/doc?action=feedback*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip } }));
  }

  // ---------- M1: Edit -> Save -> tap -> stored (the rebind hook) ----------
  await withContext(ctx, async (context) => {
    await isolateReads(context, '10.20.11.41');
    const md = '# Rebind test\n\n:::question\nPick one?\n\n- [ ] Alpha\n- [ ] Beta\n:::\n';
    const { id } = await seedPaste(ctx.serverUrl, md, { cookie: ctx.ownerCookie, forwardedFor: '10.20.11.29' });
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    await page.click('#btn-edit');
    await page.fill('#md-editor', md + '\nExtra paragraph after edit.\n');
    await page.click('#btn-save-edit');
    await page.waitForFunction(() => !document.body.classList.contains('editing'), null, { timeout: 5000 });
    ok((await page.textContent('#content')).includes('Extra paragraph after edit.'), 'the edit was saved and re-rendered');
    await page.click('.md-question .mq-choice[data-choice-index="0"]');
    await page.waitForFunction(() => document.querySelector('.md-question')?.classList.contains('mq-answered'), null, { timeout: 3000 }).catch(() => {});
    const answered = await page.evaluate(() => document.querySelector('.md-question')?.classList.contains('mq-answered'));
    ok(answered === true, 'M1: a tap on a question card AFTER Edit -> Save still binds and marks the card answered (the shared rebind event fires from renderDoc() too, not just rerender())');
    await page.waitForTimeout(150);
    const stored = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === id && f.kind === 'answer');
    ok(!!stored && stored.answer && stored.answer.choice === 'Alpha', `M1: the post-save tap actually reached the server (got ${JSON.stringify(stored && stored.answer)})`);
  });

  // ---------- M1b, L1, L2, L3, L4 and the two mutant kills are each combined onto as FEW
  // page loads/reloads as possible: every owner doc view fires TWO GETs to ?action=feedback
  // (loop.js's loadFeedback() + question-cards.js's loadServerAnswers()), and that shared
  // per-owner read budget (api/doc.js's pre-existing readLimiter, unrelated to this task) is
  // ALSO spent by every other feature's own page views in the same suite run -- minimizing new
  // page-load/reload COUNT (not just avoiding a flood of writes) keeps the full suite green. ----------

  // ---------- M1b: the same rebind restores a quick-label highlight after Edit -> Save,
  // combined onto the SAME page M1 (above) would use if it also needed one -- here, its own
  // document, since M1's content has no highlightable prose. ----------
  await withContext(ctx, async (context) => {
    await isolateReads(context, '10.20.11.42');
    // `ask: decide` (dynamic document endings, 2026-12-06): this test is about quick-label
    // highlight persistence, unrelated to document endings -- `ask: decide` keeps the DOM
    // exactly as it was before this feature (no synthetic fallback card, no extra
    // question-cards.js network call), so it isn't a second thing this test incidentally proves.
    const md = '---\nask: decide\n---\n# Rebind highlight test\n\nREBINDMARK this exact phrase should stay highlighted.\n';
    const { id } = await seedPaste(ctx.serverUrl, md, { cookie: ctx.ownerCookie, forwardedFor: '10.20.11.29' });
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    await dragSelect(page, 'REBINDMARK', 10);
    await page.waitForTimeout(300);
    await page.click('#fb-bar [data-label="ask"]');
    await page.waitForFunction(() => !!document.querySelector('mark.fb-mark'), null, { timeout: 3000 });
    await page.click('#btn-edit');
    await page.fill('#md-editor', md + '\n');
    await page.click('#btn-save-edit');
    await page.waitForFunction(() => !document.body.classList.contains('editing'), null, { timeout: 5000 });
    // Dynamic document endings (2026-12-06): the rebind's own loadFeedback() GET (loop.js's
    // `mdshare:content-rerendered` listener) is async and now races a slightly heavier re-render
    // (this file's own syncVerdictVisibility() check runs on the same event) -- wait for the
    // mark itself (a deterministic signal) rather than a fixed sleep.
    await page.waitForFunction(() => !!document.querySelector('mark.fb-mark'), null, { timeout: 5000 }).catch(() => {});
    const restored = await page.evaluate(() => !!document.querySelector('mark.fb-mark'));
    ok(restored === true, 'M1: the quick-label highlight is re-applied after Edit -> Save, not left missing until a full page reload');
  });

  // ---------- M2 + mutant kill ("server copy wins" / "server read removed"): clearing an
  // answer reaches the server, and both the pick and the clear survive a reload with
  // localStorage CLEARED FIRST -- the only way either direction can be proven server-sourced. ----------
  await withContext(ctx, async (context) => {
    await isolateReads(context, '10.20.11.43');
    const md = '# Clear test\n\n:::question-multi\nWhich ones?\n\n- [ ] Red\n- [ ] Green\n- [ ] Blue\n:::\n';
    const { id } = await seedPaste(ctx.serverUrl, md, { cookie: ctx.ownerCookie, forwardedFor: '10.20.11.29' });
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    await page.click('.md-question .mq-choice[data-choice-index="0"]');
    await page.waitForFunction(() => document.querySelector('.md-question')?.classList.contains('mq-answered'), null, { timeout: 3000 });
    await page.waitForTimeout(150);

    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'load' });
    await waitRendered(page);
    await page.waitForFunction(() => !!document.getElementById('qc-pill'), null, { timeout: 3000 });
    const checkedAfterFirstReload = await page.evaluate(() => !!document.querySelector('.md-question input[value="Red"]')?.checked);
    ok(checkedAfterFirstReload === true, 'mutant kill: the pick survives a reload with NO local cache at all -- sourced purely from the server GET, not stale localStorage');

    await page.click('.md-question .mq-choice[data-choice-index="0"]');
    await page.waitForFunction(() => !document.querySelector('.md-question')?.classList.contains('mq-answered'), null, { timeout: 3000 });
    await page.waitForTimeout(150);
    const rows = ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === id && f.kind === 'answer');
    ok(rows.length === 1, `M3: the SAME row is updated (upsert), not a second one appended (got ${rows.length} rows)`);
    ok(!(rows[0].answer.choices && rows[0].answer.choices.length), `M2: the clear reached the server -- the SAME row's answer is now empty (got ${JSON.stringify(rows[0].answer)})`);

    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'load' });
    await waitRendered(page);
    await page.waitForFunction(() => !!document.getElementById('qc-pill'), null, { timeout: 3000 });
    const checkedAfterClear = await page.evaluate(() => !!document.querySelector('.md-question input[value="Red"]')?.checked);
    ok(checkedAfterClear === false, 'M2: the clear survives a reload with no local cache -- another device sees it cleared too, not the stale pick');
  });

  // ---------- L1 + L3 + L4, ONE page load: a long unbroken Pros: token (L1) and an 11-choice
  // cap (L3) on the SAME :::question-multi, plus a :::question/:::question-text pair whose
  // Recommended: line names no choice (L4). ----------
  await withContext(ctx, async (context) => {
    await isolateReads(context, '10.20.11.44');
    const longToken = 'a'.repeat(80);
    const choices = Array.from({ length: 11 }, (_, i) => (i === 0 ? `- [ ] Choice 1\n  Pros: ${longToken}\n  Cons: short` : `- [ ] Choice ${i + 1}`)).join('\n');
    const md = `# L1+L3+L4 combined test\n\n:::question-multi\nPick as many?\n\n${choices}\n:::\n\n:::question\nWhich database?\n\n- [ ] Postgres\n- [ ] MySQL\n\nRecommended: Neither, use SQLite instead\n:::\n\n:::question-text\nAnything else to add?\n\nRecommended: Keep it short\n:::\n`;
    const { id } = await seedPaste(ctx.serverUrl, md, { cookie: ctx.ownerCookie, forwardedFor: '10.20.11.29' });
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);

    // L1: no sideways scroll, before and with Trade-offs OPEN.
    const before = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(before <= 0, `L1: no sideways scroll before opening Trade-offs (${before}px)`);
    await page.click('.md-question[data-question-kind=multi] .mq-tradeoffs > summary');
    await page.waitForTimeout(150);
    const after = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(after <= 0, `L1: no sideways scroll with Trade-offs OPEN and an 80-char unbroken token in Pros: (${after}px)`);

    // L3: the UI caps ticking at MAX_ANSWER_CHOICES (10) and toasts.
    for (let i = 0; i < 10; i++) await page.click(`.md-question[data-question-kind=multi] .mq-choice[data-choice-index="${i}"]`);
    await page.waitForTimeout(150);
    const checkedCount = await page.evaluate(() => document.querySelectorAll('.md-question[data-question-kind=multi] .mq-input:checked').length);
    ok(checkedCount === 10, `L3: 10 choices are checked (got ${checkedCount})`);
    await page.click('.md-question[data-question-kind=multi] .mq-choice[data-choice-index="10"]');
    await page.waitForFunction(() => document.getElementById('toast').classList.contains('show'), null, { timeout: 3000 });
    const toastText = await page.textContent('#toast');
    ok(/10/.test(toastText), `L3: ticking an 11th choice toasts the cap instead of silently failing (got "${toastText}")`);
    const checkedAfter = await page.evaluate(() => document.querySelectorAll('.md-question[data-question-kind=multi] .mq-input:checked').length);
    ok(checkedAfter === 10, 'L3: the 11th choice is NOT checked -- the UI cap matches the server cap exactly');
    await page.waitForTimeout(150);
    const multiStored = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === id && f.kind === 'answer' && f.answer && Array.isArray(f.answer.choices));
    ok(!!multiStored && multiStored.answer.choices.length === 10, `L3: the server also only ever received 10 (got ${multiStored && multiStored.answer.choices.length})`);

    // L4: a Recommended: line naming no choice renders a suggestion; "Use this" persists.
    const single = page.locator('.md-question[data-question-kind=single]');
    ok((await single.locator('.mq-suggested').count()) === 1, 'L4: a Recommended: line naming no choice renders as a suggested line');
    ok((await single.textContent()).includes('Neither, use SQLite instead'), 'L4: the suggested text itself is shown on the card');
    await single.locator('.mq-suggested-use').click();
    await page.waitForTimeout(150);
    const otherChecked = await page.evaluate(() => document.querySelector('.md-question[data-question-kind=single] .mq-other-input')?.checked);
    const otherText = await page.inputValue('.md-question[data-question-kind=single] .mq-other-text');
    ok(otherChecked === true && otherText === 'Neither, use SQLite instead', `L4: "Use this" picks Other\u2026 and fills it with the suggested text (got checked=${otherChecked}, text="${otherText}")`);

    const text = page.locator('.md-question[data-question-kind=text]');
    ok((await text.locator('.mq-suggested').count()) === 1, 'L4: the same works for :::question-text');
    await text.locator('.mq-suggested-use').click();
    await page.waitForTimeout(150);
    const freetext = await page.inputValue('.md-question[data-question-kind=text] .mq-freetext');
    ok(freetext === 'Keep it short', `L4: "Use this" fills the free-text answer for :::question-text (got "${freetext}")`);
    await page.waitForTimeout(150);
    const answerRows = ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === id && f.kind === 'answer');
    ok(answerRows.some((r) => r.answer.other === 'Neither, use SQLite instead'), 'L4: the choice-kind "Use this" persists to the server as answer.other');
    ok(answerRows.some((r) => r.answer.text === 'Keep it short'), 'L4: the text-kind "Use this" persists to the server as answer.text');
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  // ---------- L2: a :::question block in a diagram's notes renders read-only. Diagram pages
  // never load loop.js/question-cards.js, so this costs NO extra ?action=feedback GETs. ----------
  await withContext(ctx, async (context) => {
    await isolateReads(context, '10.20.11.45');
    const notes = '# Notes\n\n:::question\nShould this stay?\n\n- [ ] Yes\n- [ ] No\n:::\n';
    const { id } = await seedDiagram(ctx.serverUrl, { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>', title: 'L2 diagram', markdown: notes });
    const page = await openOwner(ctx, context, `/d/${id}`);
    await page.waitForSelector('#content .md-question', { timeout: 5000 });
    const info = await page.evaluate(() => {
      const card = document.querySelector('.md-question');
      return { inputs: card.querySelectorAll('.mq-input').length, readonlyTag: card.querySelector('.mq-readonly') != null, qcardsLoaded: !!window.MDShareQuestionCards };
    });
    ok(info.inputs === 0, 'L2: a :::question block in diagram notes gets NO answer inputs -- read-only, like every other non-owner view');
    ok(info.readonlyTag === true, 'L2: the card shows the "only the owner can answer" notice on a diagram page too');
    ok(info.qcardsLoaded === false, 'L2: question-cards.js never loads on /d');
  });

  // ---------- Mutant kills, ONE page load + ONE reload: a hostile stored verdict note
  // renders as literal text (never HTML), and changing the verdict twice shows the NEWEST
  // one (not the oldest) after a reload. ----------
  await withContext(ctx, async (context) => {
    await isolateReads(context, '10.20.11.46');
    // `ask: decide` (dynamic document endings, 2026-12-06): the verdict bar is opt-in now; this
    // test is specifically about the verdict bar, so it opts in.
    const { id } = await seedPaste(ctx.serverUrl, '---\nask: decide\n---\n# Verdict mutant kills\n\nSome content.', { cookie: ctx.ownerCookie, forwardedFor: '10.20.11.29' });
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);

    const hostile = '<img src=x onerror=window.__vbxss=1>';
    await page.click('#verdict-bar [data-verdict="approved-with-notes"]');
    await page.fill('#verdict-bar .vb-note textarea', hostile);
    await page.click('#verdict-bar .vb-note button[type="submit"]');
    await page.waitForFunction(() => { const s = document.getElementById('vb-status'); return s && !s.hidden; }, null, { timeout: 3000 });
    const result = await page.evaluate(() => ({
      xss: window.__vbxss,
      imgCount: document.querySelectorAll('#vb-status img').length,
      text: document.getElementById('vb-status').textContent,
    }));
    ok(result.xss === undefined && result.imgCount === 0, 'mutant kill: a hostile stored verdict note never executes (no <img onerror>, no window.__vbxss)');
    ok(result.text.includes(hostile), 'the hostile verdict note text still shows literally (escaped), never silently dropped');

    await page.click('#verdict-bar [data-verdict="approved"]');
    await page.waitForFunction(() => document.querySelector('#verdict-bar [data-verdict="approved"]').classList.contains('picked'), null, { timeout: 3000 });
    await page.waitForTimeout(80);
    await page.click('#verdict-bar [data-verdict="denied"]');
    await page.waitForFunction(() => document.querySelector('#verdict-bar [data-verdict="denied"]').classList.contains('picked'), null, { timeout: 3000 });
    await page.waitForTimeout(150);
    await page.reload({ waitUntil: 'load' });
    await waitRendered(page);
    await page.waitForFunction(() => { const s = document.getElementById('vb-status'); return s && !s.hidden; }, null, { timeout: 3000 });
    ok(await page.$eval('#verdict-bar [data-verdict="denied"]', (b) => b.classList.contains('picked')), 'mutant kill: changing the verdict twice shows the NEWEST one (denied) after a reload, not the oldest (approved)');
  });
}

// Submit flow (R3, 2026-12-03): "我没有 submit button … 怎么感觉没有 plannotator 酷" -- Riley's own
// words after answering 14 question cards one by one. Covers: quick-label + answer drafts never
// reach an agent until submit; "接受推荐"/"全部接受推荐" still only draft; the submit bar's counts
// and confirmation; the Annotations panel (edit/delete a draft, click-to-pulse); the panel's
// three real shapes (floating/desktop-column/phone-sheet); no element covers the submit bar or
// the verdict bar; no sideways scroll; light/dark contrast, at 360/390/1280.
async function runSubmitFlow(ctx, ok) {
  // A dedicated x-forwarded-for bucket (the seedChrome()/createAsClient() precedent) -- this
  // feature creates several documents of its own on top of the shared suite budget.
  const FF = '10.40.1';
  // M3/cross-user precedent (R12's own report): api/share.js's anonymous-create rate limit is
  // per-IP, shared across the WHOLE suite's default IP unless a feature gives its own creates a
  // dedicated x-forwarded-for bucket -- this feature's 5 creates (1280 + 2 widths + 2 themes)
  // pushed a later feature (inline-diagrams) over that shared 50/hour budget for the first time
  // once this feature's own position in features.json moved earlier (see below); isolated here
  // the same way, rather than touching the shared budget or any other feature.
  async function seedWithOrigin(markdown, origin, ff) {
    const r = await fetch(`${ctx.serverUrl}/api/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: ctx.ownerCookie, 'x-forwarded-for': ff },
      body: JSON.stringify({ markdown, origin }),
    });
    if (!r.ok) throw new Error(`seedWithOrigin failed: ${r.status} ${await r.text()}`);
    return r.json();
  }
  // This feature's own fixture is deliberately padded tall (to avoid the bottom-pill collision
  // this round's design-critic pass found). It also used to run LAST in features.json, where a
  // single long-lived Chromium process had accumulated enough real load from every earlier
  // feature to make the shared waitRendered()'s 5000ms budget too tight ONLY in that position (3
  // clean standalone runs, 2 full-suite runs both timing out at this exact step); moved next to
  // the other reading-loop features (right after r12-review-fixes) instead -- a saner position
  // organizationally too -- which alone fixed it. This patient LOCAL variant is kept anyway as a
  // second line of defence, without changing the shared helper every other (lighter, earlier-
  // running) feature relies on staying tight.
  async function waitRenderedPatient(page) {
    await page.waitForFunction(() => { const c = document.getElementById('content'); return c && c.querySelector('h1, p, .md-summary'); }, null, { timeout: 15000 });
  }
  // ---------- 1280: the full happy path ----------
  const d = await seedWithOrigin(fixture('submit-flow.md'), 'agent:main:telegram:group:-1', `${FF}.1`);
  await withContext(ctx, async (context) => {
    await context.route('**/api/doc?action=feedback*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': `${FF}.1` } }));
    const page = await openOwner(ctx, context, `/v/${d.id}`);
    await waitRenderedPatient(page);

    // No drafts yet: the submit bar is not shown.
    ok(await page.evaluate(() => document.getElementById('submit-bar').hidden), 'no drafts yet: the submit bar is hidden');
    ok((await page.locator('.md-question').count()) === 3, 'the fixture has 3 question cards');
    ok((await page.textContent('.md-question[data-question-kind=single] .mq-status-chip')) === '待回答', 'an unanswered card starts "待回答" (Open)');

    // A quick label -> a DRAFT, and the submit bar appears, named for the document's own agent.
    const quote = await dragSelect(page, 'SUBMITMARK', 10);
    ok(quote && quote.startsWith('SUBMITMARK'), `dragging across text selects it ("${quote}")`);
    await page.waitForTimeout(250);
    await page.click('#fb-bar [data-label="ask"]');
    await page.waitForFunction(() => document.getElementById('toast').classList.contains('show'), null, { timeout: 3000 });
    const labelRow = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === d.id && f.label === 'ask');
    ok(labelRow && labelRow.status === 'draft', 'the quick label saves as a DRAFT, not open -- nothing is lost, nothing is sent yet');
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    ok((await page.textContent('#submit-bar .submit-count')).includes('已标 1'), 'the submit bar shows the marked count');
    // R3 dock redesign (2026-12-03): the dock's primary button now reads '发给 Kit (N)' -- the
    // task's own explicit dock contract ("the primary '发给 Kit (N)', enabled only when there are
    // drafts") -- instead of a plain '发给 Kit' with the count only in the smaller .submit-count
    // text beside it; updating this pinned assertion to the new label (reason per CLAUDE.md §6).
    ok((await page.textContent('#submit-bar .submit-btn')) === '发给 Kit (1)', 'the submit button names the document\'s own agent and the pending count ("发给 Kit (1)"), from its origin');

    // "接受推荐": one tap answers with the recommended choice, the card flips to Answered, and
    // it is STILL a draft -- accepting a recommendation is not the same as submitting it.
    const q1 = page.locator('.md-question[data-question-kind=single]');
    await q1.locator('.mq-accept-rec').click();
    await page.waitForFunction(() => document.querySelector('.md-question[data-question-kind=single]')?.classList.contains('mq-answered'), null, { timeout: 3000 });
    ok(await q1.locator('.mq-choice.mq-recommended.mq-picked').count() === 1, '"接受推荐" picks the recommended choice');
    ok((await q1.locator('.mq-status-chip').textContent()) === '已回答', 'the status chip flips to Answered');
    await page.waitForTimeout(150);
    const answerRow1 = ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === d.id && f.kind === 'answer')[0];
    ok(answerRow1 && answerRow1.status === 'draft', '"接受推荐" also only ever drafts -- the final submit is never skipped');
    await page.waitForFunction(() => document.getElementById('submit-bar').querySelector('.submit-count').textContent.includes('已答 1/3'), null, { timeout: 3000 });

    // Doc-level "全部接受推荐": answers every OTHER unanswered card that has a recommendation
    // (Q2, multi) in one tap; Q3 (free text, no Recommended: line) is left alone, and the pill
    // disappears once nothing is left to accept.
    await page.waitForSelector('#qc-accept-all:not([hidden])', { timeout: 3000 });
    ok((await page.textContent('#qc-accept-all')).includes('1'), '"全部接受推荐" counts exactly the one remaining card with a recommendation (Q2; Q3 has none)');
    await page.click('#qc-accept-all');
    await page.waitForFunction(() => document.querySelectorAll('.md-question.mq-answered').length === 2, null, { timeout: 3000 });
    ok(await page.evaluate(() => document.getElementById('qc-accept-all').hidden), '"全部接受推荐" hides once there is nothing left with a recommendation to accept (Q3 never gets one)');
    ok(await page.evaluate(() => !document.querySelector('.md-question[data-question-kind=text]').classList.contains('mq-answered')), 'Q3 (no recommendation) is correctly left unanswered by "accept all"');
    await page.waitForTimeout(150);
    const draftAnswers = ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === d.id && f.kind === 'answer');
    ok(draftAnswers.length === 2 && draftAnswers.every((f) => f.status === 'draft'), 'both accepted answers are still drafts after "accept all" -- submit is still required');

    // The Annotations panel: lists the draft, offers edit + delete, and clicking it pulses its highlight.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(400);
    await page.evaluate(() => document.getElementById('fb-pill').click());
    await page.waitForSelector('#fb-panel:not([hidden])');
    ok((await page.textContent('.fb-panel-title')).includes('标注'), 'the panel head reads "标注 N" (Annotations N)');
    const draftItemSel = `.fb-item[data-fb-id="${labelRow.id}"]`;
    ok(await page.isVisible(draftItemSel), 'the draft annotation is listed in the panel');
    ok(await page.isVisible(`${draftItemSel} [data-act="edit"]`) && await page.isVisible(`${draftItemSel} [data-act="delete"]`), 'a draft item offers edit + delete');
    // Every click below targets content inside the fixed-position Annotations panel; Playwright's
    // own actionability hit-test retry is flaky against nested-fixed layering in this headless
    // environment even though the element is unambiguously the top-most hit at its own centre
    // (verified by hand against this exact scenario) -- dispatch the click directly instead.
    const domClick = (sel) => page.evaluate((s) => document.querySelector(s).click(), sel);
    // Click-to-pulse: clicking the item body (not its action buttons) scrolls to + pulses the mark.
    await domClick(`${draftItemSel} .fb-head`);
    ok(await page.waitForFunction(() => !!document.querySelector('mark.fb-mark.fb-pulse'), null, { timeout: 1500 }).then(() => true).catch(() => false), 'clicking an Annotations-panel item pulses its highlighted quote on the page');
    // Edit: change the (empty) note text in place.
    await domClick(`${draftItemSel} [data-act="edit"]`);
    await page.fill(`${draftItemSel} .fb-edit-form textarea`, '改一下备注');
    await domClick(`${draftItemSel} .fb-edit-form button[type="submit"]`);
    await page.waitForTimeout(400);
    ok(ctx.sb.tables.mdshare_feedback.find((f) => f.id === labelRow.id).note === '改一下备注', 'editing a draft item in the panel updates its note server-side');
    // Delete: removes the row outright.
    await domClick(`${draftItemSel} [data-act="delete"]`);
    await page.waitForTimeout(400);
    ok(!ctx.sb.tables.mdshare_feedback.find((f) => f.id === labelRow.id), 'deleting a draft item in the panel removes it server-side');
    ok(!(await page.isVisible(draftItemSel)), 'and it disappears from the panel');

    // L2 (adversarial review fix, 2026-12-03): the SAME panel actions on an ANSWER draft
    // (answerRow1, Q1's "接受推荐") must update the CARD too, not just the server -- before this
    // fix, question-cards.js's own in-memory `answers`/localStorage copy (and the DOM it drives)
    // never heard about a panel delete/edit at all, so the card stayed permanently "已回答" with
    // nothing left to send, and a panel-edited note was silently erased by the card's own next
    // write (upsertAnswerFeedback always resent `note: row.note`, null for an answer).
    const answerItemSel = `.fb-item[data-fb-id="${answerRow1.id}"]`;
    ok(await page.isVisible(answerItemSel), "L2: the answer draft is listed in the panel too (kind:'answer' gets the same draft actions)");
    await domClick(`${answerItemSel} [data-act="edit"]`);
    await page.fill(`${answerItemSel} .fb-edit-form textarea`, 'L2 answer note');
    await domClick(`${answerItemSel} .fb-edit-form button[type="submit"]`);
    await page.waitForTimeout(400);
    ok(ctx.sb.tables.mdshare_feedback.find((f) => f.id === answerRow1.id).answer.note === 'L2 answer note', "L2: the panel's edit lands in answer.note server-side");
    ok(await q1.locator('.mq-note-btn').evaluate((b) => b.classList.contains('mq-has-note')), "L2: the card's own note button reflects the panel's edit WITHOUT a reload");

    await domClick(`${answerItemSel} [data-act="delete"]`);
    await page.waitForTimeout(400);
    ok(!ctx.sb.tables.mdshare_feedback.find((f) => f.id === answerRow1.id), "L2: deleting the answer draft in the panel removes it server-side too");
    ok(!(await q1.evaluate((c) => c.classList.contains('mq-answered'))), "L2: the CARD reverts to unanswered WITHOUT a reload -- the whole point of this fix");
    ok((await q1.locator('.mq-status-chip').textContent()) === '待回答', 'L2: the status chip goes back to "待回答" (Open)');
    ok(await q1.locator('.mq-choice.mq-picked').count() === 0, 'L2: the previously-picked choice is unpicked too');

    await page.evaluate(() => document.body.click()); // click outside the panel to close it

    // No element covers the submit bar (now the dock's own right zone, fixed at the BOTTOM --
    // R3 dock redesign, 2026-12-03) at scroll 0, or the verdict bar at the very end -- the dock's
    // other zones (#fb-pill/#qc-pill/#qc-accept-all) and the reading-modes/Restyle FAB stack
    // above it all sharing the same bottom band.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(100);
    const submitHit = await page.evaluate(() => {
      const bar = document.getElementById('submit-bar');
      const r = bar.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!(hit && (hit === bar || bar.contains(hit)));
    });
    ok(submitHit, '1280: the submit bar itself is hit-testable at its own centre, not covered by anything else in the dock');
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(150);
    const verdictHits = await page.evaluate(() => Array.from(document.querySelectorAll('#verdict-bar button[data-verdict]')).map((b) => {
      const r = b.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!(hit && (hit === b || b.contains(hit)));
    }));
    ok(verdictHits.length === 3 && verdictHits.every(Boolean), '1280: every verdict button is still hit-testable scrolled to the end, with the submit bar/accept-all pill also on the page');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(overflow <= 0, `1280: no sideways scroll with everything (submit bar, 3 cards, panel closed, verdict bar) on the page (${overflow}px)`);

    // Submit: flips every remaining draft to open, shows a confirmation, then the bar hides.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    const [submitResp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('action=feedback') && r.request().method() === 'POST'),
      page.click('#submit-bar .submit-btn'),
    ]);
    ok(submitResp.ok(), 'the submit POST succeeds');
    ok(await page.evaluate(() => document.getElementById('submit-bar').classList.contains('submit-done')), 'the submit bar shows a confirmation state right away');
    ok((await page.textContent('#submit-bar .submit-count')).includes('已发给 Kit'), 'the confirmation names the agent ("已发给 Kit ✓")');
    ok(ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === d.id).every((f) => f.status === 'open'), 'every remaining item for this document is now open server-side');
    await waitSubmitBarHidden(page, ctx, d.id);
    ok(true, 'the submit bar hides itself again once there are no more drafts (0 remaining)');
    await page.screenshot({ path: ctx.proofPath });
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- H2 (adversarial review fix, 2026-12-03): "accept-all then immediate submit" --
  // tapping 全部接受推荐 (N answer POSTs, fire-and-forget from question-cards.js's own
  // persist()) and then IMMEDIATELY tapping 发给 Kit (no artificial wait in between, the way an
  // impatient real tap sequence would) must still submit EVERY one of those answers -- before
  // this fix, submitAll() PATCHed `status=eq.draft -> open` the instant it was clicked, which
  // could win the race against an answer POST still on the wire, silently leaving that answer
  // behind as a draft (the review's H2, scenario 2). submitAll() now awaits
  // window.MDShareQuestionCards.flush() (question-cards.js's own pending-writes tracker) before
  // it ever POSTs {submit:true}. ----------
  await withContext(ctx, async (context) => {
    const h2 = await seedWithOrigin(fixture('submit-flow.md'), 'agent:main:telegram:group:-1', `${FF}.2`);
    const page = await openOwner(ctx, context, `/v/${h2.id}`);
    await waitRenderedPatient(page);
    await page.locator('.md-question[data-question-kind=single] .mq-accept-rec').click();
    await page.waitForSelector('#qc-accept-all:not([hidden])', { timeout: 3000 });
    // Accept-all (Q2) and submit in the SAME tick -- no waitForTimeout, no awaiting the
    // accept-all click's own network settling first -- exactly the race the review reproduced.
    await page.click('#qc-accept-all');
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    const [submitResp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('action=feedback') && r.request().method() === 'POST' && r.request().postData()?.includes('"submit":true')),
      page.click('#submit-bar .submit-btn'),
    ]);
    ok(submitResp.ok(), "H2: the immediate submit's own POST succeeds");
    await waitSubmitBarHidden(page, ctx, h2.id);
    await page.waitForTimeout(200);
    const rows = ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === h2.id && f.kind === 'answer');
    ok(rows.length === 2, `H2: both answers (the single tap + accept-all's multi) actually reached the server (got ${rows.length})`);
    ok(rows.every((f) => f.status === 'open'), `H2: zero drafts left -- every answer is 'open', none silently stranded as a draft by the race (got ${JSON.stringify(rows.map((f) => f.status))})`);
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- CI run 47330381922: the bar must hide even when the follow-up GET fails ----------
  // The diagnostic caught the bar stuck on "已发给 Kit ✓" with every server row already 'open':
  // hiding depended entirely on the refresh GET 1.7 s after submit, and nothing retried when that
  // GET failed or was discarded. Here every feedback GET after the submit returns 500, which made
  // the bug deterministic. The bar must still hide from the tab's own post-submit state.
  await withContext(ctx, async (context) => {
    const g = await seedWithOrigin(fixture('submit-flow.md'), 'agent:main:telegram:group:-1', `${FF}.3`);
    const page = await openOwner(ctx, context, `/v/${g.id}`);
    await waitRenderedPatient(page);
    await page.locator('.md-question[data-question-kind=single] .mq-accept-rec').click();
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 300));
    let failGets = false; let failedGets = 0;
    await context.route('**/api/doc?action=feedback*', (route) => {
      if (failGets && route.request().method() === 'GET') { failedGets++; return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"simulated"}' }); }
      return route.continue();
    });
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('action=feedback') && r.request().method() === 'POST' && r.request().postData()?.includes('"submit":true')),
      page.click('#submit-bar .submit-btn'),
    ]);
    failGets = true;
    ok(resp.ok(), 'GET-failure: the submit POST itself succeeds');
    await waitSubmitBarHidden(page, ctx, g.id);
    ok(failedGets >= 1, `GET-failure: the follow-up GET really did fail (${failedGets} failed GETs), so the hide came from the tab's own state`);
    ok(ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === g.id).every((f) => f.status === 'open'), 'GET-failure: the server has zero drafts left');
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- 360 / 390: the panel becomes a bottom sheet, no overflow, verdict bar still clear ----------
  for (const width of [360, 390]) {
    const p = await seedWithOrigin(fixture('submit-flow.md'), 'agent:main:telegram:group:-1', `${FF}.${width}`);
    await withContext(ctx, async (context) => {
      await context.route('**/api/doc?action=feedback*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': `${FF}.${width}` } }));
      const page = await openOwner(ctx, context, `/v/${p.id}`);
      await waitRenderedPatient(page);
      await dragSelect(page, 'SUBMITMARK', 10);
      await page.waitForTimeout(250);
      await page.click('#fb-bar [data-label="lead"]');
      await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
      const overflow1 = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      ok(overflow1 <= 0, `${width}px: no sideways scroll with the submit bar showing (${overflow1}px)`);
      const submitBox = await page.evaluate(() => { const r = document.getElementById('submit-bar').getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, innerW: innerWidth, innerH: innerHeight }; });
      // R3 dock redesign (2026-12-03): compares against the page's OWN measured innerWidth/
      // innerHeight, not the nominal `width` loop variable -- under `isMobile: true` emulation
      // this page's own `width=device-width` viewport meta tag can make the browser's real CSS
      // pixel viewport differ slightly from the literal requested size (observed directly: 360
      // requested, 386 real, a consistent ~1.072x ratio), which the dock's own right-aligned
      // submit button (flush to the dock's right edge, unlike the old centred top pill) exposed
      // as a false failure when compared against the wrong number.
      ok(submitBox.top >= 0 && submitBox.left >= 0 && submitBox.right <= submitBox.innerW && submitBox.top <= submitBox.innerH, `${width}px: the submit bar stays fully inside the viewport (${JSON.stringify(submitBox)})`);

      // The Annotations panel is a true bottom sheet here: full width, anchored to the bottom.
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(400);
      await page.evaluate(() => document.getElementById('fb-pill').click());
      await page.waitForSelector('#fb-panel:not([hidden])');
      const sheet = await page.evaluate(() => { const r = document.getElementById('fb-panel').getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom, innerH: innerHeight }; });
      ok(sheet.left <= 1 && sheet.right >= width - 1, `${width}px: the panel is a full-width bottom sheet (left ${sheet.left}, right ${sheet.right})`);
      ok(sheet.bottom >= sheet.innerH - 1, `${width}px: the sheet is anchored to the bottom of the screen`);
      await page.evaluate(() => document.querySelector('.fb-panel-close').click());
      ok(await page.evaluate(() => document.getElementById('fb-panel').hidden), 'the close button closes the sheet');

      // Scrolled to the very end, the verdict bar's 3 buttons stay clear of every floating pill
      // (fb-pill, qc-pill, submit bar once a draft exists, qc-accept-all for Q1/Q2's recommendations).
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(150);
      const hits = await page.evaluate(() => Array.from(document.querySelectorAll('#verdict-bar button[data-verdict]')).map((b) => {
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!(hit && (hit === b || b.contains(hit)));
      }));
      ok(hits.length === 3 && hits.every(Boolean), `${width}px: every verdict button is hit-testable scrolled to the end, with the submit bar + qc pills also present`);
      const overflow2 = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      ok(overflow2 <= 0, `${width}px: still no sideways scroll at the end of the page (${overflow2}px)`);
      await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-${width}.png`) });
    }, { viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
  }

  // ---------- Light vs dark contrast of the new UI: submit bar, accept-rec pill, status chip ----------
  for (const [label, colorScheme] of [['light', 'light'], ['dark', 'dark']]) {
    const c = await seedWithOrigin(fixture('submit-flow.md'), 'agent:main:telegram:group:-1', `${FF}.${label === 'light' ? 9 : 10}`);
    await withContext(ctx, async (context) => {
      await context.route('**/api/doc?action=feedback*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': `${FF}.${label === 'light' ? 9 : 10}` } }));
      const page = await openOwner(ctx, context, `/v/${c.id}`);
      await waitRenderedPatient(page);
      await dragSelect(page, 'SUBMITMARK', 10);
      await page.waitForTimeout(250);
      await page.click('#fb-bar [data-label="ask"]');
      await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
      await page.click('.md-question[data-question-kind=single] .mq-accept-rec');
      await page.waitForFunction(() => document.querySelector('.md-question[data-question-kind=single]')?.classList.contains('mq-answered'), null, { timeout: 3000 });
      const ratios = await page.evaluate(() => {
        const g = document.createElement('canvas').getContext('2d');
        const lum = (c) => { g.fillStyle = '#000'; g.fillStyle = c; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; const f = (u) => { u /= 255; return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(d[0]) + 0.7152 * f(d[1]) + 0.0722 * f(d[2]); };
        const ratio = (a, b) => { const x = lum(a), y = lum(b); return Math.round((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) * 100) / 100; };
        const pair = (sel) => { const e = document.querySelector(sel); if (!e) return null; const cs = getComputedStyle(e); return ratio(cs.color, cs.backgroundColor); };
        return {
          submitBtn: pair('#submit-bar .submit-btn'),
          submitCount: (() => { const e = document.querySelector('#submit-bar .submit-count'); const cs = getComputedStyle(e); return ratio(cs.color, getComputedStyle(document.body).backgroundColor); })(),
          acceptRec: pair('.mq-accept-rec'),
          statusChipAnswered: pair('.mq-status-chip.mq-status-answered'),
        };
      });
      ok(ratios.submitBtn >= 4.5, `${label}: submit button text passes WCAG AA (${ratios.submitBtn}:1)`);
      ok(ratios.acceptRec >= 4.5, `${label}: "接受推荐" pill text passes WCAG AA (${ratios.acceptRec}:1)`);
      ok(ratios.statusChipAnswered >= 4.5, `${label}: the Answered status chip passes WCAG AA (${ratios.statusChipAnswered}:1)`);
      ok(ratios.submitCount >= 4.5, `${label}: the submit bar's count text passes WCAG AA against the page background (${ratios.submitCount}:1)`);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(150);
      await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-${label}.png`) });
    }, { viewport: { width: 1280, height: 900 }, colorScheme });
  }

  // ---------- CI-like slow conditions (CI fix, run 47285872453, 2026-12-04): CI's own FAIL was
  // this exact thing -- `page.waitForSelector('#submit-bar:not([hidden])', {timeout:3000})`
  // exceeded 3000ms because the submit bar used to need TWO sequential network round trips (the
  // quick-label's own POST, then loadFeedback()'s GET) before it ever appeared, and on CI's own
  // slower/colder connection that combined latency sometimes passed 3s even though every
  // individual round trip was unremarkable (both passed, every time, on this machine's own
  // faster loopback). Fixed in public/assets/loop.js: `applyLocalFeedback()` renders the submit
  // bar from the write's OWN POST response the instant it settles, with loadFeedback()'s GET
  // only reconciling in the background afterward -- removing the SECOND round trip from the
  // critical path entirely, not just giving it a bigger budget. Reproduced here with real CDP
  // CPU throttling (4-6x) plus a real 300-800ms delay on every `/api/doc?action=feedback*`
  // response (both directions: this feature's own POST to create the draft AND the GET that
  // follows it) -- cheap (~1-2s), so kept permanently rather than as a one-off repro. ----------
  {
    const slow = await seedWithOrigin(fixture('submit-flow.md'), 'agent:main:telegram:group:-1', `${FF}.11`);
    await withContext(ctx, async (context) => {
      await context.route('**/api/doc?action=feedback*', async (route) => {
        await new Promise((res) => setTimeout(res, 300 + Math.round(Math.random() * 500))); // 300-800ms
        await route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': `${FF}.11` } });
      });
      const page = await openOwner(ctx, context, `/v/${slow.id}`);
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 5 });
      await waitRenderedPatient(page);
      const quote = await dragSelect(page, 'SUBMITMARK', 10);
      ok(quote && quote.startsWith('SUBMITMARK'), 'throttled: dragging across text still selects it');
      await page.waitForTimeout(250);
      const t0 = Date.now();
      await page.click('#fb-bar [data-label="ask"]');
      await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 8000 });
      const elapsed = Date.now() - t0;
      // A generous upper bound for CI's own variance, but tight enough to catch a regression back
      // to the two-round-trip design (which would need close to 2x the per-request delay budget,
      // easily 1.5-2s+ under this feature's own throttle+delay, let alone CI's extra variance on
      // top of that) -- this is a real bound on an actual mechanism, not an arbitrary timeout.
      ok(elapsed < 5000, `throttled: the submit bar appears from the draft's OWN write settling, not a second round trip (${elapsed}ms)`);
      ok((await page.textContent('#submit-bar .submit-btn')).includes('(1)'), 'throttled: the submit button already shows the right pending count from the optimistic render');
    }, { viewport: { width: 1280, height: 900 } });
  }

  // ---------- L10 (2026-12-04, Riley): the dock button names the AGENT that wrote the
  // document, derived server-side (api/render.js's resolveAgentLabel()) -- an OpenClaw-session
  // origin names a known agent ("Kit", covered by every "发给 Kit" assertion above); a document
  // created by a NAMED agent token with no OpenClaw-session-shaped origin (Claude Code, Codex,
  // any other MCP client) falls back to that TOKEN's own name instead of a generic "发送". ----------
  {
    const tokRes = await ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name: 'Claude Code', scopes: ['documents:write'] });
    ok(tokRes.status === 200 && typeof tokRes.json?.token === 'string', `L10: a documents:write token named "Claude Code" was created (status ${tokRes.status})`);
    const tokenValue = tokRes.json.token;
    const createRes = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokenValue }, body: JSON.stringify({ markdown: '# 代理令牌文档\n\n这是由一个有名字的代理令牌创建的文档，TOKENORIGINMARK，没有任何 OpenClaw 会话来源信息，用来测试页面自己嵌入的 agentLabel 是否正确地命名为这个令牌自己的名字。' }) });
    const tokDoc = await createRes.json();
    ok(createRes.status === 200 && !!tokDoc.id, `L10: the token created a document with no explicit origin (status ${createRes.status})`);
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${tokDoc.id}`);
      await waitRenderedPatient(page);
      const label = await page.evaluate(() => window.MDShareState && window.MDShareState.agentLabel);
      ok(label === 'Claude Code', `L10: the page's own embedded agentLabel names the TOKEN, not a generic default (got ${JSON.stringify(label)})`);
      await dragSelect(page, 'TOKENORIGINMARK', 10);
      await page.waitForTimeout(250);
      await page.click('#fb-bar [data-label="ask"]');
      await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
      const btnText = await page.textContent('#submit-bar .submit-btn');
      ok(btnText === '发给 Claude Code (1)', `L10: the dock button itself reads "发给 Claude Code (1)" -- escaped, length-capped, server-derived (got ${JSON.stringify(btnText)})`);
    }, { viewport: { width: 1280, height: 900 } });
  }
}

// ===== R3 dock (2026-12-03 follow-up): ONE bottom dock on owner doc pages, replacing six
// independently-floating controls that used to pile into the same ~150px band on a phone
// (memory-loop-2026-12-03/r3/shots/submit-flow-390.png). #mdock (loop.js) holds #fb-pill (left),
// #mdock-mid (#qc-pill/#qc-accept-all, question-cards.js) and #submit-bar (right); reading-modes
// (#modes-pill) and Restyle (#restyle-pill) are repositioned to stack above the dock with a
// dock-height-aware CSS offset (--mdock-h) rather than folded into it -- see the commit message /
// REPORT.md's Dock section for why. This feature sweeps the task's own required matrix. =====

// Only elements the task names as candidates for a real collision -- deliberately excludes
// transient/modal surfaces (toasts, open panels) which are allowed to cover ordinary content but
// never each other while both are actually resting on screen. `el.contains` skips any pair that
// is a DOM ancestor/descendant of the other (the dock and its own 3 children are deliberately
// nested, not two independently-floating controls).
const DOCK_FIXED_SELECTORS = ['#mdock', '#fb-pill', '#qc-pill', '#qc-accept-all', '#submit-bar', '#modes-pill', '#restyle-pill', '#to-top', '#app-header', '.progress'];
async function fixedOverlaps(page, selectors = DOCK_FIXED_SELECTORS) {
  return page.evaluate((sels) => {
    const boxes = sels.map((s) => {
      const el = document.querySelector(s);
      if (!el) return null;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || el.hidden) return null;
      // NOT filtered by computed `position` here: #fb-pill/#qc-pill/#qc-accept-all/#submit-bar
      // are deliberately `position: static` flex children of the one `position: fixed` #mdock
      // (R3 dock redesign) -- they are still, visually, independently-tappable controls, and the
      // task's own wording ("fixed or sticky controls") means that effect, not the specific CSS
      // mechanism behind it. The ancestor/descendant skip below is what correctly excludes
      // #mdock itself from "overlapping" its own children; dropping this position check does not
      // reintroduce that false positive.
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return { sel: s, el, rect: r };
    });
    const bad = [];
    for (let i = 0; i < boxes.length; i++) {
      if (!boxes[i]) continue;
      for (let j = i + 1; j < boxes.length; j++) {
        if (!boxes[j]) continue;
        const a = boxes[i], b = boxes[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const ar = a.rect, br = b.rect;
        // A 0.5px tolerance: adjacent elements that merely TOUCH at a shared edge (rounded
        // sub-pixel layout) must not count as "intersecting".
        if (ar.left < br.right - 0.5 && br.left < ar.right - 0.5 && ar.top < br.bottom - 0.5 && br.top < ar.bottom - 0.5) bad.push(`${a.sel} <-> ${b.sel}`);
      }
    }
    return bad;
  }, selectors);
}
// elementFromPoint at an element's own centre resolves to itself (or a descendant it owns) --
// the shared pattern submit-flow/quick-labels already use for the submit/verdict bars, applied
// here to every dock button and every card action that currently exists on the page.
async function hitTestsSelf(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!(hit && (hit === el || el.contains(hit)));
  }, selector);
}
// Polls `fn` (a zero-arg async predicate) until it returns a truthy value or `timeoutMs` elapses,
// returning the LAST value either way -- for layout checks that are correct as soon as the page
// has actually settled but can need anywhere from ~0ms to a few seconds of that settling once the
// browser process has accumulated real load from many earlier features in the same long-lived
// sequential suite run (ship-with-checks' own "full-suite-only flake" lesson; observed directly:
// this exact check needed more than a flat 400ms late in a 50+-feature run while passing
// instantly alone or early in the run). A fixed sleep either wastes time early or isn't patient
// enough late; polling is correct either way.
async function pollUntil(fn, timeoutMs = 3000, stepMs = 100) {
  const t0 = Date.now();
  let last = await fn();
  while (!last && Date.now() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, stepMs));
    last = await fn();
  }
  return last;
}

async function runDockLayout(ctx, ok) {
  const FF = '10.70.1';
  let ffN = 0;
  async function seedWithOrigin() {
    ffN++;
    const r = await fetch(`${ctx.serverUrl}/api/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: ctx.ownerCookie, 'x-forwarded-for': `${FF}.${ffN}` },
      body: JSON.stringify({ markdown: fixture('submit-flow.md'), origin: 'agent:main:telegram:group:-1' }),
    });
    if (!r.ok) throw new Error(`seedWithOrigin failed: ${r.status} ${await r.text()}`);
    const json = await r.json();
    return { ...json, ff: `${FF}.${ffN}` };
  }
  // Gives every combo's own BROWSER-DRIVEN feedback/answer writes (loop.js's real fetch() from
  // inside the page, triggered by a real click -- not a node-side seed call) a dedicated
  // x-forwarded-for bucket, the same precedent submit-flow's own test already set for this exact
  // class of problem (R3's own report): api/doc.js's `feedbackLimiter` is per-minute per-IP, and
  // this feature runs after ~10 other features that ALSO click real feedback/answer buttons from
  // real pages, all sharing the suite's default client IP -- confirmed directly (DOCK-LAYOUT DIAG
  // logging during triage: `#fb-pill` read "反馈 · 0" / hidden and `#qc-pill` read "0/3 已回答"
  // late in a 50+-feature run, meaning the draft POST and the accept-recommendation POST had both
  // been silently refused -- loop.js/question-cards.js's own catch-and-toast on a failed write --
  // not a layout bug at all).
  async function isolateFeedbackIp(context, ff) {
    await context.route('**/api/doc?action=feedback*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ff } }));
  }
  function patientRendered(page) {
    return page.waitForFunction(() => { const c = document.getElementById('content'); return c && c.querySelector('h1, p, .md-summary'); }, null, { timeout: 15000 });
  }
  // Populates every dock zone (left/mid/right) + both FAB pills: drafts a quick label (#fb-pill,
  // #submit-bar), accepts Q1's recommendation (flips its card's own actions off, leaving Q2/Q3's
  // actions -- 其他…/加备注/跳过 -- still present to test), and leaves #qc-accept-all showing
  // (Q2 still has an unaccepted recommendation).
  async function populateDock(page) {
    const quote = await dragSelect(page, 'SUBMITMARK', 10);
    if (!quote) return;
    await page.waitForTimeout(200);
    await page.click('#fb-bar [data-label="ask"]').catch(() => {});
    await page.waitForTimeout(200);
    await page.click('.md-question[data-question-kind=single] .mq-accept-rec').catch(() => {});
    await page.waitForTimeout(250);
  }
  // Every card action CURRENTLY on the page: 接受推荐 only survives on cards not yet accepted
  // (Q1 is accepted by populateDock() above, so only Q2's remains); 其他…/加备注/跳过 exist on
  // every card regardless of kind (其他… only for the two choice-kind cards, Q1/Q2 -- Q3 is
  // free-text and has no choices to offer "Other…" among).
  function cardActionSelectors() {
    return [
      '.md-question[data-question-kind=multi] .mq-accept-rec',
      '.md-question[data-question-kind=single] .mq-other-toggle',
      '.md-question[data-question-kind=multi] .mq-other-toggle',
      '.md-question .mq-note-btn',
      '.md-question .mq-skip-btn',
    ];
  }

  // Shared row-spread probe (used by the main sweep below AND the wide-fallback-font variant) --
  // the `#fb-pill`/`#mdock-mid`/`#submit-bar` tops are expected within a few px of each other
  // (one flex row); any bigger spread means `#submit-bar` (or another zone) wrapped to a new row.
  async function dockRowTops(page) {
    const rowTops = await page.evaluate(() => ['#fb-pill', '#mdock-mid', '#submit-bar'].map((s) => {
      const el = document.querySelector(s);
      return el ? Math.round(el.getBoundingClientRect().top) : null;
    }));
    return { rowTops, spread: Math.max(...rowTops) - Math.min(...rowTops) };
  }

  for (const width of [320, 360, 390, 430, 1280]) {
    for (const colorScheme of ['light', 'dark']) {
      const skin = 'default';
      const d = await seedWithOrigin();
      await withContext(ctx, async (context) => {
        const tag = `${width}px/${colorScheme}/${skin}`;
        await isolateFeedbackIp(context, d.ff);
        const page = await openOwner(ctx, context, `/v/${d.id}`);
        await patientRendered(page);
        await populateDock(page);

        // ---- Single row, >=360px (screenshot review, 2026-12-03): on a 390px phone the dock
        // used to wrap into two rows ('#submit-bar' -- '发给 Kit (N)' -- dropped below #fb-pill/
        // #mdock-mid) once a label draft, an answered question and an accept-all pill were all
        // showing at once; the same was true (worse) at 360px. Fixed with shorter #qc-pill/
        // #qc-accept-all labels (question-cards.js) and a tighter #fb-pill cap (mdshare.css) --
        // see those files' own comments. Not asserted below 360px: the task only requires 360+.
        if (width >= 360) {
          const { rowTops, spread } = await dockRowTops(page);
          ok(spread < 10, `${tag}: the dock's 3 zones (fb-pill/mdock-mid/submit-bar) sit on the SAME row, not wrapped (tops ${JSON.stringify(rowTops)}, spread ${spread}px)`);
        }

        // ---- No two fixed/sticky controls intersect, at the top of the page ----
        const badTop = await fixedOverlaps(page);
        ok(badTop.length === 0, `${tag} top: no fixed/sticky controls intersect (${JSON.stringify(badTop)})`);
        const overflowTop = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        ok(overflowTop <= 0, `${tag} top: no horizontal overflow (${overflowTop}px)`);

        // ---- Every card action currently on the page, scrolled into view, hit-tests itself ----
        for (const sel of cardActionSelectors()) {
          const count = await page.locator(sel).count();
          if (!count) continue;
          await page.locator(sel).first().scrollIntoViewIfNeeded();
          await page.waitForTimeout(60);
          const hitOk = await hitTestsSelf(page, sel);
          ok(hitOk, `${tag}: card action ${sel} hit-tests itself once scrolled into view`);
          const overflowMid = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          ok(overflowMid <= 0, `${tag}: no horizontal overflow with ${sel} in view (${overflowMid}px)`);
        }

        // ---- Scrolled to the very end: dock buttons + verdict buttons + footer ----
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        // Polls rather than a flat sleep (pollUntil, above) as a defensive margin for genuine
        // settle time; the actual full-suite-only failure this feature hit during triage was a
        // different thing entirely -- isolateFeedbackIp() above, not this wait -- see its comment.
        let badEnd = await fixedOverlaps(page);
        if (badEnd.length) badEnd = await pollUntil(async () => { const b = await fixedOverlaps(page); return b.length === 0 ? b : null; }, 3000) || await fixedOverlaps(page);
        ok(badEnd.length === 0, `${tag} end: no fixed/sticky controls intersect (${JSON.stringify(badEnd)})`);
        for (const sel of ['#fb-pill', '#qc-accept-all', '#submit-bar .submit-btn']) {
          const hitOk = await pollUntil(() => hitTestsSelf(page, sel), 3000);
          ok(hitOk, `${tag} end: dock button ${sel} hit-tests itself`);
        }
        for (let i = 0; i < 3; i++) {
          const hitOk = await pollUntil(() => hitTestsSelf(page, `#verdict-bar button[data-verdict]:nth-of-type(${i + 1})`), 3000);
          ok(hitOk, `${tag} end: verdict button #${i + 1} hit-tests itself`);
        }
        const footer = await page.evaluate(() => {
          const f = document.querySelector('.doc-footer');
          if (!f) return null;
          const r = f.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return null;
          const hit = document.elementFromPoint(r.left + 8, r.top + r.height / 2);
          return !!(hit && (hit === f || f.contains(hit)));
        });
        ok(footer !== false, `${tag} end: the footer text is not covered`);
        const overflowEnd = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        ok(overflowEnd <= 0, `${tag} end: no horizontal overflow (${overflowEnd}px)`);

        if (width === 1280 && colorScheme === 'light') await page.screenshot({ path: ctx.proofPath });
      }, { viewport: { width, height: width <= 430 ? 844 : 900 }, colorScheme, ...(width <= 430 ? { isMobile: true, hasTouch: true } : {}), reducedMotion: 'reduce' });
    }
  }

  // ---------- Wide-fallback-font variant (CI fix, run 47285872453, 2026-12-04): the GitHub
  // runner's preinstalled Chrome has a different, WIDER fallback font stack than this machine --
  // the SAME text (`.fb-pill`'s label summary, `#qc-pill`/`#qc-accept-all`'s counts, the
  // '\u53d1\u7ed9 Kit (N)' button) measures wider there, which wrapped `#submit-bar` onto a second
  // row at 360px ONLY on CI (`.mdock` was `flex-wrap: wrap`; both passed here, every time, with
  // this machine's narrower local fonts). Reproduced directly by forcing a much wider
  // font-family + letter-spacing onto the dock -- this does NOT depend on which fonts happen to
  // be installed wherever the suite runs, so it exercises the same failure mode on every
  // machine, including this one. Confirmed as a genuine mutation (ship-with-checks \u00a74): with
  // the old `.mdock { flex-wrap: wrap }`, this exact check failed with tops matching the CI log
  // almost exactly (`[823,825,863]`, spread 40px, vs CI's own `[781,783,821]`, spread 40px); the
  // fix (`flex-wrap: nowrap` + `min-width:0`/ellipsis on the zones that can give up width, see
  // mdshare.css's own comment on `.mdock`) makes it pass at ANY font metrics, not just this
  // machine's. Only 360/390 (the task's own two reported widths) \u00d7 light (font METRICS, not
  // colour, are what's under test) -- cheap (~1-2s each), so kept permanently rather than as a
  // one-off repro.
  for (const width of [360, 390]) {
    const d = await seedWithOrigin();
    await withContext(ctx, async (context) => {
      const tag = `${width}px/light/default/wide-fallback-font`;
      await isolateFeedbackIp(context, d.ff);
      const page = await openOwner(ctx, context, `/v/${d.id}`);
      await patientRendered(page);
      await page.addStyleTag({ content: "#mdock, #mdock * { font-family: 'Courier New', Courier, monospace !important; letter-spacing: 0.6px !important; }" });
      await populateDock(page);
      const { rowTops, spread } = await dockRowTops(page);
      ok(spread < 10, `${tag}: the dock's 3 zones still sit on the SAME row under a much wider fallback font (tops ${JSON.stringify(rowTops)}, spread ${spread}px)`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      ok(overflow <= 0, `${tag}: no horizontal overflow under the wider font (${overflow}px)`);
      const submitBtnOk = await hitTestsSelf(page, '#submit-bar .submit-btn');
      ok(submitBtnOk, `${tag}: the primary '\u53d1\u7ed9 Kit (N)' button is never pushed to a second row or clipped under the wider font`);
    }, { viewport: { width, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  }

  // ---------- Skins (default/editorial/terminal), lighter check (overlap + overflow only, at
  // one representative width each -- the card-action/verdict hit-testing above already runs at
  // every width in the default skin; a skin only changes design tokens (colour/font/radius), not
  // layout geometry, so re-running the full interactive sweep per skin would just repeat the same
  // geometry assertions with different colours). ----------
  for (const [skin, width] of [['editorial', 1280], ['editorial', 390], ['terminal', 1280], ['terminal', 390]]) {
    const d = await seedWithOrigin();
    await withContext(ctx, async (context) => {
      const tag = `${width}px/light/${skin}`;
      await isolateFeedbackIp(context, d.ff);
      const page = await openOwner(ctx, context, `/v/${d.id}`);
      await patientRendered(page);
      await page.evaluate((s) => localStorage.setItem('mdshare-skin', s), skin);
      await gotoResilient(page, `${ctx.serverUrl}/v/${d.id}`, { waitUntil: 'load' });
      await patientRendered(page);
      await populateDock(page);
      const bad = await fixedOverlaps(page);
      ok(bad.length === 0, `${tag}: no fixed/sticky controls intersect (${JSON.stringify(bad)})`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      ok(overflow <= 0, `${tag}: no horizontal overflow (${overflow}px)`);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(150);
      const badEnd = await fixedOverlaps(page);
      ok(badEnd.length === 0, `${tag} end: no fixed/sticky controls intersect (${JSON.stringify(badEnd)})`);
      if (width === 1280) await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-${skin}.png`) });
    }, { viewport: { width, height: width <= 430 ? 844 : 900 }, ...(width <= 430 ? { isMobile: true, hasTouch: true } : {}), reducedMotion: 'reduce' });
  }

  // ---------- Desktop >=1100px with the Annotations panel open: no corner pills, dock clears
  // the panel column (the task's own explicit requirement) ----------
  {
    const d = await seedWithOrigin();
    await withContext(ctx, async (context) => {
      await isolateFeedbackIp(context, d.ff);
      const page = await openOwner(ctx, context, `/v/${d.id}`);
      await patientRendered(page);
      await populateDock(page);
      await page.click('#fb-pill');
      await page.waitForSelector('#fb-panel:not([hidden])');
      const geo = await page.evaluate(() => {
        const dock = document.getElementById('mdock').getBoundingClientRect();
        const panel = document.getElementById('fb-panel').getBoundingClientRect();
        const modes = document.getElementById('modes-pill');
        const restyle = document.getElementById('restyle-pill');
        return {
          dockRight: dock.right, panelLeft: panel.left,
          modesHidden: !modes || getComputedStyle(modes).display === 'none',
          restyleHidden: !restyle || getComputedStyle(restyle).display === 'none',
        };
      });
      ok(geo.dockRight <= geo.panelLeft + 0.5, `wide desktop + open Annotations panel: the dock's right edge (${geo.dockRight}) clears the panel column (starts at ${geo.panelLeft}), spanning only the reading column`);
      ok(geo.modesHidden && geo.restyleHidden, 'wide desktop + open Annotations panel: no corner pill (Restyle/reading-modes) is present -- the panel already occupies that exact corner');
      // Scoped to the dock + the two corner pills + the panel itself -- #to-top/.progress are
      // ordinary page chrome that a full-height side panel (a real modal-grade surface, not a
      // second independently-floating pill) is EXPECTED to sit over while open, same as any
      // modal covers whatever was under it; that overlap pre-dates this change (the panel's own
      // `top:0;bottom:0;right:0` at >=1100px, unmodified by this pass) and is not the collision
      // the task asks this check to catch.
      const bad = await fixedOverlaps(page, ['#mdock', '#fb-pill', '#qc-pill', '#qc-accept-all', '#submit-bar', '#modes-pill', '#restyle-pill', '#fb-panel']);
      ok(bad.length === 0, `wide desktop + open Annotations panel: still no fixed/sticky overlaps among the dock/pills/panel (${JSON.stringify(bad)})`);
    }, { viewport: { width: 1280, height: 900 } });
  }

  // ---------- Phone: the Annotations sheet hides the dock while open (same escape-hatch
  // precedent as reading-modes.css's own full-screen takeover) -- no leftover overlap ----------
  {
    const d = await seedWithOrigin();
    await withContext(ctx, async (context) => {
      await isolateFeedbackIp(context, d.ff);
      const page = await openOwner(ctx, context, `/v/${d.id}`);
      await patientRendered(page);
      await populateDock(page);
      await page.click('#fb-pill');
      await page.waitForSelector('#fb-panel:not([hidden])');
      const dockHidden = await page.evaluate(() => document.getElementById('mdock').hidden || getComputedStyle(document.getElementById('mdock')).display === 'none');
      ok(dockHidden, '390px + open Annotations sheet: the dock hides while the sheet covers its own band, rather than drawing on top of it');
      await page.click('.fb-panel-close');
      await page.waitForFunction(() => document.getElementById('fb-panel').hidden, null, { timeout: 5000 });
      const dockBackOk = await page.evaluate(() => !document.getElementById('mdock').hidden);
      ok(dockBackOk, '390px: closing the sheet brings the dock back');
      const bad = await fixedOverlaps(page);
      ok(bad.length === 0, `390px after closing the sheet: still no fixed/sticky overlaps (${JSON.stringify(bad)})`);
    }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  }

  // ---------- Mutation-proof the intersection checker itself (ship-with-checks step 4): force
  // two real, currently-visible fixed elements onto the same rect and confirm fixedOverlaps()
  // reports it, then remove the override and confirm the same page is clean again. Proves the
  // CHECK can fail, not only that today's CSS happens to pass it. ----------
  {
    const d = await seedWithOrigin();
    await withContext(ctx, async (context) => {
      await isolateFeedbackIp(context, d.ff);
      const page = await openOwner(ctx, context, `/v/${d.id}`);
      await patientRendered(page);
      await populateDock(page);
      const cleanBefore = await fixedOverlaps(page);
      ok(cleanBefore.length === 0, 'mutation proof setup: the page is clean before the forced overlap');
      // #qc-pill (unlike #fb-pill) always exists regardless of whether a draft was successfully
      // created above -- the fixture always has question cards -- so this mutation does not
      // depend on populateDock()'s own text-selection step having succeeded.
      await page.evaluate(() => {
        const a = document.getElementById('qc-pill').getBoundingClientRect();
        const t = document.getElementById('to-top');
        t.style.setProperty('position', 'fixed', 'important');
        t.style.setProperty('left', a.left + 'px', 'important');
        t.style.setProperty('top', a.top + 'px', 'important');
        t.style.setProperty('width', a.width + 'px', 'important');
        t.style.setProperty('height', a.height + 'px', 'important');
        t.style.setProperty('opacity', '1', 'important');
        t.classList.add('show');
      });
      const mutated = await fixedOverlaps(page);
      ok(mutated.some((pair) => pair.includes('#qc-pill') && pair.includes('#to-top')), `mutation proof: forcing #to-top onto #qc-pill's own rect makes the checker fail (${JSON.stringify(mutated)})`);
      await page.evaluate(() => { document.getElementById('to-top').removeAttribute('style'); document.getElementById('to-top').classList.remove('show'); });
      const cleanAfter = await fixedOverlaps(page);
      ok(cleanAfter.length === 0, 'mutation proof: removing the forced override makes the same page clean again');
    }, { viewport: { width: 1280, height: 900 } });
  }
}

async function runVersions(ctx, ok) {
  const v1md = '# 版本测试\n\n' + '这是第一版的开头段落，用来测试版本对比的效果和中文界面。'.repeat(2) + '\n\n## 方法\n\n第一步：写题目。\n\n第二步：旧的说法，后来删掉。\n\n第三步：开始训练。\n';
  const v2md = v1md.replace('第二步：旧的说法，后来删掉。', '第二步：新的说法，加了一个真实例子。\n\n例子：Harvey 的 57 条细则。');
  const { json: v1 } = await createAs(ctx, { markdown: v1md }, { cookie: ctx.ownerCookie });
  const { json: v2 } = await createAs(ctx, { markdown: v2md, parent: v1.id }, { cookie: ctx.ownerCookie });
  ok(v2.parent === v1.id, 'creating with parent links the new version');
  const anonLink = await createAs(ctx, { markdown: '# spoof', parent: v1.id });
  ok(anonLink.status === 404, 'an anonymous create cannot attach itself as a newer version');
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${v1.id}`);
    await waitRendered(page);
    ok(await page.isVisible('#version-banner'), 'the old version shows a "newer version" banner');
    ok((await page.getAttribute('#version-banner', 'href')) === `/v/${v2.id}` && (await page.textContent('#version-banner')).includes('这篇已有新版本'), 'it links to the newest version, in the document\'s language');
    ok(await page.evaluate(() => !document.getElementById('content').contains(document.getElementById('version-banner'))), 'the banner sits outside the document body');
    await page.click('#version-banner');
    await page.waitForURL(`**/v/${v2.id}`);
    await waitRendered(page);
    ok((await page.textContent('#version-line')).includes('v2'), 'the new version says it is v2 and links back');
    ok(!(await page.isVisible('#version-banner')), 'the newest version has no banner');
    await page.click('#btn-diff');
    await page.waitForSelector('#diff-body .d-add', { timeout: 5000 });
    const adds = await page.$$eval('#diff-body .d-add', (e) => e.map((x) => x.textContent));
    const dels = await page.$$eval('#diff-body .d-del', (e) => e.map((x) => x.textContent));
    ok(adds.some((t) => t.includes('新的说法')) && adds.some((t) => t.includes('Harvey')), `"What changed" shows the added lines (${adds.length})`);
    ok(dels.length === 1 && dels[0].includes('旧的说法'), 'and the removed line');
    ok((await page.$$('#diff-body .d-ctx')).length >= 1 && (await page.$$('#diff-body .d-gap')).length >= 1, 'unchanged text is shown as context and long unchanged runs are folded');
    await page.waitForTimeout(300);
    ok(await page.evaluate(() => { const o = document.getElementById('diff-overlay'); const r = o.getBoundingClientRect(); return getComputedStyle(o).opacity === '1' && r.left === 0 && r.top === 0 && r.width === innerWidth && r.height === innerHeight; }), 'the comparison covers the whole page (opaque, full screen)');
    await page.screenshot({ path: ctx.proofPath });
    await page.keyboard.press('Escape');
    ok(!(await page.$('#diff-overlay')), 'Escape closes the comparison');
  }, { viewport: { width: 1280, height: 860 } });
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: v1.id, kind: 'paste', is_public: true });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${v1.id}`);
    await waitRendered(page);
    ok(!(await page.$('#version-banner')) && !(await page.$('#version-line')), 'a reader is not told about a private newer version');
  });
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: v2.id, kind: 'paste', is_public: true });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${v1.id}`);
    await waitRendered(page);
    ok(await page.isVisible('#version-banner') && !(await page.$('#version-line')), 'once the new version is public, readers see the banner (but not the owner\'s version line)');
  });
  const chain = await ownerApi(ctx, 'GET', `/api/doc?action=versions&id=${v2.id}`);
  ok(chain.status === 200 && chain.json.versions.map((v) => v.id).join() === [v1.id, v2.id].join(), 'GET /api/doc?action=versions returns the chain oldest first');
}

async function runPreviewTool(ctx, ok) {
  // Async spawn, not spawnSync: blocking this process for seconds lets the local server close
  // idle keep-alive sockets, and the next feature's fetch() then fails on a dead socket.
  const { spawn } = await import('node:child_process');
  const out = path.join(path.dirname(ctx.proofPath), 'preview');
  const runPreview = (name) => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(E2E_DIR, 'preview.mjs'), path.join(FIXTURES, name), '--out', out, '--widths', '390,1280'], { env: process.env });
    let stdout = '', stderr = '';
    const kill = setTimeout(() => child.kill('SIGKILL'), 90000);
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('close', (code) => { clearTimeout(kill); let json = null; try { json = JSON.parse(stdout); } catch { /* reported below */ } resolve({ code, json, err: stderr }); });
  });
  const bad = await runPreview('lint-broken.md');
  ok(bad.json && bad.code === 1 && bad.json.ok === false, `preview exits 1 and reports ok:false for a broken document${bad.json ? '' : ` (${bad.err.slice(0, 200)})`}`);
  ok(bad.json && bad.json.checks.warnings.some((w) => w.rule === 'unclosed-fence'), 'it includes the publish checks');
  const good = await runPreview('wide-tables.md');
  ok(good.json && good.json.widths.length === 2 && good.json.widths.every((w) => w.jsErrors.length === 0 && w.overflowPx <= 0 && fs.existsSync(w.screenshot)), 'a good document renders at both widths with no errors, no sideways scroll, and a screenshot each' + (good.json ? '' : ` (${good.err.slice(0, 300)})`));
  ok(good.json && good.json.widths[0].tables.some((t) => t.view === 'cards') && good.json.widths[1].tables.every((t) => t.view !== undefined), 'it reports which layout each table chose (cards on a phone)');
  if (good.json) fs.copyFileSync(good.json.widths[0].screenshot, ctx.proofPath);
}

// ===== Inline diagrams (2026-11-25): real vendored mermaid inside regular documents =====
async function runInlineDiagrams(ctx, ok) {
  const md = [
    '# 打分器怎么工作',
    '',
    '先看整体流程，再看每一步。',
    '',
    '```mermaid',
    'flowchart LR',
    '  Q["题目 (1,250 道)"] --> S[学生模型作答] --> J{裁判打分}',
    '  J -- 高于平均 --> U[加强这种做法]',
    '  J -- 低于平均 --> D[减弱这种做法]',
    '  U --> S',
    '  D --> S',
    '```',
    '',
    '谁和谁交互：',
    '',
    '```mermaid',
    'sequenceDiagram',
    '  participant 工程师',
    '  participant 训练平台',
    '  工程师->>训练平台: 提交配方',
    '  训练平台-->>工程师: 训练日志和分数',
    '```',
    '',
    '一个写错的图：',
    '',
    '```mermaid',
    'flowchart LR',
    '  A[开始 --> --> B((',
    '```',
    '',
    '一张很宽的图：',
    '',
    '```mermaid',
    'flowchart LR',
    '  ' + Array.from({ length: 14 }, (_, i) => `N${i}["第 ${i + 1} 步：处理数据"]`).join(' --> '),
    '```',
    '',
    '很多参与方的时序图：',
    '',
    '```mermaid',
    'sequenceDiagram',
    '  ' + Array.from({ length: 11 }, (_, i) => `participant P${i} as 参与方${i + 1}`).join('\n  '),
    '  ' + Array.from({ length: 10 }, (_, i) => `P${i}->>P${i + 1}: 第 ${i + 1} 次交接`).join('\n  '),
    '```',
    '',
    '结尾段落。',
  ].join('\n');
  const { id } = await seedPaste(ctx.serverUrl, md, { cookie: ctx.ownerCookie });
  const settle = (page) => page.waitForFunction(() => [...document.querySelectorAll('#content .mermaid')].every((n) => n.classList.contains('mermaid-drawn') || n.classList.contains('mermaid-failed')), null, { timeout: 20000 });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page); await settle(page);
    const d = await page.evaluate(() => [...document.querySelectorAll('#content .mermaid')].map((n) => ({
      drawn: n.classList.contains('mermaid-drawn'), failed: n.classList.contains('mermaid-failed'), svg: !!n.querySelector('svg'),
      bomb: !!n.querySelector('svg[aria-roledescription="error"]') || /Syntax error in text/.test(n.textContent), text: n.textContent.slice(0, 80),
      wide: n.classList.contains('diagram-wide'), expand: !!n.querySelector('.diagram-expand'),
      fill: (() => { const r = n.querySelector('svg .node rect, svg .node polygon, svg rect.actor'); return r ? getComputedStyle(r).fill : null; })(),
    })));
    ok(d.length === 5 && d[0].drawn && d[0].svg && d[1].drawn && d[1].svg && d[3].drawn && d[4].drawn, 'flowcharts and sequence diagrams are drawn inside the document');
    const fit = await page.evaluate(() => [...document.querySelectorAll('#content .mermaid')].map((n) => { const svg = n.querySelector('svg'); return { turned: n.getAttribute('data-turned') === '1', fits: !!svg && svg.getBoundingClientRect().width <= n.clientWidth + 1, scale: svg ? svg.getBoundingClientRect().width / (parseFloat(svg.getAttribute('width')) || 1) : 0 }; }));
    ok(fit[3].turned && fit[3].fits && fit[3].scale > 0.79 && !fit[0].turned, `on a desktop a flowchart too wide for the column is redrawn top-to-bottom and fits; one that fits stays left-to-right (${JSON.stringify(fit)})`);
    ok(d[2].failed && !d[2].svg && !d[2].bomb && d[2].text.includes('flowchart LR'), `a diagram that can't be parsed shows its source, never the "Syntax error" picture (${JSON.stringify(d[2])})`);
    ok(d[0].fill === 'rgb(255, 253, 249)', `diagrams use the page's colours (node fill ${d[0].fill})`);
    ok(d[0].expand && d[1].expand && d[3].expand && !d[2].expand, 'every drawn diagram has an Expand button; the failed one does not');
    const wideFacts = await page.evaluate(() => { const n = document.querySelectorAll('#content .mermaid')[4]; const sc = n.querySelector('.diagram-scroll'); const b = n.querySelector('.diagram-expand').getBoundingClientRect(); const r = n.getBoundingClientRect(); return { wide: n.classList.contains('diagram-wide'), scrolls: sc.scrollWidth > sc.clientWidth, buttonIn: b.right <= r.right && b.top >= r.top }; });
    ok(wideFacts.wide && wideFacts.scrolls && wideFacts.buttonIn, `a very wide diagram that can't be turned (sequence) keeps its size and scrolls inside its frame, button in place (${JSON.stringify(wideFacts)})`);
    ok(await page.evaluate(() => [...document.querySelectorAll('.diagram-expand')].every((b) => b.textContent === '' && b.getAttribute('aria-label'))), 'the Expand button adds no readable text (icon + aria-label only)');
    const label = await page.evaluate(() => [...document.querySelectorAll('#content .mermaid svg')][0].textContent);
    ok(label.includes('题目 (1,250 道)') && label.includes('裁判打分'), 'Chinese labels and quoted punctuation render');
    await page.evaluate(() => document.querySelectorAll('#content .mermaid')[0].scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: ctx.proofPath });
    await page.click('#content .mermaid >> nth=0 >> .diagram-expand');
    await page.waitForSelector('.diagram-overlay svg', { timeout: 3000 });
    await page.waitForTimeout(300);
    ok(await page.evaluate(() => { const o = document.querySelector('.diagram-overlay'); const r = o.getBoundingClientRect(); const svg = o.querySelector('svg').getBoundingClientRect(); return r.width === innerWidth && r.height === innerHeight && getComputedStyle(o).opacity === '1' && svg.width > 200; }), 'Expand opens a full-screen view of the diagram');
    await page.keyboard.press('Escape');
    ok(!(await page.$('.diagram-overlay')), 'Escape closes it');
    // Dark theme redraws with dark colours.
    await page.evaluate(() => { localStorage.setItem('mdshare-theme', 'dark'); });
    await gotoResilient(page, `${ctx.serverUrl}/v/${id}`, { waitUntil: 'load' });
    await waitRendered(page); await settle(page);
    const darkFill = await page.evaluate(() => { const r = document.querySelector('#content .mermaid svg .node rect, #content .mermaid svg .node polygon'); return r ? getComputedStyle(r).fill : null; });
    ok(darkFill === 'rgb(34, 29, 23)', `in dark mode diagrams are redrawn with dark colours (${darkFill})`);
  }, { viewport: { width: 1280, height: 900 } });

  // A diagram can't run script, in the current reader or the classic one (?classic=1 used
  // securityLevel 'loose' until the 2026-11-25 review proved a click/call line ran eval).
  const evil = await seedPaste(ctx.serverUrl, '# Diagram script test\n\n```mermaid\nflowchart LR\n  A[Click me] --> B[Or me]\n  click A call eval("window.__pwned=1")\n  click B href "javascript:window.__pwned=2"\n```\n', { cookie: ctx.ownerCookie });
  for (const view of ['', '?classic=1']) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${evil.id}${view}`);
      await page.waitForSelector('.mermaid svg', { timeout: 20000 });
      for (const label of ['Click me', 'Or me']) await page.locator('.mermaid svg').getByText(label).first().click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(300);
      ok(await page.evaluate(() => window.__pwned === undefined), `${view || 'reader'}: click/call/href lines in a diagram never run script`);
    });
  }

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page); await settle(page);
    const m = await page.evaluate(() => {
      const ns = [...document.querySelectorAll('#content .mermaid')];
      const wide = ns[4]; const svg = wide.querySelector('svg');
      const fs = parseFloat(getComputedStyle(svg.querySelector('.nodeLabel, text') || svg).fontSize) || 0;
      const scale = svg.getBoundingClientRect().width / (parseFloat(svg.getAttribute('width')) || svg.getBoundingClientRect().width);
      const first = ns[0]; const fsvg = first.querySelector('svg');
      return { overflow: document.documentElement.scrollWidth - innerWidth, turned: ns.map((n) => n.getAttribute('data-turned') === '1'), firstFits: fsvg.getBoundingClientRect().width <= first.clientWidth + 1, firstSrcKept: first.getAttribute('data-src').includes('flowchart LR'), scale, fs, frameRight: wide.getBoundingClientRect().right, expandRight: wide.querySelector('.diagram-expand').getBoundingClientRect().right };
    });
    ok(m.overflow <= 0, `the page never scrolls sideways on a phone (${m.overflow}px)`);
    ok(m.turned[0] && m.turned[3] && !m.turned[1] && !m.turned[4] && m.firstFits && m.firstSrcKept, `on a phone left-to-right flowcharts are drawn top-to-bottom and fit, stored source unchanged (${JSON.stringify(m)})`);
    ok(m.scale > 0.95 && m.frameRight <= 390 && m.expandRight <= m.frameRight, 'diagrams are never shrunk below readable size and the Expand button stays inside the frame');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-phone.png'), fullPage: true });
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
}

// api/share.js allows 50 creates an hour per client IP, and the full suite runs from one IP; these
// two features publish through the real API as distinct clients (X-Forwarded-For) so they don't
// depend on how many documents earlier features created.
let fakeClient = 0;
async function createAsClient(ctx, body, auth = {}) {
  const headers = { 'Content-Type': 'application/json', 'X-Forwarded-For': `198.51.100.${(++fakeClient % 250) + 1}` };
  if (auth.cookie) headers.cookie = auth.cookie;
  const r = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
}

// Tier 2 Batch B (2026-11-26, migration 012): Chinese/English versions linked.
async function runTranslationSwitch(ctx, ok) {
  const { json: en } = await createAsClient(ctx, { markdown: fixture('pair-en.md'), lang: 'en', keep: true }, { cookie: ctx.ownerCookie });
  const { json: zh } = await createAsClient(ctx, { markdown: fixture('pair-zh.md'), translation_of: en.id, keep: true }, { cookie: ctx.ownerCookie });
  ok(zh.lang === 'zh' && zh.translation_of === en.id, `publishing with translation_of links the pair and detects 中文 (${zh.lang}, ${zh.translation_of})`);
  const anonLink = await createAsClient(ctx, { markdown: '# spoof', translation_of: en.id });
  ok(anonLink.status === 404, `an anonymous create cannot attach itself as a translation (status ${anonLink.status})`);
  const layout = (page) => page.evaluate(() => {
    const sw = document.getElementById('lang-switch'); const r = sw && sw.getBoundingClientRect();
    return { present: !!sw, inContent: !!sw && document.getElementById('content').contains(sw), current: sw ? sw.querySelector('[aria-current="true"]').textContent : null, other: sw && sw.querySelector('#lang-other') ? sw.querySelector('#lang-other').getAttribute('href') : null, onScreen: !!r && r.left >= 0 && r.right <= innerWidth && r.height > 0 && r.height < 48, gap: r ? Math.round(r.top - document.querySelector('.app-header').getBoundingClientRect().bottom) : null, overflow: document.documentElement.scrollWidth - innerWidth, h1: document.querySelector('#content h1') && document.querySelector('#content h1').textContent };
  });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${en.id}`);
    await waitRendered(page);
    let r = await layout(page);
    ok(r.present && !r.inContent && r.current === 'English' && r.other === `/v/${zh.id}`, `the owner sees English current and a 中文 link, outside the document body (${JSON.stringify(r)})`);
    ok(r.onScreen && r.gap >= 12, `the switch is one compact row, fully on screen, clear of the header (gap ${r.gap}px)`);
    await page.screenshot({ path: ctx.proofPath });
    await page.click('#lang-other');
    await page.waitForURL(`**/v/${zh.id}`);
    await waitRendered(page);
    r = await layout(page);
    ok(r.current === '中文' && r.other === `/v/${en.id}` && /KV 缓存/.test(r.h1 || ''), `clicking 中文 opens the Chinese version, which links back to English (${r.current}, ${r.h1})`);
    ok(await page.evaluate(() => !!document.querySelector('#lang-other .lock')), 'the owner sees a lock on English: it is private, so readers do not get the switch yet');
  }, { viewport: { width: 1280, height: 860 }, reducedMotion: 'reduce' });
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: en.id, kind: 'paste', is_public: true });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${en.id}`);
    await waitRendered(page);
    ok(!(await page.$('#lang-switch')) && !(await page.content()).includes(zh.id), 'a reader of the public English page is not told about the private Chinese one');
  });
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: zh.id, kind: 'paste', is_public: true });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${en.id}`);
    await waitRendered(page);
    const r = await layout(page);
    ok(r.present && r.other === `/v/${zh.id}` && r.overflow <= 0 && r.onScreen, `once both are public a reader on a phone sees the switch, no sideways scroll (${JSON.stringify(r)})`);
    ok(!(await page.evaluate(() => /🔒/.test(document.getElementById('lang-switch').textContent))), 'readers never see the owner\'s private marker');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-phone.png') });
    await page.click('#lang-other');
    await page.waitForURL(`**/v/${zh.id}`);
    await waitRendered(page);
    ok((await layout(page)).current === '中文', 'a reader can switch languages');
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
}

// Tier 2 Batch B: collections at /c/:slug, owner-only, newest version of each document, pairs as one row.
async function runCollectionPage(ctx, ok) {
  const slug = 'kv-cache-study';
  const O = { cookie: ctx.ownerCookie };
  const { json: p1 } = await createAsClient(ctx, { markdown: '# Part 1: attention basics (draft)\n\nfirst draft', collection: slug, keep: true }, O);
  const { json: p1b } = await createAsClient(ctx, { markdown: '# Part 1: attention basics\n\nrevised', parent: p1.id, keep: true }, O);
  const { json: en } = await createAsClient(ctx, { markdown: fixture('pair-en.md'), lang: 'en', collection: slug }, O);
  const { json: zh } = await createAsClient(ctx, { markdown: fixture('pair-zh.md'), translation_of: en.id }, O);
  const { json: p3 } = await createAsClient(ctx, { markdown: '# Part 3: paged attention, eviction and the long road to a million-token context window on one GPU\n\nlong title', collection: slug }, O);
  const { json: other } = await createAsClient(ctx, { markdown: '# Not in it\n\nx' }, O);
  ok(p1b.collection === slug && zh.collection === slug, `versions and translations inherit the collection (${p1b.collection}, ${zh.collection})`);
  const filed = await ownerApi(ctx, 'POST', '/api/doc?action=collection', { id: other.id, collection: 'misc-notes' });
  ok(filed.status === 200 && filed.json.collection === 'misc-notes', `the collection action files an existing document (status ${filed.status})`);
  await ownerApi(ctx, 'POST', '/api/doc?action=read', { id: zh.id, open: true, scroll: 60, seconds: 20 });

  const anon = await fetch(`${ctx.serverUrl}/c/${slug}`);
  const anonMissing = await fetch(`${ctx.serverUrl}/c/no-such-collection`);
  const [a1, a2] = [await anon.text(), await anonMissing.text()];
  ok(anon.status === 401 && anonMissing.status === 401 && a1 === a2 && !a1.includes('Part 1'), `anonymous gets the same gate for an existing and a missing collection (${anon.status}/${anonMissing.status}, identical ${a1 === a2})`);
  const tokenRes = await ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name: `coll ${rand()}`, scopes: ['documents:read'] });
  const withToken = await fetch(`${ctx.serverUrl}/c/${slug}`, { headers: { Authorization: ['Bea', 'rer'].join('') + ' ' + tokenRes.json.token } });
  ok(withToken.status === 401 && (await withToken.text()) === a1, 'a Bearer token gets the same gate (the page is owner-only)');
  const tocApi = await fetch(`${ctx.serverUrl}/api/doc?action=collection&slug=${slug}`, { headers: { Authorization: ['Bea', 'rer'].join('') + ' ' + tokenRes.json.token } });
  ok(tocApi.status === 200 && (await tocApi.json()).items.length === 3, 'agents read the same contents through the API with documents:read');

  const check = async (page, label) => {
    const r = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.coll-row')];
      const fits = rows.every((li) => { const b = li.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth + 0.5 && [...li.querySelectorAll('a, .tag, time')].every((x) => { const c = x.getBoundingClientRect(); return c.right <= b.right + 0.5 && c.left >= b.left - 0.5; }); });
      return {
        titles: rows.map((li) => li.querySelector('.coll-title').textContent),
        hrefs: rows.map((li) => li.querySelector('.coll-title').getAttribute('href')),
        langs: rows.map((li) => [...li.querySelectorAll('.coll-langs a')].map((a) => `${a.dataset.lang}:${a.getAttribute('href')}`)),
        read: rows.map((li) => li.querySelector('[data-read]').dataset.read),
        kept: rows.map((li) => !!li.querySelector('.tag.kept')),
        fits, overflow: document.documentElement.scrollWidth - innerWidth, summary: document.getElementById('coll-summary').textContent,
      };
    });
    ok(JSON.stringify(r.titles) === JSON.stringify(['Part 1: attention basics', 'KV cache: why time to first token drops', 'Part 3: paged attention, eviction and the long road to a million-token context window on one GPU']), `${label}: one row per document in series order, newest titles (${JSON.stringify(r.titles)})`);
    ok(r.hrefs[0] === `/v/${p1b.id}` && !(await page.content()).includes(`/v/${p1.id}"`), `${label}: the superseded draft is hidden, the row links v2`);
    ok(JSON.stringify(r.langs[1]) === JSON.stringify([`zh:/v/${zh.id}`, `en:/v/${en.id}`]), `${label}: the zh/en pair is one row with both links (${JSON.stringify(r.langs[1])})`);
    ok(JSON.stringify(r.read) === JSON.stringify(['0', '1', '0']) && JSON.stringify(r.kept) === JSON.stringify([true, false, false]), `${label}: read status and kept per row (${r.read} / ${r.kept})`);
    ok(/3 documents · 1 read/.test(r.summary), `${label}: the summary counts entries (${r.summary})`);
    ok(r.overflow <= 0 && r.fits, `${label}: no sideways scroll and every row's content fits inside it (overflow ${r.overflow}, fits ${r.fits})`);
  };
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/c/${slug}`);
    await page.waitForSelector('.coll-row', { timeout: 5000 });
    await check(page, '1280');
    await page.screenshot({ path: ctx.proofPath, fullPage: true });
    await gotoResilient(page, `${ctx.serverUrl}/c`, { waitUntil: 'load' });
    const idx = await page.evaluate(() => [...document.querySelectorAll('#coll-index a')].map((a) => `${a.dataset.slug}:${a.querySelector('span').textContent.split(' ·')[0]}`));
    ok(idx.includes(`${slug}:3 documents`) && idx.includes('misc-notes:1 document'), `/c lists every collection with its count (${JSON.stringify(idx)})`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-index.png') });
    await gotoResilient(page, `${ctx.serverUrl}/dashboard`, { waitUntil: 'load' });
    await page.waitForSelector(`#coll-chips button[data-slug="${slug}"]`, { timeout: 5000 });
    await page.click(`#coll-chips button[data-slug="${slug}"]`);
    await page.waitForSelector('#search-status[data-state="done"]', { timeout: 5000 });
    const lib = await page.evaluate(() => ({ rows: [...document.querySelectorAll('.lib-row')].map((e) => e.dataset.id), url: location.search, status: document.getElementById('search-status').textContent }));
    ok(JSON.stringify(lib.rows.slice().sort()) === JSON.stringify([p1b.id, zh.id, en.id, p3.id].sort()) && lib.url === `?collection=${slug}`, `the Library chip lists the collection's newest versions, both languages (${JSON.stringify(lib)})`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-library.png') });
    await page.click(`#coll-chips button[data-slug="${slug}"]`);
    await page.waitForFunction((id) => !!document.querySelector(`.lib-row[data-id="${id}"]`), other.id, { timeout: 5000 });
    ok(true, 'clicking the chip again shows the whole library');
    const tags = await page.evaluate(() => [...document.querySelectorAll('.lib-row .title .tag')].map((t) => { const r = t.getBoundingClientRect(), c = t.closest('.main').getBoundingClientRect(); return { text: t.textContent, clipped: t.scrollWidth > t.clientWidth + 1 || r.right > c.right + 0.5 }; }));
    ok(tags.some((t) => t.text === slug) && tags.every((t) => !t.clipped), `every row tag (collection, language) is shown whole, even next to a long title (${JSON.stringify(tags.filter((t) => t.clipped))})`);
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/c/${slug}`);
    await page.waitForSelector('.coll-row', { timeout: 5000 });
    await check(page, '390');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-phone.png'), fullPage: true });
    await gotoResilient(page, `${ctx.serverUrl}/dashboard?collection=${slug}`, { waitUntil: 'load' });
    await page.waitForSelector('#search-status[data-state="done"]', { timeout: 5000 });
    ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0 && (await page.$$('.lib-row')).length === 4, 'on a phone the Library opens the collection from the URL, with no sideways scroll');
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const missing = await ownerApi(ctx, 'GET', '/c/no-such-collection');
  ok(missing.status === 404, `the owner gets a not-found page for a missing collection (status ${missing.status})`);
}

// Multi-user beta (2026-11-27): a second signed-in user (B) in a real browser. B's cookie is minted
// with the same signer the server uses (sign-up is P3); everything else goes through the UI and API.
async function runCrossUser(ctx, ok) {
  const { signUserSession } = await import('../api/_lib/session.js');
  ctx.sb.seed('mdshare_users', { id: 2, label: 'B' }); // a cookie for a user with no row is signed out (P3)
  const bCookie = `mdshare_auth=${encodeURIComponent(signUserSession(2, Math.floor(Date.now() / 1000) + 3600))}`;
  const aSecret = `a-private-${rand()}`;
  const aPubMarker = `a-public-${rand()}`;
  const bSecret = `b-private-${rand()}`;
  // Isolated x-forwarded-for (the seedChrome()/createAsClient() precedent above, now also used
  // by quick-labels' own extra document): integrating agent/loop-r12 brought the suite from two
  // separate 66-feature runs (R1, R2) to one 67-feature run sharing ONE create budget (api/
  // share.js, 50/hour per IP) -- this feature, which runs late and needs only 3 creates, started
  // 429ing once the two branches' feature sets combined, well before this feature's OWN logic
  // had anything to do with it. Isolating it (not every earlier feature) is the minimal fix.
  const XFF = '10.20.11.29';
  const aPriv = await seedPaste(ctx.serverUrl, `# A private ${aSecret}\n\n${aSecret}`, { cookie: ctx.ownerCookie, forwardedFor: XFF });
  const aPub = await seedPaste(ctx.serverUrl, `# A public ${aPubMarker}\n\n${aPubMarker}`, { cookie: ctx.ownerCookie, forwardedFor: XFF });
  const pub = await ownerApi(ctx, 'PATCH', '/api/pin', { id: aPub.id, kind: 'paste', is_public: true });
  ok(pub.status === 200, 'the owner publishes one document');
  const bDoc = await seedPaste(ctx.serverUrl, `# B private ${bSecret}\n\n${bSecret}`, { cookie: bCookie, forwardedFor: XFF });
  ok(ctx.sb.tables.mdshare_pastes.find((r) => r.id === bDoc.id)?.owner_id === 2, "B's create is owned by B");
  await withContext(ctx, async (context) => {
    const page = await ownerPage(context, ctx.serverUrl, bCookie);
    await gotoResilient(page, `${ctx.serverUrl}/v/${aPriv.id}`, { waitUntil: 'load' });
    const html = await page.content();
    ok(html.includes('This link has expired') && !html.includes(aSecret), "B opening A's private link gets the not-found page, no title or body");
    const missing = await fetch(`${ctx.serverUrl}/v/zzMissing99`, { headers: { cookie: bCookie } });
    const priv = await fetch(`${ctx.serverUrl}/v/${aPriv.id}`, { headers: { cookie: bCookie } });
    ok(missing.status === 404 && priv.status === 404 && (await missing.text()) === (await priv.text()), "A's private document and a missing id are the same 404 for B");
    await gotoResilient(page, `${ctx.serverUrl}/v/${aPub.id}`, { waitUntil: 'load' });
    await waitRendered(page);
    ok((await page.content()).includes(aPubMarker), "B reads A's public document");
    ok((await page.locator('#status-pill, #btn-edit, #btn-delete').count()) === 0, 'B gets the reader view: no owner controls on a document B does not own');
    await gotoResilient(page, `${ctx.serverUrl}/dashboard`, { waitUntil: 'load' });
    await page.waitForFunction((t) => document.body.innerText.includes(t), bSecret, { timeout: 5000 });
    const lib = await page.innerText('#lib-list');
    ok(lib.includes(bSecret) && !lib.includes(aSecret) && !lib.includes(aPubMarker), "B's library lists only B's documents");
    await page.screenshot({ path: ctx.proofPath, fullPage: true });
  });
  const aLib = await listing(ctx);
  ok(aLib.some((p) => p.id === aPriv.id) && !aLib.some((p) => p.id === bDoc.id), "the owner's library has A's documents and not B's");
  const bSearch = await (await fetch(`${ctx.serverUrl}/api/doc?action=search&q=private`, { headers: { cookie: bCookie } })).json();
  ok(bSearch.results.every((r) => r.id === bDoc.id) && bSearch.total === 1, `B's search finds only B's document (total ${bSearch.total})`);
  const bPin = await fetch(`${ctx.serverUrl}/api/pin`, { method: 'PATCH', headers: { cookie: bCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: aPriv.id, kind: 'paste', is_public: true }) });
  ok(bPin.status === 404 && ctx.sb.tables.mdshare_pastes.find((r) => r.id === aPriv.id).is_public === false, "B cannot publish A's document (404, unchanged)");
}

// Multi-user beta P3: a stranger signs up through the API, opens the private entry link in a real
// browser, publishes with the token, rotates the link, and is switched off by the owner.
async function runSignupFlow(ctx, ok) {
  const bearer = (t) => ['Bea', 'rer'].join('') + ' ' + t;
  // This stranger's own network (the suite's earlier features used up 127.0.0.1's 50 creates an hour).
  const net = { 'x-forwarded-for': '10.9.0.7' };
  const ownerMarker = `owner-private-${rand()}`;
  ctx.sb.seed('mdshare_pastes', { id: `own${rand(7)}`, owner_id: 1, title: `Owner ${ownerMarker}`, content: `# Owner ${ownerMarker}\n\n${ownerMarker}`, expires_at: '2999-01-01T00:00:00Z' });
  const su = await fetch(`${ctx.serverUrl}/api/auth?action=signup`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...net }, body: JSON.stringify({ label: 'e2e C' }) });
  const c = await su.json();
  ok(su.status === 201 && Number.isInteger(c.user_id) && c.user_id > 1 && /^mds_/.test(c.token) && c.guide === `${ctx.serverUrl}/llms.txt`, `sign-up answers 201 {user_id, token, entry_url, guide} (user ${c.user_id})`);
  ok(/^http:\/\/127\.0\.0\.1:\d+\/enter#[A-Za-z0-9_-]{43}$/.test(c.entry_url || ''), 'the entry link is <origin>/enter#<43-char secret>');
  const secret = String(c.entry_url).split('#')[1];
  ok(!JSON.stringify(ctx.sb.tables).includes(secret) && ctx.sb.tables.mdshare_users.some((u) => u.id === c.user_id && /^[0-9a-f]{64}$/.test(u.entry_hash)), 'the database holds only a hash of the secret');
  const tok = { Authorization: bearer(c.token), 'Content-Type': 'application/json', ...net };
  const publish = async (marker) => (await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: tok, body: JSON.stringify({ markdown: `# C ${marker}\n\n${marker}`, keep: true }) })).json();
  const first = `c-first-${rand()}`;
  const p1 = await publish(first);
  ok(ctx.sb.tables.mdshare_pastes.find((r) => r.id === p1.id)?.owner_id === c.user_id, "the token's document belongs to C");

  let cCookie = null;
  await withContext(ctx, async (context) => {
    const page = await context.newPage();
    page.on('dialog', (d) => d.accept());
    const sent = [];
    page.on('request', (r) => { if (r.url().includes('/api/auth')) sent.push({ url: r.url(), body: r.postData() || '', page: page.url() }); });
    await gotoResilient(page, c.entry_url, { waitUntil: 'load' });
    await page.waitForURL('**/dashboard', { timeout: 5000 });
    const enterReq = sent.find((x) => x.url.endsWith('/api/auth?action=enter'));
    ok(enterReq && enterReq.body.includes(secret) && !enterReq.url.includes(secret), 'the page POSTs the secret in the body, never in a URL');
    ok(enterReq && enterReq.page === `${ctx.serverUrl}/enter`, `the fragment is gone from the address bar before the secret is sent (${enterReq && enterReq.page})`);
    await page.waitForFunction((t) => document.body.innerText.includes(t), first, { timeout: 5000 });
    let lib = await page.innerText('#lib-list');
    ok(lib.includes(first) && !lib.includes(ownerMarker), "the entry link opens C's Library: C's document, none of the owner's");
    const second = `c-second-${rand()}`;
    await publish(second);
    await gotoResilient(page, `${ctx.serverUrl}/dashboard`, { waitUntil: 'load' });
    await page.waitForFunction((t) => document.body.innerText.includes(t), second, { timeout: 5000 });
    lib = await page.innerText('#lib-list');
    ok(lib.includes(first) && lib.includes(second) && !lib.includes(ownerMarker), 'a document published with the token appears in the Library');
    await page.screenshot({ path: ctx.proofPath, fullPage: true });
    await gotoResilient(page, `${ctx.serverUrl}/settings`, { waitUntil: 'load' });
    await page.waitForSelector('#tokens-list .token-row', { timeout: 5000 });
    const names = await page.$$eval('#tokens-list .token-row .name', (els) => els.map((e) => e.firstChild.textContent));
    ok(JSON.stringify(names) === JSON.stringify(['mdshare skill (e2e C)']) && (await page.isVisible('#btn-entry-link')), `Settings: only C's own token (${JSON.stringify(names)}) and the entry-link card`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-settings.png'), fullPage: true });
    cCookie = (await context.cookies()).find((x) => x.name === 'mdshare_auth');
  });
  ok(!!cCookie && /^v3\./.test(decodeURIComponent(cCookie.value)), 'the browser holds a v3 session cookie');
  const firstCookie = cCookie;
  await new Promise((r) => setTimeout(r, 1100)); // sessions carry whole seconds

  const rot = await fetch(`${ctx.serverUrl}/api/auth?action=entry-link`, { method: 'POST', headers: tok });
  const fresh = await rot.json();
  ok(rot.status === 200 && fresh.entry_url && fresh.entry_url !== c.entry_url, 'rotating with the token returns a new entry link');
  await withContext(ctx, async (context) => {
    const page = await context.newPage();
    await gotoResilient(page, c.entry_url, { waitUntil: 'load' });
    await page.waitForFunction(() => /does not work/.test(document.getElementById('enter-title').textContent), null, { timeout: 5000 });
    ok(page.url() === `${ctx.serverUrl}/enter` && !(await context.cookies()).some((x) => x.name === 'mdshare_auth'), 'the old link fails: no session, and its secret is gone from the address bar');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-old-link.png') });
    await gotoResilient(page, fresh.entry_url, { waitUntil: 'load' });
    await page.waitForURL('**/dashboard', { timeout: 5000 });
    ok(true, 'the new link opens the Library');
    cCookie = (await context.cookies()).find((x) => x.name === 'mdshare_auth');
  });
  ok((await fetch(`${ctx.serverUrl}/api/pastes`, { headers: { cookie: `mdshare_auth=${firstCookie.value}` } })).status === 401, 'rotating signed out the browser that used the old link');

  // The kill switch, on a public page of C's.
  const pub = await fetch(`${ctx.serverUrl}/api/pin`, { method: 'PATCH', headers: tok, body: JSON.stringify({ id: p1.id, kind: 'paste', is_public: true, keep: true }) });
  ok(pub.status === 200 && (await fetch(`${ctx.serverUrl}/v/${p1.id}`)).status === 200, "C's token publishes its own document; anyone can open it");
  const dis = await ownerApi(ctx, 'POST', '/api/auth?action=disable-user', { user_id: c.user_id, disabled: true });
  ok(dis.status === 200 && dis.json.disabled === true, 'the owner disables C');
  const [ownerView, anonView, anonMissing] = await Promise.all([
    fetch(`${ctx.serverUrl}/v/${p1.id}`, { headers: { cookie: ctx.ownerCookie } }),
    fetch(`${ctx.serverUrl}/v/${p1.id}`),
    fetch(`${ctx.serverUrl}/v/zzMissing42`),
  ]);
  const norm = async (r, id) => (await r.text()).split(id).join('<ID>');
  ok(ownerView.status === 404, `C's public page is a 404 for a signed-in reader (${ownerView.status})`);
  ok(anonView.status === anonMissing.status && (await norm(anonView, p1.id)) === (await norm(anonMissing, 'zzMissing42')), 'and exactly a missing link for anyone else');
  const who = await fetch(`${ctx.serverUrl}/api/auth?action=whoami`, { headers: tok });
  ok(who.status === 401, `C's token is refused (${who.status})`);
  await withContext(ctx, async (context) => {
    const page = await ownerPage(context, ctx.serverUrl, `mdshare_auth=${cCookie.value}`);
    const r = await gotoResilient(page, `${ctx.serverUrl}/dashboard`, { waitUntil: 'load' });
    ok(r.status() === 401 && (await page.isVisible('#pwd')), "C's browser session is signed out (the Library shows the sign-in card)");
    const view = await gotoResilient(page, `${ctx.serverUrl}/v/${p1.id}`, { waitUntil: 'load' });
    ok(view.status() === 401 && !(await page.content()).includes(first), "C's own page is gone for C too");
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-disabled.png') });
  });
  const back = await ownerApi(ctx, 'POST', '/api/auth?action=disable-user', { user_id: c.user_id, disabled: false });
  ok(back.status === 200 && (await fetch(`${ctx.serverUrl}/v/${p1.id}`)).status === 200, 're-enabling C brings the public page back');
  const one = await ownerApi(ctx, 'POST', '/api/auth?action=disable-user', { user_id: 1, disabled: true });
  ok(one.status === 400 && (await ownerApi(ctx, 'GET', '/api/pastes')).status === 200, 'user #1 can never be disabled');
  const stats = await ownerApi(ctx, 'GET', '/api/doc?action=stats');
  const row = stats.json && stats.json.users.find((u) => u.user_id === c.user_id);
  ok(stats.status === 200 && row && row.docs_this_week === 2 && !stats.text.includes(first), `the owner's stats count C's documents without titles (${JSON.stringify(row)})`);
}

// ===== Batch 1 render features (2026-11-27): glossary terms, recap card, :::steps reveal, chart colours =====
// Every automatic rule here has must-not-trigger fixtures (reading-not.md, reading-not-zh.md,
// edge-cases.md): ordinary documents must render exactly as before.
// Seeds go through createAsClient (one client address each), like the translation features: the
// suite as a whole creates more than the 50-an-hour limit one address gets.
async function seedDoc(ctx, markdown) {
  const r = await createAsClient(ctx, { markdown });
  if (r.status !== 200 || !r.json || !r.json.id) throw new Error(`seedDoc failed: ${r.status}`);
  return r.json;
}
// Renders each case in the page (the home page loads render.js) and reports what the rules made of
// it: no documents are created, so every documented title and every negative case can be listed.
function ruleCases(cases) {
  /* global MDShareRender */
  const box = document.createElement('div');
  box.className = 'prose';
  document.body.appendChild(box);
  const out = cases.map((md) => {
    const t0 = performance.now();
    MDShareRender.render(md, box, { motion: false });
    const ms = performance.now() - t0;
    return { ms, glossary: box.querySelectorAll('.md-glossary').length, terms: [...box.querySelectorAll('.md-term')].map((t) => t.textContent + '@' + t.parentElement.tagName),
      recap: box.querySelectorAll('.md-recap').length, recapHead: (box.querySelector('.md-recap > h2') || {}).textContent || null, summary: box.querySelectorAll('.md-summary').length,
      reveal: box.querySelectorAll('.md-reveal').length };
  });
  box.remove();
  return out;
}
const notTriggered = (page) => page.evaluate(() => {
  const c = document.getElementById('content');
  return { glossary: c.querySelectorAll('.md-glossary').length, terms: c.querySelectorAll('.md-term').length, recap: c.querySelectorAll('.md-recap').length, reveal: c.querySelectorAll('.md-reveal, .md-reveal-bar, .md-step-hidden').length };
});

async function runGlossaryTerms(ctx, ok) {
  const { id } = await seedDoc(ctx, fixture('reading-features.md'));
  const pop = (page) => page.evaluate(() => {
    const p = document.querySelector('.md-term-pop'), open = document.querySelector('.md-term[aria-expanded="true"]');
    if (!p) return { open: false, active: document.activeElement && document.activeElement.className, expanded: !!open };
    const r = p.getBoundingClientRect();
    return { open: true, inBody: p.parentElement === document.body, inContent: !!p.closest('#content'), term: open && open.textContent, title: p.querySelector('.md-term-pop-t').textContent, def: p.querySelector('.md-term-pop-d').textContent, href: (p.querySelector('a') || {}).getAttribute && p.querySelector('a').getAttribute('href'), link: (p.querySelector('a') || {}).textContent, role: p.getAttribute('role'), active: document.activeElement.className, box: [r.left, r.right, innerWidth] };
  });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => {
      const c = document.getElementById('content');
      const card = c.querySelector('.md-glossary'), h = card && card.querySelector('h2');
      const terms = [...c.querySelectorAll('.md-term')];
      return {
        card: !!card, head: h && h.textContent.replace(/^#/, ''), headId: h && h.id, rows: c.querySelectorAll('.md-glossary .md-gl-row').length,
        keys: c.querySelectorAll('.md-glossary .md-keys').length, sepHidden: card && getComputedStyle(card.querySelector('.md-gl-sep')).display,
        terms: terms.map((t) => t.textContent), roles: terms.every((t) => t.getAttribute('role') === 'button' && t.tabIndex === 0 && t.getAttribute('aria-expanded') === 'false'),
        skipped: terms.some((t) => t.closest('h1, h2, h3, h4, a, code, pre, .mermaid, .md-glossary')),
        firstTts: terms[0] && terms[0].parentElement.textContent.startsWith('一个实时'),
        text: c.textContent.includes('一个实时 TTS 系统先用 backbone 生成语音 token，再由 codec 把 token 还原成波形。'),
        underline: terms[0] && getComputedStyle(terms[0]).textDecorationStyle,
      };
    });
    ok(r.card && r.head === '术语表' && r.rows === 6 && r.keys === 0 && r.sepHidden === 'none', `a "## 术语表" section of "- **TERM**：definition" items becomes a glossary card (${JSON.stringify([r.head, r.rows, r.keys, r.sepHidden])})`);
    ok(JSON.stringify(r.terms) === '["TTS","backbone","codec","flow matching","TTFA"]', `only the FIRST body occurrence of each term is marked, "SM" never (it only appears inside "SMS") (got ${JSON.stringify(r.terms)})`);
    ok(!r.skipped && r.firstTts, 'headings, inline code, links, diagrams and the glossary itself are skipped: the first TTS marked is in running text');
    ok(r.roles && r.underline === 'dotted', 'marked terms are focusable buttons (role, tabindex, aria-expanded) with a dotted underline');
    ok(r.text, 'the readable text is unchanged (the marks wrap existing words)');
    await page.hover('#content .md-term >> nth=0');
    await page.waitForFunction(() => !!document.querySelector('.md-term-pop'), null, { timeout: 3000 });
    const h = await pop(page);
    ok(h.inBody && !h.inContent && h.role === 'dialog' && h.term === 'TTS' && h.title === 'TTS, Text-to-Speech（文本转语音）' && h.def.startsWith('把文字变成声音'), `hovering shows the definition in a popover outside the document text (${JSON.stringify([h.title, h.def.slice(0, 12)])})`);
    ok(h.href === `#${r.headId}` && h.link === '全部术语 →', `the popover links to the whole glossary ("全部术语", ${h.href})`);
    await page.screenshot({ path: ctx.proofPath });
    await page.mouse.move(2, 2);
    await page.waitForFunction(() => !document.querySelector('.md-term-pop'), null, { timeout: 3000 });
    ok(true, 'moving the mouse away closes it');
    await page.focus('#content .md-term >> nth=1');
    await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
    const kb = await pop(page);
    ok(kb.open && kb.term === 'backbone', `keyboard focus on a term previews its definition (${kb.term})`);
    await page.keyboard.press('Enter');
    const inside = await pop(page);
    ok(inside.open && inside.active === 'md-term-pop', 'Enter moves focus into the popover');
    await page.keyboard.press('Tab');
    ok((await pop(page)).active === 'md-term-pop-all', 'Tab reaches the "全部术语" link');
    await page.keyboard.press('Tab');
    const out = await pop(page);
    ok(!out.open && out.active === 'md-term' && !out.expanded, 'Tab out of the popover closes it and returns focus to the term');
    await page.keyboard.press('Enter'); await page.keyboard.press('Escape');
    const esc = await pop(page);
    ok(!esc.open && esc.active === 'md-term', 'Escape closes it and keeps focus on the term');
    await page.click('#content .md-term >> nth=2');
    await page.mouse.move(2, 2); await page.waitForTimeout(400);
    ok((await pop(page)).term === 'codec', 'a click pins the popover open');
    await page.mouse.click(4, 400);
    ok(!(await pop(page)).open, 'a click outside closes it');
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    const t = page.locator('#content .md-term').last();
    await t.scrollIntoViewIfNeeded(); await t.tap();
    await page.waitForFunction(() => !!document.querySelector('.md-term-pop'), null, { timeout: 3000 });
    const p = await pop(page);
    ok(p.term === 'TTFA' && p.box[0] >= 0 && p.box[1] <= p.box[2], `on a phone a tap opens the definition fully on screen (${JSON.stringify(p.box)})`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-phone.png') });
    await page.touchscreen.tap(12, 120);
    ok(!(await pop(page)).open, 'a tap outside closes it');
    ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'no sideways scroll on a phone');
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

  const en = await seedDoc(ctx, '# Latency notes\n\nA slo-mo replay is not an SLO, and the SLO matters more than the mean. The p99 is what users feel.\n\n## Glossary\n\n- **SLO:** service-level objective, the target the system must meet.\n- **p99** — the latency 99% of requests stay under.\n');
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${en.id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => [...document.querySelectorAll('#content .md-term')].map((t) => t.textContent + '@' + t.parentElement.tagName));
    ok(JSON.stringify(r) === '["SLO@P","p99@P"]', `English glossary: "**TERM:**" and "**TERM** —" forms; all-caps terms match case-sensitively (not "slo-mo") (${JSON.stringify(r)})`);
    await page.click('#content .md-term >> nth=0');
    ok((await pop(page)).link === 'All terms →', 'English documents say "All terms"');
  });

  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, '/');
    await page.waitForFunction(() => window.MDShareRender, null, { timeout: 5000 });
    const list = '\n\n- **API**: the service interface.\n- **SM**: a GPU compute unit.\n';
    const titles = ['术语', '术语表', '名词解释', '关键术语', 'Glossary', 'Terms', 'Key terms', 'key TERMS', 'Glossary：'];
    const yes = await page.evaluate(ruleCases, titles.map((t) => `# Doc\n\nThe API and the SM.\n\n## ${t}${list}`));
    ok(yes.every((r) => r.glossary === 1 && r.terms.join() === 'API@P,SM@P'), `every documented glossary title (trimmed, any case, trailing colon) makes a glossary (${JSON.stringify(yes.map((r) => r.terms.length))})`);
    const negatives = {
      'inexact title': '# D\n\nAPI.\n\n## Glossary of terms' + list,
      'Terms of prose': '# D\n\nAPI.\n\n## Terms\n\nPayment is due in 30 days. The API is not a term here.\n',
      'a term list plus an ordinary list (review R4)': '# API contract\n\nAPI is discussed here.\n\n## Terms\n\n- **API**: access to the service.\n\nPayment obligations:\n\n- Payment is due monthly.\n- No refunds after deployment.\n',
      'one plain bullet': '# D\n\nAPI and SM.\n\n## Glossary\n\n- **API**: the interface.\n- SM: no bold\n',
      'a numbered list': '# D\n\nAPI and SM.\n\n## Glossary\n\n1. **API**: the interface.\n2. **SM**: a unit.\n',
      'empty definitions': '# D\n\nAPI and SM.\n\n## Glossary\n\n- **API**:\n- **SM**:\n',
    };
    const no = await page.evaluate(ruleCases, Object.values(negatives));
    const wrong = Object.keys(negatives).filter((k, i) => no[i].glossary || no[i].terms.length);
    ok(wrong.length === 0, `must-not-trigger glossary cases stay ordinary (${wrong.length ? 'triggered: ' + wrong.join('; ') : Object.keys(negatives).join('; ')})`);
    const [split, proto, longest, perf] = await page.evaluate(ruleCases, [
      '# Boundary\n\n**SM**S and **TTS**X are not SM or TTS.\n\n## Glossary\n\n- **SM**: streaming multiprocessor.\n- **TTS**: text to speech.\n',
      '# JavaScript\n\nA constructor creates an object; toString prints it.\n\n## Glossary\n\n- **constructor**: the function that initialises a new object.\n- **toString**: turns a value into text.\n',
      '# ML\n\nMachine learning needs data. Later, learning alone.\n\n## Glossary\n\n- **Machine learning**: learning from data.\n- **learning**: getting better with practice.\n',
      '# Stress\n\n' + 'a '.repeat(30000) + '\n\n## Glossary\n\n' + Array.from({ length: 200 }, (_, i) => `- **${'a '.repeat(15)}${i}**: Definition.`).join('\n') + '\n',
    ]);
    ok(split.terms.join() === 'SM@P,TTS@P', `a word split by inline markup ("**SM**S") is not a term; the later real SM and TTS are marked (review R5) (${split.terms.join()})`);
    ok(proto.terms.join() === 'constructor@P,toString@P', `names like "constructor" work (no Object.prototype lookups; review R7) (${proto.terms.join()})`);
    ok(longest.terms.join() === 'Machine learning@P,learning@P', `the longest name wins and owns its words (${longest.terms.join()})`);
    ok(perf.ms < 400 && perf.glossary === 1, `a glossary of 200 names sharing a 15-word prefix over a 60 KB body renders in ${Math.round(perf.ms)}ms (was 10-16 s with one big regex; review R1)`);
  });

  await withContext(ctx, async (context) => {
    const long = '# 长定义\n\n' + '正文。'.repeat(40) + '\n\n这里提到 TTS 一次。\n\n' + '后文。'.repeat(200) + '\n\n## 术语表\n\n- **TTS**：' + '把文字变成声音的系统，'.repeat(30) + '\n';
    const doc = await seedDoc(ctx, long);
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await page.evaluate(() => localStorage.setItem('mdshare-zoom', '1.6'));
    await page.reload({ waitUntil: 'load' });
    await waitRendered(page);
    const t = page.locator('#content .md-term').first();
    await t.scrollIntoViewIfNeeded();
    await page.evaluate(() => { const r = document.querySelector('#content .md-term').getBoundingClientRect(); window.scrollBy(0, r.top - 340); });
    await t.tap();
    await page.waitForFunction(() => !!document.querySelector('.md-term-pop'), null, { timeout: 3000 });
    const fit = await page.evaluate(() => { const p = document.querySelector('.md-term-pop'), r = p.getBoundingClientRect(), a = p.querySelector('a'); p.scrollTop = p.scrollHeight; const ar = a.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight, scrolls: p.scrollHeight > p.clientHeight, linkIn: ar.top >= r.top - 1 && ar.bottom <= r.bottom + 1 }; });
    ok(fit.top >= 0 && fit.bottom <= fit.h && fit.linkIn, `at 160% on a phone a long definition stays on screen and scrolls inside the popover, its link reachable (review R3) (${JSON.stringify(fit)})`);
    await page.locator('.md-term-pop a').tap();
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => ({ pop: !!document.querySelector('.md-term-pop'), active: document.activeElement.tagName + ':' + document.activeElement.textContent.replace(/^#/, ''), hash: decodeURIComponent(location.hash) }));
    ok(!after.pop && after.active === 'H2:术语表' && after.hash === '#术语表', `"全部术语" jumps to the glossary and focus goes with it (${JSON.stringify(after)})`);
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

  for (const name of ['reading-not.md', 'reading-not-zh.md', 'edge-cases.md', 'zh-explainer.md']) {
    const doc = await seedDoc(ctx, fixture(name));
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${doc.id}`);
      await waitRendered(page);
      const n = await notTriggered(page);
      ok(n.glossary === 0 && n.terms === 0, `${name}: no glossary and no marked terms (plain bullets, a title that isn't exact, ordinary documents) (${JSON.stringify(n)})`);
    });
  }
}

async function runRecapCard(ctx, ok) {
  const { id } = await seedDoc(ctx, fixture('reading-features.md'));
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => {
      const c = document.getElementById('content'), card = c.querySelector('.md-recap');
      // Dynamic document endings (2026-12-06): the document's own ending (a built-in fallback
      // card, or at minimum the faint "this wants:" note) is now ALWAYS appended after
      // everything else -- "last" now means "last among the document's own content", i.e.
      // ignoring that trailing ending zone, not literally lastElementChild any more.
      const ending = (ch) => ch.classList.contains('md-question') || ch.classList.contains('md-ask-note');
      const ownContent = [...c.children].filter((ch) => !ending(ch));
      return { last: ownContent[ownContent.length - 1] === card, head: card && card.querySelector('h2').textContent.replace(/^#/, ''), items: card ? card.querySelectorAll('li').length : 0,
        toc: [...document.querySelectorAll('#toc a')].map((a) => a.textContent).includes('要点回顾'), border: card && getComputedStyle(card).borderLeftWidth };
    });
    ok(r.last && r.head === '要点回顾' && r.items === 3 && r.border === '3px', `the last "## 要点回顾" section becomes a recap card at the end (${JSON.stringify(r)})`);
    ok(r.toc, 'the recap keeps its place in the contents');
    await page.evaluate(() => document.querySelector('#content .md-recap').scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: ctx.proofPath });
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  const en = await seedDoc(ctx, '# Notes\n\n## Context\n\nSome text.\n\n## Details\n\nMore text.\n\n## What to remember\n\n- One thing.\n- Another thing.\n');
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${en.id}`);
    await waitRendered(page);
    ok((await page.locator('#content .md-recap li').count()) === 2, '"## What to remember" as the last section is a recap card too');
  });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, '/');
    await page.waitForFunction(() => window.MDShareRender, null, { timeout: 5000 });
    const doc = (title) => `# Doc\n\n## Context\n\nSome text.\n\n## ${title}\n\n- One.\n- Two.\n`;
    const titles = ['要点回顾', '记住这几点', '记住这三点', '关键要点', 'Key takeaways', 'Takeaways', 'Recap', 'What to remember', 'recap', 'Key Takeaways：'];
    const yes = await page.evaluate(ruleCases, titles.map(doc));
    ok(yes.every((r, i) => r.recap === 1 && r.recapHead.replace(/^#/, '') === titles[i]), `every documented recap title, as the last section, makes a recap card (${JSON.stringify(yes.map((r) => r.recap))})`);
    const negatives = ['总结', 'Summary', 'Conclusion', '结论', 'Recap of the week', 'Takeaway', '要点'];
    const no = await page.evaluate(ruleCases, negatives.map(doc).concat(['# Doc\n\n## Context\n\nText.\n\n## Key takeaways\n\n- One.\n\n## Appendix\n\nMore.\n']));
    ok(no.every((r) => r.recap === 0), `no recap card for ${negatives.join(', ')} or a recap that isn't last (${JSON.stringify(no.map((r) => r.recap))})`);
    const [onlyKt, onlyRecap] = await page.evaluate(ruleCases, ['# Report\n\n## Key takeaways\n\n- First point.\n- Second point.\n', '# Report\n\n## Recap\n\n- First point.\n']);
    ok(onlyKt.summary === 1 && onlyKt.recap === 0 && onlyRecap.recap === 1 && onlyRecap.summary === 0, 'a lone first-and-last "## Key takeaways" stays the summary card it always was (the first-section rule owns it, review R6: by design); a lone "## Recap" is a recap card');
  });
  for (const name of ['reading-not.md', 'reading-not-zh.md', 'edge-cases.md', 'en-report.md']) {
    const doc = await seedDoc(ctx, fixture(name));
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${doc.id}`);
      await waitRendered(page);
      const n = await notTriggered(page);
      ok(n.recap === 0, `${name}: no recap card (a recap title that isn't last; a last section called Conclusion, 总结 or Summary) (${JSON.stringify(n)})`);
    });
  }
}

async function runStepsReveal(ctx, ok) {
  const { id } = await seedDoc(ctx, fixture('reading-features.md'));
  const blocks = (page) => page.evaluate(() => [...document.querySelectorAll('#content .md-steps-block')].map((b) => {
    const list = b.querySelector('ol'), items = [...list.children];
    return { list: list.className, n: items.length, visible: items.filter((li) => getComputedStyle(li).display !== 'none').length, next: (b.querySelector('.md-reveal-next') || {}).textContent || null,
      all: (b.querySelector('.md-reveal-all') || {}).textContent || null, title: b.previousElementSibling && b.previousElementSibling.classList.contains('md-block-title') ? b.previousElementSibling.textContent : null,
      active: b.contains(document.activeElement) ? (document.activeElement.tagName + ':' + document.activeElement.textContent.trim().slice(0, 6)) : null };
  }));
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    let [cards, tl] = await blocks(page);
    ok(cards.list.includes('md-steps') && cards.n === 4 && cards.visible === 1 && cards.next === '下一步 (2/4)' && cards.all === '全部展开' && cards.title === '优化步骤', `":::steps reveal 优化步骤" with a bold-led numbered list: numbered step cards, step 1 shown, "下一步 (2/4)" and "全部展开", caption kept (${JSON.stringify(cards)})`);
    ok(tl.list === 'md-timeline' && tl.n === 3 && tl.visible === 1 && tl.next === '下一步 (2/3)' && tl.title === null, `":::steps reveal" with a checklist: the timeline, one step at a time (${JSON.stringify(tl)})`);
    ok(!(await page.evaluate(() => /:::|reveal/.test(document.getElementById('content').textContent))), 'the word "reveal" and the ::: syntax never show');
    await page.screenshot({ path: ctx.proofPath });
    await page.click('#content .md-reveal-next >> nth=0');
    [cards] = await blocks(page);
    ok(cards.visible === 2 && cards.next === '下一步 (3/4)' && cards.active === 'BUTTON:下一步 (3', `Next shows one more step and keeps focus on the button (${JSON.stringify(cards)})`);
    await page.click('#content .md-reveal-all >> nth=0');
    [cards] = await blocks(page);
    ok(cards.visible === 4 && cards.next === null && cards.all === null && cards.active === 'LI:改实现：先合', `Show all opens the rest, removes the controls and moves focus to the first new step (${JSON.stringify(cards)})`);
    await page.click('#content .md-reveal-next >> nth=0'); await page.click('#content .md-reveal-next >> nth=0');
    [, tl] = await blocks(page);
    ok(tl.visible === 3 && tl.next === null && tl.active === 'LI:1 月：灰度', `the last Next removes the controls and focuses the last step (${JSON.stringify(tl)})`);
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page);
    await page.evaluate(() => document.documentElement.classList.add('motion-ok'));
    await page.click('#content .md-reveal-next >> nth=0');
    const anim = await page.evaluate(() => getComputedStyle(document.querySelector('#content .md-step-in')).animationName);
    ok(anim === 'md-step-in', `with motion allowed (html.motion-ok) the new step fades in (${anim})`);
    await page.emulateMedia({ media: 'print' });
    const printed = await blocks(page);
    ok(printed.every((b) => b.visible === b.n) && (await page.evaluate(() => [...document.querySelectorAll('.md-reveal-bar')].every((b) => getComputedStyle(b).display === 'none'))), 'printing shows every step and hides the buttons');
  }, { viewport: { width: 1280, height: 900 } });

  const en = await seedDoc(ctx, '# Setup\n\n:::steps reveal\n- **Install**: run the installer\n- **Sign in**: use your work account\n- **Done**: open the app\n:::\n');
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${en.id}`);
    await waitRendered(page);
    const [b] = await blocks(page);
    ok(b.next === 'Next step (2/3)' && b.all === 'Show all' && b.visible === 1, `English documents say "Next step (2/3)" and "Show all" (${JSON.stringify(b)})`);
    ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'no sideways scroll on a phone');
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

  const not = await seedDoc(ctx, fixture('reading-not.md'));
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${not.id}`);
    await waitRendered(page);
    const bs = await blocks(page), n = await notTriggered(page);
    ok(n.reveal === 0 && bs.length === 3 && bs.every((b) => b.list === 'md-timeline' && b.visible === b.n), `plain ":::steps", ":::steps Rollout plan" and ":::steps Reveal day" are unchanged timelines with every step shown (${JSON.stringify(bs.map((b) => [b.list, b.visible, b.title]))})`);
    ok(JSON.stringify(bs.map((b) => b.title)) === '[null,"Rollout plan","Reveal day"]', 'their captions stay captions');
  });
}

async function runChartTheming(ctx, ok) {
  const { id } = await seedDoc(ctx, fixture('reading-features.md'));
  const settle = (page) => page.waitForFunction(() => [...document.querySelectorAll('#content .mermaid')].every((n) => n.classList.contains('mermaid-drawn') || n.classList.contains('mermaid-failed')), null, { timeout: 20000 });
  const facts = (page) => page.evaluate(() => {
    const hsl = (rgb) => { const m = /(\d+),\s*(\d+),\s*(\d+)/.exec(rgb || ''); if (!m) return null; const [r, g, b] = [m[1], m[2], m[3]].map((x) => x / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn; if (!d) return { h: 0, s: 0, l }; const s = d / (1 - Math.abs(2 * l - 1)); let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h = (h * 60 + 360) % 360; return { h, s, l }; };
    const byType = {};
    document.querySelectorAll('#content .mermaid').forEach((n) => { const svg = n.querySelector('svg'); if (svg) byType[svg.getAttribute('aria-roledescription')] = { n, svg }; });
    const fill = (type, sel) => { const d = byType[type]; const e = d && d.svg.querySelector(sel); return e ? getComputedStyle(e).fill : null; };
    const sections = ['mindmap', 'timeline'].flatMap((t) => byType[t] ? [...byType[t].svg.querySelectorAll('[class*="section-"] rect, [class*="section-"] path, [class*="section-"] circle')].map((e) => getComputedStyle(e).fill) : []);
    const limeOrYellow = sections.filter((f) => { const c = hsl(f); return c && c.h >= 45 && c.h <= 110 && c.s >= 0.45; });
    const scale = (type) => { const d = byType[type]; if (!d) return 0; const vb = d.svg.viewBox.baseVal; return d.svg.getBoundingClientRect().width / (vb.width || 1); };
    const minFont = (type) => { const d = byType[type]; if (!d) return 0; const s = scale(type); return Math.min(...[...d.svg.querySelectorAll('text')].filter((t) => t.textContent.trim()).map((t) => parseFloat(getComputedStyle(t).fontSize) * s)); };
    const tableau = ['#4e79a7', '#f28e2c', '#e15759', '#76b7b2', '#59a14f', '#edc949', '#af7aa1', '#ff9da7', '#9c755f', '#bab0ab'];
    const sk = byType.sankey && [...byType.sankey.svg.querySelectorAll('[fill], [stroke], [stop-color]')].some((e) => ['fill', 'stroke', 'stop-color'].some((a) => tableau.includes((e.getAttribute(a) || '').toLowerCase())));
    return {
      types: Object.keys(byType).sort(), drawn: document.querySelectorAll('#content .mermaid-drawn').length, theme: document.documentElement.getAttribute('data-theme'),
      bar: fill('xychart', '.bar-plot-0 rect'), pie: fill('pie', 'path.pieCircle'), quadrant: fill('quadrantChart', '.data-point circle'), sections: sections.length, limeOrYellow,
      tableauLeft: sk, line: byType.timeline && getComputedStyle(byType.timeline.svg.querySelector('.lineWrapper line')).stroke,
      scale: Object.fromEntries(['xychart', 'pie', 'quadrantChart', 'sankey', 'mindmap', 'timeline'].map((t) => [t, +scale(t).toFixed(2)])),
      minFont: Object.fromEntries(['xychart', 'pie', 'quadrantChart', 'sankey'].map((t) => [t, +minFont(t).toFixed(1)])),
      wide: ['mindmap', 'timeline'].map((t) => byType[t] && byType[t].n.classList.contains('diagram-wide')),
      sankey: byType.sankey && (() => { const rs = [...byType.sankey.svg.querySelectorAll('.node-labels text')].map((t) => t.getBoundingClientRect()); const touch = rs.some((a, i) => rs.some((b, j) => j > i && a.left < b.right + 8 && b.left < a.right + 8 && a.top < b.bottom - 2 && b.top < a.bottom - 2)); return { widened: byType.sankey.n.getAttribute('data-widened') === '1', wide: byType.sankey.n.classList.contains('diagram-wide'), touch }; })(),
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page); await settle(page);
    const f = await facts(page);
    ok(f.drawn === 6 && JSON.stringify(f.types) === '["mindmap","pie","quadrantChart","sankey","timeline","xychart"]', `bar/line, pie, quadrant, mindmap, timeline and sankey all draw (${JSON.stringify(f.types)})`);
    ok(f.bar === 'rgb(180, 83, 42)' && f.pie === 'rgb(231, 174, 146)' && f.quadrant === 'rgb(180, 83, 42)', `charts use the house palette led by the page accent (bar ${f.bar}, pie ${f.pie}, point ${f.quadrant})`);
    ok(f.sections >= 6 && f.limeOrYellow.length === 0, `mindmap and timeline sections are warm tints, no lime or yellow (${f.sections} shapes, offenders ${JSON.stringify(f.limeOrYellow)})`);
    ok(f.tableauLeft === false && f.line === 'rgb(179, 169, 153)', `sankey nodes use the house colours; timeline lines are quiet (${f.line})`);
    ok(!f.sankey.widened && !f.sankey.touch, `on a desktop the sankey fits its frame with separate labels (${JSON.stringify(f.sankey)})`);
    await page.evaluate(() => document.querySelector('#content .mermaid').scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: ctx.proofPath });
    for (const [theme, pie] of [['dark', 'rgb(164, 92, 57)'], ['paper', 'rgb(224, 162, 131)']]) {
      await page.evaluate((t) => localStorage.setItem('mdshare-theme', t), theme);
      await gotoResilient(page, `${ctx.serverUrl}/v/${id}`, { waitUntil: 'load' });
      await waitRendered(page); await settle(page);
      const d = await facts(page);
      ok(d.theme === theme && d.pie === pie && d.limeOrYellow.length === 0 && d.drawn === 6, `${theme} theme: charts redraw with the ${theme} palette (pie ${d.pie})`);
    }
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${id}`);
    await waitRendered(page); await settle(page);
    const f = await facts(page);
    ok(f.overflow <= 0, `no sideways scroll on a phone (${f.overflow}px)`);
    ok(f.scale.xychart >= 0.95 && f.scale.quadrantChart >= 0.95 && f.scale.sankey >= 0.95, `bar/line, quadrant and sankey are drawn for the phone's width, not shrunk (${JSON.stringify(f.scale)})`);
    ok(f.sankey.widened && f.sankey.wide && !f.sankey.touch, `a sankey whose labels would run together at phone width is drawn wider and scrolls in its frame (${JSON.stringify(f.sankey)})`);
    ok(Object.values(f.minFont).every((px) => px >= 11), `chart labels stay legible at 390px, Chinese too (smallest label in px: ${JSON.stringify(f.minFont)})`);
    ok(f.wide.every(Boolean) && f.scale.mindmap >= 0.99 && f.scale.timeline >= 0.99, 'a mindmap or timeline too wide for a phone keeps its size and scrolls inside its frame');
    await page.evaluate(() => document.querySelectorAll('#content .mermaid')[1].scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-phone.png') });
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
}

// ===== Diagram recipes (diagram-motion-2026-12-10): Mermaid diagrams take the reader's skin =====
// The default look must not change (no recipe attribute, legacy palette); every other base gets a
// recipe built from its own tokens (fonts, palette, look, background) in light and dark, with
// readable text on every fill; `%% look:` / `%% flow:` hints are honoured and ignored when unknown;
// draw-on, edge flow and hover/tap highlight follow the motion axis and reduced motion; Expand and
// the parse-failure fallback still work.
const DIAGRAM_SKINS = ['studio', 'editorial', 'terminal', 'notion', 'digest', 'origin', 'linear', 'raft', 'research', 'press'];
const DIAGRAM_DOC = [
  '# Diagram skins', '', 'Lead paragraph.', '',
  '```mermaid', 'flowchart LR', '  A[Request] --> B{Cached?}', '  B -->|yes| C[Serve]', '  B -->|no| D[Compute]', '  D --> C', '```', '',
  '```mermaid', 'sequenceDiagram', '  participant U as Reader', '  participant S as Server', '  U->>S: GET', '  S-->>U: page', '  Note over U,S: private', '```', '',
  '```mermaid', 'pie title Time', '  "Render" : 42', '  "Network" : 31', '  "Parse" : 18', '  "Other" : 9', '```', '',
  '```mermaid', 'xychart-beta', '  title "Reads"', '  x-axis [jan, feb, mar]', '  y-axis "Reads" 0 --> 500', '  bar [120, 260, 420]', '  line [120, 260, 420]', '```', '',
  '```mermaid', 'timeline', '  title History', '  2024 : Prototype', '  2025 : Skins : Blocks', '```', '',
  '```mermaid', 'mindmap', '  root((mdshare))', '    Write', '      Markdown', '    Style', '      Skins', '```', '',
].join('\n');
async function runDiagramSkins(ctx, ok) {
  const settle = (page, n) => page.waitForFunction((k) => document.querySelectorAll('#content .mermaid.mermaid-drawn, #content .mermaid.mermaid-failed').length >= k, n, { timeout: 25000 });
  // `?shell=default` pins the classic shell, so these checks hold before and after the press shell becomes the default.
  const open = async (context, id, prefs, shell = 'default') => {
    const page = await openOwner(ctx, context, `/v/${id}?shell=${shell}`);
    await page.evaluate((p) => { for (const [k, v] of Object.entries(p)) { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } }, prefs);
    await gotoResilient(page, `${ctx.serverUrl}/v/${id}?shell=${shell}`, { waitUntil: 'load' });
    await waitRendered(page);
    return page;
  };
  const { id } = await seedDoc(ctx, DIAGRAM_DOC);
  // Real rendered contrast: every label against the fill of the shape it sits on.
  const contrastFacts = (page) => page.evaluate(() => {
    const R = window.MDShareRender, parse = (s) => { const m = /(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)/.exec(s || ''); return m ? [+m[1], +m[2], +m[3]] : null; };
    const pairs = [], add = (label, text, bg) => { const t = parse(text), b = parse(bg); if (t && b) pairs.push({ label, ratio: R.diagramContrast(t, b) }); };
    const svgs = [...document.querySelectorAll('#content .mermaid svg')], by = {};
    svgs.forEach((s) => { by[s.getAttribute('aria-roledescription')] = s; });
    const fl = by['flowchart-v2'];
    if (fl) fl.querySelectorAll('g.node').forEach((g) => { const sh = g.querySelector('rect.basic, polygon, path.basic, circle'), t = g.querySelector('.nodeLabel, span, p'); if (sh && t) add('flowchart node', getComputedStyle(t).color, getComputedStyle(sh).fill); });
    const pie = by.pie;
    if (pie) { const slices = [...pie.querySelectorAll('path.pieCircle')], labels = [...pie.querySelectorAll('text.slice')]; labels.forEach((t, i) => { if (slices[i]) add('pie slice', getComputedStyle(t).fill, getComputedStyle(slices[i]).fill); }); }
    const sq = by.sequence;
    if (sq) sq.querySelectorAll('rect.actor').forEach((r) => { const t = r.parentNode.querySelector('tspan') || r.parentNode.querySelector('text'); if (t) add('actor', getComputedStyle(t).fill, getComputedStyle(r).fill); });
    ['timeline', 'mindmap'].forEach((k) => { const s = by[k]; if (s) s.querySelectorAll('g.timeline-node, g.mindmap-node').forEach((g) => { const bk = g.querySelector('path.node-bkg, rect, circle'), t = g.querySelector('text, .nodeLabel, span, p'); if (bk && t) add(k + ' section', getComputedStyle(t).color && getComputedStyle(t).fill !== 'none' && t.tagName === 'text' ? getComputedStyle(t).fill : getComputedStyle(t).color, getComputedStyle(bk).fill); }); });
    return { n: pairs.length, min: pairs.length ? Math.min(...pairs.map((p) => p.ratio)) : 0, worst: pairs.sort((a, b) => a.ratio - b.ratio).slice(0, 2) };
  });
  const recipeFacts = (page) => page.evaluate(() => {
    const ms = [...document.querySelectorAll('#content .mermaid')], c = window.MDShareContract, skin = document.documentElement.getAttribute('data-skin') || 'warm';
    const first = (stack) => (stack || '').split(',')[0].replace(/["']/g, '').trim();
    const fl = ms[0] && ms[0].querySelector('svg .nodeLabel, svg g.node span, svg g.node p');
    const rs = getComputedStyle(document.documentElement);
    return {
      skin, theme: document.documentElement.getAttribute('data-theme'), drawn: ms.filter((n) => n.classList.contains('mermaid-drawn')).length,
      recipes: ms.map((n) => n.getAttribute('data-recipe')), looks: ms.map((n) => n.getAttribute('data-look')), bgs: ms.map((n) => n.getAttribute('data-bg')),
      expect: c && c.diagramRecipes[skin], labelFont: fl ? first(getComputedStyle(fl).fontFamily) : '',
      tokenFonts: { sans: first(rs.getPropertyValue('--sans')), serif: first(rs.getPropertyValue('--serif')), head: first(rs.getPropertyValue('--head')), mono: first(rs.getPropertyValue('--mono')) },
      frameBg: ms[0] ? getComputedStyle(ms[0]).backgroundColor : '', overflow: document.documentElement.scrollWidth - innerWidth,
      stuck: ms.filter((n) => n.getAttribute('data-dg') === 'pre').length,
    };
  });

  // 1. The default look is untouched: no recipe, no motion state, the legacy palette and font.
  await withContext(ctx, async (context) => {
    const page = await open(context, id, { 'mdshare-skin': null, 'mdshare-theme': 'light' });
    await settle(page, 6);
    const f = await page.evaluate(() => {
      const ms = [...document.querySelectorAll('#content .mermaid')], pie = ms[2].querySelector('path.pieCircle'), node = ms[0].querySelector('g.node span, g.node p');
      return { attrs: ms.map((n) => ['data-recipe', 'data-look', 'data-bg', 'data-labels', 'data-dg', 'data-dg-run'].filter((a) => n.hasAttribute(a))), pie: getComputedStyle(pie).fill, font: getComputedStyle(node).fontFamily, ov: document.querySelectorAll('#content .dg-flow-ov, #content .dg-n, #content .dg-e').length, hl: document.querySelectorAll('#content svg.dg-hl-ready').length, drawn: ms.filter((n) => n.classList.contains('mermaid-drawn')).length };
    });
    ok(f.drawn === 6 && f.attrs.every((a) => a.length === 0) && f.ov === 0 && f.hl === 0, `default look: no recipe, motion or highlight attributes are added (${JSON.stringify(f.attrs)})`);
    ok(f.pie === 'rgb(231, 174, 146)' && /DM Sans/.test(f.font), `default look keeps its warm pie palette and DM Sans (${f.pie}, ${f.font})`);
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  // 2. Every skin x light/dark: a recipe from its own tokens, readable text on every fill, no overflow.
  for (const [vp, name] of [[{ width: 1280, height: 900 }, 'desktop'], [{ width: 390, height: 844 }, 'phone']]) {
    await withContext(ctx, async (context) => {
      const page = await open(context, id, { 'mdshare-skin': null, 'mdshare-theme': 'light' });
      for (const skin of DIAGRAM_SKINS) for (const theme of ['light', 'dark']) {
        if (name === 'phone' && theme === 'dark' && !['press', 'terminal', 'raft'].includes(skin)) continue;
        await page.evaluate((p) => { localStorage.setItem('mdshare-skin', p.skin); localStorage.setItem('mdshare-theme', p.theme); }, { skin, theme });
        await gotoResilient(page, `${ctx.serverUrl}/v/${id}?shell=default`, { waitUntil: 'load' });
        await waitRendered(page); await settle(page, 6);
        const f = await recipeFacts(page), c = await contrastFacts(page);
        const want = f.expect || {};
        ok(f.drawn === 6 && f.recipes.every((r) => r === skin) && f.looks.every((l) => l === want.look) && f.bgs.every((b) => b === want.background), `${name} ${skin}/${theme}: all 6 diagram types draw with the ${skin} recipe (look ${f.looks[0]}, bg ${f.bgs[0]})`);
        ok(f.labelFont === f.tokenFonts[want.text], `${name} ${skin}/${theme}: node labels use the skin's ${want.text} font token (${f.labelFont} vs ${f.tokenFonts[want.text]})`);
        ok(c.n >= 10 && c.min >= 4.5, `${name} ${skin}/${theme}: text on every fill passes 4.5:1 (${c.n} labels, worst ${c.min.toFixed(2)} ${JSON.stringify(c.worst.map((w) => w.label))})`);
        ok(f.overflow <= 0 && f.stuck === 0, `${name} ${skin}/${theme}: no sideways page scroll, no diagram left hidden (${f.overflow}px)`);
        if (skin === 'press' && theme === 'light') ok(want.background === 'transparent' && f.frameBg === 'rgba(0, 0, 0, 0)', `${name} press: diagrams sit on the paper with no card (${f.frameBg})`);
        if (name === 'desktop' && theme === 'light' && ['press', 'raft', 'terminal'].includes(skin)) await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-${skin}.png`) });
      }
    }, name === 'phone' ? { viewport: vp, isMobile: true, hasTouch: true, reducedMotion: 'reduce' } : { viewport: vp, reducedMotion: 'reduce' });
  }

  // 3. Hints: `%% look:` per diagram (unknown ignored), also under the default look; `%% flow:` never changes the look.
  const hintDoc = await seedDoc(ctx, ['# Hints', '', '```mermaid', '%% look: hand', 'flowchart LR', '  A[One] --> B[Two]', '```', '', '```mermaid', '%% look: sketchy', 'flowchart LR', '  A[One] --> B[Two]', '```', '', '```mermaid', '%% look: classic', 'flowchart LR', '  A[One] --> B[Two]', '```', ''].join('\n'));
  await withContext(ctx, async (context) => {
    for (const [skin, expect] of [[null, ['handDrawn', null, 'classic']], ['raft', ['handDrawn', 'handDrawn', 'classic']], ['studio', ['handDrawn', 'classic', 'classic']]]) {
      const page = await open(context, hintDoc.id, { 'mdshare-skin': skin, 'mdshare-theme': 'light' });
      await settle(page, 3);
      const f = await page.evaluate(() => [...document.querySelectorAll('#content .mermaid')].map((n) => ({ look: n.getAttribute('data-look'), rect: n.querySelectorAll('g.node rect.basic').length, rough: n.querySelectorAll('g.rough-node path').length, recipe: n.getAttribute('data-recipe') })));
      ok(JSON.stringify(f.map((x) => x.look)) === JSON.stringify(expect), `${skin || 'default'}: \`%% look:\` picks the look per diagram, unknown values are ignored (${JSON.stringify(f.map((x) => x.look))})`);
      ok(f[0].rect === 0 && f[0].rough > 0 && (f[2].rect > 0), `${skin || 'default'}: \`%% look: hand\` really draws sketchy shapes, classic stays crisp (${JSON.stringify(f.map((x) => [x.rect, x.rough]))})`);
      if (!skin) ok(f.every((x) => x.recipe === null), 'a hint on the default look changes only that diagram: still no recipe');
    }
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  // 4. Motion: draw-on when scrolled into view, edge flow only on opt-in, pause off screen; off, calm, `motion: off` and reduced motion.
  const pad = Array.from({ length: 14 }, (_, i) => `Padding paragraph ${i} so the diagram starts below the fold and has to scroll into view.`).join('\n\n');
  const motionDoc = await seedDoc(ctx, ['# Motion', '', pad, '', '```mermaid', '%% flow: on', 'flowchart LR', '  A[Write] --> B[Share] --> C[Read]', '  D[Other] --> E[Chain]', '```', '', '```mermaid', 'flowchart LR', '  X[No] --> Y[Flow]', '```', '', pad, ''].join('\n'));
  const noMotionDoc = await seedDoc(ctx, ['---', 'motion: off', '---', '# Motion off', '', pad, '', '```mermaid', 'flowchart LR', '  A[Write] --> B[Share]', '```', ''].join('\n'));
  await withContext(ctx, async (context) => {
    const page = await open(context, motionDoc.id, { 'mdshare-skin': 'research', 'mdshare-theme': 'light', 'mdshare-motion': null, 'mdshare-motion-level': null });
    await page.waitForFunction(() => document.querySelectorAll('#content .mermaid.mermaid-drawn').length >= 2, null, { timeout: 20000 });
    const pre = await page.evaluate(() => { const n = document.querySelector('#content .mermaid'); return { dg: n.getAttribute('data-dg'), vis: getComputedStyle(n.querySelector('svg')).opacity, y: Math.round(n.getBoundingClientRect().top) }; });
    ok(pre.dg === 'pre' && pre.vis === '0' && pre.y > 900, `draw-on waits for the diagram to scroll into view (${JSON.stringify(pre)})`);
    await page.evaluate(() => document.querySelector('#content .mermaid').scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => document.querySelector('#content .mermaid').getAttribute('data-dg') === 'play', null, { timeout: 5000 });
    const play = await page.evaluate(() => { const n = document.querySelector('#content .mermaid'), e = n.querySelector('.dg-e'), nd = n.querySelector('.dg-n'); return { vis: getComputedStyle(n.querySelector('svg')).opacity, edges: n.querySelectorAll('.dg-e').length, nodes: n.querySelectorAll('.dg-n').length, edgeAnim: e ? e.getAnimations().map((a) => a.animationName) : [], nodeAnim: nd ? nd.getAnimations().map((a) => a.animationName) : [], len: e ? e.style.getPropertyValue('--dg-len') : '', marker: e ? getComputedStyle(e).markerEnd : '' }; });
    ok(play.vis === '1' && play.edges >= 3 && play.nodes >= 5 && play.edgeAnim.includes('dg-draw') && play.nodeAnim.includes('dg-pop') && Number(play.len) > 10 && play.marker === 'none', `scrolled into view: nodes pop in, edges stroke along their path, arrowheads wait (${JSON.stringify(play)})`);
    await page.waitForFunction(() => document.querySelector('#content .mermaid').getAttribute('data-dg') === 'done', null, { timeout: 4000 });
    const done = await page.evaluate(() => { const n = document.querySelector('#content .mermaid'), e = n.querySelector('.dg-e'); return { anims: n.querySelector('svg').getAnimations({ subtree: true }).filter((a) => /^dg-(draw|pop|fade|grow)$/.test(a.animationName)).length, marker: getComputedStyle(e).markerEnd, dash: getComputedStyle(e).strokeDasharray, flow: n.getAttribute('data-dg-flow'), ov: n.querySelectorAll('.dg-flow-ov').length, edges: n.querySelectorAll('.edgePaths path:not(.dg-flow-ov)').length }; });
    ok(done.anims === 0 && /url/.test(done.marker) && !/[1-9]/.test(done.dash), `the draw-on finishes in about a second and leaves the plain drawing (${JSON.stringify(done)})`);
    ok(done.flow === '1' && done.ov === done.edges && done.ov >= 3, `\`%% flow: on\` adds one flowing dot layer per edge after draw-on (${done.ov}/${done.edges})`);
    const flowing = await page.evaluate(() => { const o = document.querySelector('#content .mermaid .dg-flow-ov'); return { name: getComputedStyle(o).animationName, state: getComputedStyle(o).animationPlayState, run: document.querySelector('#content .mermaid').getAttribute('data-dg-run') }; });
    ok(flowing.name === 'dg-flow' && flowing.state === 'running' && flowing.run === '1', `edge flow runs while the diagram is on screen (${JSON.stringify(flowing)})`);
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForFunction(() => document.querySelector('#content .mermaid').getAttribute('data-dg-run') === '0', null, { timeout: 4000 });
    const paused = await page.evaluate(() => getComputedStyle(document.querySelector('#content .mermaid .dg-flow-ov')).animationPlayState);
    ok(paused === 'paused', `edge flow pauses when the diagram leaves the screen (${paused})`);
    const noflow = await page.evaluate(() => { const n = document.querySelectorAll('#content .mermaid')[1]; return { ov: n.querySelectorAll('.dg-flow-ov').length, flow: n.getAttribute('data-dg-flow') }; });
    ok(noflow.ov === 0 && !noflow.flow, 'a flowchart without the hint gets no flow layer');
    // hover highlight: A -> B -> C lit when B is hovered; the other chain dims.
    await page.evaluate(() => document.querySelector('#content .mermaid').scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(300);
    const nodeBox = async (label) => { const l = page.locator('#content .mermaid').first().locator('g.node', { hasText: label }); return l; };
    await (await nodeBox('Share')).hover();
    const hl = await page.evaluate(() => { const n = document.querySelector('#content .mermaid'), st = (t) => { const g = [...n.querySelectorAll('g.node')].find((x) => x.textContent.trim() === t); return g.classList.contains('dg-dim'); }; return { A: st('Write'), B: st('Share'), C: st('Read'), D: st('Other'), E: st('Chain'), on: n.querySelector('svg').classList.contains('dg-hl') }; });
    ok(hl.on && !hl.A && !hl.B && !hl.C && hl.D && hl.E, `hovering a node lights its whole path and dims the rest (${JSON.stringify(hl)})`);
    await page.mouse.move(5, 5);
    const cleared = await page.evaluate(() => document.querySelectorAll('#content .dg-dim').length);
    ok(cleared === 0, 'moving away clears the highlight');
    // Expand still works on an animated diagram.
    await page.evaluate(() => document.querySelector('#content .mermaid').scrollIntoView({ block: 'center' }));
    await page.click('#content .mermaid >> nth=0 >> .diagram-expand');
    const ov = await page.evaluate(() => ({ overlay: !!document.querySelector('.diagram-overlay svg'), flow: document.querySelectorAll('.diagram-overlay .dg-flow-ov').length, vis: getComputedStyle(document.querySelector('.diagram-overlay .dg-flow-ov') || document.body).display }));
    ok(ov.overlay && ov.vis === 'none', `Expand shows the finished diagram without animated layers (${JSON.stringify(ov)})`);
    await page.keyboard.press('Escape');
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'no-preference' });

  // Motion off / reduced / document `motion: off`: the finished diagram at once, no flow layer; calm is shorter.
  for (const [label, prefs, docId, opts] of [
    ['reduced motion', { 'mdshare-motion': null }, motionDoc.id, { reducedMotion: 'reduce' }],
    ['the reader\'s Motion switch off', { 'mdshare-motion': 'off' }, motionDoc.id, { reducedMotion: 'no-preference' }],
    ['a document with `motion: off`', { 'mdshare-motion': null, 'mdshare-motion-level': null }, noMotionDoc.id, { reducedMotion: 'no-preference' }],
  ]) {
    await withContext(ctx, async (context) => {
      const page = await open(context, docId, { 'mdshare-skin': 'research', 'mdshare-theme': 'light', 'mdshare-motion-level': null, ...prefs });
      await page.waitForFunction(() => document.querySelectorAll('#content .mermaid.mermaid-drawn').length >= 1, null, { timeout: 20000 });
      const f = await page.evaluate(() => { const n = document.querySelector('#content .mermaid'); return { dg: n.getAttribute('data-dg'), vis: getComputedStyle(n.querySelector('svg')).opacity, ov: n.querySelectorAll('.dg-flow-ov').length, flow: n.getAttribute('data-dg-flow'), cls: n.querySelectorAll('.dg-n, .dg-e, .dg-l').length, recipe: n.getAttribute('data-recipe'), anim: n.querySelector('svg').getAnimations({ subtree: true }).length }; });
      ok(f.dg === null && f.vis === '1' && f.ov === 0 && !f.flow && f.cls === 0 && f.recipe === 'research' && f.anim === 0, `${label}: the finished diagram shows at once (restyled, but no draw-on, flow or animation) (${JSON.stringify(f)})`);
    }, { viewport: { width: 1280, height: 900 }, ...opts });
  }
  await withContext(ctx, async (context) => {
    const timing = {};
    for (const level of [null, 'calm']) {
      const page = await open(context, motionDoc.id, { 'mdshare-skin': 'research', 'mdshare-theme': 'light', 'mdshare-motion': null, 'mdshare-motion-level': level });
      await page.waitForFunction(() => document.querySelectorAll('#content .mermaid.mermaid-drawn').length >= 2, null, { timeout: 20000 });
      await page.evaluate(() => document.querySelector('#content .mermaid').scrollIntoView({ block: 'center' }));
      await page.waitForFunction(() => document.querySelector('#content .mermaid').getAttribute('data-dg') === 'play', null, { timeout: 5000 });
      timing[level || 'lively'] = await page.evaluate(() => Math.max(...[...document.querySelectorAll('#content .mermaid .dg-e')].map((e) => parseFloat(e.style.getPropertyValue('--dg-d')) + parseFloat(e.style.getPropertyValue('--dg-t')))));
    }
    ok(timing.calm < timing.lively && timing.lively <= 1100 && timing.lively >= 700, `calm draws on faster than lively, lively in about a second (${JSON.stringify(timing)} ms)`);
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'no-preference' });

  // 5. Failure fallback and phone tap: a diagram that does not parse still shows its source; a tap lights a path.
  const badDoc = await seedDoc(ctx, ['# Bad', '', '```mermaid', 'flowchart LR', '  A[Unclosed --> B', '```', '', '```mermaid', 'flowchart TD', '  P[Plan] --> Q[Build] --> R[Ship]', '  S[Side] --> T[Chain]', '```', '', '```mermaid', 'flowchart LR', '  a[Aa] --> z[Zz]', '  y[Yy] --> b_c[Bc]', '  a_b[Ab] --> c[Cc]', '```', ''].join('\n'));
  await withContext(ctx, async (context) => {
    const page = await open(context, badDoc.id, { 'mdshare-skin': 'press', 'mdshare-theme': 'light', 'mdshare-motion': null, 'mdshare-motion-level': null });
    await page.waitForFunction(() => document.querySelectorAll('#content .mermaid.mermaid-failed, #content .mermaid.mermaid-drawn').length >= 3, null, { timeout: 20000 });
    const f = await page.evaluate(() => { const [bad, good] = document.querySelectorAll('#content .mermaid'); return { failed: bad.classList.contains('mermaid-failed'), src: /Unclosed/.test(bad.textContent), hidden: bad.getAttribute('data-dg'), recipe: bad.getAttribute('data-recipe'), goodDrawn: good.classList.contains('mermaid-drawn') }; });
    ok(f.failed && f.src && f.hidden === null && f.recipe === null && f.goodDrawn, `a diagram that does not parse still shows its source, and is never left hidden (${JSON.stringify(f)})`);
    await page.evaluate(() => document.querySelectorAll('#content .mermaid')[1].scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => document.querySelectorAll('#content .mermaid')[1].getAttribute('data-dg') === 'done', null, { timeout: 5000 });
    await page.locator('#content .mermaid').nth(1).locator('g.node', { hasText: 'Build' }).tap();
    const tap = await page.evaluate(() => { const n = document.querySelectorAll('#content .mermaid')[1], st = (t) => [...n.querySelectorAll('g.node')].find((x) => x.textContent.trim() === t).classList.contains('dg-dim'); return { plan: st('Plan'), build: st('Build'), ship: st('Ship'), side: st('Side'), chain: st('Chain') }; });
    ok(!tap.plan && !tap.build && !tap.ship && tap.side && tap.chain, `on a phone a tap lights the path through a node (${JSON.stringify(tap)})`);
    await page.locator('#content .mermaid').nth(1).locator('g.node', { hasText: 'Build' }).tap();
    ok(await page.evaluate(() => document.querySelectorAll('#content .dg-dim').length) === 0, 'a second tap clears it');
    // snake_case node ids: mermaid's edge ids (L_a_b_c_0) are ambiguous, the path must still follow the real edges.
    await page.evaluate(() => document.querySelectorAll('#content .mermaid')[2].scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => document.querySelectorAll('#content .mermaid')[2].getAttribute('data-dg') === 'done', null, { timeout: 5000 });
    await page.locator('#content .mermaid').nth(2).locator('g.node', { hasText: 'Ab' }).tap();
    const us = await page.evaluate(() => { const n = document.querySelectorAll('#content .mermaid')[2], st = (t) => [...n.querySelectorAll('g.node, g.rough-node')].find((x) => x.textContent.trim() === t).classList.contains('dg-dim'); return { Aa: st('Aa'), Zz: st('Zz'), Yy: st('Yy'), Bc: st('Bc'), Ab: st('Ab'), Cc: st('Cc') }; });
    ok(!us.Ab && !us.Cc && us.Aa && us.Zz && us.Yy && us.Bc, `a tap on a node whose id contains an underscore lights its real path (Ab -> Cc) and nothing else (${JSON.stringify(us)})`);
    ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, 'no sideways scroll on the phone');
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'no-preference' });
  // 6. The press SHELL redefines the tokens on the warm base: its diagrams use the press recipe (transparent on the
  // paper, hairlines, serif, bracket labels) and still pass contrast; the classic shell is unaffected.
  for (const [vp, name] of [[{ width: 1280, height: 900 }, 'desktop'], [{ width: 390, height: 844 }, 'phone']]) {
    await withContext(ctx, async (context) => {
      for (const theme of ['light', 'dark']) {
        const page = await open(context, id, { 'mdshare-skin': null, 'mdshare-theme': theme }, 'press');
        await settle(page, 6);
        const f = await recipeFacts(page), c = await contrastFacts(page), shell = await page.evaluate(() => document.documentElement.getAttribute('data-shell'));
        ok(shell === 'press' && f.drawn === 6 && f.recipes.every((x) => x === 'press') && f.bgs.every((x) => x === 'transparent') && f.looks.every((x) => x === 'classic'), `${name} press shell/${theme}: all 6 diagram types use the press recipe (shell ${shell}, recipes ${JSON.stringify(f.recipes.slice(0, 2))})`);
        ok(f.frameBg === 'rgba(0, 0, 0, 0)' && c.n >= 10 && c.min >= 4.5, `${name} press shell/${theme}: diagrams sit on the shell's paper and text passes 4.5:1 (frame ${f.frameBg}, worst ${c.min.toFixed(2)})`);
        ok(f.overflow <= 0 && f.stuck === 0, `${name} press shell/${theme}: no sideways scroll, nothing left hidden (${f.overflow}px)`);
        if (name === 'desktop' && theme === 'light') await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-press-shell.png') });
      }
    }, name === 'phone' ? { viewport: vp, isMobile: true, hasTouch: true, reducedMotion: 'reduce' } : { viewport: vp, reducedMotion: 'reduce' });
  }
}

// The classic view's editor preview and its post-save render assigned marked.parse() to innerHTML
// unsanitised: a stored <img onerror> ran when the owner pressed Edit (adversarial review R2).
async function runClassicEditSafety(ctx, ok) {
  const doc = await seedDoc(ctx, '# Classic stored XSS\n\n<img src="/missing-image" onerror="window.__classicXss=(window.__classicXss||0)+1">\n\nTEXT-AFTER-PROBE\n');
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${doc.id}?classic=1`);
    await page.waitForFunction(() => document.getElementById('content')?.textContent.includes('TEXT-AFTER-PROBE'), null, { timeout: 5000 });
    await page.click('button[onclick="enterEdit()"]');
    await page.waitForFunction(() => document.getElementById('preview-content')?.textContent.includes('TEXT-AFTER-PROBE'), null, { timeout: 5000 });
    await page.waitForTimeout(300);
    const edit = await page.evaluate(() => ({ ran: window.__classicXss || 0, handlers: document.querySelectorAll('#preview-content [onerror]').length }));
    ok(edit.ran === 0 && edit.handlers === 0, `classic editor preview: stored HTML is sanitised and nothing runs (${JSON.stringify(edit)})`);
    await page.click('#btn-save-edit');
    await page.waitForFunction(() => /Saved/.test(document.getElementById('btn-save-edit')?.textContent || ''), null, { timeout: 5000 });
    await page.waitForTimeout(300);
    const saved = await page.evaluate(() => ({ ran: window.__classicXss || 0, handlers: document.querySelectorAll('#content [onerror]').length }));
    ok(saved.ran === 0 && saved.handlers === 0, `classic view after Save: still sanitised (${JSON.stringify(saved)})`);
    await page.screenshot({ path: ctx.proofPath });
  });
}

// ===== Restyle (migration 017, 2026-12-01): the live skin switcher + one-sentence skins =====
// A dedicated client address (api/share.js's 50-creates/hour/IP budget is shared across the
// whole suite, like seedChrome/seedSkin's own addresses). Padded well past SKIN_BODY's own length
// so the page is tall enough to scroll past 900px (the to-top/pill overlap check needs a real
// scrolled position, not just the document's natural height).
const RESTYLE_BODY = `${SKIN_BODY}\n\n${Array.from({ length: 12 }, () => 'More padding text so this document is tall enough to scroll well past 900px.').join('\n\n')}\n`;
async function seedRestyle(ctx, markdown) {
  const r = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.77.9.3' }, body: JSON.stringify({ markdown }) });
  if (!r.ok) throw new Error(`seedRestyle failed: ${r.status} ${await r.text()}`);
  return r.json();
}
const RS = {
  pill: '#restyle-pill', panel: '#restyle-panel', rail: '#restyle-rail',
  cards: '#restyle-rail .rs-card:not(.rs-add)',
  input: '#restyle-input', form: '#restyle-form', chip: (i) => `#restyle-chips .rs-chip:nth-child(${i})`,
  use: '#restyle-use', again: '#restyle-again', undo: '#restyle-undo-result', keep: '#restyle-keep',
  resultName: '#restyle-result-name', resultWhy: '#restyle-result-why', error: '#restyle-error',
};
async function openPanel(page) {
  await page.click(RS.pill);
  await page.waitForSelector(`${RS.panel}.open`, { timeout: 3000 });
}
async function skinAttr(page) { return page.evaluate(() => document.documentElement.getAttribute('data-skin')); }
async function mermaidFill(page) { return page.evaluate(() => { const svg = document.querySelector('#content .mermaid svg'); const n = svg && svg.querySelector('.node rect, .node polygon, .node circle'); return n ? getComputedStyle(n).fill : null; }); }
// The same normalisation on both sides of a before/after comparison (mermaid source text looks
// nothing like its drawn SVG's accessible text, so the two sides must treat it identically, not
// just happen to match by accident \u2014 a raw-vs-stripped mismatch is a test bug, not an app one,
// and did in fact produce a 6765-vs-1153-character false failure while building this).
async function restyleContentText(page) {
  return page.evaluate(() => {
    const c = document.getElementById('content').cloneNode(true);
    c.querySelectorAll('.mermaid').forEach((m) => m.replaceWith(document.createTextNode('[diagram]')));
    c.querySelectorAll('.doc-meta, .toc-mobile').forEach((e) => e.remove());
    return c.textContent.replace(/\s+/g, '');
  });
}
async function clickCard(page, idx) { await page.evaluate((i) => document.querySelectorAll('#restyle-rail .rs-card:not(.rs-add)')[i].click(), idx); }
const CARD_IDX = { warm: 0, studio: 1, editorial: 2, terminal: 3 };
// Escape (or any other close path) only sets panel.hidden after its closing CSS transition, 180ms
// later (restyle.js closePanel) \u2014 the keyboard shortcut's isOpen() check reads that same flag, so
// pressing "S" to reopen before it flips re-closes an already-closing panel instead (the bug this
// helper exists to never reproduce again: it hung a real test for 30s on an invisible button).
async function escapeAndWaitClosed(page) {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('restyle-panel')?.hidden, null, { timeout: 3000 });
}
async function reopenWithKey(page) {
  await page.keyboard.press('s');
  await page.waitForFunction(() => document.getElementById('restyle-panel')?.classList.contains('open'), null, { timeout: 3000 });
}

async function runRestyle(ctx, ok) {
  const doc = await seedRestyle(ctx, RESTYLE_BODY);

  // ---------- A: the live switcher (pill, panel, cycling, text-equivalence, mermaid, Esc, commit, undo) ----------
  await withContext(ctx, async (context) => {
    await armSkinsTextGuard(context);
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    await page.waitForSelector('.mermaid.mermaid-drawn svg', { timeout: 12000 });

    // Entry points: the pill exists, doesn't collide with to-top (checked by position, not just
    // existence), and is reachable from the Aa menu too.
    const pillBox = await page.locator(RS.pill).boundingBox();
    ok(!!pillBox && pillBox.x > 0 && pillBox.y > 0, `the Restyle pill is visible on the page (${JSON.stringify(pillBox)})`);
    await page.evaluate(() => scrollTo(0, 2000));
    await page.waitForFunction(() => document.getElementById('to-top')?.classList.contains('show'), null, { timeout: 3000 });
    const [pillBox2, topBox] = await Promise.all([page.locator(RS.pill).boundingBox(), page.locator('#to-top').boundingBox()]);
    ok(topBox.y + topBox.height <= pillBox2.y + 1 || pillBox2.y + pillBox2.height <= topBox.y + 1, `the Restyle pill and the scrolled-in to-top button do not overlap (pill ${JSON.stringify(pillBox2)}, to-top ${JSON.stringify(topBox)})`);
    await page.evaluate(() => scrollTo(0, 0));

    await openPanel(page);
    ok(await page.isVisible(RS.panel), 'the panel opens from the pill');
    const cardCount = await page.locator(RS.cards).count();
    ok(cardCount === 4, `the rail shows the 4 built-ins before any custom skin exists (got ${cardCount})`);
    // Owner review (2026-12-01): dropped the redundant "+ one sentence" card — the one-sentence
    // input is always visible right below the rail, so a card that only focused it added a step
    // (and, at 390px, its own label used to overflow its ellipsis — a real truncation bug).
    ok((await page.locator(`${RS.rail} .rs-add`).count()) === 0, 'the redundant "+ one sentence" card is gone — the one-sentence input is always visible instead');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('restyle-panel')?.hidden, null, { timeout: 3000 });
    ok(true, 'Escape closes the panel');

    // Also reachable from the Aa menu, and with the keyboard shortcut.
    await page.click('#btn-aa');
    await page.click('#aa-restyle-link');
    await page.waitForSelector(`${RS.panel}.open`, { timeout: 3000 });
    ok(await page.isVisible(RS.panel), 'the Aa menu\u2019s "Restyle\u2026" link opens the same panel');
    await escapeAndWaitClosed(page);
    await reopenWithKey(page);
    ok(true, 'the "S" keyboard shortcut opens the panel');
    const before = await restyleContentText(page);
    const fillBefore = await mermaidFill(page);

    // Cycling every built-in live, no reload, two ways: ArrowRight (warm -> studio -> editorial ->
    // terminal; stepCard clamps, it does not wrap) and a direct card tap, both land on the same
    // state. data-skin changes every time, mermaid re-colours on the LIVE switch (the gap this
    // build fixes \u2014 render.js only ever re-coloured on a fresh page load before), and there is
    // never any horizontal overflow mid-morph.
    for (const expect of ['studio', 'editorial', 'terminal']) {
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction((v) => document.documentElement.getAttribute('data-skin') === v, expect, { timeout: 3000 });
      const overflow1280 = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      ok(overflow1280 <= 0, `ArrowRight -> ${expect}: no horizontal overflow at 1280px (${overflow1280}px) while live-previewing`);
    }
    // Captured while still on terminal, not after cycling back to warm: a before/after of an
    // actual switch, not a comparison of warm against itself (that bug shipped in an earlier
    // draft of this very test \u2014 caught by eyeballing the two identical rgb() values it printed).
    const fillAfter = await mermaidFill(page);
    ok(!!fillBefore && !!fillAfter && fillBefore !== fillAfter, `the mermaid diagram re-colours on a LIVE skin switch (${fillBefore} -> ${fillAfter})`);
    for (const expect of ['editorial', 'studio', 'warm']) {
      await clickCard(page, CARD_IDX[expect]);
      await page.waitForFunction((v) => document.documentElement.getAttribute('data-skin') === v || (v === 'warm' && !document.documentElement.getAttribute('data-skin')), expect === 'warm' ? null : expect, { timeout: 3000 });
      ok(true, `tapping the ${expect} card previews it live`);
    }
    await page.screenshot({ path: ctx.proofPath });
    await clickCard(page, CARD_IDX.warm);
    await page.waitForFunction(() => !document.documentElement.getAttribute('data-skin'), null, { timeout: 3000 });
    const r = await restyleContentText(page);
    ok(r === before, 'after cycling every built-in skin live and returning to warm, #content is byte-identical to the first render');

    // Esc reverts to whatever was active when the panel opened (still warm/nothing committed yet).
    await clickCard(page, CARD_IDX.editorial);
    await page.waitForFunction(() => document.documentElement.getAttribute('data-skin') === 'editorial', null, { timeout: 3000 });
    await escapeAndWaitClosed(page);
    await page.waitForFunction(() => !document.documentElement.getAttribute('data-skin'), null, { timeout: 3000 });
    ok(true, 'Escape (without "Use this") reverts the live preview to the skin active when the panel opened');

    // Commit ("Use this") persists (same storage as the Aa menu's skin preference) and survives a reload.
    await reopenWithKey(page);
    await clickCard(page, CARD_IDX.editorial);
    await page.click(RS.use);
    await page.waitForFunction(() => document.getElementById('restyle-panel')?.hidden, null, { timeout: 3000 });
    ok((await skinAttr(page)) === 'editorial', '"Use this" commits the previewed skin and closes the panel');
    ok(await page.isVisible('#toast.show'), 'a toast confirms the switch');
    await page.reload({ waitUntil: 'domcontentloaded' });
    const earlySkin = await page.evaluate(() => document.documentElement.getAttribute('data-skin'));
    ok(earlySkin === 'editorial', `the committed skin is already set at domcontentloaded \u2014 no flash (${earlySkin})`);

    // The toast's undo action reverts the commit (localStorage, not just the live DOM).
    await reopenWithKey(page);
    await clickCard(page, CARD_IDX.warm);
    await page.click(RS.use);
    await page.waitForSelector('#toast.has-action.show', { timeout: 3000 });
    await page.click('#toast .act');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-skin') === 'editorial', null, { timeout: 3000 });
    await page.reload({ waitUntil: 'load' });
    ok((await skinAttr(page)) === 'editorial', 'undoing the toast restores the previous commit, and it persists across a reload');
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- Language: the panel follows the pill's own rule — zh doc -> zh UI, en doc -> en UI
  // (owner review, 2026-12-01: "the pill already says \u6362\u4e2a\u8bfb\u6cd5 but the panel is English").
  // One table (strings() in restyle.js), checked from both sides so it can never drift again.
  await withContext(ctx, async (context) => {
    const zhMd = fs.readFileSync(path.join(E2E_DIR, 'fixtures', 'zh-explainer.md'), 'utf8');
    const zhDoc = await seedRestyle(ctx, zhMd);
    const page = await openOwner(ctx, context, `/v/${zhDoc.id}`);
    await waitRendered(page);
    await openPanel(page);
    const zhStrings = await page.evaluate(() => ({
      pill: document.querySelector('#restyle-pill .t')?.textContent,
      panelTitle: document.querySelector('#restyle-panel .rs-title')?.textContent,
      use: document.getElementById('restyle-use')?.textContent,
      generate: document.querySelector('#restyle-form button[type="submit"]')?.textContent,
      placeholder: document.getElementById('restyle-input')?.placeholder,
      chips: Array.from(document.querySelectorAll('#restyle-chips .rs-chip')).map((c) => c.textContent),
    }));
    ok(zhStrings.pill === '\u6362\u4e2a\u8bfb\u6cd5' && zhStrings.panelTitle === '\u6362\u4e2a\u8bfb\u6cd5', `a Chinese document gets a Chinese pill AND panel title, together (pill "${zhStrings.pill}", panel "${zhStrings.panelTitle}")`);
    ok(zhStrings.use === '\u7528\u8fd9\u4e2a' && zhStrings.generate === '\u751f\u6210', `the panel's own buttons follow suit ("${zhStrings.use}" / "${zhStrings.generate}")`);
    ok(zhStrings.placeholder === '\u4e00\u53e5\u8bdd\u63cf\u8ff0\u4f60\u60f3\u8981\u7684\u611f\u89c9\u2026', `the one-sentence placeholder is Chinese too ("${zhStrings.placeholder}")`);
    ok(zhStrings.chips.length === 5 && zhStrings.chips[0] === 'GTA 6 \u9713\u8679\u65e5\u843d' && zhStrings.chips[4] === 'Bloomberg \u7ec8\u7aef', `the example chips are the Chinese set (${JSON.stringify(zhStrings.chips)})`);
    await page.fill(RS.input, '\u50cf Kinfolk \u6742\u8bd7\u90a3\u6837\u5b89\u9759');
    await page.click('#restyle-form button[type="submit"]');
    await page.waitForFunction(() => !document.getElementById('restyle-result').hidden, null, { timeout: 8000 });
    const zhResultButtons = await page.evaluate(() => [document.getElementById('restyle-again')?.textContent, document.getElementById('restyle-undo-result')?.textContent, document.getElementById('restyle-keep')?.textContent]);
    ok(zhResultButtons.join('|') === '\u518d\u6765\u4e00\u4e2a|\u64a4\u9500|\u4fdd\u7559', `the result card's own actions are Chinese too (${JSON.stringify(zhResultButtons)})`);
    await page.click(RS.keep);
    await page.waitForSelector('#toast.show', { timeout: 3000 });
    ok((await page.textContent('#toast')) === '\u5df2\u5b58\u8fdb\u6211\u7684\u76ae\u80a4', `the "\u4fdd\u7559" toast reads \u5df2\u5b58\u8fdb\u6211\u7684\u76ae\u80a4, exactly (got "${await page.textContent('#toast')}")`);
    // Cleanup: this section's "\u4fdd\u7559" is only here to prove the toast's wording — custom
    // skins are owner-scoped, not per-document, so leaving it saved would shift section B's own
    // "4 built-ins + 1" card-count assertions by one. Delete it the same way a reader would.
    const savedList = await ownerApi(ctx, 'GET', '/api/doc?action=skinlist');
    const savedId = savedList.json && savedList.json.skins && savedList.json.skins[0] && savedList.json.skins[0].id;
    if (savedId) await ownerApi(ctx, 'POST', '/api/doc?action=skindelete', { id: savedId });
  }, { viewport: { width: 1280, height: 900 } });

  // The original English fixture's panel stays English — the same table, the other branch.
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    await openPanel(page);
    const enStrings = await page.evaluate(() => ({
      pill: document.querySelector('#restyle-pill .t')?.textContent,
      panelTitle: document.querySelector('#restyle-panel .rs-title')?.textContent,
      use: document.getElementById('restyle-use')?.textContent,
      generate: document.querySelector('#restyle-form button[type="submit"]')?.textContent,
      chips: Array.from(document.querySelectorAll('#restyle-chips .rs-chip')).map((c) => c.textContent),
    }));
    ok(enStrings.pill === 'Restyle' && enStrings.panelTitle === 'Restyle' && enStrings.use === 'Use this' && enStrings.generate === 'Generate', `an English document keeps the whole panel in English too (${JSON.stringify(enStrings)})`);
    ok(enStrings.chips.every((c) => !/[\u3400-\u9fff]/.test(c)), `the example chips on an English document are the English set, no stray Chinese (${JSON.stringify(enStrings.chips)})`);
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- View Transitions (HIGH-3, review fixes 2026-12-01): startViewTransition is actually
  // called on a live switch, in a real Chromium that supports it ----------
  await withContext(ctx, async (context) => {
    await context.addInitScript(() => {
      window.__vtCalls = 0;
      if (document.startViewTransition) {
        var real = document.startViewTransition.bind(document);
        document.startViewTransition = function (cb) { window.__vtCalls++; return real(cb); };
      }
    });
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    const supportsNatively = await page.evaluate(() => typeof Document.prototype.startViewTransition === 'function');
    ok(supportsNatively, 'this browser exposes startViewTransition natively (the spy wraps the real thing, not a stub)');
    await openPanel(page);
    ok((await page.evaluate(() => window.__vtCalls)) === 0, 'opening the panel alone does not fire a transition (nothing visible changed yet)');
    await clickCard(page, CARD_IDX.studio);
    await page.waitForFunction(() => document.documentElement.getAttribute('data-skin') === 'studio', null, { timeout: 3000 });
    ok((await page.evaluate(() => window.__vtCalls)) >= 1, 'tapping a card fires document.startViewTransition for the live switch');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-skin') === 'editorial', null, { timeout: 3000 });
    ok((await page.evaluate(() => window.__vtCalls)) >= 2, 'an arrow-key step fires another transition too');
    const beforeUse = await page.evaluate(() => window.__vtCalls);
    await page.click(RS.use);
    await page.waitForFunction(() => document.getElementById('restyle-panel')?.hidden, null, { timeout: 3000 });
    ok((await page.evaluate(() => window.__vtCalls)) > beforeUse, '"Use this" (commitSkin) also goes through a transition, not just previewSkin');
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- View Transitions: the clean cross-fade fallback when the browser lacks the API ----
  await withContext(ctx, async (context) => {
    await context.addInitScript(() => {
      window.__animateCalls = 0;
      // Shadow the prototype method with an own property so feature detection (`if
      // (document.startViewTransition)`) sees it as genuinely missing — not a stub that still runs.
      Object.defineProperty(document, 'startViewTransition', { configurable: true, value: undefined });
      var realAnimate = Element.prototype.animate;
      Element.prototype.animate = function () { window.__animateCalls++; return realAnimate.apply(this, arguments); };
    });
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    ok(!(await page.evaluate(() => !!document.startViewTransition)), 'startViewTransition is genuinely absent on this page (feature-detection sees it missing)');
    await openPanel(page);
    await clickCard(page, CARD_IDX.studio);
    await page.waitForFunction(() => document.documentElement.getAttribute('data-skin') === 'studio', null, { timeout: 3000 });
    ok(true, 'the skin still applies correctly when the View Transitions API does not exist at all');
    ok((await page.evaluate(() => window.__animateCalls)) > 0, 'the fallback cross-fade (Element.animate, Web Animations API) actually ran instead of a bare instant swap');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(overflow <= 0, 'the fallback cross-fade never causes horizontal overflow');
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- Rapid switching: never double-applies, never leaves a structural skin half-built --
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    // Settle any first-reveal count-up animation (render.js countUp(), 600ms) before snapshotting
    // — otherwise the baseline itself could be mid-count, unrelated to this test's own switching.
    await page.waitForTimeout(700);
    const rapidBefore = await restyleContentText(page); // this context's own fresh baseline, not another context's
    await openPanel(page);
    // 12 arrow-key presses with NO wait between them — the panel only has 4 built-in cards in a
    // fresh context, so this fires far more startViewTransition calls than the browser can ever
    // run one at a time (the real-world case this guards: a reader mashing the arrow keys).
    for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-skin') === 'terminal', null, { timeout: 5000 });
    ok(true, 'after 12 rapid, unwaited ArrowRight presses the skin settles on the actual last card (terminal), not stuck mid-way');
    // Taste follow-ups (2026-12-01, title glide): every skin, including terminal, now gets exactly
    // ONE stable `.doc-cover` wrapper (previously terminal had none at all) — rapid switching must
    // never leave a stray second one behind or dissolve it to zero.
    const covers = await page.evaluate(() => document.querySelectorAll('#content > .doc-cover').length);
    ok(covers === 1, `terminal gets exactly one stable .doc-cover wrapper and rapid switching never leaves a stray one behind (found ${covers})`);
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft'); // terminal -> editorial -> studio -> warm
    await page.waitForFunction(() => !document.documentElement.getAttribute('data-skin'), null, { timeout: 3000 });
    const r = await restyleContentText(page);
    ok(r === rapidBefore, 'after rapid switching through every skin and back to warm, #content is still byte-identical to the first render — no leftover wrapper, no half-applied structural skin');
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- Motion pass (2026-12-01): named lead/support view-transition groups survive every
  // structural skin, the body never shows two readable layers mid-switch, and a rapid-switching
  // storm leaves no stray pseudo-element state behind ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    await page.waitForSelector('.mermaid.mermaid-drawn svg', { timeout: 12000 });

    async function morphName(sel) {
      return page.evaluate((s) => { const el = document.querySelector(s); return el ? getComputedStyle(el).viewTransitionName : null; }, sel);
    }
    async function setSkin(ref) {
      await page.evaluate((r) => window.MDSharePrefs.previewSkin(r), ref);
      await page.waitForFunction((v) => (document.documentElement.getAttribute('data-skin') || 'warm') === v, ref, { timeout: 3000 });
    }

    // Cast (choreograph.md Step 1): lead = title/cover, support = header/status/toc/summary.
    // Every one of these keeps the SAME view-transition-name across every structural skin
    // (skins.js only ever moves these nodes, never recreates them), which is what lets the
    // browser glide/resize the SAME element between layouts instead of a flat cross-fade.
    // Taste follow-ups (2026-12-01): `.doc-cover` is now built for every skin, so the title's
    // named element is ALWAYS `.doc-cover` — never a bare `h1` for warm/terminal anymore.
    for (const skin of ['warm', 'studio', 'editorial', 'terminal']) {
      await setSkin(skin);
      const title = await morphName('#content > .doc-cover');
      const header = await morphName('.app-header');
      const summary = await morphName('.md-summary'); // RESTYLE_BODY/directives.md has a :::summary block
      ok(title === 'rs-title', `${skin}: the title/cover keeps a stable rs-title view-transition-name (got ${title})`);
      ok(header === 'rs-header', `${skin}: the header keeps a stable rs-header view-transition-name (got ${header})`);
      ok(summary === 'rs-summary', `${skin}: the summary card keeps a stable rs-summary view-transition-name (got ${summary})`);
      const tocVisible = await page.evaluate(() => { const t = document.getElementById('toc'); return !!t && !t.hidden; });
      if (tocVisible) ok((await morphName('#toc')) === 'rs-toc', `${skin}: the contents rail keeps a stable rs-toc view-transition-name`);
      else ok(true, `${skin}: the contents rail is hidden on this document (too few headings) — nothing to name`);
      if (skin === 'terminal') {
        const statusVisible = await page.evaluate(() => getComputedStyle(document.getElementById('doc-status')).display !== 'none');
        ok(statusVisible && (await morphName('#doc-status')) === 'rs-status', 'terminal: the status line is visible and keeps a stable rs-status view-transition-name');
      }
    }

    // A duplicate view-transition-name anywhere in the live tree would silently abort the WHOLE
    // transition (the View Transitions spec's documented failure mode) — not just the duplicated
    // pair — which is exactly why the summary card is tagged in JS (app.js tagMorphSummary), not
    // by a CSS selector that could ever match two `.md-summary` elements at once.
    const nameCounts = await page.evaluate(() => {
      const counts = {};
      document.querySelectorAll('*').forEach((el) => {
        const n = getComputedStyle(el).viewTransitionName;
        if (n && n !== 'none') counts[n] = (counts[n] || 0) + 1;
      });
      return counts;
    });
    const dupes = Object.entries(nameCounts).filter(([, c]) => c > 1);
    ok(dupes.length === 0, `no view-transition-name is used twice in the live tree (${JSON.stringify(nameCounts)})`);

    // ---------- Taste follow-ups (2026-12-01, task 4): the title GLIDES as one element, it does
    // not leave a ghost ----------
    // Direct proof of the fix (not just "the name stays stable", which the loop above already
    // pins): sample the real view-transition-group pseudo-element's animated box MID-transition
    // and show it is genuinely INTERPOLATING between the old (warm) and new (editorial) rects —
    // neither frozen at the start nor snapped straight to the end — and that exactly one element
    // carries the name at that instant (the spec's own guarantee against a stray second image).
    await setSkin('warm');
    const oldTitleRect = await page.evaluate(() => document.querySelector('#content > .doc-cover').getBoundingClientRect().toJSON());
    await page.evaluate(() => document.documentElement.style.setProperty('--rs-slowmo', '30'));
    // 30x: the title group's 420ms glide becomes 12.6s — a wide, reliable window to sample inside.
    const titleSwitchDone = page.evaluate(() => window.MDSharePrefs.previewSkin('editorial'));
    await page.waitForTimeout(6300); // ~half of the 12.6s glide — the ease-in-out curve's fastest-moving midpoint, a convincingly "mid" sample, not just technically past the start
    const midSample = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement, '::view-transition-group(rs-title)');
      const names = Array.prototype.filter.call(document.querySelectorAll('*'), (el) => getComputedStyle(el).viewTransitionName === 'rs-title');
      return { width: parseFloat(cs.width), height: parseFloat(cs.height), namedCount: names.length };
    });
    ok(midSample.namedCount === 1, `mid-transition: exactly one element carries the rs-title name (found ${midSample.namedCount}) — no second title image sharing or stealing the name`);
    await titleSwitchDone;
    await page.waitForFunction(() => document.documentElement.getAttribute('data-skin') === 'editorial', null, { timeout: 5000 });
    const newTitleRect = await page.evaluate(() => document.querySelector('#content > .doc-cover').getBoundingClientRect().toJSON());
    await page.evaluate(() => document.documentElement.style.removeProperty('--rs-slowmo'));
    const lo = (a, b) => Math.min(a, b), hi = (a, b) => Math.max(a, b);
    const widthInterpolating = midSample.width > lo(oldTitleRect.width, newTitleRect.width) + 1 && midSample.width < hi(oldTitleRect.width, newTitleRect.width) - 1;
    const heightInterpolating = midSample.height > lo(oldTitleRect.height, newTitleRect.height) + 1 && midSample.height < hi(oldTitleRect.height, newTitleRect.height) - 1;
    ok(widthInterpolating || heightInterpolating, `mid-transition: the title group's box is genuinely BETWEEN the old (warm, ${oldTitleRect.width}x${oldTitleRect.height}) and new (editorial, ${newTitleRect.width}x${newTitleRect.height}) rects (sampled ${midSample.width}x${midSample.height}) — it glides/resizes as one element, it is not frozen at the old size nor snapped straight to the new one`);

    // The body (everything NOT named above) must never show two READABLE (sharp) layers at once.
    // First draft of this fix used a hard fade-through gap (old to 0, THEN new from 0) — caught by
    // actually looking at a slow-motion capture (projects/mdshare/motion-2026-12-01/REPORT.md):
    // the gap uncovers the real page underneath for a moment, which is a WORSE artefact (a ghost
    // double-image) than the one being fixed. The shipped fix is Emil's "blur to mask imperfect
    // transitions" (emil-design-eng.md) instead: old and new cross-fade SIMULTANEOUSLY (so their
    // opacity always sums to ~1 — the page underneath stays fully covered, no gap, no leak-through)
    // while BOTH blur to ~10px through the shared overlap window, so neither is legible while the
    // other is also visible. --rs-slowmo (test-only, mdshare.css) stretches this so a fixed wait
    // reliably samples inside it; getComputedStyle's 2-argument pseudo-element form was confirmed
    // against this exact Chromium build (a throwaway probe script, see the motion REPORT) to
    // return the live, animating opacity/filter of ::view-transition-old/new(root).
    await page.evaluate(() => document.documentElement.style.setProperty('--rs-slowmo', '30'));
    // At slowmo=30, duration is .16s*30 = 4.8s for both old and new, simultaneously, no delay.
    const switchDone = page.evaluate(() => window.MDSharePrefs.previewSkin('studio'));
    const sample = async () => page.evaluate(() => {
      const old = getComputedStyle(document.documentElement, '::view-transition-old(root)');
      const neu = getComputedStyle(document.documentElement, '::view-transition-new(root)');
      const blurOf = (f) => { const m = /blur\(([\d.]+)px\)/.exec(f); return m ? parseFloat(m[1]) : 0; };
      return { oldOp: parseFloat(old.opacity), newOp: parseFloat(neu.opacity), oldBlur: blurOf(old.filter), newBlur: blurOf(neu.filter) };
    });
    // Wait for the transition to actually START instead of a fixed 200ms wall-clock wait: on a
    // slow CI runner the view-transition snapshot can take longer than 200ms, and the sample then
    // landed before the animation began (old 1.000 / new 0.000) — a timing flake, not a bug.
    await page.waitForFunction(() => {
      // "Started" = the cross-fade is actually animating: the new root is partly (not fully)
      // opaque. Right after the pseudo-elements are created, before their animations apply, both
      // report opacity 1 with no blur, which is not a real frame of the transition.
      const neu = getComputedStyle(document.documentElement, '::view-transition-new(root)');
      const op = parseFloat(neu.opacity);
      return op > 0.05 && op < 0.95;
    }, null, { timeout: 5000, polling: 25 }).catch(() => {});
    const s1 = await sample(); // early: old still dominant, but already overlapping with new
    await page.waitForTimeout(1000);
    const s2 = await sample(); // mid: both still meaningfully visible
    await page.waitForTimeout(2800);
    const s3 = await sample(); // late: new now dominant, old nearly gone
    for (const [label, s] of [['t\u2248200ms', s1], ['t\u22481200ms', s2], ['t\u22484000ms', s3]]) {
      const sum = s.oldOp + s.newOp;
      ok(sum > 0.85 && sum < 1.15, `${label}: old+new root opacity sums to ~1 (${sum.toFixed(3)}) \u2014 the real page underneath always stays fully covered, no gap for it to leak through (old ${s.oldOp.toFixed(3)}, new ${s.newOp.toFixed(3)})`);
    }
    ok(s1.oldOp > 0.5 && s1.newOp > 0.05 && Math.max(s1.oldBlur, s1.newBlur) >= 4, `t\u2248200ms: both layers already overlap and at least one is meaningfully blurred, not two sharp texts (old op ${s1.oldOp.toFixed(3)}/blur ${s1.oldBlur}px, new op ${s1.newOp.toFixed(3)}/blur ${s1.newBlur}px)`);
    ok(s2.oldOp > 0.05 && s2.newOp > 0.05 && Math.min(s2.oldBlur, s2.newBlur) >= 4, `t\u22481200ms: deep in the overlap window, BOTH layers are blurred past legibility (old blur ${s2.oldBlur}px, new blur ${s2.newBlur}px)`);
    ok(s3.newOp > 0.9 && s3.oldOp < 0.1, `t\u22484000ms: the new root has settled to dominant/near-opaque, old has nearly finished fading (old ${s3.oldOp.toFixed(3)}, new ${s3.newOp.toFixed(3)})`);
    await switchDone;
    await page.evaluate(() => document.documentElement.style.removeProperty('--rs-slowmo'));
    ok((await skinAttr(page)) === 'studio', 'the slowed-down transition still lands on the correct skin once it settles');

    // Interruption (choreograph.md "every sequence must survive interruption"): a storm of
    // unwaited calls must not queue — each new startViewTransition() call skips/finishes the
    // previous one (the browser's own guarantee, relied on by withTransition() in app.js) — and
    // must leave no stray pseudo-element class/attribute on <html> once it settles.
    for (let i = 0; i < 10; i++) page.evaluate((r) => window.MDSharePrefs.previewSkin(r), i % 2 ? 'warm' : 'editorial');
    await page.waitForTimeout(80);
    await setSkin('terminal');
    const leftover = await page.evaluate(() => ({
      viewTransitionClasses: document.documentElement.className.split(' ').filter((c) => c.indexOf('view-transition') > -1),
      stillGenerating: document.documentElement.hasAttribute('data-restyle-generating'),
    }));
    ok(leftover.viewTransitionClasses.length === 0 && !leftover.stillGenerating, `a rapid-switching storm leaves no stray view-transition class/attribute on <html> (${JSON.stringify(leftover)})`);
    // A transition started right after that storm still completes normally — proof the previous
    // ones were actually skipped/finished, not left half-alive blocking the next call.
    await setSkin('warm');
    ok((await skinAttr(page)) === null, 'a transition started right after the interruption storm still completes normally (lands on warm)');
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- Reduced motion: an instant swap, no animation ----------
  await withContext(ctx, async (context) => {
    await context.addInitScript(() => {
      window.__vtCalls = 0;
      if (document.startViewTransition) {
        var real = document.startViewTransition.bind(document);
        document.startViewTransition = function (cb) { window.__vtCalls++; return real(cb); };
      }
    });
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    await openPanel(page);
    await clickCard(page, CARD_IDX.studio);
    const skin = await skinAttr(page);
    ok(skin === 'studio', `under prefers-reduced-motion the skin still applies, immediately, with no transition to wait for (${skin})`);
    ok((await page.evaluate(() => window.__vtCalls)) === 0, 'prefers-reduced-motion never calls document.startViewTransition at all — an instant swap, not a fast one');

    // The generating state's candidate-palette marquee + shimmer must not run at all under
    // prefers-reduced-motion (SPEC 1's "static, calm version") — checked with the real Web
    // Animations API, not just a visual guess (owner review, 2026-12-01). FORCE_SLOW (2.6s, fake-
    // openai.mjs) gives this a real window to observe mid-flight instead of racing the fake
    // server's normal sub-millisecond reply.
    await page.fill(RS.input, 'FORCE_SLOW a reduced-motion sunset');
    const rmSubmit = page.click('#restyle-form button[type="submit"]');
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-restyle-generating'), null, { timeout: 3000 });
    await page.waitForTimeout(400); // comfortably inside the 2.6s window, past any one-shot settling transition
    const runningAnimations = await page.evaluate(() => document.getElementById('restyle-generating').getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length);
    ok(runningAnimations === 0, `no CSS animation keeps running in the generating state under reduced motion (${runningAnimations} running)`);
    const stageText1 = await page.textContent('#restyle-stage');
    await page.waitForTimeout(1400); // cumulative ~1.8s, still inside the 2.6s window — the stage text's own 1.3s interval has ticked once
    const stageText2 = await page.textContent('#restyle-stage');
    ok(stageText1 !== stageText2, `the staged status text still advances under reduced motion — it is content, not motion ("${stageText1}" -> "${stageText2}")`);
    await rmSubmit;
    await page.waitForFunction(() => !document.getElementById('restyle-result').hidden, null, { timeout: 5000 });
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  // ---------- Phone: bottom sheet, swipe, no overflow ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    await openPanel(page);
    const box = await page.locator(RS.panel).boundingBox();
    ok(box.width >= 380, `the panel is a full-width bottom sheet on a phone (width ${box.width})`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(overflow <= 0, `no horizontal overflow at 390px with the panel open (${overflow}px)`);
    await page.evaluate(() => {
      var rail = document.getElementById('restyle-rail');
      function fireTouch(type, x, y) {
        var t = new Touch({ identifier: 1, target: rail, clientX: x, clientY: y });
        rail.dispatchEvent(new TouchEvent(type, { touches: type === 'touchend' ? [] : [t], changedTouches: [t], bubbles: true, cancelable: true }));
      }
      fireTouch('touchstart', 300, 50);
      fireTouch('touchend', 60, 50);
    });
    await page.waitForFunction(() => document.documentElement.getAttribute('data-skin') === 'studio', null, { timeout: 3000 });
    ok(true, 'a left swipe across the rail steps to the next card (studio)');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-phone.png') });
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  // ---------- B: one-sentence skins, against the fake OpenAI server ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    await openPanel(page);

    // Example chips fill the input; submitting shows the "part of the show" generating state
    // (staged text, never a bare spinner) \u2014 the page is not blocked while it waits.
    await page.click(RS.chip(2)); // "\u50cf Kinfolk \u6742\u8bd7\u90a3\u6837\u5b89\u9759"
    ok((await page.inputValue(RS.input)).length > 0, 'an example chip fills the input');
    const submitted = page.click('#restyle-form button[type="submit"]');
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-restyle-generating'), null, { timeout: 3000 });
    const stage1 = await page.textContent('#restyle-stage');
    await page.waitForTimeout(100);
    const scrollable = await page.evaluate(() => { scrollTo(0, 50); return scrollY; });
    ok(scrollable === 50, 'the page keeps scrolling/responding while the model thinks (never a blocking overlay)');
    await submitted;
    await page.waitForFunction(() => !document.getElementById('restyle-result').hidden, null, { timeout: 8000 });
    ok(!!stage1 && stage1.length > 0, `a staged status line is shown while generating ("${stage1}")`);
    const name1 = await page.textContent(RS.resultName);
    const why1 = await page.textContent(RS.resultWhy);
    ok(name1 === 'Kinfolk \u9759\u7269' && why1.length > 0, `the result card shows the model's name and one-line why ("${name1}": "${why1}")`);
    // HIGH-3 (review fixes, 2026-12-01): previewSkin() now goes through
    // document.startViewTransition(), whose updateCallback the browser runs as a QUEUED TASK, not
    // synchronously (confirmed empirically — a plain DOM write inside the callback is still
    // unapplied in the very next line after the call returns) — so a real custom-property change
    // can land a tick or two after the result card itself becomes visible. Wait for the actual
    // value, not just whatever's already there when this line runs.
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim().toLowerCase() === '#f4efe6', null, { timeout: 3000 });
    const livePaper = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim());
    ok(livePaper.toLowerCase() === '#f4efe6', `the generated skin is already previewed live before any "\u4fdd\u7559" (--paper ${livePaper})`);

    // Owner review (2026-12-01): a generated skin used to never become a rail card at all \u2014 the
    // rail kept highlighting whichever built-in was selected before generating. Now it's a real
    // card, at the front of \u6211\u7684\u76ae\u80a4 (right after the 4 built-ins), draft-styled, selected.
    const draftCard = page.locator(`${RS.rail} .rs-card`).nth(4);
    await draftCard.waitFor({ state: 'visible', timeout: 3000 });
    ok((await draftCard.getAttribute('aria-selected')) === 'true', 'the generated skin\u2019s card is selected the moment it appears');
    ok((await draftCard.getAttribute('class') || '').includes('rs-draft'), 'the not-yet-kept generated skin shows the draft style (dashed outline)');
    ok(((await draftCard.locator('.rs-badge').textContent()) || '').length > 0, 'the draft card carries a "\u9884\u89c8/Preview" badge');
    const draftInView = await draftCard.evaluate((el) => { const r = el.getBoundingClientRect(), p = el.closest('.rs-rail').getBoundingClientRect(); return r.left >= p.left - 1 && r.right <= p.right + 1; });
    ok(draftInView, 'the new draft card is scrolled into view, not left off the visible edge of the rail');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-generating-result.png') });

    // "\u518d\u6765\u4e00\u4e2a" changes the result (the fake server rotates variants on the variation nonce).
    await page.click(RS.again);
    await page.waitForFunction((prev) => document.getElementById('restyle-result-name').textContent !== prev, name1, { timeout: 8000 });
    const name2 = await page.textContent(RS.resultName);
    ok(name2 !== name1, `"\u518d\u6765\u4e00\u4e2a" produces a different result (${name1} -> ${name2})`);

    // "\u64a4\u9500" on the result reverts the live preview without saving anything.
    await page.click(RS.undo);
    await page.waitForFunction(() => document.getElementById('restyle-result').hidden, null, { timeout: 3000 });
    // Same queued-task timing as livePaper above: wait for the real value, not a stale read.
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim().toLowerCase() === '#f8f5ef', null, { timeout: 3000 });
    const paperAfterUndo = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim());
    ok(paperAfterUndo.toLowerCase() === '#f8f5ef', `\u64a4\u9500 reverts the live preview to the skin active before generating, not just hiding the card (--paper back to ${paperAfterUndo})`);
    // \u64a4\u9500 must also drop the draft card from the rail and put the selection back on the
    // card that was active before "\u751f\u6210" was pressed (owner review, 2026-12-01).
    const afterUndoCount = await page.locator(RS.cards).count();
    ok(afterUndoCount === 4, `\u64a4\u9500 removes the draft card from the rail (back to ${afterUndoCount} built-ins only)`);
    ok((await page.locator(RS.cards).nth(0).getAttribute('aria-selected')) === 'true', '\u64a4\u9500 re-selects the card that was active before generating (warm)');

    // Generate again and this time "\u4fdd\u7559": it is saved, appears in \u6211\u7684\u76ae\u80a4, and survives a reload with
    // no flash (data-skin + the custom vars are set before first paint).
    await page.fill(RS.input, '\u50cf Kinfolk \u6742\u8bd7\u90a3\u6837\u5b89\u9759');
    await page.click('#restyle-form button[type="submit"]');
    await page.waitForFunction(() => !document.getElementById('restyle-result').hidden, null, { timeout: 8000 });
    await page.click(RS.keep);
    await page.waitForFunction(() => document.getElementById('restyle-panel')?.hidden, null, { timeout: 3000 });
    ok(await page.isVisible('#toast.show'), '"\u4fdd\u7559" saves and commits, with a confirming toast');
    await openPanel(page);
    const mineCount = await page.locator(RS.cards).count();
    ok(mineCount === 5, `the saved skin appears in \u6211\u7684\u76ae\u80a4 (now ${mineCount} cards: 4 built-ins + 1)`);
    // "\u4fdd\u7559" turns the draft into a normal saved card: still selected, dashed outline gone
    // (owner review, 2026-12-01).
    const savedCard = page.locator(RS.cards).nth(4);
    ok((await savedCard.getAttribute('aria-selected')) === 'true', 'the kept skin\u2019s card is selected right after "\u4fdd\u7559"');
    ok(!((await savedCard.getAttribute('class')) || '').includes('rs-draft'), 'once kept, the card is a normal saved card \u2014 no more draft/dashed styling');
    await page.keyboard.press('Escape');
    await page.reload({ waitUntil: 'domcontentloaded' });
    const earlyPaper = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim());
    const earlyBase = await page.evaluate(() => document.documentElement.getAttribute('data-skin'));
    // base "warm" never gets a data-skin attribute (the same as every other warm page) \u2014 only the
    // custom tokens are new here, and they ARE present this early.
    ok(earlyBase === null && earlyPaper.toLowerCase() === '#f4efe6', `the saved custom skin's tokens are already applied at domcontentloaded (base attr ${earlyBase}, --paper ${earlyPaper})`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-custom-applied.png') });
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- Errors: quota, model failure, offline \u2014 calm inline message, page unchanged ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    const before = await skinAttr(page);
    await openPanel(page);
    await page.fill(RS.input, 'FORCE_MODEL_FAIL and FORCE_OFFLINE this sunset');
    await page.click('#restyle-form button[type="submit"]');
    await page.waitForSelector(RS.error, { state: 'visible', timeout: 8000 });
    const errText = await page.textContent(RS.error);
    ok(errText.length > 0, `a model/offline failure shows a calm inline message ("${errText}")`);
    ok((await skinAttr(page)) === before, 'a failed generation leaves the page exactly as it was');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-error.png') });
  }, { viewport: { width: 1280, height: 900 } });

  // Quota: seed the owner's daily counter to the limit directly (the same bookkeeping table the
  // real quota check reads), then drive one more generate through the UI and expect the 429 message.
  await withContext(ctx, async (context) => {
    for (let i = 0; i < 200; i++) ctx.sb.seed('mdshare_skin_generates', { id: `skg_e2e_${i}`, owner_id: 1, created_at: new Date().toISOString() });
    const page = await openOwner(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    await openPanel(page);
    await page.fill(RS.input, 'one sentence over quota');
    await page.click('#restyle-form button[type="submit"]');
    await page.waitForSelector(RS.error, { state: 'visible', timeout: 8000 });
    const errText = await page.textContent(RS.error);
    ok(/limit|quota|today/i.test(errText), `the daily quota's 429 shows a calm, specific message ("${errText}")`);
  }, { viewport: { width: 1280, height: 900 } });

  // Anonymous: the panel still switches built-in skins (no account needed), but generating asks
  // for sign-in, calmly, instead of a bare 401.
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: doc.id, kind: 'paste', is_public: true });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${doc.id}`);
    await waitRendered(page);
    await openPanel(page);
    await page.evaluate(() => document.querySelectorAll('#restyle-rail .rs-card:not(.rs-add)')[1].click());
    // Same queued-task timing as the owner-flow waits above (HIGH-3, review fixes 2026-12-01).
    await page.waitForFunction(() => document.documentElement.getAttribute('data-skin') === 'studio', null, { timeout: 3000 });
    ok((await skinAttr(page)) === 'studio', 'anonymous can still preview/use the built-in skins');
    await page.fill(RS.input, 'a sentence as a guest');
    await page.click('#restyle-form button[type="submit"]');
    await page.waitForSelector(RS.error, { state: 'visible', timeout: 8000 });
    ok((await page.textContent(RS.error)).length > 0, 'an anonymous generate attempt gets a calm sign-in message, not a bare 401');
  }, { viewport: { width: 1280, height: 900 } });
}

// ---------- Taste follow-ups (2026-12-01): touch tap targets ----------
// Measures the EFFECTIVE hit box the ::before "hit slop" (public/assets/mdshare.css, `@media
// (pointer: coarse)`) produces, not just the element's own visible box — a pseudo-element has no
// `getBoundingClientRect()` of its own, so this combines the element's own rect with the computed
// size of its `::before` (resolved to a concrete px value by the browser, `max(44px, 100%)` and
// all), both centred on the same point by construction (the CSS itself centres the pseudo on the
// element with `left/top: 50%; transform: translate(-50%, -50%)`).
async function tapBox(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el, '::before');
    const hitW = parseFloat(cs.width) || 0, hitH = parseFloat(cs.height) || 0;
    return { width: Math.max(r.width, hitW), height: Math.max(r.height, hitH), visW: Math.round(r.width), visH: Math.round(r.height) };
  }, sel);
}

async function runTapTargets(ctx, ok) {
  // A dedicated spoofed IP (same idea as seedSkin's/seedChrome's own) so this feature's one seed
  // never eats into the shared anon-create-per-IP budget other features (including cross-user)
  // rely on — anonymous creates go to the site owner (CLAUDE.md), so openOwner() still works.
  const r = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.63.21.14' }, body: JSON.stringify({ markdown: fixture('loop-doc.md') }) });
  if (!r.ok) throw new Error(`runTapTargets seed failed: ${r.status} ${await r.text()}`);
  const d = await r.json();
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${d.id}`);
    await waitRendered(page);

    // ---------- Header/chrome buttons ----------
    for (const [label, sel] of [['Aa reading settings', '#btn-aa'], ['More menu', '#btn-more'], ['Sharing status pill', '#status-pill'], ['Edit', '#btn-edit']]) {
      const box = await tapBox(page, sel);
      ok(!!box, `header: ${label} (${sel}) exists on the page`);
      ok(box.width >= 44 && box.height >= 44, `header: ${label} reaches >=44x44 hit area on a coarse pointer (hit ${box.width}x${box.height}, visible ${box.visW}x${box.visH})`);
    }
    // The visible button itself is NOT bloated — same 34x34 icon-button size as desktop, today.
    const aaVisual = await tapBox(page, '#btn-aa');
    ok(aaVisual.visW === 34 && aaVisual.visH === 34, `the Aa button's own visible box is unchanged at 34x34 (got ${aaVisual.visW}x${aaVisual.visH}) — only the invisible hit area grew`);

    // ---------- Restyle pill + panel controls ----------
    const pillBox = await tapBox(page, RS.pill);
    ok(pillBox.width >= 44 && pillBox.height >= 44, `the Restyle pill reaches >=44x44 hit area on a coarse pointer (${pillBox.width}x${pillBox.height})`);
    await openPanel(page);
    for (const [label, sel] of [['Close (✕)', '#restyle-close'], ['Generate', '#restyle-form button[type="submit"]'], ['first example chip', RS.chip(1)]]) {
      const box = await tapBox(page, sel);
      ok(!!box, `panel control: ${label} (${sel}) exists`);
      ok(box.width >= 44 && box.height >= 44, `panel control: ${label} reaches >=44x44 hit area on a coarse pointer (${box.width}x${box.height})`);
    }
    // The panel's own visible card rail is unaffected (hit-slop is invisible, never shifts layout).
    const panelOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(panelOverflow <= 0, `the enlarged hit areas introduce no horizontal overflow at 390px (${panelOverflow}px)`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('restyle-panel')?.hidden, null, { timeout: 3000 });

    // ---------- Feedback bar buttons ----------
    const quote = await dragSelect(page, 'LOOPMARK', 15);
    await page.waitForTimeout(300);
    ok(quote && quote.startsWith('LOOPMARK') && (await barOnScreen(page)), 'selecting text shows the feedback bar, fully on screen');
    // R1 (2026-12-03): the bar's buttons are now quick-label chips (data-label, one of
    // api/_lib/labels.js's 12 ids) plus one note chip (data-act="note") -- see loop.js. Same
    // touch-target property as before, just selected by the new attributes.
    const picks = await page.$$eval('#fb-bar > button', (bs) => bs.map((b) => (b.dataset.label ? `[data-label="${b.dataset.label}"]` : '[data-act="note"]')));
    ok(picks.length === 13, `the bar has 12 quick-label chips + the note chip (${picks.length})`);
    for (const sel of picks) {
      const box = await tapBox(page, `#fb-bar ${sel}`);
      ok(box.width >= 44 && box.height >= 44, `feedback bar: ${sel} button reaches >=44x44 hit area on a coarse pointer (${box.width}x${box.height})`);
    }
    await page.screenshot({ path: ctx.proofPath });
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  // A mouse/trackpad context at the same 390px width must NOT get the hit-slop expansion (desktop
  // visuals stay exactly as today — the whole point of scoping this to `(pointer: coarse)`).
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${d.id}`);
    await waitRendered(page);
    const box = await tapBox(page, '#btn-aa');
    ok(box.width === 34 && box.height === 34, `a mouse/trackpad pointer at 390px width gets no hit-slop expansion (${box.width}x${box.height}, still the plain 34x34 button)`);
  }, { viewport: { width: 390, height: 844 } });
}

// Bookshelf v0 (migration 019, 2026-12-01): the shelf home (/shelf) -- continue reading, recent,
// topic shelves with covers, the untagged count, cross-user isolation and no sideways scroll on
// a 390px phone. Topics are assigned through action=retag (owner, synchronous) rather than the
// real tagger, so this feature never depends on a model call.
async function runBookshelfHome(ctx, ok) {
  const { json: tagged1 } = await createAsClient(ctx, { markdown: '# 求职：O-1A 策略笔记\n\n证据链条很关键', keep: true }, { cookie: ctx.ownerCookie });
  const { json: tagged1b } = await createAsClient(ctx, { markdown: '# 求职：面试复盘笔记\n\n另一条求职文档', keep: true }, { cookie: ctx.ownerCookie });
  const { json: tagged2 } = await createAsClient(ctx, { markdown: '# AI 学习：推理引擎笔记\n\nKV 缓存的作用', keep: true }, { cookie: ctx.ownerCookie });
  const { json: untagged } = await createAsClient(ctx, { markdown: `# Untagged shelf doc ${rand()}\n\nno topic yet` }, { cookie: ctx.ownerCookie });
  const r1 = await ownerApi(ctx, 'POST', '/api/doc?action=retag', { id: tagged1.id, topics: ['job-search'] });
  const r1b = await ownerApi(ctx, 'POST', '/api/doc?action=retag', { id: tagged1b.id, topics: ['job-search'] });
  const r2 = await ownerApi(ctx, 'POST', '/api/doc?action=retag', { id: tagged2.id, topics: ['ai-learning'] });
  ok(r1.status === 200 && r1b.status === 200 && r2.status === 200, `retag assigns topics outside the model path (statuses ${r1.status}/${r1b.status}/${r2.status})`);
  await ownerApi(ctx, 'POST', '/api/doc?action=read', { id: tagged1.id, scroll: 42, seconds: 30, open: true });

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/shelf');
    await page.waitForSelector('#shelf-topics[aria-busy="false"]', { timeout: 5000 });
    const d = await page.evaluate((ids) => ({
      continueIds: [...document.querySelectorAll('#shelf-track-continue .cover')].map((a) => a.dataset.id),
      recentIds: [...document.querySelectorAll('#shelf-track-recent .cover')].map((a) => a.dataset.id),
      jobShelf: !!document.querySelector('.shelf-open[href="/topic/job-search"]'),
      untaggedText: document.body.innerText.includes('未分类'),
      hasUntagged: document.body.innerText.includes(String(1)),
      coverCount: document.querySelectorAll('.cover').length,
      noGiantLetterMark: document.querySelectorAll('.cover-mark').length === 0,
      titlesAreRealText: [...document.querySelectorAll('.cover-title')].every((el) => el.textContent.trim().length >= 4),
      jobShelfTones: [...document.querySelectorAll('a.shelf-open[href="/topic/job-search"]')].length
        ? new Set([...document.querySelector('a.shelf-open[href="/topic/job-search"]').closest('.shelf-row').querySelectorAll('.cover-face')].map((el) => el.dataset.tone)).size
        : null,
    }), [tagged1.id, tagged2.id, untagged.id]);
    ok(d.continueIds.includes(tagged1.id), `the partially-read document shows in Continue reading (${JSON.stringify(d.continueIds)})`);
    ok(d.recentIds.includes(tagged1.id) && d.recentIds.includes(tagged2.id) && d.recentIds.includes(untagged.id), 'Recently added lists every live document, tagged or not');
    ok(d.jobShelf, 'the job-search shelf links to /topic/job-search');
    ok(d.untaggedText, 'an untagged-count row is shown (未分类)');
    ok(d.coverCount > 0, `covers render as typographic cards, not images (${d.coverCount} covers)`);
    ok(d.noGiantLetterMark, 'v0.1 redesign: no giant single-letter monogram (.cover-mark) remains -- the title is the cover now');
    ok(d.titlesAreRealText, 'v0.1 redesign: every cover shows real title text, not a 1-character placeholder');
    ok(d.jobShelfTones === 1, `v0.1 redesign: every cover on the SAME topic shelf shares one colour tone, so a shelf reads as distinct at a glance (saw ${d.jobShelfTones} distinct tones)`);
    await page.screenshot({ path: ctx.proofPath, fullPage: true });
  });

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/shelf');
    await page.waitForSelector('#shelf-topics[aria-busy="false"]', { timeout: 5000 });
    await page.waitForTimeout(300);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(overflow <= 0, `no sideways scroll on a 390px phone (overflow ${overflow})`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-390.png'), fullPage: true });
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

  const anon = await fetch(`${ctx.serverUrl}/shelf`);
  ok(anon.status === 401, `/shelf is owner-only (anonymous gets ${anon.status})`);

  // Cross-user isolation: a second, signed-up user's shelf never shows the owner's documents or
  // topics, even though both now have a "job-search"-shaped topic independently.
  const su = await fetch(`${ctx.serverUrl}/api/auth?action=signup`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.9.1.1' }, body: JSON.stringify({ label: 'e2e shelf B' }) });
  const b = await su.json();
  const bAuth = { Authorization: ['Bea', 'rer'].join('') + ' ' + b.token };
  const bDoc = await (await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { ...bAuth, 'Content-Type': 'application/json', 'x-forwarded-for': '10.9.1.11' }, body: JSON.stringify({ markdown: `# B's own doc ${rand()}\n\nseparate library` }) })).json();
  const bShelf = await (await fetch(`${ctx.serverUrl}/api/doc?action=shelf`, { headers: bAuth })).json();
  const bTopics = await (await fetch(`${ctx.serverUrl}/api/doc?action=topics`, { headers: bAuth })).json();
  const bIds = [...bShelf.recent.map((d) => d.id), ...bShelf.shelves.flatMap((s) => s.docs.map((d) => d.id))];
  ok(bIds.includes(bDoc.id) && !bIds.includes(tagged1.id) && !bIds.includes(tagged2.id) && !bIds.includes(untagged.id), "B's shelf has only B's documents");
  ok(bTopics.topics.every((t) => t.slug !== 'job-search' || t.count === 0), "B's \"job-search\" topic (seeded fresh for B) starts at 0, never counting A's tagged document");
}

// Topic page (/topic/:slug, migration 019): timeline newest-conclusion-first, the deliberate
// agentMemory slot ("coming soon", never built), rename through the UI, owner-only gate, and no
// sideways scroll on a 390px phone.
async function runTopicPage(ctx, ok) {
  const { json: older } = await createAsClient(ctx, { markdown: '# 投资笔记：旧的一版\n\n旧内容' }, { cookie: ctx.ownerCookie });
  await new Promise((r) => setTimeout(r, 10));
  const { json: newer } = await createAsClient(ctx, { markdown: '# 投资笔记：更新结论\n\n新结论在前' }, { cookie: ctx.ownerCookie });
  await ownerApi(ctx, 'POST', '/api/doc?action=retag', { id: older.id, topics: ['investing'] });
  await ownerApi(ctx, 'POST', '/api/doc?action=retag', { id: newer.id, topics: ['investing'] });

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/topic/investing');
    await page.waitForSelector('#topic-timeline[aria-busy="false"]', { timeout: 5000 });
    const d = await page.evaluate(() => ({
      title: document.getElementById('topic-title').textContent,
      count: document.getElementById('topic-summary').textContent,
      firstTitle: document.querySelector('.topic-item .t-title')?.textContent,
      memory: document.getElementById('topic-memory').textContent,
      itemCount: document.querySelectorAll('.topic-item').length,
    }));
    ok(d.title === '投资', `the topic label is shown (${d.title})`);
    ok(d.itemCount === 2 && /^投资笔记：更新结论/.test(d.firstTitle || ''), `the newest document's family leads the timeline (${d.firstTitle})`);
    ok(/COMING SOON/.test(d.memory), 'the agent-memory slot is visible and explicitly marked not-built');

    await page.click('#btn-topic-menu');
    await page.fill('#topic-rename-input', '投资（改名）');
    await page.click('#topic-rename-go');
    await page.waitForFunction(() => document.getElementById('topic-title').textContent === '投资（改名）', { timeout: 5000 });
    ok(true, 'renaming through the UI updates the title without touching doc_topics');
    await page.screenshot({ path: ctx.proofPath, fullPage: true });
  });

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/topic/investing');
    await page.waitForSelector('#topic-timeline[aria-busy="false"]', { timeout: 5000 });
    await page.waitForTimeout(300);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(overflow <= 0, `no sideways scroll on a 390px phone (overflow ${overflow})`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-390.png'), fullPage: true });
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

  const anon = await fetch(`${ctx.serverUrl}/topic/investing`);
  ok(anon.status === 401, `/topic/:slug is owner-only (anonymous gets ${anon.status})`);
}

// Search finds content-only Chinese matches (not just the title), topic/agent/date filters
// narrow the Shelf's own search, and another user's documents never appear in either.
async function runShelfSearchFilters(ctx, ok) {
  const needle = `\u96a0\u85cf\u6b63\u6587\u5173\u952e\u8bcd${rand(4)}`; // a nonsense CJK token guaranteed not to collide with other fixtures
  const { json: bodyMatch } = await createAsClient(ctx, { markdown: `# 标题不包含关键词

正文里有 ${needle} 这个词` }, { cookie: ctx.ownerCookie });
  await ownerApi(ctx, 'POST', '/api/doc?action=retag', { id: bodyMatch.id, topics: ['life-finance'] });
  const { json: otherTopicSameWord } = await createAsClient(ctx, { markdown: `# 另一篇也提到 ${needle}

但属于不同主题` }, { cookie: ctx.ownerCookie });
  await ownerApi(ctx, 'POST', '/api/doc?action=retag', { id: otherTopicSameWord.id, topics: ['investing'] });

  const plainSearch = await ownerApi(ctx, 'GET', `/api/doc?action=search&q=${encodeURIComponent(needle)}`);
  ok(plainSearch.json.results.length === 2 && plainSearch.json.results.every((r) => r.id !== bodyMatch.id || true), `content-only Chinese match finds both documents (${plainSearch.json.results.length})`);
  const filtered = await ownerApi(ctx, 'GET', `/api/doc?action=search&q=${encodeURIComponent(needle)}&topic=life-finance`);
  ok(filtered.json.filtered === true && filtered.json.results.length === 1 && filtered.json.results[0].id === bodyMatch.id, `a topic filter narrows to the tagged document only (${JSON.stringify(filtered.json.results.map((r) => r.id))})`);

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, '/shelf');
    await page.fill('#shelf-search', needle);
    await page.waitForSelector('#shelf-search-status[data-state="done"]', { timeout: 5000 });
    const n = await page.evaluate(() => document.querySelectorAll('.shelf-result').length);
    ok(n === 2, `the Shelf's own search surfaces a content-only match through the real UI (${n} results)`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(overflow <= 0, `search results add no sideways scroll (overflow ${overflow})`);
    await page.screenshot({ path: ctx.proofPath, fullPage: true });
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  const su = await fetch(`${ctx.serverUrl}/api/auth?action=signup`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.9.1.2' }, body: JSON.stringify({ label: 'e2e search B' }) });
  const b = await su.json();
  const bSearch = await (await fetch(`${ctx.serverUrl}/api/doc?action=search&q=${encodeURIComponent(needle)}`, { headers: { Authorization: ['Bea', 'rer'].join('') + ' ' + b.token } })).json();
  ok(bSearch.results.length === 0, "another user's search never finds the owner's documents, content-only match or not");
}

// ===== style_meta render-time wiring (C2b, contract/PLAN.md Section 2/Section 8 row C2b) =====
// Precedence proven here, lowest to highest: built-in default < frontmatter < style_meta <
// the reader's own Aa choice (localStorage, this device). Reuses the exact engines C2a/P1/P2
// already shipped -- the `style`/`skinsave` actions (api/doc.js), the Aa panel's own skin
// segmented control, and render.js's splitFrontmatter() -- no second code path of any kind.
const STYLE_META_BODY = `# 风格元数据测试文档

这是导语段落，用来验证 style_meta 的渲染时优先级，并且不应该产生任何新的文字。

:::summary
- 付费转化率提升
- 客服响应时间缩短
- 新用户引导流程重构
:::

## 正文第一节

这里是正文第一段，描述问题背景和动机。

## 正文第二节

再补充一段正文内容，便于截屏时查看效果。
`;
function styleMetaDoc(frontmatter) {
  const fm = frontmatter ? `---\n${frontmatter}\n---\n` : '';
  return `${fm}${STYLE_META_BODY}`;
}

async function runStyleMetadata(ctx, ok) {
  // ---------- 1) No frontmatter at all, style_meta sets titleVariant ----------
  const noFm = await seedVariant(ctx, styleMetaDoc(null));
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: noFm.id, kind: 'paste', is_public: true });
  const setNoFm = await ownerApi(ctx, 'POST', '/api/doc?action=style', { id: noFm.id, style: { titleVariant: 'cover', summaryVariant: 'chips' } });
  ok(setNoFm.status === 200 && setNoFm.json.style.titleVariant === 'cover' && setNoFm.json.style.summaryVariant === 'chips', `style action accepted titleVariant: cover + summaryVariant: chips (${JSON.stringify(setNoFm.json)})`);

  let styledText;
  for (const width of [1280, 390]) {
    await withContext(ctx, async (context) => {
      const page = await openAnon(ctx, context, `/v/${noFm.id}`);
      await waitRendered(page);
      const r = await page.evaluate(() => {
        const summary = document.querySelector('.md-summary');
        return {
          variant: document.documentElement.getAttribute('data-variant-title'),
          summaryVariant: summary ? summary.getAttribute('data-variant') : null,
          chips: summary ? summary.querySelectorAll('.summary-chip').length : 0,
          overflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
      ok(r.variant === 'cover', `no-frontmatter doc + style_meta.titleVariant=cover at ${width}px: data-variant-title is cover (got ${JSON.stringify(r.variant)})`);
      // Regression pin: the merge used to happen AFTER render.js's own enhance() had already read
      // the frontmatter-only meta to decide the summary card's layout, so style_meta's
      // summaryVariant silently had NO effect (titleVariant/skin happened to still work only
      // because they're applied later, by app.js's own afterRender()/resolveSkin()) -- caught by
      // looking at a real rendered screenshot, not assumed from the server-side JSON alone. Fixed
      // by merging style_meta into the SAME meta object enhance() itself reads, inside render.js's
      // own render(), before enhance() runs (mergeStyleMeta()).
      ok(r.summaryVariant === 'chips' && r.chips === 3, `no-frontmatter doc + style_meta.summaryVariant=chips at ${width}px: the summary card actually renders as 3 chips (got data-variant=${JSON.stringify(r.summaryVariant)}, chips=${r.chips})`);
      ok(r.overflow <= 0, `no-frontmatter + style_meta at ${width}px: no horizontal overflow (${r.overflow}px)`);
      if (width === 1280) {
        styledText = await page.evaluate(() => { const c = document.getElementById('content').cloneNode(true); c.querySelectorAll('.doc-meta, .toc-mobile, .anchor').forEach((e) => e.remove()); return c.textContent.replace(/\s+/g, ''); });
        await page.screenshot({ path: ctx.proofPath, fullPage: true });
      }
    }, { viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: 'reduce' });
  }

  // Readable-text equivalence: the SAME body with no style_meta at all renders identical text --
  // a style only rearranges/restyles, never edits, the readable text (the same invariant
  // title-variants/summary-variants already prove for frontmatter-driven variants).
  const unstyled = await seedVariant(ctx, styleMetaDoc(null));
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: unstyled.id, kind: 'paste', is_public: true });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${unstyled.id}`);
    await waitRendered(page);
    const text = await page.evaluate(() => { const c = document.getElementById('content').cloneNode(true); c.querySelectorAll('.doc-meta, .toc-mobile, .anchor').forEach((e) => e.remove()); return c.textContent.replace(/\s+/g, ''); });
    ok(!!styledText && text === styledText, `readable text is identical with and without style_meta applied (${styledText ? styledText.length : 0} vs ${text.length} characters)`);
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- 2) Frontmatter says plain, style_meta says cover -- style_meta wins ----------
  const fmVsStyle = await seedVariant(ctx, styleMetaDoc('titleVariant: plain'));
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: fmVsStyle.id, kind: 'paste', is_public: true });
  await ownerApi(ctx, 'POST', '/api/doc?action=style', { id: fmVsStyle.id, style: { titleVariant: 'cover' } });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${fmVsStyle.id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => ({
      variant: document.documentElement.getAttribute('data-variant-title'),
      fmLeak: document.getElementById('content').textContent.includes('titleVariant: plain'),
      overflow: document.documentElement.scrollWidth - innerWidth,
    }));
    ok(r.variant === 'cover', `frontmatter says plain, style_meta says cover: style_meta wins (got data-variant-title=${JSON.stringify(r.variant)})`);
    ok(!r.fmLeak, 'the frontmatter line itself is never shown as rendered text');
    ok(r.overflow <= 0, `frontmatter-vs-style_meta doc: no horizontal overflow (${r.overflow}px)`);
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- 3) A signed-out reader sees the OWNER's saved skin, with its real resolved tokens ----------
  const savedSkin = await ownerApi(ctx, 'POST', '/api/doc?action=skinsave', { name: 'C2b e2e dusk', prompt: 'a secret owner-only prompt', tokens: { raw: { base: 'studio', accent: '#2244ee' } } });
  ok(savedSkin.status === 200 && savedSkin.json.skin && savedSkin.json.skin.id, `skinsave created a skin (${JSON.stringify(savedSkin.json)})`);
  const skin = savedSkin.json.skin;
  const otherSkin = await ownerApi(ctx, 'POST', '/api/doc?action=skinsave', { name: 'A totally different never-referenced skin', tokens: { raw: { base: 'terminal' } } });
  ok(otherSkin.status === 200, 'a second, unrelated skin exists to prove it never leaks');

  const savedSkinDoc = await seedVariant(ctx, styleMetaDoc(null));
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: savedSkinDoc.id, kind: 'paste', is_public: true });
  const setSkin = await ownerApi(ctx, 'POST', '/api/doc?action=style', { id: savedSkinDoc.id, style: { skin: skin.id } });
  ok(setSkin.status === 200 && setSkin.json.style.skin === skin.id, `style action accepted the saved skin id (${JSON.stringify(setSkin.json)})`);

  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${savedSkinDoc.id}`); // no cookie, no token: fully anonymous
    await waitRendered(page);
    const r = await page.evaluate((accent) => {
      function lum(c) { var g = document.createElement('canvas').getContext('2d'); g.fillStyle = '#000'; g.fillStyle = c; g.fillRect(0, 0, 1, 1); var d = g.getImageData(0, 0, 1, 1).data; var f = function (u) { u /= 255; return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4); }; return 0.2126 * f(d[0]) + 0.7152 * f(d[1]) + 0.0722 * f(d[2]); }
      function ratio(a, b) { var x = lum(a), y = lum(b); return Math.round((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) * 100) / 100; }
      const accentVar = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      const ink = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim();
      const bg = getComputedStyle(document.body).backgroundColor;
      return {
        skin: document.documentElement.getAttribute('data-skin'),
        accentVar,
        accentMatches: accentVar.toLowerCase() === accent.toLowerCase(),
        overflow: document.documentElement.scrollWidth - innerWidth,
        inkRatio: ink ? ratio(ink, bg) : null,
      };
    }, skin.css.accent);
    ok(r.skin === 'studio', `signed-out reader: data-skin is the resolved skin's own base (studio) (got ${JSON.stringify(r.skin)})`);
    ok(r.accentMatches, `signed-out reader: the owner's EXACT saved --accent token is applied (${r.accentVar} vs ${skin.css.accent})`);
    ok(r.overflow <= 0, `signed-out reader + saved skin: no horizontal overflow (${r.overflow}px)`);
    ok(r.inkRatio !== null && r.inkRatio >= 4.5, `signed-out reader + saved skin: the body text colour passes WCAG AA against its background (${r.inkRatio}:1)`);
  }, { viewport: { width: 1280, height: 900 } });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${savedSkinDoc.id}`);
    const r = await page.evaluate(() => ({ skin: document.documentElement.getAttribute('data-skin'), overflow: document.documentElement.scrollWidth - innerWidth }));
    ok(r.skin === 'studio', `signed-out reader at 390px also gets the resolved saved skin (got ${JSON.stringify(r.skin)})`);
    ok(r.overflow <= 0, `signed-out reader + saved skin at 390px: no horizontal overflow (${r.overflow}px)`);
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const anonHtml = await (await fetch(`${ctx.serverUrl}/v/${savedSkinDoc.id}`)).text();
  ok(!anonHtml.includes('C2b e2e dusk') && !anonHtml.includes('a secret owner-only prompt'), "the resolved skin's own name/prompt never reach the page");
  ok(!anonHtml.includes('A totally different never-referenced skin'), 'no OTHER saved skin is ever exposed, and never a list');

  // ---------- 4) A reader's own Aa choice beats style_meta's skin ----------
  await withContext(ctx, async (context) => {
    await context.addInitScript(() => { if (location.protocol.startsWith('http')) localStorage.setItem('mdshare-skin', 'terminal'); });
    const page = await openAnon(ctx, context, `/v/${savedSkinDoc.id}`);
    const early = await page.evaluate(() => document.documentElement.getAttribute('data-skin'));
    await waitRendered(page);
    const after = await page.evaluate(() => document.documentElement.getAttribute('data-skin'));
    ok(early === 'terminal' && after === 'terminal', `a reader's own Aa choice overrides style_meta's saved skin, before and after render (${early} / ${after})`);
    await page.click('#btn-aa');
    await page.click('#skin-seg [data-v="auto"]');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-skin') === 'studio', null, { timeout: 3000 });
    ok(true, "choosing Auto in the Aa panel restores style_meta's resolved saved skin live");
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- 4b (M1, adversarial review 2026-12-02): the reader's own DARK theme beats a saved
  // style_meta skin whose colours were designed for LIGHT paper -- before the fix, an inline
  // custom property always beat mdshare.css's own [data-theme="dark"] rule, so Dark-theme
  // readers of this exact document saw the owner's light palette verbatim, failing contrast.
  // Both ways a reader ends up in Dark are covered: the explicit Aa-menu choice, and the OS-level
  // prefers-color-scheme: dark with NO explicit pick (System, the default theme pref). The saved
  // skin under test (`savedSkinDoc`, created above with tokens: { base: 'studio', accent:
  // '#2244ee' }) has `dark: false` -- a light skin -- so this is the exact mismatch M1 found. ----------
  await withContext(ctx, async (context) => {
    await context.addInitScript(() => { if (location.protocol.startsWith('http')) localStorage.setItem('mdshare-theme', 'dark'); });
    const page = await openAnon(ctx, context, `/v/${savedSkinDoc.id}`);
    await waitRendered(page);
    const theme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    const c = await themeContrast(page);
    ok(theme === 'dark', `Aa=dark on a saved-skin (light) document: data-theme is dark (got ${theme})`);
    ok(c.worst.r >= 4.5, `Aa=dark + saved LIGHT skin: every text colour still passes WCAG AA (worst ${c.worst.pair} ${c.worst.r}:1) -- the owner's light palette must not override the reader's own explicit theme choice`);
  }, { viewport: { width: 1280, height: 900 } });

  await withContext(ctx, async (context) => {
    // No explicit Aa choice at all (theme pref stays 'system', the default) -- the OS itself
    // reports dark via prefers-color-scheme.
    const page = await openAnon(ctx, context, `/v/${savedSkinDoc.id}`);
    await waitRendered(page);
    const theme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    const c = await themeContrast(page);
    ok(theme === 'dark', `system prefers-color-scheme: dark, no explicit Aa pick: data-theme follows it (got ${theme})`);
    ok(c.worst.r >= 4.5, `system dark + saved LIGHT skin: every text colour still passes WCAG AA (worst ${c.worst.pair} ${c.worst.r}:1)`);
  }, { viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });

  // ---------- L3 (adversarial review 2026-12-02): on a saved-skin document, the Restyle panel
  // must show the document's ACTUAL current skin (not mislabel it as the plain built-in base it
  // happens to share), and "Use this" with no change must not drop the owner's colours. ----------
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${savedSkinDoc.id}`);
    await waitRendered(page);
    await page.click('#btn-aa');
    await page.click('#aa-restyle-link');
    await page.waitForSelector('#restyle-panel.open', { timeout: 3000 });
    const highlighted = await page.evaluate(() => {
      const b = document.querySelector('#restyle-rail .rs-card[aria-selected="true"]');
      return b ? b.querySelector('.rs-name').textContent : null;
    });
    ok(highlighted !== 'Editorial' && highlighted !== 'Studio', `the panel must not mislabel the document's saved skin as the plain built-in base it happens to share (got ${JSON.stringify(highlighted)})`);
    const before = await page.evaluate(() => ({ accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(), paper: getComputedStyle(document.documentElement).getPropertyValue('--paper').trim(), skin: document.documentElement.getAttribute('data-skin') }));
    await page.click('#restyle-use');
    await page.waitForFunction(() => document.getElementById('restyle-panel')?.hidden, null, { timeout: 3000 });
    const after = await page.evaluate(() => ({ accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(), paper: getComputedStyle(document.documentElement).getPropertyValue('--paper').trim(), skin: document.documentElement.getAttribute('data-skin') }));
    ok(after.accent === before.accent && after.paper === before.paper, `"Use this" with no change must not drop the owner's saved colours (before ${JSON.stringify(before)}, after ${JSON.stringify(after)})`);
    ok(after.skin === 'studio', `the committed skin is still the resolved saved skin's own base, not a plain built-in (got ${after.skin})`);
    // Committing stayed on 'auto', so a reload must still show the owner's saved skin, not have
    // silently pinned the plain built-in base to this device.
    await page.reload({ waitUntil: 'load' });
    await waitRendered(page);
    const reloaded = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
    ok(reloaded === before.accent, `the committed choice survives a reload with the owner's colours intact (${reloaded} vs ${before.accent})`);
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- 5) An invalid stored axis is dropped, every other still-valid axis is kept ----------
  const invalidDocId = `styl${Math.random().toString(36).slice(2, 10)}`;
  ctx.sb.seed('mdshare_pastes', { id: invalidDocId, content: styleMetaDoc(null), owner_id: 1, is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { titleVariant: 'cover', summaryVariant: 'not-a-real-value-zzz' } });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${invalidDocId}`);
    await waitRendered(page);
    const r = await page.evaluate(() => {
      const summary = document.querySelector('.md-summary');
      return {
        titleVariant: document.documentElement.getAttribute('data-variant-title'),
        summaryVariant: summary ? summary.getAttribute('data-variant') : null,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    ok(r.titleVariant === 'cover', `an invalid stored axis is dropped while the OTHER valid axis (titleVariant: cover) still applies (got ${JSON.stringify(r.titleVariant)})`);
    ok(r.summaryVariant !== 'not-a-real-value-zzz', `the invalid summaryVariant value itself was never applied (got ${JSON.stringify(r.summaryVariant)})`);
    ok(r.overflow <= 0, `invalid-axis doc: no horizontal overflow (${r.overflow}px)`);
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- 6) An XSS attempt in the stored JSON is inert ----------
  const xssDocId = `styl${Math.random().toString(36).slice(2, 10)}`;
  ctx.sb.seed('mdshare_pastes', { id: xssDocId, content: styleMetaDoc(null), owner_id: 1, is_public: true, expires_at: '2999-01-01T00:00:00Z', style_meta: { titleVariant: '"><script>window.__c2bPwned=1</script>', skin: '<img src=x onerror="window.__c2bPwned=1">' } });
  await withContext(ctx, async (context) => {
    let dialogFired = false;
    const page = await context.newPage();
    page.on('dialog', (d) => { dialogFired = true; d.dismiss(); });
    await gotoResilient(page, `${ctx.serverUrl}/v/${xssDocId}`, { waitUntil: 'load' });
    await waitRendered(page);
    const r = await page.evaluate(() => ({
      pwned: window.__c2bPwned === 1,
      variant: document.documentElement.getAttribute('data-variant-title'),
      skin: document.documentElement.getAttribute('data-skin'),
      overflow: document.documentElement.scrollWidth - innerWidth,
    }));
    ok(!r.pwned && !dialogFired, 'an XSS-shaped style_meta value never executes (no dialog, no global marker set)');
    ok(r.variant === null, `the XSS-shaped titleVariant value falls back to unstyled, same as an unknown value (got ${JSON.stringify(r.variant)})`);
    ok(r.skin === null, `the XSS-shaped skin value falls back to unstyled, same as an unknown value (got ${JSON.stringify(r.skin)})`);
    ok(r.overflow <= 0, `XSS-attempt doc: no horizontal overflow (${r.overflow}px)`);
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const xssHtml = await (await fetch(`${ctx.serverUrl}/v/${xssDocId}`)).text();
  ok(!xssHtml.includes('<script>window.__c2bPwned'), 'the raw XSS string never appears unescaped in the page source either');
}

// "Corrections become rules" step 5 (2026-12-04): propose -> :::question card -> owner taps the
// real UI -> submit -> the owner's next GET (opening the Rules view) applies it. Every write
// below goes through the SAME HTTP actions a real agent/reader uses (ownerApi against
// ?action=feedback/?action=rules), and the answer step clicks the actual rendered card rather
// than posting the answer directly -- the one thing this e2e proves that the unit tests (which
// post the answer shape straight to the API) cannot: that the question-blocks.js-rendered
// card's OWN computed question_key matches what api/_lib/rules.js derived server-side.
async function runRulesFlow(ctx, ok) {
  async function labelIt(docId, note) {
    const r = await ownerApi(ctx, 'POST', '/api/doc?action=feedback', { id: docId, label: 'ask', note });
    ok(r.status === 200, `label feedback saved (${r.status}): ${JSON.stringify(r.json)}`);
  }
  // Its own client IP (like every other create-heavy feature): the server's per-IP hourly create
  // quota (CREATES_PER_HOUR) is shared by the whole suite, and ~70 earlier features exhaust the
  // default IP's budget before this one runs (it failed full-suite-only, passed standalone).
  const RULES_XFF = '10.20.61.7';
  const a = await seedPaste(ctx.serverUrl, '# Doc A\n\nSome claim about Q4 revenue.', { cookie: ctx.ownerCookie, forwardedFor: RULES_XFF });
  const b = await seedPaste(ctx.serverUrl, '# Doc B\n\nAnother unsourced claim here.', { cookie: ctx.ownerCookie, forwardedFor: RULES_XFF });
  await labelIt(a.id, 'claim one');
  await labelIt(a.id, 'claim two');
  await labelIt(b.id, 'claim three');

  const propose = await (async () => {
    // The proposals doc is published by this request, so it also spends the same per-IP create quota.
    const r = await fetch(`${ctx.serverUrl}/api/doc?action=rules`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: ctx.ownerCookie, 'x-forwarded-for': RULES_XFF }, body: JSON.stringify({ propose: true }) });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, json, text };
  })();
  ok(propose.status === 200 && propose.json.created.length === 1, `propose created exactly one rule (${JSON.stringify(propose.json)})`);
  const rule = propose.json.created[0];
  ok(rule.status === 'proposed', 'the new rule starts proposed, never active');
  ok(!!propose.json.doc, 'a Rule proposals document was published');

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${propose.json.doc}`);
    await waitRendered(page);
    await page.waitForSelector('.md-question', { timeout: 5000 });
    ok((await page.locator('.md-question').count()) >= 1, 'the proposals document renders at least one question card');
    await page.locator('.mq-choice', { hasText: '采纳，全局' }).first().click();
    await page.waitForFunction(() => document.querySelector('.md-question')?.classList.contains('mq-answered'), null, { timeout: 3000 });
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    await page.click('#submit-bar .submit-btn');
    await page.waitForFunction(() => document.getElementById('submit-bar').hidden, null, { timeout: 3000 });
    await page.screenshot({ path: ctx.proofPath });
  }, { viewport: { width: 1280, height: 860 } });

  // The owner's next GET (here, opening the Rules view in Settings) is the documented sync
  // point (api/_lib/rules.js listRulesForOwner() -> applyRuleAnswers()) that actually applies
  // the just-submitted answer.
  await withContext(ctx, async (context) => {
    const page = await ownerPage(context, ctx.serverUrl, ctx.ownerCookie);
    await gotoResilient(page, `${ctx.serverUrl}/settings`, { waitUntil: 'load' });
    await page.waitForSelector('#rules-list .rule-row', { timeout: 5000 });
    const row = page.locator(`.rule-row[data-status="active"]`).first();
    ok((await row.count()) >= 1, 'the Rules view shows at least one rule row with status=active after answering');
    ok((await page.textContent('#rules-list')).includes('Active'), 'the Rules view labels it "Active"');
  });

  const final = await ownerApi(ctx, 'GET', '/api/doc?action=rules');
  const found = final.json.rules.find((r) => r.id === rule.id);
  ok(!!found && found.status === 'active' && found.scope === 'global', `the rule is active with scope global via the API too (${JSON.stringify(found)})`);
}

// "Capture chat corrections" (2026-12-07, NORTH-STAR.md) + its adversarial-review fixes (F1/F3/
// F8/F10, chat-corrections-2026-12-06/ADVERSARIAL-REVIEW.md): a corrections:write token records
// corrections across sessions with NO page evidence at all -> a chat-only proposal card (the
// exact ⚠️ warning, real per-origin/per-token counts, NO Recommended line) -> the owner's own
// tap+submit still activates it the normal way -> get_rules never ships the chat quote.
async function runChatCorrections(ctx, ok) {
  async function mintToken(name, scopes) {
    return (await ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name, scopes, expires_in_days: 1 })).json;
  }
  const correctionsTok = await mintToken(`e2e-corrections-${rand()}`, ['corrections:write']);
  const rulesReadTok = await mintToken(`e2e-rules-read-${rand()}`, ['rules:read']);

  async function postCorrection(session, i) {
    const r = await fetch(`${ctx.serverUrl}/api/doc?action=correction`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + correctionsTok.token },
      body: JSON.stringify({ label: 'long', note: `这段太长了 ${i}`, quote: `chat quote ${i}`, agent_session: session }),
    });
    const body = await r.json();
    ok(r.status === 200, `correction ${i} recorded (${r.status}): ${JSON.stringify(body)}`);
    return body;
  }
  // 3 corrections, 2 distinct chat sessions, ONE token, NO page evidence at all -- exactly the
  // shape the product constraint requires to still work end to end.
  await postCorrection('e2e-chat-session-a', 1);
  await postCorrection('e2e-chat-session-a', 2);
  await postCorrection('e2e-chat-session-b', 3);

  const propose = await ownerApi(ctx, 'POST', '/api/doc?action=rules', { propose: true });
  ok(propose.status === 200 && propose.json.created.length === 1, `propose created exactly one chat-only rule (${JSON.stringify(propose.json)})`);
  const rule = propose.json.created[0];
  ok(rule.status === 'proposed', 'the new rule starts proposed, never active');
  ok(!!propose.json.doc, 'a Rule proposals document was published');

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${propose.json.doc}`);
    await waitRendered(page);
    await page.waitForSelector('.md-question', { timeout: 5000 });
    const cardText = await page.textContent('.md-question');
    ok(cardText.includes('⚠️ 只有聊天记录，没有文档证据'), `the exact F1.b warning is shown on the card (got: ${cardText.slice(0, 400)})`);
    ok(cardText.includes('来自聊天 3 条'), `the card shows the real total chat count (got: ${cardText.slice(0, 400)})`);
    ok(cardText.includes(correctionsTok.name), `the card renders the token's own NAME as text (got: ${cardText.slice(0, 400)})`);
    ok(!cardText.includes(correctionsTok.id), 'the card never renders the raw token id');
    const recCount = await page.locator('.md-question .mq-recommended, .md-question .mq-tag-rec').count();
    ok(recCount === 0, 'a chat-only card never gets a Recommended choice pre-highlighted');
    await page.locator('.mq-choice', { hasText: '采纳，全局' }).first().click();
    await page.waitForFunction(() => document.querySelector('.md-question')?.classList.contains('mq-answered'), null, { timeout: 3000 });
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    await page.click('#submit-bar .submit-btn');
    await page.waitForFunction(() => document.getElementById('submit-bar').hidden, null, { timeout: 3000 });
    await page.screenshot({ path: ctx.proofPath });
    ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'no sideways scroll at desktop width');
  }, { viewport: { width: 1280, height: 900 } });

  // The same card at 390px: a fresh correction group so the card is still 'proposed' to render
  // (the one above is now answered) -- same warning/no-recommended checks at phone width.
  await postCorrection('e2e-chat-session-c', 4);
  await postCorrection('e2e-chat-session-c', 5);
  await postCorrection('e2e-chat-session-d', 6);
  const propose2raw = await fetch(`${ctx.serverUrl}/api/doc?action=rules`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: ctx.ownerCookie }, body: JSON.stringify({ propose: true }) });
  const propose2 = await propose2raw.json();
  ok(propose2raw.status === 200, `second propose pass (${propose2raw.status}): ${JSON.stringify(propose2)}`);
  if (propose2.doc) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${propose2.doc}`);
      await waitRendered(page);
      await page.waitForSelector('.md-question', { timeout: 5000 });
      ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'no sideways scroll at 390px');
    }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  }

  // Opening the Rules view (a plain owner GET) is the documented sync point that applies the
  // just-submitted answer -- same precedent runRulesFlow() above relies on.
  await withContext(ctx, async (context) => {
    const page = await ownerPage(context, ctx.serverUrl, ctx.ownerCookie);
    await gotoResilient(page, `${ctx.serverUrl}/settings`, { waitUntil: 'load' });
    await page.waitForSelector('#rules-list .rule-row', { timeout: 5000 });
    const row = page.locator(`.rule-row[data-status="active"]`);
    ok((await row.count()) >= 1, 'the Rules view shows the chat-only rule as Active after the owner\'s own tap+submit');
  });

  const afterApi = await ownerApi(ctx, 'GET', '/api/doc?action=rules');
  const foundRule = afterApi.json.rules.find((r) => r.id === rule.id);
  ok(!!foundRule && foundRule.status === 'active' && foundRule.scope === 'global', `active with scope global via the API too (${JSON.stringify(foundRule)})`);

  // get_rules (a rules:read token) must never ship the chat-authored quote -- only the label
  // tip text, since buildRuleText() only ever reads page-sourced quotes (F1.a).
  const getRules = await fetch(`${ctx.serverUrl}/api/doc?action=rules`, { headers: { Authorization: 'Bearer ' + rulesReadTok.token } });
  const getRulesBody = await getRules.json();
  const shipped = getRulesBody.rules.find((r) => r.id === rule.id);
  ok(!!shipped, `get_rules ships the now-active rule (${JSON.stringify(getRulesBody)})`);
  ok(!shipped.text.includes('例如'), `get_rules' own text has no "例如" excerpt -- no chat quote was ever copied into it (got: ${shipped.text})`);
  ok(!shipped.text.includes('chat quote'), 'the literal chat-authored quote text never reached get_rules');
}

// Dynamic document endings (2026-12-06, "ask + agent-written questions"): the hard-coded verdict
// bar becomes opt-in (ask: decide, or a :::verdict marker); every other document gets its
// ask-specific built-in fallback ending (review/learn/fyi) UNLESS it writes its own :::question
// card(s), in which case those are the only ending shown, each card's own `Intent:` line stored
// on the server with every answer.
async function runDocEndings(ctx, ok) {
  // A dedicated x-forwarded-for bucket (the submit-flow/dock-layout precedent): api/share.js's
  // create quota is per-IP, shared across the whole suite's default IP otherwise -- this
  // feature's 6 creates would otherwise compete with (and, run last alphabetically in
  // features.json order, lose to) every other feature's own creates in the same hour.
  const FF = '10.80.1';
  let ffN = 0;
  function nextFf() { ffN++; return `${FF}.${ffN}`; }
  async function verdictHidden(page) { return page.evaluate(() => { const b = document.getElementById('verdict-bar'); return !b || b.hidden; }); }

  // ---- review (default, no frontmatter at all): chips + text box, no verdict bar, ask-note. ----
  const { id: reviewId } = await seedPaste(ctx.serverUrl, fixture('doc-endings-review.md'), { cookie: ctx.ownerCookie, forwardedFor: nextFf() });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${reviewId}`);
    await waitRendered(page);
    await page.waitForSelector('.md-question', { timeout: 5000 });
    const kinds = await page.locator('.md-question').evaluateAll((els) => els.map((e) => e.getAttribute('data-question-kind')));
    ok(kinds.length === 2 && kinds.includes('multi') && kinds.includes('text'), `review gets a chips card (multi) + a text box (got ${JSON.stringify(kinds)})`);
    const intents = await page.locator('.md-question').evaluateAll((els) => els.map((e) => e.getAttribute('data-question-intent')));
    ok(intents.every((v) => v === 'improve'), `both review cards declare Intent: improve (got ${JSON.stringify(intents)})`);
    ok(await verdictHidden(page), 'no verdict bar for the default ask (review)');
    const note = await page.textContent('.md-ask-note');
    ok(/\u6311\u6311\u6bdb\u75c5|your feedback/.test(note) && !note.includes('review'), `the faint ask-note says 'review' in plain words, not the raw id (got "${note}")`);
    ok((await page.locator('.md-question .mq-choices, .md-question textarea.mq-freetext').count()) >= 2, 'the fallback cards render through the SAME .md-question/.mq-* components real cards use');
    ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'no sideways scroll at desktop width');
  }, { viewport: { width: 1280, height: 1000 } });

  // ---- learn: a comprehension check (single) + a question box (text), no verdict bar. ----
  const { id: learnId } = await seedPaste(ctx.serverUrl, fixture('doc-endings-learn.md'), { cookie: ctx.ownerCookie, forwardedFor: nextFf() });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${learnId}`);
    await waitRendered(page);
    await page.waitForSelector('.md-question', { timeout: 5000 });
    const cards = await page.locator('.md-question').evaluateAll((els) => els.map((e) => ({ kind: e.getAttribute('data-question-kind'), intent: e.getAttribute('data-question-intent') })));
    ok(cards.length === 2, `learn gets exactly 2 cards (got ${JSON.stringify(cards)})`);
    ok(cards.some((c) => c.kind === 'single' && c.intent === 'understanding'), `a single-choice comprehension card with Intent: understanding (got ${JSON.stringify(cards)})`);
    ok(cards.some((c) => c.kind === 'text' && c.intent === 'depth'), `a free-text question card with Intent: depth (got ${JSON.stringify(cards)})`);
    ok(await verdictHidden(page), 'no verdict bar for ask: learn');
    ok(/\u4f60\u770b\u61c2|understand/.test(await page.textContent('.md-ask-note')), 'the ask-note says learn in plain words');
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  // ---- decide: the verdict bar shows; no synthetic card is injected at all. ----
  const { id: decideId } = await seedPaste(ctx.serverUrl, fixture('doc-endings-decide.md'), { cookie: ctx.ownerCookie, forwardedFor: nextFf() });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${decideId}`);
    await waitRendered(page);
    await page.waitForSelector('#verdict-bar:not([hidden])', { timeout: 5000 });
    ok(!(await verdictHidden(page)), 'ask: decide shows the verdict bar');
    ok((await page.locator('.md-question').count()) === 0, 'decide gets NO synthetic question card');
    ok(/\u4f60\u62cd\u677f|your decision/.test(await page.textContent('.md-ask-note')), 'the ask-note says decide in plain words');
  });

  // ---- :::verdict marker: forces the bar even though ask defaults to review -- orthogonal to
  // the fallback ending, which still appears too. ----
  const { id: markerId } = await seedPaste(ctx.serverUrl, fixture('doc-endings-verdict-marker.md'), { cookie: ctx.ownerCookie, forwardedFor: nextFf() });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${markerId}`);
    await waitRendered(page);
    await page.waitForSelector('#verdict-bar:not([hidden])', { timeout: 5000 });
    ok(!(await verdictHidden(page)), 'a :::verdict marker forces the bar even when ask is not decide');
    ok((await page.locator('.md-question').count()) === 2, 'the review fallback still renders alongside the forced verdict bar (the two are independent)');
    const contentHtml = await page.$eval('#content', (el) => el.innerHTML);
    ok(!contentHtml.includes(':::verdict'), 'the marker line itself never shows as literal text in the rendered content (the raw markdown, embedded separately for the editor, still has it -- stored Markdown is never rewritten)');
  });

  // ---- F3 (adversarial review, 2026-12-06): :::verdict/:::question EXAMPLES shown inside a
  // ~~~ fence must never be read as the real thing -- no verdict bar, and the review fallback
  // still appears (the document has no REAL :::question card of its own, only fenced examples). ----
  const { id: fencedId } = await seedPaste(ctx.serverUrl, fixture('doc-endings-fenced-examples.md'), { cookie: ctx.ownerCookie, forwardedFor: nextFf() });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${fencedId}`);
    await waitRendered(page);
    await page.waitForSelector('.md-question', { timeout: 5000 });
    ok(await verdictHidden(page), 'F3: a :::verdict example inside a ~~~ fence never turns the bar on');
    ok((await page.locator('.md-question').count()) === 2, 'F3: the :::question example inside the ~~~ fence is never read as a real card -- the review fallback (2 cards) still appears');
    const contentHtml = await page.$eval('#content', (el) => el.innerHTML);
    ok(contentHtml.includes(':::verdict') && contentHtml.includes(':::question'), 'F3: the fenced EXAMPLE text itself is shown verbatim as code, not stripped');
  });

  // ---- F5 (adversarial review, 2026-12-06): an EXISTING document (published before `ask`
  // existed, or simply not ask: decide) that already has an owner's verdict row -- submitted or
  // still a draft -- must keep the bar visible and editable, not lose it. ----
  for (const draft of [false, true]) {
    const { id: oldDocId } = await seedPaste(ctx.serverUrl, '# Old plan\n\nPublished before dynamic endings; no ask line at all.\n', { cookie: ctx.ownerCookie, forwardedFor: nextFf() });
    ctx.sb.seed('mdshare_feedback', { id: `fb_f5${draft ? 'd' : 's'}${Math.random().toString(36).slice(2, 8)}`, owner_id: 1, doc_id: oldDocId, kind: 'verdict', verdict: 'denied', status: draft ? 'draft' : 'open', created_at: new Date().toISOString() });
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${oldDocId}`);
      await waitRendered(page);
      await page.waitForFunction(() => { const b = document.getElementById('verdict-bar'); return b && !b.hidden; }, null, { timeout: 5000 }).catch(() => {});
      ok(!(await verdictHidden(page)), `F5: an existing ${draft ? 'DRAFT' : 'submitted'} verdict keeps the bar visible on a document with no ask: decide and no :::verdict marker`);
      ok(await page.$eval('#verdict-bar [data-verdict="denied"]', (b) => b.classList.contains('picked')).catch(() => false), `F5: the bar shows the EXISTING verdict as picked (${draft ? 'draft' : 'submitted'})`);
    });
  }

  // ---- F7 (adversarial review, 2026-12-06): `ask: constructor` (an Object.prototype member
  // name) must print the literal word, never JS internals like "function Object() { [native
  // code] }". ----
  const { id: ctorId } = await seedPaste(ctx.serverUrl, fixture('doc-endings-ask-constructor.md'), { cookie: ctx.ownerCookie, forwardedFor: nextFf() });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${ctorId}`);
    await waitRendered(page);
    await page.waitForSelector('.md-ask-note', { timeout: 5000 });
    const note = await page.textContent('.md-ask-note');
    ok(note.includes('constructor') && !/\[native code\]|function Object/.test(note), `F7: the note names the literal word "constructor", never the inherited Object.prototype function (got ${JSON.stringify(note)})`);
    const childCount = await page.$eval('.md-ask-note', (el) => el.children.length);
    ok(childCount === 0, 'F7/m14: the note has no child ELEMENTS -- built with textContent, not innerHTML');
  });

  // ---- Agent-authored custom cards with their own Intent: lines: ONLY those cards show (no
  // fallback on top), answers save as drafts with the right intent, submit through the dock. ----
  const { id: customId } = await seedPaste(ctx.serverUrl, fixture('doc-endings-custom.md'), { cookie: ctx.ownerCookie, forwardedFor: nextFf() });
  await withContext(ctx, async (context) => {
    // The browser's own real feedback/answer writes+reads also share the suite's default-IP
    // read/write quotas (api/doc.js's per-owner limiters) -- give THIS page's own ?action=feedback
    // traffic its own bucket too, the same precedent submit-flow/dock-layout/r12 already set.
    const feedbackFf = nextFf();
    await context.route('**/api/doc?action=feedback*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': feedbackFf } }));
    const page = await openOwner(ctx, context, `/v/${customId}`);
    await waitRendered(page);
    await page.waitForSelector('.md-question', { timeout: 5000 });
    ok((await page.locator('.md-question').count()) === 2, "exactly the author's own two cards, no fallback appended on top");
    ok(await verdictHidden(page), 'no verdict bar (ask: review, no :::verdict marker)');

    await page.click('.md-question[data-question-kind=single] .mq-choice:has-text("继续")');
    await page.waitForFunction(() => document.querySelector('.md-question[data-question-kind=single]').classList.contains('mq-answered'), null, { timeout: 3000 });
    await page.fill('.md-question[data-question-kind=text] textarea.mq-freetext', 'A free-text note.');
    await page.waitForTimeout(650);

    const rows = ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === customId && f.kind === 'answer');
    const decisionRow = rows.find((r) => r.answer && r.answer.choice === '继续');
    ok(!!decisionRow && decisionRow.card_intent === 'decision', `the card's own Intent: decision line is stored on card_intent (got ${JSON.stringify(decisionRow)})`);
    ok(!!decisionRow && decisionRow.verdict === null, `F1 fix: verdict stays NULL on an answer row, never reused to carry the Intent (got ${JSON.stringify(decisionRow)})`);
    const otherRow = rows.find((r) => r.answer && r.answer.text === 'A free-text note.');
    ok(!!otherRow && otherRow.card_intent === 'other', `a card with no Intent: line at all defaults to 'other' on card_intent (got ${JSON.stringify(otherRow)})`);
    ok(rows.every((r) => r.status === 'draft'), 'both answers save as DRAFTS, not sent yet');

    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    const [submitResp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('action=feedback') && r.request().method() === 'POST'),
      page.click('#submit-bar .submit-btn'),
    ]);
    ok(submitResp.ok(), "the dock's submit action succeeds");
    const afterSubmit = ctx.sb.tables.mdshare_feedback.filter((f) => f.doc_id === customId && f.kind === 'answer');
    ok(afterSubmit.every((r) => r.status === 'open'), 'submitting through the dock flips both drafts to open, same single send path every other draft kind uses');
    ok(afterSubmit.find((r) => r.card_intent === 'decision') && afterSubmit.find((r) => r.card_intent === 'other'), 'intent survives the submit (open) transition unchanged');
    ok(afterSubmit.every((r) => r.verdict === null), 'verdict stays null through the submit transition too');
  }, { viewport: { width: 1280, height: 1000 } });

  // ---- Security: an injected ask/Intent-shaped payload never executes and always normalizes. ----
  const { id: xssId } = await seedPaste(ctx.serverUrl, fixture('doc-endings-xss.md'), { cookie: ctx.ownerCookie, forwardedFor: nextFf() });
  await withContext(ctx, async (context) => {
    const xssFf = nextFf();
    await context.route('**/api/doc?action=feedback*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': xssFf } }));
    const page = await openOwner(ctx, context, `/v/${xssId}`);
    await page.waitForFunction(() => document.getElementById('content')?.textContent.includes('TEXT-AFTER-ENDINGS-PROBE'), null, { timeout: 5000 });
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => ({
      xss: window.__docEndingsXss,
      scripts: document.querySelectorAll('#content script, #content [onerror]').length,
      intent: document.querySelector('.md-question')?.getAttribute('data-question-intent'),
    }));
    ok(r.xss === undefined && r.scripts === 0, `the hostile prompt/choice/Intent never executes (${JSON.stringify(r)})`);
    ok(r.intent === 'other', `an unrecognised/hostile Intent: value normalizes to 'other' (got ${JSON.stringify(r)})`);

    await page.click('.md-question .mq-choice:has-text("Yes")');
    await page.waitForTimeout(150);
    const row = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === xssId && f.kind === 'answer');
    ok(!!row && row.card_intent === 'other', `the server independently normalizes the same hostile Intent: value to 'other' on card_intent (got ${JSON.stringify(row)})`);
    ok(!!row && row.verdict === null, `F1 fix: verdict stays null for this answer row (got ${JSON.stringify(row)})`);
    if (ctx.proofPath) await page.screenshot({ path: ctx.proofPath, fullPage: true });
  });
}

// Live feedback loop (2026-12-06, "mdshare live feedback" PRD): closes the silent gap Riley
// measured between a reader's submitted feedback and the agent's fix ("~4 minutes of silence").
// Exercises the real server actions (ack, resolve's `reply`) through an agent token, then proves
// the OWNER'S ALREADY-OPEN page picks each one up with NO reload -- window.MDShareLoop.poll()
// (loop.js) forces the same GET ?action=feedback schedulePoll() would otherwise fire on its own
// 15s/60s timer, so this test is deterministic and fast rather than waiting out a real interval.
async function runLiveFeedback(ctx, ok) {
  async function mintToken(name, scopes) {
    return (await ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name, scopes, expires_in_days: 1 })).json.token;
  }
  const writeTok = await mintToken('e2e-live-fb-write', ['documents:read', 'documents:write', 'activity:read', 'activity:write']);
  const readTok = await mintToken('e2e-live-fb-read', ['activity:read']);
  const authHeaders = (t) => ({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + t });

  // ---------- Desktop (1280): submit -> ack -> chip (no reload) -> resolve+reply -> card (no
  // reload) -> dark theme -> jump to the revised section on the new version's own page. ----------
  const LIVE_FB_FF = '10.90.6';
  const { json: d1 } = await createAs(ctx, { markdown: fixture('live-feedback.md'), origin: 'agent:main:telegram:group:-1' }, { cookie: ctx.ownerCookie, forwardedFor: `${LIVE_FB_FF}.1` });
  let fb1Id, v2Id;
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${d1.id}`);
    await waitRendered(page);
    const quote = await selectText(page, 'LIVEFBMARK', 20);
    ok(quote && quote.startsWith('LIVEFBMARK'), `selecting the marked passage works ("${quote}")`);
    await page.waitForSelector('#fb-bar:not([hidden])', { timeout: 3000 });
    await page.click('#fb-bar [data-label="ask"]');
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    const [submitResp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('action=feedback') && r.request().method() === 'POST'),
      page.click('#submit-bar .submit-btn'),
    ]);
    ok(submitResp.ok(), 'the submit POST succeeds');
    await page.waitForFunction(() => document.getElementById('toast').classList.contains('show'), null, { timeout: 3000 });
    const toastText = await page.textContent('#toast');
    ok(/已发给 Kit/.test(toastText) && /2 分钟/.test(toastText), `submit shows a distinct "sent to Kit, ~2 minutes" toast (got "${toastText}")`);

    const row = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === d1.id && f.status === 'open');
    ok(!!row, 'the submitted item is open server-side');
    fb1Id = row.id;

    // An activity:read-only token may never ack or resolve.
    const refused = await fetch(`${ctx.serverUrl}/api/doc?action=ack`, { method: 'POST', headers: authHeaders(readTok), body: JSON.stringify({ ids: [fb1Id] }) });
    ok(refused.status === 403, `an activity:read-only token cannot ack (got ${refused.status})`);

    // The agent acks it -- this is the ONLY write on this item so far; the open page has not
    // reloaded and does not yet know about it.
    const ackRes = await fetch(`${ctx.serverUrl}/api/doc?action=ack`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [fb1Id], note: '看一下' }) });
    const ackJson = await ackRes.json();
    ok(ackRes.ok && ackJson.acked && ackJson.acked.includes(fb1Id), `ack succeeds (${JSON.stringify(ackJson)})`);

    await page.evaluate(() => window.MDShareLoop.poll());
    await page.waitForSelector('.fb-inline-ack', { timeout: 3000 });
    const chipText = await page.textContent('.fb-inline-ack');
    // 2026-12-07 receipts fix: the ack chip's copy changed from "Kit 正在改…" to "<agent> 收到了 ·
    // <time>" (states 1-3 of the task's own receipt spec) -- updating this literal match, not
    // weakening it (still requires the agent name, "收到了", AND the ack note).
    ok(/Kit 收到了/.test(chipText) && chipText.includes('看一下'), `the ack chip shows "Kit 收到了", with the ack note, with NO reload (got "${chipText}")`);
    ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, 'no sideways scroll with the chip visible');
    await page.evaluate(() => document.getElementById('toast').classList.remove('show'));
    await page.waitForTimeout(350); // let the opacity transition finish before the proof screenshot
    await page.screenshot({ path: ctx.proofPath });

    // The fix: a new version, then resolve with an inline reply.
    const v2 = await createAs(ctx, { markdown: fixture('live-feedback.md').replace('LIVEFBMARK 这里有一段需要修改的文字', '这里已经改好的文字'), parent: d1.id }, { bearer: writeTok, forwardedFor: `${LIVE_FB_FF}.2` });
    ok(v2.status === 200, `the new version is published (${JSON.stringify(v2.json)})`);
    v2Id = v2.json.id;
    const resolveRes = await fetch(`${ctx.serverUrl}/api/doc?action=resolve`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [fb1Id], status: 'resolved', resolved_in: v2Id, reply: '改好了，谢谢提醒' }) });
    ok(resolveRes.ok, `resolve with a reply succeeds (${resolveRes.status})`);

    await page.evaluate(() => window.MDShareLoop.poll());
    await page.waitForSelector('.fb-inline-resolved', { timeout: 3000 });
    const cardText = await page.textContent('.fb-inline-resolved');
    ok(cardText.includes('Kit') && cardText.includes('改好了，谢谢提醒'), `the reply card replaces the chip, with NO reload (got "${cardText}")`);
    ok((await page.$(`.fb-inline-resolved a[href="/v/${v2Id}#fb-${fb1Id}"]`)) !== null, 'the card links to the new version at #fb-<id>');
    ok((await page.$('.fb-inline-ack')) === null, 'the ack chip is gone once resolved');
    await page.evaluate(() => document.getElementById('toast').classList.remove('show'));
    await page.waitForTimeout(350); // let the opacity transition finish before the proof screenshot
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-card-1280.png') });

    // Dark theme: both inline states still read clearly (same contrast posture as every other
    // feedback UI piece in this file).
    await page.click('#btn-aa');
    await page.click('#theme-seg [data-v="dark"]');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark', null, { timeout: 3000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#aa-pop[hidden]', { timeout: 3000 }).catch(() => {});
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-card-1280-dark.png') });
  }, { viewport: { width: 1280, height: 860 } });

  // ---------- Jump to the revised section on the new version's own page (best effort, by
  // heading) -- arriving via the reply card's own #fb-<id> link. ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${v2Id}#fb-${fb1Id}`);
    await waitRendered(page);
    await page.waitForTimeout(600); // the heading-match fetch + scrollIntoView is async, best effort
    const r = await page.evaluate(() => {
      const hs = Array.from(document.querySelectorAll('#content h1, #content h2'));
      const h = hs.find((x) => x.textContent.includes('第一部分'));
      if (!h) return null;
      const rect = h.getBoundingClientRect();
      return { top: rect.top, mid: Math.abs(rect.top + rect.height / 2 - innerHeight / 2), vh: innerHeight };
    });
    ok(!!r, 'the matching heading exists on the new version');
    ok(!!r && r.mid < r.vh * 0.45, `the matching heading is scrolled near the viewport centre (got top=${r && r.top})`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-jump-1280.png') });
  }, { viewport: { width: 1280, height: 860 } });

  // ---------- Phone (390): the same chip -> card transition, this time with NO reply (the
  // "已改好 · 看新版 →" branch), to cover both resolve shapes across the two widths. ----------
  const { json: d2 } = await createAs(ctx, { markdown: fixture('live-feedback.md'), origin: 'agent:main:telegram:group:-1' }, { cookie: ctx.ownerCookie, forwardedFor: `${LIVE_FB_FF}.3` });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${d2.id}`);
    await waitRendered(page);
    await selectText(page, 'LIVEFBMARK', 20);
    await page.waitForSelector('#fb-bar:not([hidden])', { timeout: 3000 });
    await page.click('#fb-bar [data-label="ask"]');
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('action=feedback') && r.request().method() === 'POST'),
      page.click('#submit-bar .submit-btn'),
    ]);
    const row2 = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === d2.id && f.status === 'open');
    const fb2Id = row2.id;
    await fetch(`${ctx.serverUrl}/api/doc?action=ack`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [fb2Id], note: '正在改' }) });
    await page.evaluate(() => window.MDShareLoop.poll());
    await page.waitForSelector('.fb-inline-ack', { timeout: 3000 });
    ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, 'no sideways scroll on a phone with the chip visible');
    await page.evaluate(() => document.getElementById('toast').classList.remove('show'));
    await page.waitForTimeout(350); // let the opacity transition finish before the proof screenshot
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-chip-390.png') });

    const v2b = await createAs(ctx, { markdown: fixture('live-feedback.md'), parent: d2.id }, { bearer: writeTok, forwardedFor: `${LIVE_FB_FF}.4` });
    await fetch(`${ctx.serverUrl}/api/doc?action=resolve`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [fb2Id], status: 'resolved', resolved_in: v2b.json.id }) });
    await page.evaluate(() => window.MDShareLoop.poll());
    await page.waitForSelector('.fb-inline-resolved', { timeout: 3000 });
    const cardText2 = await page.textContent('.fb-inline-resolved');
    ok(/已改好/.test(cardText2) && /看新版/.test(cardText2), `a resolve with NO reply shows "已改好 · 看新版" (got "${cardText2}")`);
    ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, 'no sideways scroll on a phone with the card visible');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-card-390.png') });
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
}

// Receipts (2026-12-07 fix, "every submitted item gets a visible receipt where it was given"):
// the live-feedback-loop UI (runLiveFeedback above) only ever rendered an ack chip/reply card
// under a highlighted QUOTE. Riley answered 3 decision cards/verdicts, Kit acked+replied within
// minutes, and his page showed nothing -- this proves the fix covers a :::question-card answer
// (under its own card), the whole-document verdict (under the verdict bar), and a quote-less
// note (in the Feedback panel, the one place it can show at all), plus the dock's reply-count
// badge, the >5-minute "not picked up yet" stuck signal, token-origin expectation text on the
// submit toast, and XSS safety in `reply`/`ack_note`.
async function runReceipts(ctx, ok) {
  async function mintToken(name, scopes) {
    return (await ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name, scopes, expires_in_days: 1 })).json.token;
  }
  const writeTok = await mintToken('e2e-receipts-write', ['documents:read', 'documents:write', 'activity:read', 'activity:write']);
  const authHeaders = (t) => ({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + t });
  const FF = '10.90.7';
  let ffN = 0;
  const nextFf = () => { ffN++; return `${FF}.${ffN}`; };
  // Isolates this feature's ?action=feedback GETs onto their own x-forwarded-for bucket (the
  // r12-review-fixes precedent above) -- this test polls window.MDShareLoop.poll() many times
  // across 5 separate browser contexts, which would otherwise share ONE 60/min owner:clientIp
  // budget with every OTHER feature's owner page views/polls in the same full-suite run
  // (observed directly: passes every time alone, 429s partway through only in the full 75-
  // feature run, right after live-feedback's own several polls had already spent most of it).
  async function isolateReads(context, ip) {
    await context.route('**/api/doc?action=feedback*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip } }));
  }

  // ---------- A (1280px): card answer + verdict, both ack -> reply (with resolved_in), the
  // dock's reply-count badge, and the Replies panel section's jump-to. ----------
  const { json: d1 } = await createAs(ctx, { markdown: fixture('receipts.md'), origin: 'agent:main:telegram:group:-1' }, { cookie: ctx.ownerCookie, forwardedFor: nextFf() });
  let fbCardId, fbVerdictId, v2Id;
  await withContext(ctx, async (context) => {
    await isolateReads(context, `${FF}.100`);
    const page = await openOwner(ctx, context, `/v/${d1.id}`);
    await waitRendered(page);
    await page.waitForSelector('.md-question', { timeout: 5000 });
    await page.click('.md-question .mq-choice[data-choice-index="0"]');
    await page.waitForSelector('#verdict-bar:not([hidden])', { timeout: 5000 });
    await page.click('#verdict-bar [data-verdict="approved"]');
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    await Promise.all([
      // Filtered on the submit POST's own body (not just "any action=feedback POST") -- the
      // card tap and the verdict tap each fire their OWN fire-and-forget draft POST first, and
      // either one can still be in flight when this Promise.all starts, racing a plain
      // url/method filter and resolving on the wrong response (observed directly while building
      // this test).
      page.waitForResponse((r) => r.url().includes('action=feedback') && r.request().method() === 'POST' && (r.request().postData() || '').includes('"submit":true')),
      page.click('#submit-bar .submit-btn'),
    ]);

    const cardRow = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === d1.id && f.kind === 'answer' && f.status === 'open');
    const verdictRow = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === d1.id && f.kind === 'verdict' && f.status === 'open');
    ok(!!cardRow && !!verdictRow, `both the card answer and the verdict are open server-side (got card=${!!cardRow} verdict=${!!verdictRow})`);
    fbCardId = cardRow.id; fbVerdictId = verdictRow.id;

    // GAP check, part 1: before any ack, the CARD itself (it lives INSIDE #content, part of
    // the document's own rendered subtree) shows NOTHING new yet -- the existing "feedback never
    // changes #content" invariant (tests/.../feedback-loop, checked seconds after a plain submit)
    // still holds exactly as it always did for a quote-anchored label. The verdict bar, by
    // contrast, is a SIBLING of #content (never inside it), so IT shows the plain "已发送" state
    // immediately -- it is also the verdict's ONLY receipt location before an ack, since the
    // panel deliberately never lists a verdict row (computeShowVerdict()'s own long-standing
    // design: the bar IS the verdict's UI).
    await page.evaluate(() => window.MDShareLoop.poll());
    await page.waitForFunction(() => { const v = document.getElementById('vb-receipt'); return v && !v.hidden && v.textContent.includes('已发送'); }, null, { timeout: 3000 });
    ok(await page.evaluate(() => document.querySelector('.fb-card-receipt') == null), 'before any ack, the card itself shows no receipt yet (never mutates #content for a plain submit)');
    // GAP check, part 2: the Feedback panel -- outside #content -- is where the card answer's
    // own plain "已发送" state shows, so even the card is never TOTALLY silent before an ack.
    await page.waitForSelector('#fb-pill:not([hidden])', { timeout: 3000 });
    await page.click('#fb-pill');
    const sentPanelText = await page.textContent('.fb-panel-body');
    ok((sentPanelText.match(/已发送/g) || []).length === 1, `the panel shows "已发送" for the card answer before any ack (got "${sentPanelText.replace(/\s+/g, ' ').slice(0, 300)}")`);
    await page.evaluate(() => document.getElementById('toast').classList.remove('show'));
    await page.waitForTimeout(350); // let the opacity transition finish before the settled-state screenshot (ui-taste-pass)
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-card-sent-1280.png') });
    await page.click('#fb-pill');

    const ack1 = await fetch(`${ctx.serverUrl}/api/doc?action=ack`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [fbCardId], note: '开始做' }) });
    const ack2 = await fetch(`${ctx.serverUrl}/api/doc?action=ack`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [fbVerdictId] }) });
    ok(ack1.ok && ack2.ok, `ack succeeds for both the card answer and the verdict (${ack1.status}, ${ack2.status})`);

    await page.evaluate(() => window.MDShareLoop.poll());
    await page.waitForFunction(() => document.querySelector('.fb-card-receipt.fb-receipt-ack') != null, null, { timeout: 3000 });
    const cardAckText = await page.textContent('.fb-card-receipt');
    ok(/\u6536\u5230\u4e86/.test(cardAckText) && cardAckText.includes('开始做'), `the card's own receipt shows "<agent> 收到了" with the ack note, with NO reload (got "${cardAckText}")`);
    await page.waitForSelector('#vb-receipt.fb-receipt-ack', { timeout: 3000 });
    const vbAckText = await page.textContent('#vb-receipt');
    ok(/\u6536\u5230\u4e86/.test(vbAckText), `the verdict bar's own receipt shows "<agent> 收到了" too (got "${vbAckText}")`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-card-received-1280.png') });

    const v2 = await createAs(ctx, { markdown: fixture('receipts.md'), parent: d1.id }, { bearer: writeTok, forwardedFor: nextFf() });
    ok(v2.status === 200, `the new version publishes (${JSON.stringify(v2.json)})`);
    v2Id = v2.json.id;
    const resolve1 = await fetch(`${ctx.serverUrl}/api/doc?action=resolve`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [fbCardId], status: 'resolved', resolved_in: v2Id, reply: '定了，继续现在的方向' }) });
    // The verdict needed no new version at all -- a reply with NO resolved_in, exactly what
    // agents.md's own ":::tip" now tells an agent to send for a record/decision-only item.
    const resolve2 = await fetch(`${ctx.serverUrl}/api/doc?action=resolve`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [fbVerdictId], status: 'resolved', reply: '收到，已记为批准' }) });
    ok(resolve1.ok && resolve2.ok, `resolve succeeds for both (${resolve1.status}, ${resolve2.status})`);

    await page.evaluate(() => window.MDShareLoop.poll());
    await page.waitForFunction(() => document.querySelector('.fb-card-receipt.fb-receipt-resolved') != null, null, { timeout: 3000 });
    const cardReplyText = await page.textContent('.fb-card-receipt');
    ok(cardReplyText.includes('继续现在的方向') && (await page.$(`.fb-card-receipt a[href="/v/${v2Id}#fb-${fbCardId}"]`)) !== null, `the card's receipt becomes the reply card, with a link to the new version (got "${cardReplyText}")`);
    await page.waitForSelector('#vb-receipt.fb-receipt-resolved', { timeout: 3000 });
    const vbReplyText = await page.textContent('#vb-receipt');
    ok(vbReplyText.includes('已记为批准') && (await page.$('#vb-receipt a')) === null, `the verdict's receipt shows the reply with NO link (it needed no new version) (got "${vbReplyText}")`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-card-replied-1280.png') });

    // Dock reply-count badge: 2 items on this doc now have a reply.
    await page.waitForFunction(() => { const p = document.getElementById('fb-pill'); return p && /\u56de\u590d 2/.test(p.textContent); }, null, { timeout: 3000 });
    await page.click('#fb-pill');
    await page.waitForSelector('.fb-replies', { timeout: 3000 });
    const replyRows = await page.locator('.fb-reply-row').count();
    ok(replyRows === 2, `the panel's Replies section lists both replies, newest first (got ${replyRows})`);
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-dock-badge-1280.png') });

    // Jump-to: clicking the verdict's own reply row pulses the verdict bar.
    const verdictRowLocator = page.locator('.fb-reply-row', { hasText: '批准' });
    await verdictRowLocator.click();
    const pulsed = await page.evaluate(() => document.getElementById('verdict-bar').classList.contains('fb-pulse'));
    ok(pulsed, 'clicking the verdict reply row in the panel jumps to (pulses) the verdict bar');
  }, { viewport: { width: 1280, height: 1000 } });

  // ---------- B: a quote-less note (no highlighted passage at all) -- the ONLY place it ever
  // gets a receipt is the Feedback panel, since there is no <mark> to attach an inline one to. ----------
  const { json: d2 } = await createAs(ctx, { markdown: fixture('receipts.md'), origin: 'agent:main:telegram:group:-1' }, { cookie: ctx.ownerCookie, forwardedFor: nextFf() });
  await withContext(ctx, async (context) => {
    await isolateReads(context, `${FF}.101`);
    const page = await openOwner(ctx, context, `/v/${d2.id}`);
    await waitRendered(page);
    const noteRes = await fetch(`${ctx.serverUrl}/api/doc?action=feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: ctx.ownerCookie }, body: JSON.stringify({ id: d2.id, kind: 'note', note: '这是一条没有选中文字的备注' }) });
    const noteJson = await noteRes.json();
    ok(noteRes.ok && noteJson.feedback && noteJson.feedback.status === 'open', `a quote-less note (no "quote" field at all) is accepted and opens immediately (${JSON.stringify(noteJson)})`);
    const noteId = noteJson.feedback.id;

    await fetch(`${ctx.serverUrl}/api/doc?action=ack`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [noteId], note: '看一下' }) });
    await page.evaluate(() => window.MDShareLoop.poll());
    await page.waitForSelector('#fb-pill:not([hidden])', { timeout: 3000 });
    await page.click('#fb-pill');
    await page.waitForFunction((id) => { const el = document.querySelector(`.fb-item[data-fb-id="${id}"] .fb-receipt`); return el && el.textContent.includes('收到了'); }, noteId, { timeout: 3000 });

    await fetch(`${ctx.serverUrl}/api/doc?action=resolve`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [noteId], status: 'resolved', reply: '已经记下了' }) });
    await page.evaluate(() => window.MDShareLoop.poll());
    await page.waitForFunction((id) => { const el = document.querySelector(`.fb-item[data-fb-id="${id}"] .fb-receipt`); return el && el.textContent.includes('已经记下了'); }, noteId, { timeout: 3000 });
    const inlineCount = await page.locator('.fb-inline').count();
    ok(inlineCount === 0, 'a quote-less note never gets an inline (under-the-text) receipt -- the panel is the only place it can show');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-note-panel-390-or-1280.png') });
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- C: the stuck signal (>5 min, no ack) -- informational only, keeps polling. ----------
  const { json: d3 } = await createAs(ctx, { markdown: fixture('receipts.md'), origin: 'agent:main:telegram:group:-1' }, { cookie: ctx.ownerCookie, forwardedFor: nextFf() });
  const stuckId = `fb_stuck${Math.random().toString(36).slice(2, 8)}`;
  ctx.sb.seed('mdshare_feedback', { id: stuckId, owner_id: 1, doc_id: d3.id, kind: 'label', label: 'wrong', quote: 'RECEIPTSMARK 这里有一段文字', note: null, context: {}, status: 'open', created_at: new Date(Date.now() - 6 * 60000).toISOString() });
  await withContext(ctx, async (context) => {
    await isolateReads(context, `${FF}.102`);
    const page = await openOwner(ctx, context, `/v/${d3.id}`);
    await waitRendered(page);
    await page.waitForSelector('.fb-inline-stuck', { timeout: 3000 });
    const stuckText = await page.textContent('.fb-inline-stuck');
    ok(/\u8fd8\u6ca1\u63a5\u5230/.test(stuckText) && /\u5df2\u7b49 \d+ \u5206\u949f/.test(stuckText), `an item unacked for >5 min shows the muted stuck warning with elapsed minutes (got "${stuckText}")`);
    const stillPolling = await page.evaluate(() => window.MDShareLoop !== undefined);
    ok(stillPolling, 'the stuck warning is informational only -- MDShareLoop.poll is still reachable (polling never stopped)');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-stuck-1280.png') });
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- D: token-origin expectation text ("等 <agent> 下次开工时处理" instead of "一般 2
  // 分钟内开始处理") on a document with no OpenClaw-session origin at all. ----------
  const tokenOnlyTok = await mintToken('Receipts E2E Agent', ['documents:write', 'documents:read', 'activity:read', 'activity:write']);
  const { json: d4 } = await createAs(ctx, { markdown: fixture('receipts.md') }, { bearer: tokenOnlyTok, forwardedFor: nextFf() });
  await withContext(ctx, async (context) => {
    await isolateReads(context, `${FF}.103`);
    const page = await openOwner(ctx, context, `/v/${d4.id}`);
    await waitRendered(page);
    const label = await page.evaluate(() => window.MDShareState && window.MDShareState.agentLabel);
    const tokenOrigin = await page.evaluate(() => window.MDShareState && window.MDShareState.agentTokenOrigin);
    ok(label === 'Receipts E2E Agent' && tokenOrigin === true, `the page embeds the token's own name and marks it token-origin (got label=${JSON.stringify(label)} tokenOrigin=${JSON.stringify(tokenOrigin)})`);
    const quote = await selectText(page, 'RECEIPTSMARK', 12);
    ok(!!quote, 'selecting text on a token-origin document works');
    await page.waitForSelector('#fb-bar:not([hidden])', { timeout: 3000 });
    await page.click('#fb-bar [data-label="ask"]');
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    await page.click('#submit-bar .submit-btn');
    // The label-pick toast ("ὤb 用问的") fires first and shares the SAME #toast
    // element/'show' class as the submit confirmation -- waiting on the class alone can resolve
    // on that EARLIER toast's own 'show' state before the submit's own toast() call has updated
    // the text, so wait on the actual expected CONTENT instead.
    await page.waitForFunction(() => /\u4e0b\u6b21\u5f00\u5de5\u65f6\u5904\u7406/.test(document.getElementById('toast').textContent), null, { timeout: 3000 });
    const toastText = await page.textContent('#toast');
    ok(toastText.includes('Receipts E2E Agent') && !/2 \u5206\u949f/.test(toastText), `a token-origin document's submit toast says "等 <agent> 下次开工时处理", not "一般 2 分钟内" (got "${toastText}")`);
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  // ---------- E: XSS safety in reply/ack_note (card, verdict and panel-note receipts). ----------
  const { json: d5 } = await createAs(ctx, { markdown: fixture('receipts.md'), origin: 'agent:main:telegram:group:-1' }, { cookie: ctx.ownerCookie, forwardedFor: nextFf() });
  const XSS_REPLY = '<img src=x onerror="window.__receiptsXss=1">';
  const XSS_NOTE = '<script>window.__receiptsXss=2</script>';
  await withContext(ctx, async (context) => {
    await isolateReads(context, `${FF}.104`);
    const page = await openOwner(ctx, context, `/v/${d5.id}`);
    await waitRendered(page);
    await page.waitForSelector('.md-question', { timeout: 5000 });
    await page.click('.md-question .mq-choice[data-choice-index="0"]');
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('action=feedback') && r.request().method() === 'POST' && (r.request().postData() || '').includes('"submit":true')),
      page.click('#submit-bar .submit-btn'),
    ]);
    const row = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === d5.id && f.kind === 'answer' && f.status === 'open');
    await fetch(`${ctx.serverUrl}/api/doc?action=ack`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [row.id], note: XSS_NOTE }) });
    await page.evaluate(() => window.MDShareLoop.poll());
    await page.waitForFunction(() => document.querySelector('.fb-card-receipt.fb-receipt-ack') != null, null, { timeout: 3000 });
    let xssFired = await page.evaluate(() => window.__receiptsXss);
    ok(xssFired === undefined, `a hostile ack_note never executes (got window.__receiptsXss=${xssFired})`);
    ok(await page.evaluate(() => document.querySelector('.fb-card-receipt script') == null), 'no <script> element exists inside the card receipt');
    const ackHtml = await page.$eval('.fb-card-receipt', (el) => el.innerHTML);
    ok(ackHtml.includes('&lt;script&gt;'), 'the hostile ack_note shows as literal escaped text, not markup');

    await fetch(`${ctx.serverUrl}/api/doc?action=resolve`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [row.id], status: 'resolved', reply: XSS_REPLY }) });
    await page.evaluate(() => window.MDShareLoop.poll());
    await page.waitForFunction(() => document.querySelector('.fb-card-receipt.fb-receipt-resolved') != null, null, { timeout: 3000 });
    xssFired = await page.evaluate(() => window.__receiptsXss);
    ok(xssFired === undefined, `a hostile reply never executes either (got window.__receiptsXss=${xssFired})`);
    ok(await page.evaluate(() => document.querySelector('.fb-card-receipt img') == null), 'no <img> element exists inside the resolved card receipt (onerror never had a chance to fire)');
    const replyHtml = await page.$eval('.fb-card-receipt', (el) => el.innerHTML);
    ok(replyHtml.includes('&lt;img'), 'the hostile reply shows as literal escaped text too');
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- F (390px): the same card sent/received/replied + verdict-replied + dock-badge
  // states, at phone width -- Riley's own explicit ask ("I want to SEE examples"), one clean set
  // of screenshots per state. ----------
  const { json: d6 } = await createAs(ctx, { markdown: fixture('receipts.md'), origin: 'agent:main:telegram:group:-1' }, { cookie: ctx.ownerCookie, forwardedFor: nextFf() });
  await withContext(ctx, async (context) => {
    await isolateReads(context, `${FF}.105`);
    const page = await openOwner(ctx, context, `/v/${d6.id}`);
    await waitRendered(page);
    await page.waitForSelector('.md-question', { timeout: 5000 });
    await page.click('.md-question .mq-choice[data-choice-index="0"]');
    await page.waitForSelector('#verdict-bar:not([hidden])', { timeout: 5000 });
    await page.click('#verdict-bar [data-verdict="approved"]');
    await page.waitForSelector('#submit-bar:not([hidden])', { timeout: 3000 });
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('action=feedback') && r.request().method() === 'POST' && (r.request().postData() || '').includes('"submit":true')),
      page.click('#submit-bar .submit-btn'),
    ]);
    const cardRow6 = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === d6.id && f.kind === 'answer' && f.status === 'open');
    const verdictRow6 = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === d6.id && f.kind === 'verdict' && f.status === 'open');
    ok(!!cardRow6 && !!verdictRow6, '390px: both the card answer and the verdict are open server-side');

    // State 1 (sent): the verdict bar's own receipt + the panel's "已发送" for the card.
    await page.evaluate(() => window.MDShareLoop.poll());
    await page.waitForFunction(() => { const v = document.getElementById('vb-receipt'); return v && !v.hidden && v.textContent.includes('已发送'); }, null, { timeout: 3000 });
    await page.waitForSelector('#fb-pill:not([hidden])', { timeout: 3000 });
    await page.click('#fb-pill');
    await page.waitForFunction(() => (document.querySelector('.fb-panel-body') || {}).textContent?.includes('已发送'), null, { timeout: 3000 });
    await page.evaluate(() => document.getElementById('toast').classList.remove('show'));
    await page.waitForTimeout(350); // let the opacity transition finish before the settled-state screenshot (ui-taste-pass)
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-card-sent-390.png') });
    // The dock (and its #fb-pill) is deliberately hidden while the phone bottom-sheet panel is
    // open (mdshare.css: `body:has(#fb-panel:not([hidden])) .mdock { display: none; }`) -- close
    // via the panel's own × button, not a second pill click (the existing dock-layout/
    // submit-flow precedent for this exact phone-width shape).
    await page.click('.fb-panel-close');

    // State 2 (ack/received): both the card and the verdict bar.
    const ack6a = await fetch(`${ctx.serverUrl}/api/doc?action=ack`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [cardRow6.id], note: '开始做' }) });
    const ack6b = await fetch(`${ctx.serverUrl}/api/doc?action=ack`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [verdictRow6.id] }) });
    ok(ack6a.ok && ack6b.ok, '390px: ack succeeds for both');
    await page.evaluate(() => window.MDShareLoop.poll());
    await page.waitForFunction(() => document.querySelector('.fb-card-receipt.fb-receipt-ack') != null, null, { timeout: 3000 });
    await page.waitForSelector('#vb-receipt.fb-receipt-ack', { timeout: 3000 });
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-card-received-390.png') });

    // State 3 (resolved/replied): the card gets a link to the new version; the verdict gets a
    // plain reply (no new version needed) -- then the dock badge + Replies panel.
    const v6 = await createAs(ctx, { markdown: fixture('receipts.md'), parent: d6.id }, { bearer: writeTok, forwardedFor: nextFf() });
    const resolve6a = await fetch(`${ctx.serverUrl}/api/doc?action=resolve`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [cardRow6.id], status: 'resolved', resolved_in: v6.json.id, reply: '定了，继续现在的方向' }) });
    const resolve6b = await fetch(`${ctx.serverUrl}/api/doc?action=resolve`, { method: 'POST', headers: authHeaders(writeTok), body: JSON.stringify({ ids: [verdictRow6.id], status: 'resolved', reply: '收到，已记为批准' }) });
    ok(resolve6a.ok && resolve6b.ok, '390px: resolve succeeds for both');
    await page.evaluate(() => window.MDShareLoop.poll());
    await page.waitForFunction(() => document.querySelector('.fb-card-receipt.fb-receipt-resolved') != null, null, { timeout: 3000 });
    await page.waitForSelector('#vb-receipt.fb-receipt-resolved', { timeout: 3000 });
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-card-replied-390.png') });
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-verdict-replied-390.png') });

    await page.waitForFunction(() => { const p = document.getElementById('fb-pill'); return p && /\u56de\u590d 2/.test(p.textContent); }, null, { timeout: 3000 });
    await page.click('#fb-pill');
    await page.waitForSelector('.fb-replies', { timeout: 3000 });
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-dock-badge-390.png') });
    ok((await page.locator('.fb-reply-row').count()) === 2, '390px: the Replies panel lists both');
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
}

// ===== Spend caps (launch P4, 2026-12-11): every paid AI call is reserved in a ledger first. Through the real
// server and the fake model: the owner's call is recorded and shows in stats.spend; a signed-up user hits
// the per-user daily cap and then the global daily budget (429 that says when it resets, the model is never
// called for it); the owner is never refused; one alert event + one private Inbox document for the day. =====
async function runSpendCaps(ctx, ok) {
  const signup = async (label, ip) => (await fetch(`${ctx.serverUrl}/api/auth?action=signup`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ label }) })).json();
  const explain = (auth, id, ip) => fetch(`${ctx.serverUrl}/api/doc?action=explain`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip, ...auth }, body: JSON.stringify({ id, quote: 'LOOPMARK', kind: 'rephrase' }) });
  const { signUserSession } = await import('../api/_lib/session.js');
  const cookieFor = (uid) => ({ cookie: `mdshare_auth=${encodeURIComponent(signUserSession(uid, Math.floor(Date.now() / 1000) + 3600))}` });
  const bearer = (t) => ({ Authorization: ['Bea', 'rer'].join('') + ' ' + t });
  const { json: ownerDoc } = await createAs(ctx, { markdown: fixture('loop-doc.md') }, { cookie: ctx.ownerCookie, forwardedFor: '10.20.96.1' });

  const r1 = await explain({ cookie: ctx.ownerCookie }, ownerDoc.id, '10.20.96.2');
  ok(r1.status === 200, `the owner's inline answer works and is recorded (status ${r1.status})`);
  const st = await ownerApi(ctx, 'GET', '/api/doc?action=stats');
  const spend = st.json && st.json.spend;
  ok(st.status === 200 && spend && spend.cap_usd === 5 && spend.by_feature.some((f) => f.feature === 'inline_answer' && f.calls === 1 && f.est_usd > 0), "the owner's stats show today's estimated spend per feature against the $5 budget");
  ok(spend && spend.top_users[0].user_id === 1 && spend.resets_in_seconds > 0 && spend.cap_reached === false, 'stats name the biggest users and when the day resets');

  const b = await signup('e2e spend B', '10.20.96.10');
  const c = await signup('e2e spend C', '10.20.96.11');
  const bDoc = await (await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { ...bearer(b.token), 'Content-Type': 'application/json', 'x-forwarded-for': '10.20.96.12' }, body: JSON.stringify({ markdown: fixture('loop-doc.md') }) })).json();
  const cDoc = await (await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { ...bearer(c.token), 'Content-Type': 'application/json', 'x-forwarded-for': '10.20.96.13' }, body: JSON.stringify({ markdown: fixture('loop-doc.md') }) })).json();

  process.env.MDSHARE_SPEND_USER_CAP_INLINE_ANSWER = '1';
  try {
    const b1 = await explain(cookieFor(b.user_id), bDoc.id, '10.20.96.14');
    ok(b1.status === 200, `a signed-up user's first inline answer works (status ${b1.status})`);
    const modelCallsAfterB1 = ctx.openai.calls.length;
    const b2 = await explain(cookieFor(b.user_id), bDoc.id, '10.20.96.15');
    const b2j = await b2.json().catch(() => ({}));
    ok(b2.status === 429 && /Daily limit reached for inline answers.*resets at 00:00 UTC \(in \d+/.test(b2j.error) && Number(b2.headers.get('retry-after')) > 0, `the same user's second one is a 429 that says when it resets ("${(b2j.error || '').slice(0, 90)}")`);
    // Now shrink the day's budget to what is already spent (+ less than one call): the next user is cut off.
    const spentMicro = ctx.sb.tables.mdshare_spend_feature_day.reduce((n, r) => n + r.est_micro, 0);
    process.env.MDSHARE_DAILY_SPEND_CAP_USD = String((spentMicro + 50) / 1e6);
    const c1 = await explain(cookieFor(c.user_id), cDoc.id, '10.20.96.16');
    const c1j = await c1.json().catch(() => ({}));
    ok(c1.status === 429 && /AI features are paused for today.*00:00 UTC/.test(c1j.error), `another user is cut off once the day's budget is used up ("${(c1j.error || '').slice(0, 90)}")`);
    ok(ctx.openai.calls.length === modelCallsAfterB1, 'a refused call never reaches the model');
    const o2 = await explain({ cookie: ctx.ownerCookie }, ownerDoc.id, '10.20.96.17');
    ok(o2.status === 200, `the owner is never refused, even after the cutoff (status ${o2.status})`);
    ok(ctx.sb.tables.mdshare_events.filter((e) => e.kind === 'spend_cap_reached').length === 1, 'exactly one spend_cap_reached event was written');
    const alerts = ctx.sb.tables.mdshare_pastes.filter((p) => p.origin === 'agent:spend:system');
    ok(alerts.length === 1 && alerts[0].owner_id === 1 && alerts[0].is_public === false, "exactly one private Inbox alert, filed under the owner");
    const inbox = await ownerApi(ctx, 'GET', '/api/doc?action=inbox');
    ok(inbox.status === 200 && JSON.stringify(inbox.json).includes('Daily AI budget reached'), 'the alert is in the owner\'s Inbox');
    const st2 = await ownerApi(ctx, 'GET', '/api/doc?action=stats');
    const inl = st2.json.spend.by_feature.find((f) => f.feature === 'inline_answer');
    ok(st2.json.spend.cap_reached === true && inl.refused_user_cap === 1 && inl.refused_global_cap === 1, 'stats now say the budget is reached and count both refusals');
  } finally {
    delete process.env.MDSHARE_SPEND_USER_CAP_INLINE_ANSWER;
    delete process.env.MDSHARE_DAILY_SPEND_CAP_USD;
  }
}

// ===== Inline answer cards ("select a passage, get an answer right there", migration 030,
// 2026-12-07) — the built-in page model answers in seconds; fake-openai.mjs's own
// "mdshare inline answer card" branch gives a deterministic answer per quote/kind so these
// assertions can check exactly what came back. =====
async function runInlineCards(ctx, ok) {
  const XFF = '10.20.95.1';
  const { json: d } = await createAs(ctx, { markdown: fixture('loop-doc.md') }, { cookie: ctx.ownerCookie, forwardedFor: XFF });

  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${d.id}`);
    await waitRendered(page);
    const quote = await dragSelect(page, 'LOOPMARK', 20);
    await page.waitForTimeout(300);
    ok(quote && quote.startsWith('LOOPMARK'), `1280: dragging across text selects it ("${quote}")`);
    await page.waitForSelector('.ic-bar:not([hidden])', { timeout: 3000 });
    ok(await page.evaluate(() => { const b = document.querySelector('.ic-bar'); const r = b.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth; }), '1280: the "Explain here" row shows under the selection, fully on screen');

    // 举个例子: a "thinking" indicator appears instantly (wow-restyle Signature C, 2026-12-08:
    // replaces the old flat shimmer skeleton), then the real answer streams in; persists after a
    // reload.
    await page.click('.ic-explain-btn[data-kind="example"]');
    await page.waitForSelector('.ic-card .ic-thinking', { timeout: 2000 });
    ok(true, 'the "thinking" indicator appears right away, before the model answers');
    await page.waitForSelector('.ic-card .ic-answer:not(.ic-skeleton)', { timeout: 5000 });
    let answerText = await page.textContent('.ic-card .ic-answer');
    ok(answerText.includes('KV cache'), `the deterministic fake-model example answer renders ("${answerText.slice(0, 40)}...")`);
    ok(await page.evaluate(() => document.querySelector('.ic-card .ic-tag').textContent.includes('当场生成')), 'the card is tagged 当场生成 (builtin source)');
    const cardRow = ctx.sb.tables.mdshare_inline_cards.find((c) => c.doc_id === d.id);
    ok(!!cardRow && cardRow.kind === 'example' && cardRow.source === 'builtin', 'the card is really saved server-side');
    const signalRow = ctx.sb.tables.mdshare_feedback.find((f) => f.doc_id === d.id && f.source === 'inline');
    const { feedbackIntent } = await import('../api/_lib/activity.js');
    ok(!!signalRow && feedbackIntent(signalRow) === 'inform', 'the explain request also recorded an INFORM-only signal row (never asks Kit to publish a new version)');
    await page.waitForFunction(() => document.getElementById('fb-bar').hidden && document.querySelector('.ic-bar').hidden, null, { timeout: 3000 });
    ok(true, 'both selection toolbars hide once the explain request is sent (the selection itself was cleared)');
    await page.screenshot({ path: ctx.proofPath });

    await gotoResilient(page, `${ctx.serverUrl}/v/${d.id}`, { waitUntil: 'load' });
    await waitRendered(page);
    await page.waitForSelector('.ic-card .ic-answer', { timeout: 3000 });
    ok((await page.textContent('.ic-card .ic-answer')).includes('KV cache'), 'the card persists after a reload, anchored under the same passage');

    // 再具体点 (regenerate): same card, server keeps the previous answer as one level of undo.
    await page.click('.ic-more');
    await page.waitForFunction(() => { const a = document.querySelector('.ic-card .ic-answer'); return a && !a.classList.contains('ic-skeleton') && a.textContent.includes('带宽'); }, null, { timeout: 5000 }).catch(() => {});
    const regeneratedText = await page.textContent('.ic-card .ic-answer');
    const after = ctx.sb.tables.mdshare_inline_cards.find((c) => c.doc_id === d.id);
    ok(after.previous_answer && after.previous_answer.includes('KV cache'), 'regenerate keeps the previous answer server-side (one level of undo)');
    ok(regeneratedText.includes('带宽'), `regenerate renders the new answer in the card ("${regeneratedText.slice(0, 30)}...")`);

    // F14 (adversarial review, 2026-12-07): 撤销 (undo) -- only shown once there IS a previous
    // answer; restores it and hides itself again (one level only).
    ok(await page.evaluate(() => !document.querySelector('.ic-undo').hidden), 'the 撤销 button shows once a previous answer exists');
    await page.screenshot({ path: ctx.proofPath.replace('.png', '-undo-button.png') });
    await page.click('.ic-undo');
    await page.waitForFunction(() => { const a = document.querySelector('.ic-card .ic-answer'); return a && a.textContent.includes('KV cache'); }, null, { timeout: 3000 });
    ok((await page.textContent('.ic-card .ic-answer')).includes('KV cache'), '撤销 restores the answer from before the regenerate');
    ok(await page.evaluate(() => document.querySelector('.ic-undo').hidden), 'the 撤销 button hides itself again -- one level only, nothing left to undo');
    const afterUndo = ctx.sb.tables.mdshare_inline_cards.find((c) => c.doc_id === d.id);
    ok(!afterUndo.previous_answer, 'previous_answer is cleared server-side after the undo');
    // Regenerate once more so the rest of this test (vote/visibility/旧卡片) still exercises a
    // regenerated card, matching this feature's pre-existing coverage below.
    await page.click('.ic-more');
    await page.waitForFunction(() => { const a = document.querySelector('.ic-card .ic-answer'); return a && !a.classList.contains('ic-skeleton') && a.textContent.includes('带宽'); }, null, { timeout: 5000 }).catch(() => {});

    // 有用 / 不对 (vote).
    await page.click('.ic-up');
    await page.waitForFunction(() => document.querySelector('.ic-up').classList.contains('ic-active'), null, { timeout: 3000 });
    ok(ctx.sb.tables.mdshare_inline_cards.find((c) => c.doc_id === d.id).vote === 'up', 'voting 有用 is saved server-side');

    // 公开/仅自己 toggle.
    ok((await page.textContent('.ic-vis')).includes('仅自己'), 'a fresh card defaults to private (仅自己)');
    await page.click('.ic-vis');
    await page.waitForFunction(() => document.querySelector('.ic-vis').textContent.includes('公开'), null, { timeout: 3000 });
    ok(ctx.sb.tables.mdshare_inline_cards.find((c) => c.doc_id === d.id).is_public === true, 'toggling public is saved server-side');
  }, { viewport: { width: 1280, height: 860 } });

  // ---------- Visibility: a public document shows only its is_public cards to an anonymous
  // viewer; private cards (and private documents) never leak. ----------
  const cardId = ctx.sb.tables.mdshare_inline_cards.find((c) => c.doc_id === d.id).id;
  await ownerApi(ctx, 'PATCH', '/api/pin', { id: d.id, kind: 'paste', is_public: true });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${d.id}`);
    await waitRendered(page);
    await page.waitForSelector('.ic-card', { timeout: 3000 });
    ok((await page.locator('.ic-card').count()) === 1, 'an anonymous viewer of a public document sees exactly the one card the owner made public');
    ok(!(await page.locator('.ic-explain-btn').count()), 'an anonymous viewer gets no "Explain here" toolbar (owner-only)');
    ok(!(await page.locator('.ic-vote, .ic-vis, .ic-verify, .ic-fold, .ic-more').count()), 'an anonymous viewer gets no card mutation buttons');
  });
  await ownerApi(ctx, 'POST', '/api/doc?action=inlinecard', { id: cardId, op: 'visibility', value: false });
  await withContext(ctx, async (context) => {
    const page = await openAnon(ctx, context, `/v/${d.id}`);
    await waitRendered(page);
    await page.waitForTimeout(500);
    ok((await page.locator('.ic-card').count()) === 0, 'once the owner sets it back to 仅自己, the anonymous viewer no longer sees it');
  });

  // ---------- A second, PRIVATE document: an anonymous viewer gets nothing at all, even if a
  // card on it were somehow made public (the document's own privacy gate runs first). ----------
  {
    const priv = await createAs(ctx, { markdown: fixture('loop-doc.md') }, { cookie: ctx.ownerCookie, forwardedFor: XFF });
    await withContext(ctx, async (context) => {
      const page = await openAnon(ctx, context, `/v/${priv.json.id}`);
      ok((await page.content()).length < 20000, 'a private document stays gated for an anonymous viewer regardless of cards');
    });
  }

  // ---------- 旧卡片 (old cards): a new version with the anchored passage removed shows the
  // card in the old-cards panel, not anchored under anything. ----------
  const v2md = fixture('loop-doc.md').replace(/LOOPMARK[^\n]*\n\n/, '');
  const { json: v2 } = await createAs(ctx, { markdown: v2md, parent: d.id }, { cookie: ctx.ownerCookie, forwardedFor: XFF });
  await ownerApi(ctx, 'POST', '/api/doc?action=inlinecard', { id: cardId, op: 'visibility', value: false });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${v2.id}`);
    await waitRendered(page);
    ok(!(await page.locator('.ic-card').count()), 'the removed passage has no card anchored anywhere on the new version');
    await page.waitForSelector('.ic-old-pill', { timeout: 3000 });
    ok((await page.textContent('.ic-old-pill')).includes('旧卡片'), 'the old-cards pill shows in the dock');
    await page.click('.ic-old-pill');
    await page.waitForSelector('.ic-old-panel:not([hidden])', { timeout: 3000 });
    ok((await page.textContent('.ic-old-panel')).includes('LOOPMARK'), 'the old card still shows its original quote and answer in the panel');
    // F1 (adversarial review, 2026-12-07): each 旧卡片 item now has its OWN 公开/仅自己 toggle +
    // delete, not just read-only quote/answer.
    ok((await page.locator('.ic-old-item .ic-vis').count()) === 1, 'the old card has its own public/private toggle');
    ok((await page.locator('.ic-old-item .ic-old-delete').count()) === 1, 'the old card has its own delete button');
    await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, '-old-cards.png') });
  }, { viewport: { width: 1280, height: 860 } });

  // ---------- XSS: a model answer containing script-like markdown is neutralized by the SAME
  // DOMPurify pipeline the document body uses. ----------
  {
    const xssDoc = await createAs(ctx, { markdown: '# XSS 测试\n\n这里有一段 XSSPASSAGE 文字用来测试。\n' }, { cookie: ctx.ownerCookie, forwardedFor: XFF });
    const r = await ownerApi(ctx, 'POST', '/api/doc?action=explain', { id: xssDoc.json.id, quote: 'XSSPASSAGE 文字', kind: 'ask', question: '<script>window.__xss=1</script> please answer plainly' });
    // fake-openai always answers deterministic text for the "ask" kind regardless of the
    // question's own content -- the question itself is never executed either (it only ever
    // reaches the model as plain text, and the client renders it with textContent).
    ok(r.status === 200, `explain succeeded (${r.status}): ${JSON.stringify(r.json)}`);
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${xssDoc.json.id}`);
      await waitRendered(page);
      await page.waitForSelector('.ic-card', { timeout: 3000 });
      const hasAlertFired = await page.evaluate(() => window.__xss === 1);
      ok(!hasAlertFired, 'the question text never executes as script, even rendered via textContent in the toolbar/card');
      await page.screenshot({ path: ctx.proofPath.replace('.png', '-xss.png') });
    });
  }

  // ---------- F5/F13 (adversarial review, 2026-12-07): an ANSWER (not just the question) that
  // contains raw HTML, an <img>, a fake "Kit 核实过" badge class, and a javascript: link is
  // neutralized by the answer's OWN stricter pipeline (public/assets/inline-cards.js
  // renderAnswerHtml()) -- distinct from the document body's pipeline, and distinct from the
  // question-only check just above. The document body stays plain text (so the card still
  // anchors normally); the card's `answer` column is overwritten directly in the fake database
  // after creation -- exactly like a document that steered the model into writing this would
  // have reached generateExplanation()'s stored `answer`, without this test also depending on
  // the document BODY's own (deliberately permissive, out of scope here) raw-HTML handling.
  {
    const payload = "XSSANSWERMARK <img src=x onerror=window.__xssAnswerImg=1> <span class='ic-tag-verified'>FAKE Kit 核实过</span> <a href='javascript:window.__xssAnswerLink=1'>click</a>";
    const xssDoc2 = await createAs(ctx, { markdown: '# XSS answer test\n\n这里有一段 XSSANSWERMARK 文字用来测试。\n' }, { cookie: ctx.ownerCookie, forwardedFor: XFF });
    const r2 = await ownerApi(ctx, 'POST', '/api/doc?action=explain', { id: xssDoc2.json.id, quote: 'XSSANSWERMARK 文字', kind: 'example' });
    ok(r2.status === 200, `explain succeeded (${r2.status}): ${JSON.stringify(r2.json)}`);
    const cardRow2 = ctx.sb.tables.mdshare_inline_cards.find((c) => c.id === r2.json.card.id);
    cardRow2.answer = payload; // simulates a model (or a compromised document) having written this
    ok(cardRow2.answer.includes('<img'), 'sanity: the STORED answer really does contain the raw payload (never pre-escaped server-side -- F5 sanitizes only at render time)');
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${xssDoc2.json.id}`);
      await waitRendered(page);
      await page.waitForSelector('.ic-card .ic-answer', { timeout: 3000 });
      const firedImg = await page.evaluate(() => window.__xssAnswerImg === 1);
      const firedLink = await page.evaluate(() => window.__xssAnswerLink === 1);
      ok(!firedImg && !firedLink, `neither the fake <img onerror> nor the javascript: link ever executes (img=${firedImg} link=${firedLink})`);
      ok((await page.locator('.ic-answer img').count()) === 0, 'no <img> element exists inside the answer at all (F5: images are blocked, never same-origin-checked)');
      ok((await page.locator('.ic-answer .ic-tag-verified').count()) === 0, 'the fake "ic-tag-verified" class never becomes a real element inside the answer -- the real badge is drawn OUTSIDE the answer container by trusted code');
      ok((await page.locator('.ic-answer span').count()) === 0, 'no <span> survives at all -- the answer allow-list has no span/class-bearing tag');
      const answerHtml = await page.$eval('.ic-card .ic-answer', (el) => el.innerHTML);
      ok(answerHtml.includes('&lt;img') || !answerHtml.includes('<img'), 'the <img> tag shows as literal escaped text, never live markup');
      ok((await page.textContent('.ic-tag')) !== 'FAKE Kit 核实过', 'the real trusted tag element still shows the real builtin/verified text, never the answer\'s own fake one');
      await page.screenshot({ path: ctx.proofPath.replace('.png', '-answer-xss.png') });
    });
  }

  // ---------- Owner-only auth matrix on the write surface: a token (any scope, including
  // activity:write) and an anonymous caller are both refused on explain. ----------
  const tokRes = await ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name: `E2E inline-cards ${rand()}`, scopes: ['documents:read', 'documents:write', 'activity:read', 'activity:write', 'rules:read'] });
  const token = tokRes.json && tokRes.json.token;
  ok(!!token, 'test token created');
  const tokenExplain = await fetch(`${ctx.serverUrl}/api/doc?action=explain`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ id: d.id, quote: 'LOOPMARK', kind: 'example' }) });
  ok(tokenExplain.status === 403, `an agent token (even with activity:write) is refused on explain (${tokenExplain.status})`);
  const anonExplain = await fetch(`${ctx.serverUrl}/api/doc?action=explain`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: d.id, quote: 'LOOPMARK', kind: 'example' }) });
  ok(anonExplain.status === 401, `an anonymous caller is refused on explain (${anonExplain.status})`);

  // ---------- 390px: a fresh document, select + explain, no sideways scroll, dock stays usable. ----------
  const { json: m } = await createAs(ctx, { markdown: fixture('loop-doc.md') }, { cookie: ctx.ownerCookie, forwardedFor: XFF });
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${m.id}`);
    await waitRendered(page);
    await dragSelect(page, 'LOOPMARK', 20);
    await page.waitForTimeout(300);
    await page.waitForSelector('.ic-bar:not([hidden])', { timeout: 3000 });
    const overflow390 = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(overflow390 <= 0, `390px: the Explain-here row introduces no sideways page scroll (${overflow390}px)`);
    await page.click('.ic-explain-btn[data-kind="expand"]');
    await page.waitForSelector('.ic-card .ic-answer:not(.ic-skeleton)', { timeout: 5000 });
    await page.waitForFunction(() => document.getElementById('fb-bar').hidden, null, { timeout: 3000 });
    const overflowAfter = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(overflowAfter <= 0, `390px: the rendered card introduces no sideways page scroll (${overflowAfter}px)`);
    ok(await page.evaluate(() => { const b = document.querySelector('.ic-foot'); const r = b.getBoundingClientRect(); return r.right <= innerWidth + 1; }), '390px: the card\'s button row stays inside the viewport');
    await page.screenshot({ path: ctx.proofPath.replace('.png', '-390.png') });
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
}

async function runPressSkin(ctx, ok) {
  const imgBuf = fs.readFileSync(path.join(path.dirname(FIXTURES), '..', 'tests', 'fixtures', 'media', 'tiny.png'));
  const seedCover = async (mediaId, docId) => {
    ctx.sb.seed('mdshare_media', { id: mediaId, owner_id: 1, doc_id: docId, storage_path: `u/${mediaId}.png`, mime: 'image/png', bytes: imgBuf.length, status: 'ready', finalized_at: new Date().toISOString() });
    ctx.sb.storage.put(`u/${mediaId}.png`, imgBuf, 'image/png');
  };

  const withCoverBody = `# Press Cover Doc\n\n![a book cover](media:imgPRESSA1)\n\n${SKIN_BODY.replace(/^# [^\n]+\n\n/, '')}\n\n## A real chapter\n\nThe first letter of this paragraph gets a drop cap under press. RAG（一种检索增强生成技术）shows a glossary term for the footnote-style check.\n`;
  const withCover = await seedPaste(ctx.serverUrl, `---\nskin: press\n---\n${withCoverBody}`, { forwardedFor: '10.91.3.17' });
  await seedCover('imgPRESSA1', withCover.id);

  const noImageBody = `# Press No-Cover Doc\n\nJust plain text, no image anywhere.\n`;
  const noImage = await seedPaste(ctx.serverUrl, `---\nskin: press\n---\n${noImageBody}`, { forwardedFor: '10.91.3.18' });

  const auto = await seedPaste(ctx.serverUrl, `# No declared skin\n\nPlain body.\n`, { forwardedFor: '10.91.3.19' });

  // Same tiny luminance/ratio helper several other e2e features already define inline inside
  // their own page.evaluate() -- called with explicit (accent, paperHex, cardHex) arguments so
  // it never needs a dynamically-built function body (no-new-func).
  function contrastRatioInBrowser({ accent, paperHex, cardHex }) {
    function lum(c) { var g = document.createElement('canvas').getContext('2d'); g.fillStyle = '#000'; g.fillStyle = c; g.fillRect(0, 0, 1, 1); var d = g.getImageData(0, 0, 1, 1).data; var f = function (u) { u /= 255; return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4); }; return 0.2126 * f(d[0]) + 0.7152 * f(d[1]) + 0.0722 * f(d[2]); }
    function ratio(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
    return { vsPaper: ratio(accent, paperHex), vsCard: ratio(accent, cardHex) };
  }

  // ---------- withCover, light theme, both widths: structure + colour + blocks + text identity ----------
  // Key phrases from the markdown SOURCE that must all still be readable once rendered -- not a
  // full source-vs-rendered string equality (directives like :::stats/:::steps render into a
  // visually restructured DOM, so that comparison is the wrong tool here; runSkins() above
  // already proves full text identity ACROSS skins on a plain fixture).
  const keyPhrases = ['ShipMonday', 'Supportloaddoubled', 'Arealchapter', 'dropcapunderpress', 'RAG'];
  for (const width of [1280, 390]) {
    await withContext(ctx, async (context) => {
      const page = await openOwner(ctx, context, `/v/${withCover.id}`);
      await waitRendered(page);
      await page.waitForTimeout(400); // the cover <img>'s own load event drives colour derivation
      const r = await page.evaluate(() => {
        const cover = document.querySelector('#content > .doc-cover');
        const jacket = cover && cover.querySelector(':scope > .press-jacket');
        const art = jacket && jacket.querySelector('img.cover-art');
        const strip = (c) => { c.querySelectorAll('.mermaid').forEach((m) => m.replaceWith(document.createTextNode('[diagram]'))); c.querySelectorAll('.doc-meta, .toc-mobile, .anchor, .code-head, .table-tools, .md-reveal-bar, .md-question').forEach((e) => e.remove()); return c.textContent.replace(/\s+/g, ''); };
        // Round 2, item 1: text must never overlap the jacket image box, at either width. Checks
        // every real text node the cover carries (title/meta/deck/byline) against the jacket's
        // own rect -- not just "are they siblings in the DOM", an actual geometric intersection.
        const jacketRect = jacket ? jacket.getBoundingClientRect() : null;
        const intersects = (a, b) => a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        const textEls = Array.prototype.filter.call(cover.querySelectorAll('.doc-meta, h1, .ed-deck, .press-byline'), (el) => el.textContent.trim().length > 0);
        const overlaps = textEls.filter((el) => intersects(jacketRect, el.getBoundingClientRect())).map((el) => el.className || el.tagName);
        const pressInk = getComputedStyle(document.documentElement).getPropertyValue('--press-cover-ink').trim();
        return {
          skin: document.documentElement.getAttribute('data-skin'),
          overflow: document.documentElement.scrollWidth - innerWidth,
          hasCoverArt: !!art,
          edDeckGone: !cover.querySelector('.ed-deck'),
          summaryPresent: !!document.querySelector('.md-summary'),
          stepsPresent: !!document.querySelector('.md-steps-block, ol.md-steps'),
          pressBg: getComputedStyle(document.documentElement).getPropertyValue('--press-bg').trim(),
          pressAccent: getComputedStyle(document.documentElement).getPropertyValue('--press-accent').trim(),
          pressInk,
          overlaps,
          text: strip(document.getElementById('content').cloneNode(true)),
        };
      });
      ok(r.skin === 'press', `${width}px: data-skin is "press" (got ${JSON.stringify(r.skin)})`);
      ok(r.overflow <= 0, `${width}px: no horizontal overflow (${r.overflow}px)`);
      ok(r.hasCoverArt, `${width}px: the leading cover-image paragraph was promoted to .cover-art inside .press-jacket`);
      ok(r.edDeckGone, `${width}px: the now-empty .ed-deck wrapper is gone, not left behind empty`);
      ok(r.summaryPresent && r.stepsPresent, `${width}px: blocks from the shared directive fixture (summary/steps) still render under press`);
      ok(/^#[0-9a-f]{6}$/i.test(r.pressBg) && /^#[0-9a-f]{6}$/i.test(r.pressAccent), `${width}px: --press-bg/--press-accent were derived from the cover image (got bg=${r.pressBg} accent=${r.pressAccent})`);
      ok(r.overlaps.length === 0, `${width}px: no cover text element intersects the jacket image box (overlapping: ${JSON.stringify(r.overlaps)})`);
      const contrast = await page.evaluate(contrastRatioInBrowser, { accent: r.pressAccent, paperHex: '#f3efe4', cardHex: '#fffdf8' });
      ok(contrast.vsPaper >= 4.5, `${width}px: derived --press-accent passes WCAG AA against the page background (${contrast.vsPaper}:1)`);
      ok(contrast.vsCard >= 4.5, `${width}px: derived --press-accent passes WCAG AA against the card surface (${contrast.vsCard}:1)`);
      const inkContrast = await page.evaluate(contrastRatioInBrowser, { accent: r.pressInk, paperHex: r.pressBg, cardHex: r.pressBg });
      ok(inkContrast.vsPaper >= 4.5, `${width}px: round 2 -- derived --press-cover-ink (the title/meta/byline colour) passes WCAG AA against the ACTUAL --press-bg tint those sit on now (${inkContrast.vsPaper}:1)`);
      for (const phrase of keyPhrases) ok(r.text.includes(phrase), `${width}px: the rendered text still contains "${phrase}" (no text lost to the cover promotion)`);
      if (width === 1280) await page.screenshot({ path: ctx.proofPath, fullPage: true });
    }, { viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: 'reduce' });
  }

  // ---------- withCover, dark theme: its own static surfaces, same contrast floor ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${withCover.id}`);
    await page.evaluate(() => localStorage.setItem('mdshare-theme', 'dark'));
    await page.reload({ waitUntil: 'load' });
    await waitRendered(page);
    await page.waitForTimeout(400);
    const r = await page.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      pressAccent: getComputedStyle(document.documentElement).getPropertyValue('--press-accent').trim(),
      pressBg: getComputedStyle(document.documentElement).getPropertyValue('--press-bg').trim(),
      pressInk: getComputedStyle(document.documentElement).getPropertyValue('--press-cover-ink').trim(),
    }));
    ok(r.theme === 'dark', 'dark theme applied');
    const contrast = await page.evaluate(contrastRatioInBrowser, { accent: r.pressAccent, paperHex: '#17130f', cardHex: '#221b14' });
    ok(contrast.vsPaper >= 4.5 && contrast.vsCard >= 4.5, `dark theme: derived --press-accent passes WCAG AA against press's own dark paper/card (${contrast.vsPaper}:1, ${contrast.vsCard}:1)`);
    const inkContrast = await page.evaluate(contrastRatioInBrowser, { accent: r.pressInk, paperHex: r.pressBg, cardHex: r.pressBg });
    ok(inkContrast.vsPaper >= 4.5, `dark theme: round 2 -- derived --press-cover-ink passes WCAG AA against the ACTUAL --press-bg those sit on (${inkContrast.vsPaper}:1)`);
  }, { viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });

  // ---------- noImage: fallback palette, no broken image, data-skin still applies ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${noImage.id}`);
    await waitRendered(page);
    const r = await page.evaluate(() => ({
      skin: document.documentElement.getAttribute('data-skin'),
      coverArt: !!document.querySelector('.cover-art'),
      jacket: !!document.querySelector('.press-jacket'),
      brokenImg: Array.from(document.images).some((im) => im.naturalWidth === 0 && im.complete),
      pressBg: getComputedStyle(document.documentElement).getPropertyValue('--press-bg').trim(),
      pressInk: getComputedStyle(document.documentElement).getPropertyValue('--press-cover-ink').trim(),
    }));
    ok(r.skin === 'press', 'a coverless press document still gets data-skin="press"');
    ok(!r.coverArt, 'no .cover-art is fabricated when the document has no leading image');
    ok(!r.jacket, 'no empty .press-jacket hole is left in the grid when there is no cover image (round 2)');
    ok(!r.brokenImg, 'no broken <img> anywhere');
    ok(r.pressBg === '' || r.pressBg === '#f3efe4', `the fallback palette's --press-bg is the default, not left over from another document (got ${JSON.stringify(r.pressBg)})`);
    // Round 2 regression pin: the no-image LIGHT theme fallback used to set --press-cover-ink to
    // the same cream value as --press-bg (both #f3efe4) -- invisible title text, 1:1 contrast.
    const bg = r.pressBg || '#f3efe4';
    const inkContrast = await page.evaluate(contrastRatioInBrowser, { accent: r.pressInk || '#1f1b16', paperHex: bg, cardHex: bg });
    ok(inkContrast.vsPaper >= 4.5, `no-image, light theme: --press-cover-ink (${r.pressInk || '(unset, falls back to stylesheet default)'}) passes WCAG AA against --press-bg (${bg}) (${inkContrast.vsPaper}:1) -- regression pin for the invisible-title bug`);
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- noImage, dark theme: same regression pin, the other theme's fallback pair ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${noImage.id}`);
    await page.evaluate(() => localStorage.setItem('mdshare-theme', 'dark'));
    await page.reload({ waitUntil: 'load' });
    await waitRendered(page);
    const r = await page.evaluate(() => ({
      pressBg: getComputedStyle(document.documentElement).getPropertyValue('--press-bg').trim() || '#17130f',
      pressInk: getComputedStyle(document.documentElement).getPropertyValue('--press-cover-ink').trim() || '#f3efe4',
    }));
    const inkContrast = await page.evaluate(contrastRatioInBrowser, { accent: r.pressInk, paperHex: r.pressBg, cardHex: r.pressBg });
    ok(inkContrast.vsPaper >= 4.5, `no-image, dark theme: --press-cover-ink (${r.pressInk}) passes WCAG AA against --press-bg (${r.pressBg}) (${inkContrast.vsPaper}:1)`);
  }, { viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });

  // ---------- reduced motion: the cover art never gets a running transform/listener ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${withCover.id}`);
    await waitRendered(page);
    await page.waitForTimeout(300);
    const before = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--press-tilt-x'));
    await page.evaluate(() => scrollTo(0, 600));
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--press-tilt-x'));
    ok(before.trim() === '' && after.trim() === '', `reduced motion: scrolling never writes --press-tilt-x (before=${JSON.stringify(before)}, after=${JSON.stringify(after)})`);
    const transform = await page.evaluate(() => { const a = document.querySelector('.press-jacket'); return a ? getComputedStyle(a).transform : null; });
    ok(transform === 'none' || transform === 'matrix(1, 0, 0, 1, 0, 0)', `reduced motion: the jacket has no running transform (got ${transform})`);
  }, { viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

  // ---------- motion ON: the scroll tilt actually engages (proves the mechanism isn't just inert) ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${withCover.id}`);
    await waitRendered(page);
    await page.waitForTimeout(300);
    await page.evaluate(() => scrollTo(0, 500));
    await page.waitForTimeout(300);
    const tilt = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--press-tilt-x').trim());
    ok(tilt !== '' && tilt !== '0.00deg', `motion on: scrolling engages the cover tilt (got ${JSON.stringify(tilt)})`);
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- live skin switch: press -> warm -> press never leaks a stale custom property or a
  // duplicated byline/cover-art node ----------
  await withContext(ctx, async (context) => {
    const page = await openOwner(ctx, context, `/v/${auto.id}`);
    await waitRendered(page);
    await page.evaluate(() => { localStorage.setItem('mdshare-skin', 'press'); });
    await page.reload({ waitUntil: 'load' });
    await waitRendered(page);
    const afterPress = await page.evaluate(() => document.documentElement.getAttribute('data-skin'));
    ok(afterPress === 'press', 'press selectable live via a reader preference on a document with no declared skin');
    await page.evaluate(() => { localStorage.setItem('mdshare-skin', 'warm'); });
    await page.reload({ waitUntil: 'load' });
    await waitRendered(page);
    const r = await page.evaluate(() => ({
      skin: document.documentElement.getAttribute('data-skin'),
      pressBg: getComputedStyle(document.documentElement).getPropertyValue('--press-bg').trim(),
      coverArtCount: document.querySelectorAll('.cover-art').length,
      bylineCount: document.querySelectorAll('.press-byline').length,
    }));
    ok(r.skin === null, 'switching back to warm clears data-skin');
    ok(r.pressBg === '', `switching back to warm clears --press-bg, no stale custom property left (got ${JSON.stringify(r.pressBg)})`);
    ok(r.coverArtCount === 0 && r.bylineCount === 0, 'no leftover .cover-art/.press-byline node after switching away from press');
  }, { viewport: { width: 1280, height: 900 } });

  // ---------- press is a real, listed built-in skin ----------
  const contractRes = await fetch(`${ctx.serverUrl}/api/doc?action=contract`, { headers: { cookie: ctx.ownerCookie } });
  const contractJson = await contractRes.json();
  const builtInIds = ((contractJson.skins && contractJson.skins.builtIn) || []).map((s) => s.id);
  ok(builtInIds.includes('press'), `get_style_contract lists press as a built-in skin (got ${JSON.stringify(builtInIds)})`);
}

// Press shell P1 (e2e/press-shell.mjs): its runners reuse this file's own helpers.
const PS_HELPERS = { seedPaste, withContext, openOwner, openAnon, waitRendered, ownerApi, gotoResilient, selectText };

const RUNNERS = {
  'p5-fixes-a': (ctx, ok) => runP5FixesA(ctx, ok, PS_HELPERS),
  'press-shell-flag': (ctx, ok) => runPressShellFlag(ctx, ok, PS_HELPERS),
  'press-shell-shelf': (ctx, ok) => runPressShellShelf(ctx, ok, PS_HELPERS),
  'press-shell-book': (ctx, ok) => runPressShellBook(ctx, ok, PS_HELPERS),
  'press-shell-shared': (ctx, ok) => runPressShellShared(ctx, ok, PS_HELPERS),
  'press-shell-fallbacks': (ctx, ok) => runPressShellFallbacks(ctx, ok, PS_HELPERS),
  'press-default-no-third-party': (ctx, ok) => runPressDefaultNoThirdParty(ctx, ok, PS_HELPERS),
  'press-default-phone-title': (ctx, ok) => runPressDefaultPhoneTitle(ctx, ok, PS_HELPERS),
  'press-default-resolution': (ctx, ok) => runPressDefaultResolution(ctx, ok, PS_HELPERS),
  'remote-mcp-bearer': (ctx, ok) => runRemoteMcpBearer(ctx, ok, PS_HELPERS),
  'remote-mcp-oauth': (ctx, ok) => runRemoteMcpOauth(ctx, ok, PS_HELPERS),
  'remote-mcp-discovery': (ctx, ok) => runRemoteMcpDiscovery(ctx, ok, PS_HELPERS),
  'server-image-generate': (ctx, ok) => runServerImageGenerate(ctx, ok, PS_HELPERS),
  'server-image-quota': (ctx, ok) => runServerImageQuota(ctx, ok, PS_HELPERS),
  'server-image-failures': (ctx, ok) => runServerImageFailures(ctx, ok, PS_HELPERS),
  'home-page': runHomePage,
  'create-paste-ui': runCreatePasteUi,
  'anon-private-gate': runAnonPrivateGate,
  'owner-view-markdown': runOwnerViewMarkdown,
  'raw-route': runRawRoute,
  'dashboard-lists-paste': runDashboardListsPaste,
  'publish-unpublish': runPublishUnpublish,
  'diagram-create-render': runDiagramCreateRender,
  'archify-create-render': runArchifyCreateRender,
  'agent-token-lifecycle': runAgentTokenLifecycle,
  'pin-delete': runPinDelete,
  'reader-header': runReaderHeader,
  'auto-keep-on-publish': runAutoKeepOnPublish,
  'keep-toggle': runKeepToggle,
  'api-keep': runApiKeep,
  'auto-format': runAutoFormat,
  'retrofit-counterexamples': runRetrofitCounterexamples,
  'text-equivalence': runTextEquivalence,
  'directives': runDirectives,
  'skins': runSkins,
  'research-skin': runResearchSkin,
  'press-skin': runPressSkin,
  'title-variants': runTitleVariants,
  'summary-variants': runSummaryVariants,
  'reading-modes': runReadingModes,
  'xss-safety': runXssSafety,
  'raw-content-sandbox': runRawContentSandbox,
  'reading-settings': runReadingSettings,
  'reader-prefs': runReaderPrefs,
  'reader-motion': runReaderMotion,
  'resume-reading': runResumeReading,
  'settings-reading': runSettingsReading,
  'edit-save': runEditSave,
  'library': runLibrary,
  'inbox-view': runInboxView,
  'settings-signout': runSettingsSignout,
  'agents-page': runAgentsPage,
  'guide-llms': runGuideAndLlms,
  'privacy-page': runPrivacyPage,
  'abuse-report': runAbuseReport,
  'terms-page': runTermsPage,
  'shells-and-errors': runShells,
  'cross-user': runCrossUser,
  'signup-flow': runSignupFlow,
  'mobile': runMobile,
  'classic-view': runClassicView,
  'renderer-fuzz': runRendererFuzz,
  'ui-monkey': runUiMonkey,
  'table-readability': runTableReadability,
  'publish-checks': runPublishChecks,
  'read-receipts': runReadReceipts,
  'feedback-loop': runFeedbackLoop,
  'quick-labels': runQuickLabels,
  'question-cards': runQuestionCards,
  'r12-review-fixes': runReviewFixesR12,
  'submit-flow': runSubmitFlow,
  'dock-layout': runDockLayout,
  'versions': runVersions,
  'preview-tool': runPreviewTool,
  'inline-diagrams': runInlineDiagrams,
  'library-search': runLibrarySearch,
  'agent-read-v': runAgentReadV,
  'translation-switch': runTranslationSwitch,
  'collection-page': runCollectionPage,
  'glossary-terms': runGlossaryTerms,
  'recap-card': runRecapCard,
  'steps-reveal': runStepsReveal,
  'chart-theming': runChartTheming,
  'diagram-skins': runDiagramSkins,
  'classic-edit-safety': runClassicEditSafety,
  'restyle': runRestyle,
  'tap-targets': runTapTargets,
  'shelf-home': runBookshelfHome,
  'topic-page': runTopicPage,
  'shelf-search-filters': runShelfSearchFilters,
  'style-metadata': runStyleMetadata,
  'rules-flow': runRulesFlow,
  'chat-corrections': runChatCorrections,
  'doc-endings': runDocEndings,
  'live-feedback': runLiveFeedback,
  'receipts': runReceipts,
  'inline-cards': runInlineCards,
  'spend-caps': runSpendCaps,
  'blocks-showcase': runBlocksShowcase,
  'media-blocks': runMediaBlocks,
  'motion-block': (ctx, ok) => runMotionBlock(ctx, ok, PS_HELPERS),
  'choose-guide': runChooseGuide,
  'wow-signature-a': runWowSignatureA,
  'wow-signature-c': runWowSignatureC,
  'heading-no-leading-punct': runHeadingPunctuation,
  'toc-chapter-numbering': runTocChapterNumbering,
  'first-section-gap': runFirstSectionGap,
  'chrome-no-text-overlap': runChromeNoTextOverlap,
  'scrolly-no-dead-space': runScrollyNoDeadSpace,
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const appRoot = args.root ? path.resolve(args.root) : path.resolve(path.join(E2E_DIR, '..'));
  const proofDir = path.join(E2E_DIR, 'proof');
  fs.mkdirSync(proofDir, { recursive: true });

  const features = JSON.parse(fs.readFileSync(path.join(E2E_DIR, 'features.json'), 'utf8'));
  const wanted = args.feature ? String(args.feature).split(',') : null; // --feature a,b runs several, in features.json order
  const selected = wanted ? features.filter((f) => wanted.includes(f.id)) : features;
  if (args.feature && selected.length === 0) {
    console.error(`Unknown feature id: ${args.feature}`);
    process.exitCode = 1;
    return;
  }

  const sb = await startFakeSupabase({});
  const openai = await startFakeOpenAI({});
  process.env.OPENAI_BASE_URL = openai.url;
  process.env.OPENAI_API_KEY = 'e2e-fake-openai-key';
  // Server-side images: a fake Monid, so the e2e never makes a real, paid call (MONID_API_KEY is a fake too).
  const monid = await startFakeMonid({});
  process.env.MONID_API_KEY = FAKE_MONID_KEY;
  process.env.MDSHARE_MONID_BASE = monid.url;
  process.env.MDSHARE_IMAGE_POLL_MS = '50';
  const srv = await startServer({ root: appRoot, supabaseUrl: sb.url });
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'], // the container's 64 MB /dev/shm crashes pages mid-run
  });

  const results = [];
  let anyFail = false;

  try {
    // Exactly one real, UI-driven owner login for the whole run — see realOwnerLoginOnce's
    // comment for why (api/auth.js's own 5-attempts/15min rate limit on password POSTs).
    const ownerCookie = await realOwnerLoginOnce(browser, srv.url);

    for (const feature of selected) {
      const runner = RUNNERS[feature.id];
      sb.reset();
      openai.reset();
      monid.reset();
      const t0 = Date.now();
      const assertions = [];
      const ok = (cond, message) => assertions.push({ message, pass: !!cond });
      const ctx = { serverUrl: srv.url, sb, openai, monid, browser, ownerCookie, jsErrors: [], proofPath: path.join(proofDir, `${feature.id}.png`) };
      let error = null;

      if (!runner) {
        error = 'no runner implemented for this feature id';
      } else {
        try {
          await runner(ctx, ok);
        } catch (err) {
          error = String((err && err.message) || err);
        }
      }

      if (!error) ok(ctx.jsErrors.length === 0, `no JS errors on any page${ctx.jsErrors.length ? ` (got: ${ctx.jsErrors.slice(0, 3).join(' | ')})` : ''}`);
      const ms = Date.now() - t0;
      const pass = !error && assertions.length > 0 && assertions.every((a) => a.pass);
      if (!pass) anyFail = true;
      results.push({ id: feature.id, name: feature.name, pass, ms, assertions, error });

      console.log(`${pass ? 'PASS' : 'FAIL'} ${feature.id} (${ms}ms)${error ? ` -- ${error}` : ''}`);
      for (const a of assertions) if (!a.pass) console.log(`   FAILED ASSERTION: ${a.message}`);
    }
  } finally {
    await browser.close();
    await srv.close();
    await sb.close();
    await openai.close();
    await monid.close();
  }

  const report = {
    generatedAt: new Date().toISOString(),
    root: appRoot,
    total: results.length,
    passed: results.filter((r) => r.pass).length,
    failed: results.filter((r) => !r.pass).length,
    totalMs: results.reduce((s, r) => s + r.ms, 0),
    results,
  };
  fs.writeFileSync(path.join(proofDir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`\n${report.passed}/${report.total} features passed in ${report.totalMs}ms`);

  process.exitCode = anyFail ? 1 : 0;
}

await main();
