// Self-serve account data (launch P1, 2026-12-11): "Download all my data" and "Delete my account".
// Contract (projects/mdshare/launch-2026-12-11/p1-account-data/PLAN.md):
//   (a) the export holds only the caller's rows; (b) deletion empties EVERY user table (enumerated from
//   migrations/*.sql, so a future table without coverage fails here), the uploaded files and the users row;
//   (c) another user's data, files and account are untouched; (d) the owner (user #1) is refused, and so is
//   everything that is not the user's own browser session or lacks the typed confirmation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { useFakeDb, userCookie, asUser } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
delete process.env.OPENAI_API_KEY;

const db = await useFakeDb();
const { default: auth } = await import('../api/auth.js');
const { USER_TABLES, SITE_OWNER_UID, Refused, deleteUserRow } = await import('../api/_lib/tenant.js');
const { EXPORT_PLAN, DELETE_ORDER, CONFIRM_PHRASE, deleteAccount } = await import('../api/_lib/account-data.js');
const { sha256Hex } = await import('../api/_lib/agent-tokens.js');
test.after(() => db.close());

// A response that streams like Node's (write/end), so the export's chunks are what a browser would receive.
function streamRecorder() {
  const r = {
    statusCode: 200, headers: {}, chunks: [], headersSent: false, ended: false, destroyed: false, body: undefined,
    status(c) { r.statusCode = c; return r; },
    setHeader(n, v) { r.headers[n.toLowerCase()] = v; },
    getHeader(n) { return r.headers[n.toLowerCase()]; },
    write(c) { r.headersSent = true; r.chunks.push(String(c)); return true; },
    json(v) { r.headersSent = true; r.body = v; return r; },
    send(v) { r.headersSent = true; r.body = v; return r; },
    end() { r.ended = true; return r; },
    destroy() { r.destroyed = true; },
    text() { return r.chunks.join('') || (typeof r.body === 'string' ? r.body : ''); },
  };
  return r;
}
let ipN = 0;
async function call(method, query, { cookie, bearer, body, headers = {} } = {}) {
  const req = {
    method, query, body,
    headers: { ...(cookie ? { cookie } : {}), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers },
    socket: { remoteAddress: `10.9.${Math.floor(++ipN / 250)}.${ipN % 250}` },
  };
  const res = streamRecorder();
  await auth(req, res);
  return res;
}
const exportAs = (cookie, extra) => call('GET', { action: 'export' }, { cookie, ...extra });
const NONE = Symbol('no confirm field');
const deleteAs = (cookie, confirm = CONFIRM_PHRASE, extra = {}) => call('POST', { action: 'delete-account' }, { cookie, body: confirm === NONE ? {} : { confirm }, ...extra });

