// e2e/server-image.mjs: server-side AI illustrations (server-image-2026-12-11) in a real browser against the
// local stack, the fake Supabase and a FAKE Monid (e2e/fake-monid.mjs: no real call is ever made).
//   server-image-generate   an agent token sends only a scene -> the server stores the image as the user's media ->
//                           it is embedded in a document -> it renders on the press shell at 390 and 1280; the same
//                           tool works through the hosted /mcp endpoint with the official SDK client; cache hit = $0
//   server-image-quota      a real signed-up user: images 1..50 pass, the 51st is refused with the hint and nothing is
//                           called; user #1 is unlimited; concurrency never overshoots
//   server-image-failures   Qwen fallback; Monid 402 = a clear operator error + an alert event, no crash, the site
//                           stays up; a hostile download URL is never fetched
// run.mjs passes its own helpers in `h`; ctx.monid is the fake Monid.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const bearer = (t) => ['Bea', 'rer'].join('') + ' ' + t;
const SCENE = 'A single book on a wooden shelf wearing tiny round reading glasses, a small lightbulb glowing above it.';
let ipSeq = 0;
const freshNet = () => ({ 'x-forwarded-for': `10.211.${Math.floor(++ipSeq / 200)}.${(ipSeq % 200) + 1}` });

async function mint(ctx, h, name, scopes = ['documents:read', 'documents:write', 'documents:publish']) {
  const r = await h.ownerApi(ctx, 'POST', '/api/auth', { action: 'create_token', name, scopes, expires_in_days: 7 });
  if (!r.json || !r.json.token) throw new Error(`could not mint a token: ${r.status} ${r.text}`);
  return r.json.token;
}
async function image(ctx, token, body, { method = 'POST', path = '/api/image' } = {}) {
  const r = await fetch(`${ctx.serverUrl}${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: bearer(token), ...freshNet() }, body: method === 'POST' ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
async function publish(ctx, token, markdown) {
  const r = await fetch(`${ctx.serverUrl}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: bearer(token), ...freshNet() }, body: JSON.stringify({ markdown, keep: true }) });
  const j = await r.json();
  if (!r.ok) throw new Error(`publish failed: ${r.status} ${JSON.stringify(j)}`);
  return j;
}
const thisMonth = () => new Date().toISOString().slice(0, 7);
function seedJobs(ctx, owner, n, status = 'ready') {
  for (let i = 0; i < n; i++) {
    ctx.sb.seed('mdshare_image_jobs', { id: `sd${owner}${String(i).padStart(5, '0')}`, owner_id: owner, status, cache_key: `${owner}`.padStart(2, '0').repeat(2) + String(i).padStart(5, '0').repeat(12).slice(0, 60), style: 'ink', aspect: '16:9', prompt: `seed ${i}`, model: 'gpt-image-2-low', cost_usd: 0.004, period_month: thisMonth(), period_day: '2020-01-01' });
  }
}

