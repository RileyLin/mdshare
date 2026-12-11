// Abuse reports (launch-2026-12-11 P2): the Report link, the report form, the owner's takedown, the
// 3-distinct-reporter auto-unpublish, and who may do or see each of those.
import test from 'node:test';
import assert from 'node:assert/strict';
import { useFakeDb, responseRecorder, userCookie } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
delete process.env.OPENAI_API_KEY;

const db = await useFakeDb();
const { default: render } = await import('../api/render.js');
const { default: archifyRender } = await import('../api/archify-render.js');
const { default: auth } = await import('../api/auth.js');
const { default: dashboard } = await import('../api/dashboard.js');
const { ipKey, reporterHash, docFooterLinks, groupReports, THRESHOLD, PER_IP_DAILY } = await import('../api/_lib/abuse.js');
const { openAbuseReports, sessionOwner } = await import('../api/_lib/tenant.js');
test.after(() => db.close());

const FUTURE = '2999-01-01T00:00:00Z';
const OWNER = await userCookie(1);
const B = await userCookie(2);
const C = await userCookie(3);

const paste = (id, owner, extra = {}) => ({ table: 'mdshare_pastes', row: { id, owner_id: owner, title: `T ${id}`, content: `# Title ${id}\n\nbody of ${id}`, is_public: true, expires_at: FUTURE, pinned: true, created_at: '2026-12-01T00:00:00Z', ...extra } });
function reset() {
  db.sb.reset();
  for (const u of [{ id: 2, label: 'B' }, { id: 3, label: 'C' }]) db.sb.seed('mdshare_users', structuredClone(u));
  for (const r of [
    paste('ownerPub01', 1), paste('ownerPriv1', 1, { is_public: false }),
    paste('bPub000001', 2), paste('bPub000002', 2), paste('bPriv00001', 2, { is_public: false }),
    paste('cPub000001', 3),
    { table: 'mdshare_diagrams', row: { id: 'bDiagPub01', owner_id: 2, title: 'D', svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>', markdown: null, is_public: true, expires_at: FUTURE, pinned: true } },
    { table: 'mdshare_archify', row: { id: 'bArchPub01', owner_id: 2, kind: 'architecture', title: 'A', html: '<!DOCTYPE html><html><body></body></html>', ir: null, markdown: null, is_public: true, expires_at: FUTURE, pinned: true } },
  ]) db.sb.seed(r.table, structuredClone(r.row));
}
// The in-memory limiter is keyed per address, so every test files from addresses nobody else used.
const ipN = (() => { let n = 0; return () => `198.51.100.${++n}`; })();

async function call(handler, req) {
  const res = responseRecorder();
  await handler({ method: 'GET', query: {}, headers: {}, ...req }, res);
  return res;
}
const page = (id, headers = {}, query = {}) => call(render, { query: { id, ...query }, headers: { accept: 'text/html', ...headers } });
const formGet = (id, headers = {}, type = 'paste') => call(render, { query: { kind: 'report', type, id }, headers });
const formPost = (body, headers = {}) => call(render, { method: 'POST', query: { kind: 'report' }, headers: { 'content-type': 'application/json', ...headers }, body });
const report = (id, ip, extra = {}, headers = {}) => formPost({ id, type: 'paste', reason: 'spam', ...extra }, { 'x-vercel-forwarded-for': ip, ...headers });
const rows = () => db.sb.tables.mdshare_abuse_reports;
const pasteRow = (id) => db.sb.tables.mdshare_pastes.find((r) => r.id === id);
const events = () => db.sb.tables.mdshare_events.filter((e) => e.kind === 'abuse_report');

test('the Report link: only on a PUBLIC page, only for someone who is not its owner', async () => {
  reset();
  const hasReport = (res) => /id="report-link"/.test(String(res.body));
  // Pure rule
  assert.match(docFooterLinks({ kind: 'paste', id: 'x1', isPublic: true, owner: false }), /id="report-link"/);
  assert.doesNotMatch(docFooterLinks({ kind: 'paste', id: 'x1', isPublic: false, owner: false }), /report/);
  assert.doesNotMatch(docFooterLinks({ kind: 'paste', id: 'x1', isPublic: true, owner: true }), /report/);
  assert.match(docFooterLinks({ kind: 'paste', id: 'x1', isPublic: false, owner: true }), /href="\/terms"/, 'Terms is always there');

  const anon = await page('bPub000001');
  assert.equal(anon.statusCode, 200);
  assert.ok(hasReport(anon), 'anonymous reader of a public page sees Report');
  assert.match(anon.body, /href="\/report\?type=paste&id=bPub000001"/);
  assert.match(anon.body, /href="\/terms"/);
  assert.ok(hasReport(await page('bPub000001', { cookie: C })), 'another signed-in user sees Report on a public page');
  assert.ok(!hasReport(await page('bPub000001', { cookie: B })), 'the owner does not');
  assert.ok(!hasReport(await page('bPub000001', { cookie: B }, { as: 'reader' })), 'not even previewing as a reader');
  assert.ok(!hasReport(await page('bPriv00001', { cookie: B })), 'a private page (its owner viewing it) has no Report');
  const gate = await page('bPriv00001');
  assert.equal(gate.statusCode, 401);
  assert.ok(!hasReport(gate), 'the private gate has no Report');
  // Diagram and archify pages
  const d = await call(render, { query: { kind: 'diagram', id: 'bDiagPub01' }, headers: {} });
  assert.match(d.body, /href="\/report\?type=diagram&id=bDiagPub01"/);
  const dOwn = await call(render, { query: { kind: 'diagram', id: 'bDiagPub01' }, headers: { cookie: B } });
  assert.ok(!hasReport(dOwn));
  const a = await call(archifyRender, { query: { id: 'bArchPub01' }, headers: {} });
  assert.match(a.body, /href="\/report\?type=archify&id=bArchPub01"/);
  assert.ok(!hasReport(await call(archifyRender, { query: { id: 'bArchPub01' }, headers: { cookie: B } })));
});

test('the form: no account, no third-party script; the same refusal for private, missing, expired and own pages', async () => {
  reset();
  const ok = await formGet('bPub000001');
  assert.equal(ok.statusCode, 200);
  for (const r of ['spam', 'phishing', 'illegal', 'harassment', 'other']) assert.match(ok.body, new RegExp(`name="reason" value="${r}"`));
  assert.match(ok.body, /<form class="report-card" id="report-form" method="post" action="\/report">/);
  assert.match(ok.body, /name="note"[^>]*maxlength="500"/);
  const scripts = [...ok.body.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(scripts.every((s) => s.startsWith('/')), `only first-party scripts (${scripts.join(', ')})`);
  assert.ok(!/<form[\s\S]*<script/.test(ok.body.slice(ok.body.indexOf('<form'), ok.body.indexOf('</form>'))), 'no script inside the form');
  assert.match(ok.headers['content-security-policy'], /form-action 'self'/);
  assert.match(ok.headers['x-robots-tag'], /noindex/);

  const refusals = [
    await formGet('bPriv00001'), await formGet('doesNotExist'), await formGet('bPub000001', { cookie: B }), await formGet('ownerPriv1'),
  ];
  for (const r of refusals) { assert.equal(r.statusCode, 404); assert.match(r.body, /can’t be reported/); }
  db.sb.tables.mdshare_pastes.find((r) => r.id === 'cPub000001').expires_at = '2001-01-01T00:00:00Z';
  assert.equal((await formGet('cPub000001')).statusCode, 404, 'expired');
  assert.equal((await formGet('bDiagPub01', {}, 'diagram')).statusCode, 200);
  assert.equal((await formGet('bDiagPub01', {}, 'nonsense')).statusCode, 404, 'an unknown type means a paste, and that id is not a paste');
});

test('POST files one report: stored hashed, owner event written, nothing identifying kept', async () => {
  reset();
  const ip = ipN();
  const res = await report('bPub000001', ip, { note: '  line one\nline two\u0007 ' + 'x'.repeat(600) });
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /Thanks, we got your report/);
  assert.equal(rows().length, 1);
  const r = rows()[0];
  assert.equal(r.owner_id, 1, 'filed under the site owner');
  assert.equal(r.author_id, 2, "the reported document's author");
  assert.equal(r.doc_kind, 'paste'); assert.equal(r.doc_id, 'bPub000001'); assert.equal(r.reason, 'spam'); assert.equal(r.status, 'open');
  assert.equal(r.ip_hash.length, 32); assert.equal(r.ip_hash, reporterHash({ headers: { 'x-vercel-forwarded-for': ip } }));
  assert.ok(r.note.length <= 500 && !r.note.includes('\n') && !r.note.includes('\u0007') && r.note.startsWith('line one line two'));
  assert.ok(!JSON.stringify(db.sb.tables).includes(ip), 'the address itself is stored nowhere');
  const ev = events();
  assert.equal(ev.length, 1);
  assert.match(ev[0].message, /report on paste\/bPub000001: spam/);
  assert.equal(ev[0].detail.reason, 'spam');
  assert.equal(pasteRow('bPub000001').is_public, true, 'one report does not unpublish');
});

test('POST validation: bad reason, honeypot, private, own, missing and malformed bodies store nothing', async () => {
  reset();
  const cases = [
    [await report('bPub000001', ipN(), { reason: 'nope' }), 400],
    [await report('bPub000001', ipN(), { reason: undefined }), 400],
    [await report('bPriv00001', ipN()), 404],
    [await report('missing001', ipN()), 404],
    [await report('bPub000001', ipN(), {}, { cookie: B }), 404],
    [await report('../etc', ipN()), 404],
    [await formPost('not json', { 'x-vercel-forwarded-for': ipN() }), 400],
    [await formPost({ id: 'bPub000001', type: 'paste', reason: 'x'.repeat(5000) }, { 'x-vercel-forwarded-for': ipN() }), 400],
  ];
  for (const [res, status] of cases) assert.equal(res.statusCode, status, String(res.body).slice(0, 200));
  assert.match(cases[0][0].body, /Pick what’s wrong/);
  const bot = await report('bPub000001', ipN(), { website: 'http://spam.example' });
  assert.equal(bot.statusCode, 200, 'a bot gets the same thank-you');
  assert.equal(rows().length, 0);
  // A page on another site must not be able to turn its visitors into "distinct reporters".
  const evil = await report('bPub000001', ipN(), {}, { origin: 'https://evil.example', host: 'mdshare.example' });
  assert.equal(evil.statusCode, 403);
  assert.equal((await report('bPub000001', ipN(), {}, { 'sec-fetch-site': 'cross-site' })).statusCode, 403);
  assert.equal(rows().length, 0);
  assert.equal((await report('bPub000001', ipN(), {}, { origin: 'https://mdshare.example', host: 'mdshare.example', 'sec-fetch-site': 'same-origin' })).statusCode, 200, 'the form on the site itself works');
  reset();
  // A form-encoded post (what the browser sends without JavaScript)
  const form = await formPost('id=bPub000001&type=paste&reason=phishing&note=looks+like+a+bank', { 'content-type': 'application/x-www-form-urlencoded', 'x-vercel-forwarded-for': ipN() });
  assert.equal(form.statusCode, 200);
  assert.equal(rows().length, 1); assert.equal(rows()[0].reason, 'phishing'); assert.equal(rows()[0].note, 'looks like a bank');
});

test('rate limit: one report per document per address, five an hour in memory, a durable daily cap from the database', async () => {
  reset();
  const ip = ipN();
  assert.equal((await report('bPub000001', ip)).statusCode, 200);
  const dup = await report('bPub000001', ip);
  assert.equal(dup.statusCode, 200); assert.equal(rows().length, 1, 'the same address reporting the same document again adds nothing');
  // five allowed per hour per address (the duplicate above counted as one of them), the sixth is a 429 with Retry-After
  const docs = ['bPub000002', 'cPub000001', 'bDiagPub01'];
  const kinds = ['paste', 'paste', 'diagram'];
  for (let i = 0; i < docs.length; i++) assert.equal((await report(docs[i], ip, { type: kinds[i] })).statusCode, 200, docs[i]);
  const limited = await report('bPub000001', ip, { reason: 'illegal' });
  assert.equal(limited.statusCode, 429);
  assert.ok(Number(limited.headers['retry-after']) > 0);
  assert.equal(rows().length, 4);
  // The durable cap: this address already filed PER_IP_DAILY reports according to the database (a cold instance's view).
  reset();
  const ip2 = ipN();
  const h = reporterHash({ headers: { 'x-vercel-forwarded-for': ip2 } });
  for (let i = 0; i < PER_IP_DAILY; i++) db.sb.seed('mdshare_abuse_reports', { id: `rpt_seed${i}`, doc_kind: 'paste', doc_id: `other${i}`, reason: 'spam', ip_hash: h, author_id: 2 });
  const capped = await report('bPub000001', ip2);
  assert.equal(capped.statusCode, 429);
  assert.equal(rows().length, PER_IP_DAILY, 'nothing more was stored');
});

test('auto-unpublish: 3 distinct reporters in 24h hide that one document, alert the owner, and touch nothing else', async () => {
  reset();
  const [a, b, c] = [ipN(), ipN(), ipN()];
  assert.equal((await report('bPub000001', a)).statusCode, 200);
  assert.equal((await report('bPub000001', b, { reason: 'phishing' })).statusCode, 200);
  assert.equal(pasteRow('bPub000001').is_public, true, `two reporters (threshold ${THRESHOLD}) leave it public`);
  assert.equal((await report('bPub000001', c, { reason: 'harassment' })).statusCode, 200);
  assert.equal(pasteRow('bPub000001').is_public, false, 'the third distinct reporter unpublishes it');
  assert.ok(rows().every((r) => r.status === 'auto_unpublished'));
  // Only that document: the same author's other page, another user's page, the diagram and the owner's own stay public.
  for (const id of ['bPub000002', 'cPub000001', 'ownerPub01']) assert.equal(pasteRow(id).is_public, true, id);
  assert.equal(db.sb.tables.mdshare_diagrams[0].is_public, true);
  assert.equal(db.sb.tables.mdshare_archify[0].is_public, true);
  assert.equal(pasteRow('bPub000001').pinned, true, 'nothing but is_public changed');
  assert.equal(pasteRow('bPub000001').content, '# Title bPub000001\n\nbody of bPub000001');
  const auto = events().find((e) => e.detail && e.detail.auto);
  assert.ok(auto, 'the owner gets an abuse_report event for the automatic action');
  assert.match(auto.message, /auto-unpublished paste\/bPub000001: 3 reporters/);
  // Once hidden, the page no longer offers or accepts a report.
  assert.equal((await formGet('bPub000001')).statusCode, 404);
  assert.equal((await report('bPub000001', ipN())).statusCode, 404);
});

test('the threshold counts distinct reporters, only open reports, only the last 24 hours', async () => {
  reset();
  // The same address 3 times never reaches it (and is stored once).
  const same = ipN();
  for (let i = 0; i < 3; i++) await report('bPub000001', same);
  assert.equal(rows().length, 1);
  // IPv6 addresses inside one /64 are one reporter; so are an IPv4 and its ::ffff: form.
  assert.equal(ipKey('2001:db8:1:2:aaaa::1'), ipKey('2001:db8:1:2:bbbb::9'));
  assert.notEqual(ipKey('2001:db8:1:3::1'), ipKey('2001:db8:1:2::1'));
  assert.equal(ipKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(ipKey('203.0.113.7'), '203.0.113.7');
  reset();
  await report('bPub000001', '2001:db8:1:2:aaaa::1');
  await report('bPub000001', '2001:db8:1:2:bbbb::9');
  await report('bPub000001', ipN());
  assert.equal(rows().length, 2, 'the second address in the same /64 is the same reporter: no new row');
  assert.equal(pasteRow('bPub000001').is_public, true, 'and only two distinct reporters');
  // Old and already-closed reports do not count.
  reset();
  db.sb.seed('mdshare_abuse_reports', { id: 'rpt_old1', doc_kind: 'paste', doc_id: 'bPub000001', reason: 'spam', ip_hash: 'old1', author_id: 2, created_at: new Date(Date.now() - 30 * 3600 * 1000).toISOString() });
  db.sb.seed('mdshare_abuse_reports', { id: 'rpt_old2', doc_kind: 'paste', doc_id: 'bPub000001', reason: 'spam', ip_hash: 'old2', author_id: 2, status: 'dismissed' });
  await report('bPub000001', ipN());
  assert.equal(pasteRow('bPub000001').is_public, true, 'one fresh open report plus two stale ones stays public');
  // The same id in another table is another document.
  reset();
  db.sb.seed('mdshare_abuse_reports', { id: 'rpt_d1', doc_kind: 'diagram', doc_id: 'bPub000001', reason: 'spam', ip_hash: 'd1', author_id: 2 });
  db.sb.seed('mdshare_abuse_reports', { id: 'rpt_d2', doc_kind: 'diagram', doc_id: 'bPub000001', reason: 'spam', ip_hash: 'd2', author_id: 2 });
  await report('bPub000001', ipN());
  assert.equal(pasteRow('bPub000001').is_public, true, 'diagram reports do not add to the paste with the same id');
});

test('owner takedown: one click unpublishes through the Share path; only the owner session may', async () => {
  reset();
  await report('bPub000001', ipN(), { note: 'scam' });
  const id = rows()[0].id;
  const act = (action, body, cookie) => call(auth, { method: 'POST', query: { action }, headers: cookie ? { cookie } : {}, body });
  assert.equal((await act('takedown', { report_id: id })).statusCode, 401, 'anonymous');
  assert.equal((await act('takedown', { report_id: id }, B)).statusCode, 403, "the author can't use it");
  assert.equal((await act('takedown', { report_id: id }, C)).statusCode, 403, 'another user cannot');
  assert.equal((await act('dismiss-report', { report_id: id }, C)).statusCode, 403);
  assert.equal(pasteRow('bPub000001').is_public, true, 'nothing changed yet');
  assert.equal((await act('takedown', {}, OWNER)).statusCode, 400);
  assert.equal((await act('takedown', { report_id: 'rpt_nope' }, OWNER)).statusCode, 404);
  const calls0 = db.calls.length;
  const done = await act('takedown', { report_id: id }, OWNER);
  assert.equal(done.statusCode, 200, JSON.stringify(done.body));
  assert.equal(done.body.unpublished, true);
  assert.equal(pasteRow('bPub000001').is_public, false);
  assert.equal(pasteRow('bPub000002').is_public, true, 'other pages of that author stay public');
  assert.equal(rows()[0].status, 'taken_down'); assert.ok(rows()[0].handled_at);
  const patches = db.calls.slice(calls0).filter((c) => c.method === 'PATCH' && c.path.endsWith('/mdshare_pastes'));
  assert.equal(patches.length, 1);
  assert.deepEqual(patches[0].body, { is_public: false }, 'the write is exactly the Share toggle: is_public false');
  assert.match(decodeURIComponent(patches[0].query), /owner_id=eq\.2/, "scoped to the document's own owner");
  assert.match(decodeURIComponent(patches[0].query), /id=eq\.bPub000001/);
  assert.ok(events().some((e) => e.detail && e.detail.owner_action === 'takedown'));
});

test('dismiss closes the reports without unpublishing; the kill switch link is the existing disable-user action', async () => {
  reset();
  await report('cPub000001', ipN());
  const id = rows()[0].id;
  const dismissed = await call(auth, { method: 'POST', query: { action: 'dismiss-report' }, headers: { cookie: OWNER }, body: { report_id: id } });
  assert.equal(dismissed.statusCode, 200);
  assert.equal(pasteRow('cPub000001').is_public, true);
  assert.equal(rows()[0].status, 'dismissed');
  const off = await call(auth, { method: 'POST', query: { action: 'disable-user' }, headers: { cookie: OWNER }, body: { user_id: 3, disabled: true } });
  assert.equal(off.statusCode, 200, 'the existing kill switch still works');
  assert.equal((await page('cPub000001')).statusCode, 401, "the disabled author's public page answers like a missing one");
});

test('the owner Inbox lists the reports and offers the three actions; nobody else sees the section', async () => {
  reset();
  await report('bPub000001', ipN(), { reason: 'phishing', note: 'fake <b>login</b> page' });
  await report('ownerPub01', ipN());
  const inbox = (cookie) => call(dashboard, { query: { view: 'inbox' }, headers: { cookie } });
  const mine = await inbox(OWNER);
  assert.equal(mine.statusCode, 200);
  assert.match(mine.body, /id="abuse-reports"/);
  assert.match(mine.body, /\/v\/bPub000001/);
  assert.match(mine.body, /Phishing or malware ×1/);
  assert.match(mine.body, /fake &lt;b&gt;login&lt;\/b&gt; page/, 'the note is escaped');
  assert.match(mine.body, /data-act="takedown"/); assert.match(mine.body, /data-act="dismiss"/);
  const items = mine.body.split('<article class="abuse-item').slice(1);
  assert.equal(items.length, 2);
  const forB = items.find((s) => s.includes('/v/bPub000001')), forOwner = items.find((s) => s.includes('/v/ownerPub01'));
  assert.match(forB, /data-author="2"/); assert.match(forB, /data-act="disable"/, "a link to disable the author's account");
  assert.doesNotMatch(forOwner, /data-act="disable"/, "the owner's own page has no disable button");
  assert.match(mine.body, /abuse-inbox\.js/);
  for (const cookie of [B, C]) {
    const other = await inbox(cookie);
    assert.equal(other.statusCode, 200);
    assert.doesNotMatch(other.body, /abuse-reports|bPub000001|abuse-inbox/);
  }
  assert.equal((await inbox(undefined)).statusCode, 401);
  // After an auto-unpublish the group shows as such, with no Unpublish button.
  await report('bPub000001', ipN()); await report('bPub000001', ipN());
  const auto = await inbox(OWNER);
  const g = auto.body.split('<article class="abuse-item').slice(1).find((s) => s.includes('/v/bPub000001'));
  assert.match(g, /auto-unpublished/); assert.doesNotMatch(g, /data-act="takedown"/);
  assert.equal(groupReports(rows()).length, 2);
});

test('reads and closes are the owner session only (tenant-level), and an unmigrated table never breaks /inbox', async () => {
  reset();
  await report('bPub000001', ipN());
  const bP = sessionOwner({ headers: { cookie: B } });
  await assert.rejects(() => openAbuseReports(bP), (e) => e.status === 403);
  await assert.rejects(() => openAbuseReports(null), (e) => e.status === 403);
  const oP = sessionOwner({ headers: { cookie: OWNER } });
  assert.equal((await openAbuseReports(oP)).length, 1);
  // Simulate migration 036 not applied yet: PostgREST answers 404 for the table.
  const realFetch = global.fetch;
  global.fetch = (url, opts) => (String(url).includes('/mdshare_abuse_reports') ? Promise.resolve({ ok: false, status: 404, text: async () => '{"code":"42P01"}', json: async () => ({}) }) : realFetch(url, opts));
  try {
    const inbox = await call(dashboard, { query: { view: 'inbox' }, headers: { cookie: OWNER } });
    assert.equal(inbox.statusCode, 200, '/inbox still loads');
    assert.doesNotMatch(inbox.body, /abuse-reports/);
    const res = await report('bPub000002', ipN());
    assert.equal(res.statusCode, 503, 'the form says "temporarily unavailable" instead of crashing');
  } finally { global.fetch = realFetch; }
});