// ---------- One seeded row per user table, for any user ----------
const FUTURE = '2999-01-01T00:00:00Z';
const SEEDERS = {
  mdshare_pastes: (u, t) => ({ id: `doc${t}`, title: `${t} title`, content: `# ${t} body`, is_public: false, expires_at: FUTURE, pinned: true, collection: `col-${t}`, lang: 'en', root_id: `doc${t}`, version_no: 1 }),
  mdshare_diagrams: (u, t) => ({ id: `dia${t}`, title: `${t} diagram`, svg: `<svg><text>${t}</text></svg>`, expires_at: FUTURE }),
  mdshare_archify: (u, t) => ({ id: `arc${t}`, kind: 'architecture', title: `${t} archify`, html: `<html>${t}</html>`, ir: { t }, expires_at: FUTURE }),
  mdshare_agent_tokens: (u, t) => ({ id: `tok_${t}`, name: `${t} token`, token_hash: sha256Hex(rawToken(t)), expires_at: FUTURE, scopes: ['documents:read'], refresh_family: `fam${t}`, refresh_hash: `rh_${t}` }),
  mdshare_events: (u, t) => ({ id: 1000 + u, kind: 'client_error', message: `${t} event` }),
  mdshare_reads: (u, t) => ({ doc_id: `doc${t}`, open_count: 3 }),
  mdshare_feedback: (u, t) => ({ id: `fb_${t}`, doc_id: `doc${t}`, kind: 'note', note: `${t} feedback note` }),
  mdshare_skins: (u, t) => ({ id: `skin${t}`, name: `${t} skin`, prompt: 'p', base: 'warm', tokens: {} }),
  mdshare_skin_generates: (u, t) => ({ id: `sg${t}` }),
  mdshare_topics: (u, t) => ({ id: `tpc_${t}`, slug: `slug-${t}`, label: `${t} topic` }),
  mdshare_doc_topics: (u, t) => ({ doc_id: `doc${t}`, topic_id: `tpc_${t}` }),
  mdshare_doc_embeddings: (u, t) => ({ doc_id: `doc${t}`, embedding: [0.1, 0.2] }),
  mdshare_doc_structure: (u, t) => ({ id: `doc${t}`, content_hash: 'h', model: 'm' }),
  mdshare_structure_generates: (u, t) => ({ id: `stg${t}` }),
  mdshare_quiz_results: (u, t) => ({ id: `qz${t}`, doc_id: `doc${t}`, score: 1, total: 2 }),
  mdshare_rules: (u, t) => ({ id: `rule${t}`, text: `${t} rule`, category: 'writing', status: 'active' }),
  mdshare_inline_cards: (u, t) => ({ id: `ic${t}`, doc_id: `doc${t}`, root_id: `doc${t}`, anchor_quote: `${t} quote`, kind: 'question' }),
  mdshare_inline_card_generates: (u, t) => ({ id: `icg${t}` }),
  mdshare_media: (u, t) => ({ id: `med${t}`, doc_id: `doc${t}`, storage_path: `media/${t}.png`, mime: 'image/png', bytes: 4, status: 'ready' }),
  mdshare_oauth_codes: (u, t) => ({ code_hash: sha256Hex(`code_${t}`), client_id: 'mdcl_x', redirect_uri: 'http://localhost/cb', code_challenge: `cc_${t}`, scopes: [], expires_at: FUTURE }),
  mdshare_quota_usage: (u, t) => ({ day: '2026-12-11', n: 2 }),
  mdshare_image_jobs: (u, t) => ({ id: `img${t}`, status: 'ready', cache_key: 'a'.repeat(64), style: 'ink', aspect: '1:1', prompt: `${t} image prompt`, model: 'm', run_id: `run_${t}`, period_month: '2026-12', period_day: '2026-12-11', media_id: `med${t}` }),
  mdshare_abuse_reports: (u, t) => ({ id: `ar_${t}`, doc_kind: 'paste', doc_id: `doc${t}`, author_id: u, reason: 'spam', ip_hash: `h${t}`, status: 'open' }), // only used when the table is a USER_TABLE (launch P2)
  mdshare_spend_user_day: (u, t) => ({ day: '2026-12-11', feature: 'chat', calls: 2, est_micro: 100 }),
};
const tagOf = (uid) => `U${uid}x`;
const rawToken = (t) => `mds_raw_${t}_padding-to-pass-the-length-check`;
function seedUser(uid, label) {
  db.sb.seed('mdshare_users', { id: uid, label });
  const t = tagOf(uid);
  for (const table of USER_TABLES) db.sb.seed(table, { ...SEEDERS[table](uid, t), owner_id: uid });
  db.sb.storage.put(`media/${t}.png`, 'PNG!', 'image/png');
}
const rowsOwnedBy = (uid) => Object.fromEntries(USER_TABLES.map((t) => [t, JSON.parse(JSON.stringify(db.sb.tables[t].filter((r) => r.owner_id === uid)))]));
const userRow = (uid) => db.sb.tables.mdshare_users.find((u) => u.id === uid);
const fresh = () => db.sb.reset();