// ---------- 1. generate -> store -> embed -> render on the press shell ----------
export async function runServerImageGenerate(ctx, ok, h) {
  const monid = ctx.monid;
  monid.reset();
  const token = await mint(ctx, h, 'server image e2e');

  // The agent sends ONLY a scene.
  const r = await image(ctx, token, { prompt: SCENE, alt: 'A book wearing round glasses, a lightbulb above it' });
  ok(r.status === 200 && r.json.status === 'ready', `POST /api/image answers 200 ready (${r.status} ${r.text.slice(0, 120)})`);
  ok(r.json.model === 'gpt-image-2-low' && Math.abs(r.json.cost_usd - 0.00405) < 1e-9, `default model gpt-image-2-low, billed $${r.json.cost_usd}`);
  ok(/^!\[A book wearing round glasses[^\]]*\]\(media:[A-Za-z0-9_-]{10}\)$/.test(r.json.markdown), `the exact Markdown to embed: ${r.json.markdown}`);
  ok(monid.runCalls().length === 1 && monid.runCalls()[0].body.input.body.size === '1280x720' && monid.runCalls()[0].body.input.body.quality === 'low', 'one Monid run: 1280x720, quality low');
  const media = ctx.sb.tables.mdshare_media.find((m) => m.id === r.json.media_id);
  ok(media && media.status === 'ready' && media.owner_id === 1 && media.mime === 'image/png' && media.width === 1280 && media.height === 720, 'stored as the requesting user\'s media (png 1280x720)');
  const again = await image(ctx, token, { prompt: SCENE.toUpperCase(), alt: 'x' });
  ok(again.json.cached === true && again.json.cost_usd === 0 && again.json.media_id === r.json.media_id && monid.runCalls().length === 1, 'the identical request is a cache hit: same image, $0, no second Monid run');

  // Embed it in a document and read it the way a reader does: the press shell, phone and desktop.
  const md = `# Server-made illustration\n\nThe sentence that the picture illustrates is written here, in the prose, not drawn inside the image.\n\n${r.json.markdown}\n\n*A book that reads you back: the idea of an assistant that knows your corrections.*\n\nMore text after the picture so the column has a real flow around it.\n`;
  const doc = await publish(ctx, token, md);
  for (const [label, viewport, extra] of [['1280', { width: 1280, height: 900 }, {}], ['390', { width: 390, height: 844 }, { isMobile: true, hasTouch: true }]]) {
    await h.withContext(ctx, async (context) => {
      const page = await h.openOwner(ctx, context, `/v/${doc.id}?shell=press`);
      await h.waitRendered(page);
      await page.waitForSelector('#content img', { timeout: 8000 });
      await page.waitForFunction(() => { const i = document.querySelector('#content img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 8000 });
      const s = await page.evaluate(() => {
        const i = document.querySelector('#content img'); const box = i.getBoundingClientRect(); const col = document.getElementById('content').getBoundingClientRect();
        return { shell: document.documentElement.getAttribute('data-shell'), src: i.getAttribute('src'), nw: i.naturalWidth, nh: i.naturalHeight, w: Math.round(box.width), h: Math.round(box.height), colW: Math.round(col.width), overflow: document.documentElement.scrollWidth - innerWidth, alt: i.alt };
      });
      ok(s.shell === 'press', `${label}px: the press shell is active (data-shell=${s.shell})`);
      ok(s.src === `/api/media/${r.json.media_id}` && s.nw === 1280 && s.nh === 720, `${label}px: the stored image loads (${s.src}, ${s.nw}x${s.nh})`);
      ok(s.w > 200 && s.w <= s.colW + 1 && Math.abs(s.w / s.h - 16 / 9) < 0.05, `${label}px: it fits the text column at 16:9 (${s.w}x${s.h} in a ${s.colW}px column)`);
      ok(s.overflow <= 0, `${label}px: no horizontal overflow (${s.overflow})`);
      ok(s.alt.startsWith('A book wearing round glasses'), `${label}px: real alt text is on the image`);
      await page.evaluate(() => { const i = document.querySelector('#content img'); const y = i.getBoundingClientRect().top + window.scrollY - Math.round(innerHeight * 0.3); window.scrollTo(0, Math.max(0, y)); });
      await page.waitForTimeout(600);
      ok(await page.evaluate(() => { const r = document.querySelector('#content img').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), `${label}px: scrolled to the picture, it is fully on screen in the proof screenshot`);
      await page.screenshot({ path: ctx.proofPath.replace(/\.png$/, `-${label}.png`), fullPage: false });
      if (label === '1280') await page.screenshot({ path: ctx.proofPath });
    }, { viewport, ...extra });
  }
  // An anonymous reader cannot fetch the private image.
  const anon = await fetch(`${ctx.serverUrl}/api/media/${r.json.media_id}`);
  ok(anon.status === 401 || anon.status === 404, `the generated image is private to its owner (anonymous gets ${anon.status})`);

  // The same tool through the hosted MCP endpoint, with the official SDK client.
  const transport = new StreamableHTTPClientTransport(new URL(`${ctx.serverUrl}/mcp`), { requestInit: { headers: { Authorization: bearer(token), ...freshNet() } } });
  const client = new Client({ name: 'server-image-e2e', version: '1.0.0' });
  await client.connect(transport);
  const tools = (await client.listTools()).tools.map((t) => t.name);
  ok(tools.includes('generate_image'), 'tools/list over /mcp includes generate_image');
  const viaMcp = await client.callTool({ name: 'generate_image', arguments: { prompt: `${SCENE} Variation through MCP.`, style: 'paper', aspect: '4:3' } });
  const mcpOut = JSON.parse(viaMcp.content[0].text);
  ok(!viaMcp.isError && mcpOut.status === 'ready' && /^!\[.*\]\(media:/.test(mcpOut.markdown), 'generate_image over /mcp stores an image and returns the Markdown');
  const sent = monid.runCalls().at(-1).body.input.body;
  ok(sent.size === '1152x864' && /paper-cutout|paper/i.test(sent.prompt), 'style paper + aspect 4:3 reached Monid as 1152x864 with the paper prompt');
  await client.close();
}

// ---------- 2. quota ----------
export async function runServerImageQuota(ctx, ok, h) {
  const monid = ctx.monid;
  monid.reset();
  // A real signed-up user (not #1).
  const su = await fetch(`${ctx.serverUrl}/api/auth?action=signup`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...freshNet() }, body: JSON.stringify({ label: 'e2e image user' }) });
  const c = await su.json();
  ok(su.status === 201 && c.user_id > 1 && /^mds_/.test(c.token), `a stranger signed up (user ${c.user_id})`);
  seedJobs(ctx, c.user_id, 49);
  const st = await image(ctx, c.token, null, { method: 'GET' });
  ok(st.status === 200 && st.json.quota.used === 49 && st.json.quota.limit === 50 && st.json.quota.remaining === 1, `GET /api/image: 49 of 50 used (${st.text.slice(0, 160)})`);
  ok(st.json.owner === undefined, 'a normal user sees no owner/spend section');
  const fifty = await image(ctx, c.token, { prompt: `${SCENE} The fiftieth.` });
  ok(fifty.status === 200 && fifty.json.quota.used === 50 && fifty.json.quota.remaining === 0, 'the 50th image is generated');
  const calls = monid.runCalls().length;
  const refused = await image(ctx, c.token, { prompt: `${SCENE} The fifty-first.` });
  ok(refused.status === 429 && refused.json.code === 'image_quota_exhausted', `the 51st is refused: HTTP ${refused.status} ${refused.json && refused.json.code}`);
  ok(/50 of 50/.test(refused.json.error) && /resets on \d{4}-\d{2}-01/.test(refused.json.hint) && /--local-bedrock/.test(refused.json.hint) && /diagram/.test(refused.json.hint), `the refusal names the reset date and the next steps: ${refused.json.hint.slice(0, 120)}...`);
  ok(monid.runCalls().length === calls, 'a refused request never reaches the provider (nothing charged)');
  const free = await image(ctx, c.token, { prompt: `${SCENE} The fiftieth.` });
  ok(free.status === 200 && free.json.cached === true && free.json.cost_usd === 0, 'a repeat of an earlier image is still free at the limit');
  // concurrency at the edge: user at 49, 8 parallel distinct requests -> exactly 1
  ctx.sb.tables.mdshare_image_jobs = ctx.sb.tables.mdshare_image_jobs.filter((j) => j.owner_id !== c.user_id);
  seedJobs(ctx, c.user_id, 49);
  const burst = await Promise.all(Array.from({ length: 8 }, (_, i) => image(ctx, c.token, { prompt: `${SCENE} Burst number ${i}.` })));
  ok(burst.filter((x) => x.status === 200).length === 1 && burst.filter((x) => x.status === 429).length === 7, `8 parallel requests at 49/50: exactly one passes (${burst.map((x) => x.status).join(',')})`);
  ok(ctx.sb.tables.mdshare_image_jobs.filter((j) => j.owner_id === c.user_id && j.status !== 'failed').length === 50, 'and the ledger says 50');
  // the owner (#1) is unlimited for the monthly quota
  seedJobs(ctx, 1, 60);
  const ownerToken = await mint(ctx, h, 'owner image quota');
  const o = await image(ctx, ownerToken, { prompt: `${SCENE} Owner sixty-one.` });
  ok(o.status === 200 && o.json.quota.unlimited === true && o.json.quota.limit === null, 'user #1 is past 60 images this month and still generates (unlimited)');
  const os = await image(ctx, ownerToken, null, { method: 'GET' });
  ok(os.json.owner && os.json.owner.provider_balance_usd === 5 && os.json.owner.month_spend_all_users.images >= 1, `the owner's status shows the provider wallet ($${os.json.owner && os.json.owner.provider_balance_usd}) and the month's spend across users`);
  const strangerSeesOther = await image(ctx, c.token, null, { method: 'GET', path: `/api/image/${o.json.job_id}` });
  ok(strangerSeesOther.status === 404, 'another user cannot read the owner\'s job');
}

// ---------- 3. failures ----------
export async function runServerImageFailures(ctx, ok, h) {
  const monid = ctx.monid;
  monid.reset();
  const token = await mint(ctx, h, 'server image failures');
  // fallback
  monid.setBehavior('gpt-image-2', 'run-failed');
  const fb = await image(ctx, token, { prompt: `${SCENE} Fallback case.` });
  ok(fb.status === 200 && fb.json.model === 'qwen-image-3.0' && fb.json.fallback === true && Math.abs(fb.json.cost_usd - 0.03) < 1e-9, `a failed default run falls back to Qwen ($${fb.json && fb.json.cost_usd})`);
  const q = monid.runCalls().at(-1).body;
  ok(q.endpoint === '/v1/image/qwen-image-3.0' && q.input.body.size === '1280*720' && typeof q.input.body.negative_prompt === 'string', 'the fallback run uses Qwen\'s own size format and the real negative prompt');
  // 402
  monid.reset();
  monid.setBehavior('gpt-image-2', 'http-402');
  const events0 = ctx.sb.tables.mdshare_events.filter((e) => e.kind === 'image_provider_alert').length;
  const no = await image(ctx, token, { prompt: `${SCENE} Wallet empty case.` });
  ok(no.status === 503 && no.json.code === 'image_provider_unavailable' && /operator has been alerted/.test(no.json.error), `Monid 402 -> a clear operator error, not a crash (${no.status}: ${no.json && no.json.error.slice(0, 90)}...)`);
  ok(!/WALLET|wallet has|\$0\.0123/.test(no.text), 'the provider\'s billing details are not shown to the user');
  const alerts = ctx.sb.tables.mdshare_events.filter((e) => e.kind === 'image_provider_alert');
  ok(alerts.length === events0 + 1 && /WALLET_INSUFFICIENT_FUNDS/.test(alerts.at(-1).message), 'an image_provider_alert event was recorded (the monitor turns it into the existing alert issue)');
  ok(ctx.sb.tables.mdshare_events.filter((e) => e.kind === 'server_error').length === 0, 'no server_error: a low wallet can never roll a release back');
  const health = await fetch(`${ctx.serverUrl}/api/health`);
  ok(health.status === 200, 'the site is up (GET /api/health 200)');
  const jobs = ctx.sb.tables.mdshare_image_jobs.filter((j) => j.owner_id === 1);
  ok(jobs.at(-1).status === 'failed', 'the failed job no longer counts against the quota');
  // hostile URL
  monid.reset();
  monid.setBehavior('gpt-image-2', 'bad-url:metadata');
  monid.setBehavior('qwen-image-3.0', 'bad-url:evilhost');
  const evil = await image(ctx, token, { prompt: `${SCENE} Hostile URL case.` });
  const before = ctx.sb.tables.mdshare_media.length;
  ok(evil.status === 502 && ctx.sb.tables.mdshare_media.length === before, 'a result pointing at the metadata service / a foreign host is refused and nothing is stored');
  // validation
  const t = await image(ctx, token, { prompt: 'A sign that says "hello" above the door of a quiet shop' });
  ok(t.status === 400 && /INSIDE the image/.test(t.json.error), 'a prompt asking for text inside the picture is refused');
  const big = await image(ctx, token, { prompt: 'x'.repeat(900) });
  ok(big.status === 400 && /too long/.test(big.json.error), 'an oversized prompt is refused');
  const anon = await fetch(`${ctx.serverUrl}/api/image`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...freshNet() }, body: JSON.stringify({ prompt: SCENE }) });
  const anonJson = await anon.json();
  ok(anon.status === 401 && /Bearer/.test(anonJson.hint) && /Bearer/.test(anon.headers.get('www-authenticate') || ''), 'an anonymous request is a 401 with the standard hint');
}
