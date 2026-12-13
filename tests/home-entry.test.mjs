// Home page "Get started" (Riley, 2026-12-12; projects/mdshare/launch-2026-12-11/home-entry/): one-click
// sign-up from the browser, the sign-up token's activity:read scope, the cross-site refusal, and the copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { useFakeDb, responseRecorder, userCookie } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
delete process.env.OPENAI_API_KEY;
delete process.env.MDSHARE_MAX_USERS;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
const db = await useFakeDb();
const { default: auth, SIGNUP_SCOPES, SIGNUP_LIMIT } = await import('../api/auth.js');
const { default: share } = await import('../api/share.js');
const { default: doc } = await import('../api/doc.js');
test.after(() => db.close());

let ipSeq = 0;
const freshIp = () => `10.140.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
const bearer = (raw) => ['Bea', 'rer'].join('') + ' ' + raw;
async function call(handler, req = {}) {
  const res = responseRecorder();
  await handler({ method: 'GET', query: {}, body: undefined, ...req, headers: { host: '127.0.0.1:3000', ...(req.headers || {}) }, socket: { remoteAddress: req.ip || freshIp() } }, res);
  return res;
}
const signup = (body = {}, extra = {}) => call(auth, { method: 'POST', query: { action: 'signup' }, body, ...extra });
const reset = () => { db.sb.reset(); db.calls.length = 0; delete process.env.MDSHARE_MAX_USERS; };

test('sign-up token: activity:read added, nothing else widened', async () => {
  reset();
  assert.deepEqual(SIGNUP_SCOPES, ['documents:read', 'documents:write', 'documents:publish', 'activity:read']);
  for (const never of ['documents:publish:any', 'activity:write', 'style:read', 'style:write', 'rules:read', 'rules:propose', 'corrections:write', 'cards:write']) {
    assert.ok(!SIGNUP_SCOPES.includes(never), `${never} must not be in the one-click sign-up token`);
  }
  const r = await signup({ label: 'web sign-up' });
  assert.equal(r.statusCode, 201);
  const who = await call(auth, { query: { action: 'whoami' }, headers: { authorization: bearer(r.body.token) } });
  assert.deepEqual(who.body.scopes, SIGNUP_SCOPES);
});

test('B4: an answer given on the page is readable by the sign-up token, only its own user\'s, and it cannot resolve or reach the owner stats', async () => {
  reset();
  const a = await signup({});
  const b = await signup({});
  const mk = async (tok, text) => (await call(share, { method: 'POST', body: { markdown: text, keep: true }, headers: { authorization: bearer(tok) } })).body.id;
  const idA = await mk(a.body.token, '# A page\n\n:::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n\nIntent: decision\n:::');
  const idB = await mk(b.body.token, '# B page\n\nbody');
  // The user (browser session, their entry-link cookie) answers on their own page.
  const cookieA = await userCookie(a.body.user_id);
  const ans = await call(doc, { method: 'POST', query: { action: 'feedback' }, body: { id: idA, kind: 'answer', question_key: 'q1', answer: { choice: 'Yes' } }, headers: { cookie: cookieA } });
  assert.equal(ans.statusCode, 200, JSON.stringify(ans.body));
  const seen = await call(doc, { query: { action: 'feedback' }, headers: { authorization: bearer(a.body.token) } });
  assert.equal(seen.statusCode, 200, JSON.stringify(seen.body));
  assert.equal(seen.body.items.length, 1, 'the agent sees the answer on its user\'s page');
  assert.equal(seen.body.items[0].doc_id, idA);
  // User B's token sees none of A's rows.
  const other = await call(doc, { query: { action: 'feedback' }, headers: { authorization: bearer(b.body.token) } });
  assert.equal(other.statusCode, 200);
  assert.deepEqual(other.body.items, []);
  assert.ok(idB);
  // No scope creep: resolving needs activity:write, stats is the owner's.
  const resolve = await call(doc, { method: 'POST', query: { action: 'resolve' }, body: { ids: [seen.body.items[0].id] }, headers: { authorization: bearer(a.body.token) } });
  assert.equal(resolve.statusCode, 403, JSON.stringify(resolve.body));
  const stats = await call(doc, { query: { action: 'stats' }, headers: { authorization: bearer(a.body.token) } });
  assert.ok([401, 403].includes(stats.statusCode), `stats ${stats.statusCode}`);
  // A token may never read drafts.
  const drafts = await call(doc, { query: { action: 'feedback', status: 'draft' }, headers: { authorization: bearer(a.body.token) } });
  assert.equal(drafts.statusCode, 403);
});

test('sign-up: a request a browser marks cross-site is refused before it is counted and creates nothing', async () => {
  reset();
  const ip = freshIp();
  const before = db.sb.tables.mdshare_users.length;
  for (let i = 0; i < 8; i++) {
    const r = await signup({}, { ip, headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(r.statusCode, 403, JSON.stringify(r.body));
  }
  assert.equal(db.sb.tables.mdshare_users.length, before, 'no user, no seat taken');
  // The visitor's own quota is intact: 5 real sign-ups from the same network still work, the sixth is limited.
  assert.equal((await signup({}, { ip, headers: { 'sec-fetch-site': 'same-origin' } })).statusCode, 201);
  for (let i = 0; i < 4; i++) assert.equal((await signup({}, { ip })).statusCode, 201);
  assert.equal((await signup({}, { ip })).statusCode, 429);
  assert.equal(SIGNUP_LIMIT.limit, 5, 'limit unchanged');
});

test('sign-up from the page: same-site and no header (scripts, agents) still work', async () => {
  reset();
  assert.equal((await signup({}, { headers: { 'sec-fetch-site': 'same-site' } })).statusCode, 201);
  assert.equal((await signup({}, { headers: { 'sec-fetch-site': 'none' } })).statusCode, 201);
  assert.equal((await signup({})).statusCode, 201);
});

test('seat cap and 5/hour limit are untouched by the page (beta full answers 403 for the button too)', async () => {
  reset();
  process.env.MDSHARE_MAX_USERS = '1';
  assert.equal((await signup({})).statusCode, 201);
  const full = await signup({}, { headers: { 'sec-fetch-site': 'same-origin' } });
  assert.equal(full.statusCode, 403);
  assert.deepEqual(full.body, { error: 'beta full' });
});

// ---------- the page and the copy ----------
const home = read('public/index.html');
const js = read('public/assets/home.js');

test('home: headline B, the adapted subhead (with the Chinese line) and the reworded steps', () => {
  assert.match(home, /<h1[^>]*>Stop scrolling through walls of<br><em>agent text<\/em>\.<\/h1>/);
  assert.ok(!/One rulebook for all your<br>/.test(home), 'the old headline is gone');
  assert.match(home, /Your agents publish their long answers, plans and reports here instead: clean pages you can read on your phone and answer right on the page\. Every answer and correction you make becomes a rule all your agents follow\./);
  assert.match(home, /<p lang="zh"[^>]*>agent 写的长文，终于能好好读了，还能在页面上直接回答。你的每次回答和纠正都会变成规矩，你用的每个 agent 都照着做。<\/p>/);
  assert.match(home, /<h3>Read it like a page<\/h3><p>Your agents publish here instead of pasting walls of text into chat\. The summary comes first, decisions show up as cards, and it reads well on a phone\.<\/p>/);
  assert.match(home, /<h3>Answer and correct on the page<\/h3><p>Tap a card to decide, tap a line to correct it, or just say it in chat\.<\/p>/);
  assert.match(home, /<h3>Approve the rule<\/h3><p>After a few similar corrections, mdshare proposes a rule\. You approve it/, 'step 3 (the north star) is unchanged');
});

test('home: a Get started button and the panel, with save instructions, in the HTML', () => {
  assert.match(home, /id="get-started"[^>]*>Get started</);
  assert.match(home, /id="gs-panel"/);
  assert.match(home, /id="gs-copy"/);
  assert.match(home, /id="gs-download"/);
  assert.match(home, /id="gs-saved"/);
  assert.match(home, /no email, no password/i);
  assert.match(home, /password manager/i);
  assert.match(home, /anyone who has it/i);
});

test('home.js: sign-up goes through the existing action, the link never touches storage, the URL, a link href or the console', () => {
  assert.match(js, /\/api\/auth\?action=signup/);
  assert.match(js, /\/api\/auth\?action=enter/);
  assert.ok(!/localStorage|sessionStorage|document\.cookie|indexedDB/.test(js.replace(/\/\/.*$/gm, '')), 'no storage of the entry link');
  assert.ok(!/console\./.test(js), 'nothing logged');
  assert.ok(!/history\.(push|replace)State|location\.(hash|search)\s*=[^=]/.test(js), 'the secret is never written into the address bar');
  assert.ok(!/href\s*=\s*[^;]*entry/i.test(js), 'the entry link is never put in an href (no navigation, no referrer)');
  assert.match(js, /beforeunload/, 'leaving before saving asks first');
});

test('home.js: Create link with no account opens Get started instead of a dead-end 401 toast', () => {
  assert.match(js, /r\.status === 401/);
  assert.match(js, /pendingDraft/);
});

test('ENTRY_LINK_HINT keeps its words and now links to Get started (B1)', async () => {
  const { ENTRY_LINK_HINT, privateGatePage, hiddenGatePage } = await import('../api/_lib/ui.js');
  assert.match(ENTRY_LINK_HINT, /^Not the owner\? Open your private entry link in this browser first/);
  assert.match(ENTRY_LINK_HINT, /<a href="\/#get-started">Get started<\/a>/);
  assert.ok(privateGatePage().includes('/#get-started') && hiddenGatePage({}).includes('/#get-started'));
});

test('README and llms.txt open with the approved copy; Hermes Agent is listed where agents are', () => {
  const readme = read('README.md');
  assert.match(readme, /^# mdshare\n\n\*\*Your agents write\. You read, answer and correct\. Every correction becomes a rule all your agents follow\.\*\*/);
  assert.match(readme, /Agents \(Claude Code, Codex, Cursor, OpenClaw, Hermes\.\.\.\) publish long output to mdshare instead of pasting it into chat\./);
  const llms = read('public/llms.txt');
  assert.match(llms, /^# mdshare — guide for AI agents\n\nmdshare turns Markdown into a clean page your user can read and answer on\. When your output is long/);
  assert.match(llms, /call `get_rules`: it returns the rules your user approved from their own corrections\./);
  assert.match(llms, /activity:read/);
  assert.match(read('public/agents.md'), /### Hermes Agent/);
  assert.match(home, /Hermes/);
});

// ---------- B4: the OpenClaw skill can read the answers ----------
test('B4: the sign-up skill has a feedback command that asks for the answers with its token and wraps them as untrusted', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  process.env.MDSHARE_URL = 'http://fake-mdshare.invalid';
  const skill = await import('../skills/openclaw/mdshare/scripts/mdshare.mjs');
  assert.equal(typeof skill.cmdFeedback, 'function');
  const dir = mkdtempSync(join(tmpdir(), 'skill-fb-'));
  const tokenFile = join(dir, 'token.json');
  writeFileSync(tokenFile, JSON.stringify({ token: 'mds_test_token', user_id: 9 }), { mode: 0o600 });
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), auth: init?.headers?.Authorization });
    return new Response(JSON.stringify({ items: [{ id: 'fb_1', kind: 'answer', question_key: 'q1', answer: { choice: 'Yes' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const data = await skill.cmdFeedback(['abc123DEF4'], { status: 'open' }, tokenFile);
    assert.equal(data.items[0].answer.choice, 'Yes');
    assert.match(seen[0].url, /\/api\/doc\?action=feedback&id=abc123DEF4&status=open$/);
    assert.equal(seen[0].auth, 'Bearer mds_test_token');
  } finally { globalThis.fetch = realFetch; rmSync(dir, { recursive: true, force: true }); }
  const src = read('skills/openclaw/mdshare/scripts/mdshare.mjs');
  assert.match(src, /case 'feedback': \{[\s\S]*?wrapUntrusted\(`mdshare:feedback:/);
  assert.match(read('skills/openclaw/mdshare/SKILL.md'), /mdshare\.mjs feedback \[id\]/);
});