// ---------- Coverage: every user table in the migrations is classified ----------
const migDir = fileURLToPath(new URL('../migrations/', import.meta.url));
const sql = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(migDir + f, 'utf8')).join('\n');
function migrationTables() {
  const owned = new Set();
  const all = new Set();
  for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(mdshare_\w+)\s*\(([\s\S]*?)\n\);/gi)) {
    all.add(m[1]);
    if (/\bowner_id\b/.test(m[2])) owned.add(m[1]);
  }
  for (const m of sql.matchAll(/ALTER TABLE\s+(mdshare_\w+)\s+ADD COLUMN IF NOT EXISTS owner_id\b/gi)) owned.add(m[1]);
  return { all, owned };
}
// Tables with no owner column: the accounts table itself, and a registry that holds no user data.
// Tables whose owner_id is always the site owner (user #1), the RECIPIENT of what is in them, not the person the
// content is about (launch P2's abuse reports: `author_id` is deliberately no foreign key, so a report about a
// deleted account survives it). They may or may not be in USER_TABLES (tenant.js needs them there to query them);
// either way they are not part of any other user's account, so they need no export section. Deleting an account
// still sweeps them by owner_id (the DELETE_ORDER fallback), which is a no-op for anyone but user #1.
const OWNER_RECIPIENT_TABLES = { mdshare_abuse_reports: 'reports about public pages (036): owner_id is user #1, the recipient; the reported author is author_id with no foreign key' };
const covered = (t) => !OWNER_RECIPIENT_TABLES[t];
const NOT_USER_DATA = { mdshare_users: 'the account row; deleted last by deleteUserRow()', mdshare_oauth_clients: 'registry of dynamically registered OAuth apps (033): no owner, no user data',
  mdshare_spend_feature_day: 'global per-feature spend totals (035): no owner, no user data', mdshare_spend_trip: 'one row per day the global spend cap tripped (035): no owner, no user data' };

test('every table in migrations/*.sql with an owner_id is a user table covered by export and deletion (a new table without coverage fails here)', () => {
  const { all, owned } = migrationTables();
  assert.ok(owned.size >= 18, `parsed ${owned.size} owned tables from the migrations; the parser must have broken`);
  for (const t of owned) {
    if (!covered(t)) continue;
    assert.ok(USER_TABLES.includes(t), `${t} has an owner_id column in migrations/ but is missing from USER_TABLES (api/_lib/tenant.js). Add it there, to EXPORT_PLAN and DELETE_ORDER (api/_lib/account-data.js) and to SEEDERS in this test.`);
  }
  for (const t of all) {
    if (!owned.has(t)) assert.ok(NOT_USER_DATA[t], `${t} is created in migrations/ without an owner_id and is not listed as non-user data. If it holds anything a user owns, give it an owner_id and cover it; otherwise list it in NOT_USER_DATA with the reason.`);
  }
  for (const t of USER_TABLES.filter(covered)) assert.ok(owned.has(t), `${t} is in USER_TABLES but no migration gives it an owner_id`);
  assert.deepEqual(Object.keys(EXPORT_PLAN).sort(), USER_TABLES.filter(covered).sort(), 'EXPORT_PLAN must classify exactly the user tables (export a section, or omit with a reason)');
  assert.deepEqual([...DELETE_ORDER].sort(), USER_TABLES.filter(covered).sort(), 'DELETE_ORDER must list exactly the user tables, each once');
  assert.equal(new Set(DELETE_ORDER).size, DELETE_ORDER.length);
  assert.deepEqual(Object.keys(SEEDERS).filter(covered).sort(), USER_TABLES.filter(covered).sort(), 'tests/account-data.test.mjs SEEDERS must seed every user table');
  for (const [t, p] of Object.entries(EXPORT_PLAN)) assert.ok(p.omit ? typeof p.omit === 'string' : p.section && p.order && p.page, `${t}: EXPORT_PLAN entry needs a section/order/page or an omit reason`);
});

