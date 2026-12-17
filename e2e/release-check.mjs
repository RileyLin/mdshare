#!/usr/bin/env node
// e2e/release-check.mjs — checks a LIVE deployment (production by default).
//
//   node e2e/release-check.mjs --url https://... [--mode release|monitor] [--expect-commit <sha>]
//                              [--seed N] [--out dir]
//
// release: runs right after CI promotes a commit. Waits until /api/health reports that commit,
//          then checks pages, gates, a real private create, renderer fuzzing with a fresh random
//          seed, random clicks, and new server errors since the release. Exit 1 -> CI rolls back.
// monitor: runs every 30 minutes. Same checks without creating anything, plus the error log
//          (MDSHARE_MONITOR_KEY): any server error or more than 5 client errors in the window fails.
// Optional MDSHARE_CANARY_TOKEN (documents:write + documents:publish) adds publish/unpublish of a
// throwaway private document through the API.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { makeDocs, checkInPage, monkey } from './fuzz.mjs';

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i > -1 ? args[i + 1] : d; };
const BASE = (arg('url', 'https://mdshare-rileylins-projects.vercel.app')).replace(/\/$/, '');
const MODE = arg('mode', 'monitor');
const EXPECT = (arg('expect-commit', '') || '').slice(0, 12);
const SEED = Number(arg('seed', String(Math.floor(Math.random() * 1e9))));
const OUT = path.resolve(arg('out', 'e2e/proof/release'));
const KEY = process.env.MDSHARE_MONITOR_KEY || '';
const CANARY = process.env.MDSHARE_CANARY_TOKEN || '';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, pass, detail = '') => { results.push({ name, pass: !!pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(p, opts = {}) {
  const r = await fetch(BASE + p, { redirect: 'manual', ...opts });
  return { status: r.status, type: r.headers.get('content-type') || '', headers: r.headers, text: await r.text() };
}
const startedAt = new Date();

// 1. The right commit is live and the database answers.
let health;
const deadline = Date.now() + (MODE === 'release' ? 8 * 60 * 1000 : 0);
for (;;) {
  try { const h = await get('/api/health'); health = { status: h.status, ...JSON.parse(h.text) }; } catch (e) { health = { error: e.message }; }
  if (!EXPECT || (health.commit && EXPECT.startsWith(health.commit.slice(0, 7))) || Date.now() > deadline) break;
  await sleep(10000);
}
check('health: database reachable', health && health.ok === true && health.db === 'ok', JSON.stringify(health));
if (EXPECT) check('health: the released commit is live', health && health.commit && EXPECT.startsWith(health.commit.slice(0, 7)), `expected ${EXPECT}, live ${health && health.commit}`);

// 2. Public pages and assets.
for (const [p, marker, type] of [
  ['/', 'class="rv-hero"', 'text/html'], // the home hero, not its copy: a headline change must not roll a release back ['/guide', 'Formatting guide', 'text/html'], ['/guide.md', '# Formatting guide', 'markdown'],
  ['/llms.txt', 'guide for AI agents', 'text/plain'], ['/assets/render.js', 'Retrofit contract', 'javascript'], ['/assets/app.js', 'MDShareState', 'javascript'],
  ['/assets/errors.js', 'client_error', 'javascript'], ['/assets/mdshare.css', 'design system', 'css'], ['/vendor/marked-12.0.2.min.js', 'marked v12.0.2', 'javascript'],
  ['/vendor/purify-3.4.18.min.js', 'DOMPurify', 'javascript'],
]) {
  const r = await get(p).catch((e) => ({ status: 0, text: e.message, type: '' }));
  check(`page ${p}`, r.status === 200 && r.text.includes(marker) && r.type.includes(type), `status ${r.status}`);
}

// L5 (adversarial review, 2026-12-02): this asset check used to not exist at all -- a production
// outage serving /assets/contract.generated.js (wrong content-type, 404, a stale CDN edge) would
// silently fall through to render.js/skins.js's own literal fallback lists on every reader's
// page, and nothing here or in monitor.yml would ever notice. Checked both for a 200 with the
// right shape AND that its CONTRACT_VERSION actually matches the live server's own
// api/_lib/contract.js, so a half-deployed asset (new code, old generated file, or vice versa)
// fails this the same way contract-generated-in-sync fails `npm run verify` locally.
{
  const r = await get('/assets/contract.generated.js').catch((e) => ({ status: 0, text: e.message, type: '' }));
  check('page /assets/contract.generated.js', r.status === 200 && r.text.includes('window.MDShareContract') && r.type.includes('javascript'), `status ${r.status}`);
  try {
    process.env.MDSHARE_HMAC_SECRET ||= process.env.SUPABASE_SERVICE_KEY || 'release-check-dummy-secret';
    const { CONTRACT_VERSION } = await import('../api/_lib/contract.js');
    check('contract.generated.js: CONTRACT_VERSION matches the live server\'s api/_lib/contract.js', r.text.includes(`"version": "${CONTRACT_VERSION}"`), `expected version ${CONTRACT_VERSION} in the served asset`);
  } catch (e) {
    check('contract.generated.js: CONTRACT_VERSION matches the live server\'s api/_lib/contract.js', false, `could not load local contract.js to compare: ${e.message}`);
  }
}

// Rollback rehearsal: shipping public/release-drill.txt containing "fail" makes this check fail on
// purpose, so the automatic rollback can be exercised for real. Absent in normal releases.
{
  const d = await get('/release-drill.txt').catch(() => ({ status: 0, text: '' }));
  check('rollback drill marker absent', !(d.status === 200 && /fail/i.test(d.text)), d.status === 200 ? 'drill marker deployed' : '');
}

// 3. Gates and error pages.
for (const [p, status, marker] of [['/dashboard', 401, 'Welcome back'], ['/settings', 401, 'Welcome back'], ['/v/zzzzzzzzz0', 401, 'Private or expired'], ['/d/zzzzzzzzz0', 401, 'Private or expired'], ['/a/zzzzzzzzz0', 401, 'Private or expired'], ['/c', 401, 'This content is private'], ['/c/zzzzzzzzz0', 401, 'This content is private']]) {
  const r = await get(p);
  check(`gate ${p} -> ${status}`, r.status === status && r.text.includes(marker), `status ${r.status}`);
}

// Remote MCP (2026-12-10): the discovery documents and the endpoint itself must answer on the live site
// (a missing rewrite, or a function that cannot load its tool table, is a 404/500 here), with no writes.
{
  const prm = await get('/.well-known/oauth-protected-resource/mcp').catch((e) => ({ status: 0, text: e.message }));
  let j = {}; try { j = JSON.parse(prm.text); } catch { /* reported below */ }
  check('remote MCP: protected-resource metadata', prm.status === 200 && /\/mcp$/.test(j.resource || '') && Array.isArray(j.authorization_servers) && j.authorization_servers.length === 1, `status ${prm.status}`);
  const as = await get('/.well-known/oauth-authorization-server').catch((e) => ({ status: 0, text: e.message }));
  let a = {}; try { a = JSON.parse(as.text); } catch { /* reported below */ }
  check('remote MCP: authorization-server metadata (S256 only, registration, token)', as.status === 200 && JSON.stringify(a.code_challenge_methods_supported) === '["S256"]' && /\/oauth\/token$/.test(a.token_endpoint || '') && /\/oauth\/register$/.test(a.registration_endpoint || ''), `status ${as.status}`);
  const anon = await get('/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }).catch((e) => ({ status: 0, text: e.message, headers: new Headers() }));
  check('remote MCP: POST /mcp without a token is 401 with the discovery pointer', anon.status === 401 && /resource_metadata="[^"]*oauth-protected-resource/.test(anon.headers.get('www-authenticate') || ''), `status ${anon.status}`);
  const bad = await get('/oauth/authorize?client_id=mdcl_zzzzzzzzzzzzzzzzzzzz&redirect_uri=https%3A%2F%2Fevil.example%2Fcb&response_type=code').catch((e) => ({ status: 0, text: e.message, headers: new Headers() }));
  check('remote MCP: an unknown client at /oauth/authorize is an error page, never a redirect', bad.status === 400 && !bad.headers.get('location'), `status ${bad.status}`);
  if (CANARY) {
    const call = (method, params) => fetch(`${BASE}/mcp`, { method: 'POST', headers: { Authorization: 'Bearer ' + CANARY, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));
    const list = await call('tools/list').catch((e) => ({ status: 0, json: { error: e.message } }));
    check('remote MCP: tools/list with the canary token', list.status === 200 && Array.isArray(list.json.result && list.json.result.tools) && list.json.result.tools.length >= 19, `status ${list.status}`);
    const who = await call('tools/call', { name: 'auth_status', arguments: {} }).catch((e) => ({ status: 0, json: { error: e.message } }));
    const text = who.json.result && who.json.result.content && who.json.result.content[0] && who.json.result.content[0].text;
    check('remote MCP: a tool runs in process (auth_status answers as the canary token)', who.status === 200 && !who.json.result.isError && /"ok": true/.test(text || ''), `status ${who.status}`);
  }
}

// Server-side images (2026-12-11): the route is wired and gated. NOTHING is generated here: a release check must
// never depend on (or spend) a paid provider call, and a low image-provider wallet must never roll a release back.
{
  const anon = await get('/api/image').catch((e) => ({ status: 0, text: e.message, headers: new Headers() }));
  let aj = {}; try { aj = JSON.parse(anon.text); } catch { /* reported below */ }
  check('images: GET /api/image without a token is 401 with the Bearer hint', anon.status === 401 && /^Bearer/.test(anon.headers.get('www-authenticate') || '') && /Bearer/.test(aj.hint || ''), `status ${anon.status}`);
  const post = await get('/api/image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'release check: no token, so nothing is generated' }) }).catch((e) => ({ status: 0, text: e.message }));
  check('images: POST /api/image without a token is 401 (no provider call)', post.status === 401, `status ${post.status}`);
  if (CANARY) {
    const st = await fetch(`${BASE}/api/image`, { headers: { Authorization: 'Bearer ' + CANARY } }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) })).catch((e) => ({ status: 0, json: { error: e.message } }));
    check('images: GET /api/image with the canary token answers the quota (read-only, no generation)', st.status === 200 && st.json.quota && typeof st.json.quota.period === 'string' && st.json.default && st.json.default.model === 'gpt-image-2-low', `status ${st.status}`);
  }
}

// Agent-facing failures explain themselves (2026-11-26): search needs a credential, and a token
// sent as x-api-key is told to use Authorization: Bearer in the refusal.
{
  const s = await get('/api/doc?action=search&q=' + encodeURIComponent('缓存命中'));
  check('gate search -> 401 Bearer challenge', s.status === 401 && /^Bearer/.test(s.headers.get('www-authenticate') || '') && !s.text.includes('"results"'), `status ${s.status}`);
  // Since 2026-11-26 a misplaced key only adds the hint to a refusal, so ask /raw (its 404 carries it).
  const k = await get('/raw/zzzzzzzzz0', { headers: { 'x-api-key': 'mds_release_check_not_a_token' } });
  check('agent hint: x-api-key on /raw/ gets the Bearer hint', k.status === 404 && /Send the token as Authorization: Bearer/.test(k.text) && k.headers.get('x-content-type-options') === 'nosniff', `status ${k.status}`);
}

// 4. A real private create (release only): stays private, raw is denied, content never leaks.
if (MODE === 'release') {
  const marker = `release-check-${Date.now().toString(36)}`;
  // Anonymous creates can be switched off (MDSHARE_ANON_CREATE=off, the multi-user beta). Both states
  // are valid; the private-create checks then run on a document made with the canary token instead.
  const c = await fetch(`${BASE}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markdown: `# Release check\n\n${marker}`, ttl: 3600, keep: true }) });
  let body = await c.json().catch(() => ({}));
  const anonOff = c.status === 401;
  if (anonOff) {
    check('create: anonymous POST is refused (anonymous creates off) with a sign-up hint', /sign up|sign in/i.test(body.error || '') && !body.id, `status ${c.status}`);
    body = {};
    if (CANARY) {
      const t = await fetch(`${BASE}/api/share`, { method: 'POST', headers: { Authorization: 'Bear' + 'er ' + CANARY, 'Content-Type': 'application/json' }, body: JSON.stringify({ markdown: `# Release check\n\n${marker}`, ttl: 3600 }) });
      body = await t.json().catch(() => ({}));
      check('create: token POST works', t.status === 200 && body.id && /llms\.txt$/.test(body.format_guide || ''), `status ${t.status}`);
    }
  } else {
    check('create: anonymous POST works, keep ignored', c.status === 200 && body.id && body.kept === false && /llms\.txt$/.test(body.format_guide || ''), `status ${c.status}`);
  }
  if (body.id) {
    const v = await get(`/v/${body.id}`);
    check('create: new document is private (sign-in card, no content)', v.status === 401 && !v.text.includes(marker) && v.headers.get('cache-control') === 'private, no-store', `status ${v.status}`);
    const none = await get('/v/zzzzzzzzz0');
    check('create: a private document looks exactly like a missing one', v.status === none.status && v.text === none.text, `status ${v.status} vs ${none.status}`);
    const raw = await get(`/raw/${body.id}`);
    check('create: raw route denies anonymous reads', raw.status === 404 && !raw.text.includes(marker), `status ${raw.status}`);
  }
}

// 5. Optional canary token: publish and unpublish through the API.
if (CANARY) {
  const auth = { Authorization: 'Bear' + 'er ' + CANARY, 'Content-Type': 'application/json' };
  const marker = `canary-${Date.now().toString(36)}`;
  const c = await (await fetch(`${BASE}/api/share`, { method: 'POST', headers: auth, body: JSON.stringify({ markdown: `# Canary\n\n${marker}`, ttl: 3600 }) })).json().catch(() => ({}));
  const pub = await fetch(`${BASE}/api/pin`, { method: 'PATCH', headers: auth, body: JSON.stringify({ id: c.id, kind: 'paste', is_public: true }) });
  const seen = await get(`/v/${c.id}`);
  check('canary: token can publish; anyone can then read it', pub.ok && seen.status === 200 && seen.text.includes(marker), `publish ${pub.status}, view ${seen.status}`);
  const unpub = await fetch(`${BASE}/api/pin`, { method: 'PATCH', headers: auth, body: JSON.stringify({ id: c.id, kind: 'paste', is_public: false }) });
  const gone = await get(`/v/${c.id}`);
  check('canary: unpublishing gates it again', unpub.ok && gone.status === 401 && !gone.text.includes(marker), `unpublish ${unpub.status}, view ${gone.status}`);
}

// 6. Real browser: no JS errors, renderer fuzzing with a fresh seed, random clicks.
const proxy = process.env.RELEASE_CHECK_PROXY ? { server: process.env.RELEASE_CHECK_PROXY } : undefined;
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined, headless: true, args: ['--no-sandbox'], proxy });
try {
  const context = await browser.newContext({ ignoreHTTPSErrors: !!proxy, viewport: { width: 1360, height: 860 } });
  const jsErrors = [];
  context.on('page', (p) => {
    p.on('pageerror', (e) => jsErrors.push(`${p.url()}: ${e.message}`));
    p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|status of 40[14]/.test(m.text())) jsErrors.push(`${p.url()}: ${m.text()}`); });
  });
  const page = await context.newPage();
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle', timeout: 45000 });
  const stats = await page.locator('#preview .md-stat').count();
  check('browser: home renders its live preview', stats === 4, `${stats} number cards`);
  const fz = await page.evaluate(checkInPage, makeDocs(SEED, 200));
  check(`browser: fuzz ${fz.checked} random documents on the live renderer (seed ${SEED})`, fz.failures.length === 0, fz.failures.length ? `${fz.failures.length} failed; first #${fz.failures[0].index}: ${fz.failures[0].problem}` : `slowest ${fz.slowestMs}ms`);
  const clicks1 = await monkey(page, { steps: 20, seed: SEED, origin: BASE });
  // The monkey clicks with noWaitAfter, so its last click can still be committing a navigation (a link to /)
  // when this goto starts, and Playwright then aborts the goto with "interrupted by another navigation"
  // (it rolled back release b764b44 for exactly that). Only that error is retried, once, after the page settles.
  const guideUrl = `${BASE}/guide`;
  try { await page.goto(guideUrl, { waitUntil: 'networkidle', timeout: 45000 }); } catch (e) {
    if (!/interrupted by another navigation/.test(e.message)) throw e;
    await page.waitForLoadState('load', { timeout: 15000 });
    await page.goto(guideUrl, { waitUntil: 'networkidle', timeout: 45000 });
  }
  const guideOk = await page.locator('#content .md-stats').count();
  const clicks2 = await monkey(page, { steps: 20, seed: SEED + 1, origin: BASE });
  check('browser: guide renders every block', guideOk === 1, `${guideOk} stats blocks`);
  check('browser: no JS errors across pages and random clicks', jsErrors.length === 0, jsErrors.length ? jsErrors.slice(0, 3).join(' | ') : `${clicks1 + clicks2} random actions`);
  await page.screenshot({ path: path.join(OUT, 'guide.png') });
} finally {
  await browser.close();
}