test('the page asks for no agent token ({no_token: true}): nothing is minted that nobody holds; agents still get theirs', async () => {
  reset();
  assert.match(js, /no_token: true/);
  const web = await signup({ label: 'web sign-up', no_token: true });
  assert.equal(web.statusCode, 201);
  assert.deepEqual(Object.keys(web.body).sort(), ['entry_url', 'guide', 'token', 'user_id']);
  assert.equal(web.body.token, null);
  assert.equal((db.sb.tables.mdshare_agent_tokens || []).filter((t) => t.owner_id === web.body.user_id).length, 0, 'no token row for the web account');
  // The entry link is the credential: it signs in and the session can publish.
  const secret = web.body.entry_url.split('#')[1];
  const entered = await call(auth, { method: 'POST', query: { action: 'enter' }, body: { secret } });
  assert.equal(entered.statusCode, 200);
  const cookie = entered.headers['set-cookie'].split(';')[0];
  const made = await call(share, { method: 'POST', body: { markdown: '# From the home page\n\nbody' }, headers: { cookie } });
  assert.equal(made.statusCode, 200, JSON.stringify(made.body));
  assert.equal(db.sb.tables.mdshare_pastes.find((p) => p.id === made.body.id).owner_id, web.body.user_id);
  // Only the literal `true` skips it; an agent that sends nothing (or anything else) gets the token as before.
  for (const body of [{}, { no_token: 'true' }, { no_token: 1 }, { no_token: false }]) {
    const r = await signup(body);
    assert.equal(r.statusCode, 201);
    assert.match(r.body.token, /^mds_/, JSON.stringify(body));
  }
  // The seat and the rate limit are charged the same either way.
  reset();
  process.env.MDSHARE_MAX_USERS = '1';
  assert.equal((await signup({ no_token: true })).statusCode, 201);
  assert.equal((await signup({ no_token: true })).statusCode, 403, 'a token-less sign-up still takes a seat');
});