// ---------- (a) export ----------
test('(a) the export holds all of the caller\'s rows and none of anyone else\'s, and never a credential', async () => {
  fresh();
  seedUser(11, 'B'); seedUser(12, 'C'); seedUser(SITE_OWNER_UID, 'owner');
  const before = db.calls.length;
  const res = await exportAs(await userCookie(11));
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-disposition'], /^attachment; filename="mdshare-export-user11-\d{4}-\d{2}-\d{2}\.json"$/);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.ok(res.chunks.length > 5, 'streamed in chunks');
  assert.ok(res.ended);
  const raw = res.text();
  const data = JSON.parse(raw);
  assert.equal(data.format, 'mdshare-export');
  assert.deepEqual(data.user, { id: 11, label: 'B', created_at: userRow(11).created_at });
  const t = tagOf(11);
  // every exportable table has a section with exactly B's one row
  for (const [table, plan] of Object.entries(EXPORT_PLAN)) {
    if (plan.omit) { assert.ok(data.notes.omitted.some((o) => o.table === table && o.reason), `${table} omission is stated in the file`); continue; }
    assert.equal(data[plan.section].length, 1, `${plan.section}: one row`);
    assert.ok(JSON.stringify(data[plan.section][0]).includes(t) || ['mdshare_quota_usage', 'mdshare_spend_user_day'].includes(table), `${plan.section} row is B's`);
    assert.ok(!('owner_id' in data[plan.section][0]));
  }
  assert.equal(data.documents[0].content, `# ${t} body`, 'documents carry their content');
  assert.equal(data.documents[0].version_no, 1, 'versions are in the documents section');
  assert.equal(data.feedback[0].note, `${t} feedback note`);
  assert.deepEqual(data.collections, [{ slug: `col-${t}`, documents: [{ id: `doc${t}`, lang: 'en', version_no: 1, root_id: `doc${t}` }] }]);
  assert.equal(data.media[0].url, `/api/media/med${t}`);
  assert.ok(!('storage_path' in data.media[0]));
  assert.equal(data.counts.documents, 1);
  // nobody else's marker, no credential material, no vectors
  assert.ok(!raw.includes(tagOf(12)) && !raw.includes(tagOf(SITE_OWNER_UID)), "no other user's row in the file");
  for (const secret of [sha256Hex(rawToken(t)), `rh_${t}`, `fam${t}`, `cc_${t}`, sha256Hex(`code_${t}`), `media/${t}.png`, '0.1']) assert.ok(!raw.includes(secret), `the file never contains ${secret}`);
  assert.equal(data.tokens[0].name, `${t} token`);
  assert.ok(!('token_hash' in data.tokens[0]) && !('refresh_hash' in data.tokens[0]));
  // every table read for it was scoped by B's owner filter, first
  const reads = db.calls.slice(before).filter((c) => c.method === 'GET' && c.path.startsWith('/rest/v1/mdshare_') && !c.path.endsWith('mdshare_users'));
  assert.ok(reads.length >= 17, `read ${reads.length} tables`);
  for (const c of reads) assert.ok(c.query.startsWith('?owner_id=eq.11&'), `${c.path}${c.query} starts with the owner filter`);
  assert.equal(db.calls.slice(before).filter((c) => c.method !== 'GET').length, 0, 'an export writes nothing');
});

test('(a) a user with no data downloads a valid, empty bundle; the owner can export too', async () => {
  fresh();
  db.sb.seed('mdshare_users', { id: 13, label: 'empty' });
  seedUser(SITE_OWNER_UID, 'owner');
  const empty = JSON.parse((await exportAs(await userCookie(13))).text());
  assert.equal(empty.documents.length, 0);
  assert.deepEqual(empty.collections, []);
  const owner = await exportAs(await userCookie(SITE_OWNER_UID));
  assert.equal(owner.statusCode, 200);
  assert.equal(JSON.parse(owner.text()).documents.length, 1);
});

test('(a) pages through a large table without loading it at once', async () => {
  fresh();
  db.sb.seed('mdshare_users', { id: 14, label: 'big' });
  for (let i = 0; i < 60; i += 1) db.sb.seed('mdshare_pastes', { id: `big${String(i).padStart(3, '0')}`, owner_id: 14, title: `t${i}`, content: 'x', expires_at: FUTURE });
  db.sb.seed('mdshare_pastes', { id: 'other', owner_id: 1, title: 'not mine', content: 'x', expires_at: FUTURE });
  const before = db.calls.length;
  const data = JSON.parse((await exportAs(await userCookie(14))).text());
  assert.equal(data.documents.length, 60);
  assert.equal(new Set(data.documents.map((d) => d.id)).size, 60, 'no row twice, none skipped');
  assert.ok(db.calls.slice(before).filter((c) => c.path.endsWith('mdshare_pastes')).length >= 3, 'three pages of 25');
});