// 7. The error log.
if (KEY) {
  const minutes = MODE === 'release' ? Math.max(5, Math.ceil((Date.now() - startedAt) / 60000) + 2) : 35;
  const r = await get(`/api/health?events=1&since=${minutes}`, { headers: { 'x-monitor-key': KEY } });
  let ev = {}; try { ev = JSON.parse(r.text); } catch { /* reported below */ }
  const server = (ev.counts && ev.counts.server_error) || 0, client = (ev.counts && ev.counts.client_error) || 0;
  check(`errors: no server errors in the last ${minutes} min`, r.status === 200 && server === 0, r.status !== 200 ? `status ${r.status}` : `${server} server errors${ev.top && ev.top.length ? `; top: ${ev.top[0].m}` : ''}`);
  check(`errors: at most 5 browser errors in the last ${minutes} min`, r.status === 200 && client <= 5, `${client} client errors`);
  // The image provider (Monid) needs the operator: a 402/401/403 or a missing key. Only the MONITOR fails on it (it is
  // what opens the prod-alert issue); the RELEASE check ignores it so a low wallet can never roll a release back.
  if (MODE === 'monitor') {
    const pa = (ev.counts && ev.counts.image_provider_alert) || 0;
    const top = (ev.top || []).find((t) => /^image_provider_alert/.test(t.m));
    check(`images: the image provider has not asked for the operator in the last ${minutes} min`, r.status === 200 && pa === 0, `${pa} image_provider_alert event(s)${top ? `; ${top.m}` : ''} (top up the Monid wallet or check MONID_API_KEY)`);
  }
  // COMPAT-CHECK G1 (multi-user): every row of every user table has an owner, or it would vanish
  // from its owner's library. The check needs the database, so it rides on the monitor-key-gated
  // health call (table names only, never counts). mdshare_events may be ownerless by design.
  check('owners: no user-table row without an owner', r.status === 200 && ev.owners && ev.owners.ok === true, ev.owners ? (ev.owners.error || `ownerless: ${(ev.owners.ownerless || []).join(', ')}`) : 'no owners field (pre-multi-user deploy?)');
} else {
  check('errors: monitor key present', MODE !== 'monitor', 'MDSHARE_MONITOR_KEY not set; error log not checked');
}

const failed = results.filter((r) => !r.pass);
const report = { url: BASE, mode: MODE, seed: SEED, expectCommit: EXPECT || null, liveCommit: health && health.commit, at: new Date().toISOString(), passed: results.length - failed.length, failed: failed.length, results };
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
const md = `### ${MODE === 'release' ? 'Release check' : 'Production monitor'}: ${failed.length ? `${failed.length} failed` : 'all passed'}\n\nLive commit \`${report.liveCommit}\`, fuzz seed ${SEED}\n\n${results.map((r) => `- ${r.pass ? '✅' : '❌'} ${r.name}${r.detail && !r.pass ? ` — ${r.detail}` : ''}`).join('\n')}\n`;
fs.writeFileSync(path.join(OUT, 'summary.md'), md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
console.log(`\n${report.passed}/${results.length} checks passed`);
process.exitCode = failed.length ? 1 : 0;