test('export: signed out, token-only and cross-site requests are refused and read nothing', async () => {
  fresh();
  seedUser(15, 'B');
  const before = db.calls.length;
  assert.equal((await exportAs(undefined)).statusCode, 401);
  // a bearer token is not a browser session
  assert.equal((await exportAs(undefined, { bearer: rawToken(tagOf(15)) })).statusCode, 401);
  assert.equal((await exportAs(await userCookie(15), { headers: { 'sec-fetch-site': 'cross-site' } })).statusCode, 403);
  assert.equal(db.calls.slice(before).filter((c) => c.path.includes('/mdshare_pastes')).length, 0);
});

// ---------- (b) + (c) deletion ----------
test('(b)(c) deleting an account removes every user-table row, the files and the account; the other user and the owner are untouched', async () => {
  fresh();
  seedUser(21, 'B'); seedUser(22, 'C'); seedUser(SITE_OWNER_UID, 'owner');
  const bRaw = rawToken(tagOf(21));
  // sanity: B's token works before
  assert.equal((await call('GET', { action: 'whoami' }, { bearer: bRaw })).statusCode, 200);
  const cBefore = rowsOwnedBy(22), ownerBefore = rowsOwnedBy(SITE_OWNER_UID), cUser = JSON.stringify(userRow(22)), ownerUser = JSON.stringify(userRow(1));
  for (const t of USER_TABLES) assert.equal(rowsOwnedBy(21)[t].length, 1, `${t} seeded for B`);
  const mark = db.calls.length;

  const res = await deleteAs(await userCookie(21));
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.ok, true);
  for (const t of USER_TABLES) assert.equal(res.body.deleted[t], 1, `${t}: one row reported deleted`);
  assert.equal(res.body.deleted.media_files, 1);
  assert.match(res.headers['set-cookie'], /^mdshare_auth=; Max-Age=0;/, 'the session cookie is cleared');

  // (b) nothing of B's is left anywhere
  for (const t of USER_TABLES) assert.equal(db.sb.tables[t].filter((r) => r.owner_id === 21).length, 0, `${t} has no row of the deleted user`);
  assert.equal(userRow(21), undefined, 'the users row is gone (seat freed)');
  assert.equal(db.sb.storage.has(`media/${tagOf(21)}.png`), false, 'the uploaded file is gone from storage');
  // credentials are dead
  assert.equal((await call('GET', { action: 'whoami' }, { bearer: bRaw })).statusCode, 401, "B's token no longer works");
  assert.equal((await exportAs(await userCookie(21))).statusCode, 401, "B's old session cookie no longer works");

  // (c) everyone else is byte-for-byte unchanged
  assert.deepEqual(rowsOwnedBy(22), cBefore);
  assert.deepEqual(rowsOwnedBy(SITE_OWNER_UID), ownerBefore);
  assert.equal(JSON.stringify(userRow(22)), cUser);
  assert.equal(JSON.stringify(userRow(1)), ownerUser);
  assert.equal(db.sb.storage.has(`media/${tagOf(22)}.png`), true, "C's file is still there");
  assert.equal(db.sb.storage.has(`media/${tagOf(SITE_OWNER_UID)}.png`), true, "the owner's file is still there");
  // every write the deletion made names B: owner filter first (or B's own users row)
  const writes = db.calls.slice(mark).filter((c) => c.method !== 'GET');
  assert.ok(writes.length >= USER_TABLES.length + 1);
  for (const w of writes) {
    if (w.path.startsWith('/storage/')) { assert.match(w.path, new RegExp(`media/${tagOf(21)}\\.png$`)); continue; }
    assert.equal(w.method, 'DELETE');
    if (w.path.endsWith('/mdshare_users')) assert.match(w.query, /^\?id=eq\.21&id=neq\.1&/);
    else assert.ok(w.query.startsWith('?owner_id=eq.21&'), `${w.method} ${w.path}${w.query} is scoped to the caller`);
  }
});

test('(b) a failed file deletion stops before anything irreversible, leaves the account open, and a retry finishes the job', async () => {
  fresh();
  seedUser(23, 'B'); seedUser(24, 'C');
  const cookie = await userCookie(23);
  const realFetch = global.fetch;
  let blockStorage = true;
  global.fetch = (url, opts = {}) => (blockStorage && /\/storage\/v1\/object\//.test(String(url)) && opts.method === 'DELETE'
    ? Promise.resolve({ ok: false, status: 500, text: async () => 'boom', json: async () => ({}) })
    : realFetch(url, opts));
  try {
    const failed = await deleteAs(cookie);
    assert.equal(failed.statusCode, 502);
    assert.match(failed.body.error, /try again/i);
    assert.ok(userRow(23), 'the account row is kept so the user can retry');
    assert.equal(db.sb.tables.mdshare_media.filter((r) => r.owner_id === 23).length, 1, 'the media row stays while its file could not be removed');
    assert.equal(db.sb.storage.has(`media/${tagOf(23)}.png`), true);
    assert.equal(failed.headers['set-cookie'], undefined, 'still signed in');
    blockStorage = false;
    const retry = await deleteAs(cookie);
    assert.equal(retry.statusCode, 200, JSON.stringify(retry.body));
  } finally {
    global.fetch = realFetch;
  }
  for (const t of USER_TABLES) assert.equal(db.sb.tables[t].filter((r) => r.owner_id === 23).length, 0);
  assert.equal(userRow(23), undefined);
  assert.equal(db.sb.tables.mdshare_pastes.filter((r) => r.owner_id === 24).length, 1, 'C untouched');
});

test('(b) a row written during deletion is swept up by the verification pass', async () => {
  fresh();
  seedUser(25, 'B');
  const realFetch = global.fetch;
  let injected = false;
  global.fetch = async (url, opts = {}) => {
    const res = await realFetch(url, opts);
    // right after the documents table is emptied, a request already in flight adds one more document
    if (!injected && opts.method === 'DELETE' && /\/rest\/v1\/mdshare_pastes\?/.test(String(url))) {
      injected = true;
      db.sb.seed('mdshare_pastes', { id: 'late', owner_id: 25, title: 'late', content: 'x', expires_at: FUTURE });
    }
    return res;
  };
  try {
    const res = await deleteAs(await userCookie(25));
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.deleted.mdshare_pastes, 2);
  } finally {
    global.fetch = realFetch;
  }
  assert.equal(db.sb.tables.mdshare_pastes.filter((r) => r.owner_id === 25).length, 0);
  assert.equal(userRow(25), undefined);
});

test('(b) the users row cannot be deleted while any owned row remains (the fake enforces the real foreign keys)', async () => {
  fresh();
  seedUser(26, 'B');
  const me = await asUser(26);
  await assert.rejects(() => deleteUserRow(me), /deleting the user row failed: 409/);
  assert.ok(userRow(26));
});

// ---------- (d) refusals ----------
test('(d) the owner (user #1) cannot delete itself: refused at the route and in the library, nothing written', async () => {
  fresh();
  seedUser(SITE_OWNER_UID, 'owner'); seedUser(31, 'B');
  const ownerBefore = rowsOwnedBy(SITE_OWNER_UID);
  const mark = db.calls.length;
  const res = await deleteAs(await userCookie(SITE_OWNER_UID));
  assert.equal(res.statusCode, 403);
  assert.match(res.body.error, /owner account \(user #1\) cannot be deleted/);
  // the password login cookie is the same user #1
  const pw = await call('POST', {}, { body: { password: 'test-password' } });
  const ownerCookie = pw.headers['set-cookie'].split(';')[0];
  assert.equal((await deleteAs(ownerCookie)).statusCode, 403);
  // even with a wrong confirmation the answer is the refusal, never a hint that it would work
  assert.equal((await deleteAs(ownerCookie, 'nope')).statusCode, 403);
  // and the library function itself refuses, whoever calls it
  const me = await asUser(SITE_OWNER_UID);
  await assert.rejects(() => deleteAccount(me), (e) => e instanceof Refused && e.status === 403);
  await assert.rejects(() => deleteUserRow(me), (e) => e instanceof Refused && e.status === 403);
  assert.equal(db.calls.slice(mark).filter((c) => c.method !== 'GET' && !(c.method === 'POST' && c.path.endsWith('/api/auth'))).length, 0, 'no write of any kind');
  assert.deepEqual(rowsOwnedBy(SITE_OWNER_UID), ownerBefore);
  assert.ok(userRow(1));
  assert.equal(db.sb.storage.has(`media/${tagOf(SITE_OWNER_UID)}.png`), true);
  assert.ok(userRow(31), 'and nobody else was touched');
});

test('(d) deletion needs the typed confirmation, the user\'s own browser session, and a same-site request', async () => {
  fresh();
  seedUser(32, 'B');
  const cookie = await userCookie(32);
  const mark = db.calls.length;
  for (const bad of [NONE, '', 'delete', 'DELETE MY ACCOUNT NOW', 42, { a: 1 }]) {
    const r = await deleteAs(cookie, bad);
    assert.equal(r.statusCode, 400, `confirm ${JSON.stringify(bad)} is refused`);
  }
  assert.equal((await deleteAs(undefined)).statusCode, 401, 'signed out');
  assert.equal((await deleteAs(undefined, CONFIRM_PHRASE, { bearer: rawToken(tagOf(32)) })).statusCode, 401, 'a token is not a session: an agent cannot delete the account');
  assert.equal((await deleteAs(cookie, CONFIRM_PHRASE, { headers: { 'sec-fetch-site': 'cross-site' } })).statusCode, 403, 'cross-site');
  assert.equal((await deleteAs(cookie, CONFIRM_PHRASE, { headers: { 'sec-fetch-site': 'same-site' } })).statusCode, 403, 'a sibling site is not this site');
  assert.equal(db.calls.slice(mark).filter((c) => c.method === 'DELETE').length, 0, 'nothing was deleted by any refused request');
  assert.ok(userRow(32));
  for (const t of USER_TABLES) assert.equal(rowsOwnedBy(32)[t].length, 1);
  // the phrase is forgiving about case and spaces around it
  assert.equal((await deleteAs(cookie, `  ${CONFIRM_PHRASE.toUpperCase()}  `)).statusCode, 200);
});

test('(d) a disabled user cannot use either route (the kill switch still applies)', async () => {
  fresh();
  seedUser(33, 'B');
  userRow(33).disabled = true;
  assert.equal((await exportAs(await userCookie(33))).statusCode, 401);
  assert.equal((await deleteAs(await userCookie(33))).statusCode, 401);
  assert.ok(userRow(33));
});

test('Settings shows Download for everyone and Delete only to users other than the owner (the server refuses it either way)', async () => {
  fresh();
  seedUser(34, 'B');
  const { default: dashboard } = await import('../api/dashboard.js');
  const page = async (uid) => {
    const res = streamRecorder();
    await dashboard({ method: 'GET', query: { view: 'settings' }, headers: { cookie: await userCookie(uid) }, socket: { remoteAddress: '10.8.0.1' } }, res);
    return String(res.body);
  };
  const b = await page(34);
  assert.match(b, /href="\/api\/auth\?action=export" download/);
  assert.match(b, /id="btn-delete-open"/);
  assert.match(b, /id="delete-confirm"[^>]*placeholder="delete my account"/);
  const o = await page(SITE_OWNER_UID);
  assert.match(o, /href="\/api\/auth\?action=export" download/);
  assert.doesNotMatch(o, /btn-delete-open|delete-confirm|btn-delete-account/);
  assert.match(o, /owner account \(user #1\)\. It cannot be deleted from here/);
});
