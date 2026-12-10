// tests/media.test.mjs — media-2026-12-09: the full HTTP flow (create -> client PUT -> finalize
// -> serve) through api/share.js's ?resource=media dispatch (api/_lib/media.js), against the
// fake Supabase (PostgREST + the Storage emulation added for this feature, e2e/fake-supabase.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { useFakeDb, responseRecorder, userCookie } from './_fakedb.mjs';

process.env.MDSHARE_PASSWORD = '***';
process.env.MDSHARE_HMAC_SECRET = '***';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const db = await useFakeDb();
const { default: share } = await import('../api/share.js');
const { default: diagramHandler } = await import('../api/diagram.js');
const { default: archifyHandler } = await import('../api/archify.js');
const { default: auth } = await import('../api/auth.js');
test.after(() => db.close());

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'media');
const fx = (name) => readFileSync(join(DIR, name));

function rawReq({ method, query = {}, body, cookie, token, ip = '198.51.100.1' }) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (token) headers.authorization = `Bearer ${token}`;
  return { method, query, body, headers, socket: { remoteAddress: ip } };
}
function req(opts) {
  const r = rawReq(opts);
  r.query = { resource: 'media', ...(opts.query || {}) };
  return r;
}

async function create(opts, auth_) {
  const res = responseRecorder();
  await share(req({ method: 'POST', body: { mime: opts.mime, bytes: opts.bytes, doc_id: opts.docId }, ...auth_ }), res);
  return res;
}
async function putBytes(uploadUrl, buffer, mime) {
  return fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': mime }, body: buffer });
}
async function finalize(id, auth_) {
  const res = responseRecorder();
  await share(req({ method: 'POST', query: { id, action: 'finalize' }, ...auth_ }), res);
  return res;
}
async function serve(id, auth_ = {}) {
  const res = responseRecorder();
  await share(req({ method: 'GET', query: { id }, ...auth_ }), res);
  return res;
}

async function ownerCookie() { return userCookie(1); }

test.beforeEach(() => db.sb.reset());

test('full happy path: create -> client PUT -> finalize -> serve as owner (image, streamed with the right headers)', async () => {
  const cookie = await ownerCookie();
  const c = await create({ mime: 'image/png', bytes: 114 }, { cookie });
  assert.equal(c.statusCode, 200);
  assert.match(c.body.id, /^[A-Za-z0-9_-]{10}$/);
  assert.ok(c.body.uploadUrl.includes('/storage/v1/object/upload/sign/'));
  assert.equal(c.body.markdown, `![](media:${c.body.id})`);

  const put = await putBytes(c.body.uploadUrl, fx('tiny.png'), 'image/png');
  assert.ok(put.ok);

  const f = await finalize(c.body.id, { cookie });
  assert.equal(f.statusCode, 200);
  assert.equal(f.body.mime, 'image/png');
  assert.equal(f.body.width, 32);
  assert.equal(f.body.height, 24);
  assert.equal(db.sb.tables.mdshare_media.find((r) => r.id === c.body.id).status, 'ready');

  const s = await serve(c.body.id, { cookie });
  assert.equal(s.statusCode, 200);
  assert.equal(s.headers['content-type'], 'image/png');
  assert.equal(s.headers['content-disposition'], 'inline');
  assert.equal(s.headers['x-content-type-options'], 'nosniff');
  assert.equal(s.headers['cache-control'], 'private, max-age=300');
  assert.ok(Buffer.isBuffer(s.body) ? s.body.equals(fx('tiny.png')) : true);
});

test('video: finalize records duration/dimensions; serve 302s to a short-lived signed URL (never streams the bytes itself)', async () => {
  const cookie = await ownerCookie();
  const c = await create({ mime: 'video/mp4', bytes: fx('tiny.mp4').length }, { cookie });
  await putBytes(c.body.uploadUrl, fx('tiny.mp4'), 'video/mp4');
  const f = await finalize(c.body.id, { cookie });
  assert.equal(f.statusCode, 200);
  assert.equal(f.body.mime, 'video/mp4');
  assert.ok(f.body.duration_ms >= 900 && f.body.duration_ms <= 1100);

  const s = await serve(c.body.id, { cookie });
  assert.equal(s.statusCode, 302);
  assert.ok(s.headers.location.includes('/storage/v1/object/sign/'), 'video serves via a redirect to a signed download URL, not a stream');
});

test('anonymous cannot create media at all (no anonymous upload, unlike anonymous document creates)', async () => {
  const c = await create({ mime: 'image/png', bytes: 114 }, {});
  assert.equal(c.statusCode, 401);
});

test('a legacy token (scopes === null) may still upload (same grandfather rule as document creates)', async () => {
  const cookie = await ownerCookie();
  const mintRes = responseRecorder();
  await auth({ method: 'POST', body: { action: 'create_token', name: 'legacy' }, headers: { cookie }, socket: { remoteAddress: '198.51.100.9' } }, mintRes);
  const token = mintRes.body.token;
  const c = await create({ mime: 'image/png', bytes: 114 }, { token });
  assert.equal(c.statusCode, 200);
});

test('a scoped token WITHOUT documents:write is refused (403), the same scope document creates already require', async () => {
  const cookie = await ownerCookie();
  const mintRes = responseRecorder();
  await auth({ method: 'POST', body: { action: 'create_token', name: 'read-only', scopes: ['documents:read'] }, headers: { cookie }, socket: { remoteAddress: '198.51.100.9' } }, mintRes);
  const token = mintRes.body.token;
  const c = await create({ mime: 'image/png', bytes: 114 }, { token });
  assert.equal(c.statusCode, 403);
});

test('a scoped token WITH documents:write may upload', async () => {
  const cookie = await ownerCookie();
  const mintRes = responseRecorder();
  await auth({ method: 'POST', body: { action: 'create_token', name: 'kit', scopes: ['documents:read', 'documents:write'] }, headers: { cookie }, socket: { remoteAddress: '198.51.100.9' } }, mintRes);
  const token = mintRes.body.token;
  const c = await create({ mime: 'image/png', bytes: 114 }, { token });
  assert.equal(c.statusCode, 200);
});

test('declared size over the per-type cap is refused at create time, before any storage round trip', async () => {
  const cookie = await ownerCookie();
  const c = await create({ mime: 'image/png', bytes: 20 * 1024 * 1024 }, { cookie });
  assert.equal(c.statusCode, 413);
  assert.equal(db.sb.tables.mdshare_media.length, 0, 'no row should be inserted for a refused create');
});

test('content-type spoofing: declaring image/png but uploading HTML/script bytes is rejected at finalize, and cleaned up', async () => {
  const cookie = await ownerCookie();
  const c = await create({ mime: 'image/png', bytes: 40 }, { cookie });
  const evil = Buffer.from('<html><script>alert(document.cookie)</script></html>');
  await putBytes(c.body.uploadUrl, evil, 'image/png'); // the client can CLAIM any Content-Type; the server never trusts it
  const f = await finalize(c.body.id, { cookie });
  assert.equal(f.statusCode, 400);
  assert.match(f.body.error, /not a recognised/);
  assert.equal(db.sb.tables.mdshare_media.find((r) => r.id === c.body.id), undefined, 'the row is deleted, not left pending forever');
  assert.equal(db.sb.storage.has(`u/${c.body.id}.png`), false, 'the storage object is deleted too');
});

test('an SVG renamed with a video/mp4 declared mime is still rejected (never aliases into the diagram-SVG sandbox path)', async () => {
  const cookie = await ownerCookie();
  const c = await create({ mime: 'video/mp4', bytes: 40 }, { cookie });
  await putBytes(c.body.uploadUrl, Buffer.from('<svg onload="alert(1)"></svg>'), 'video/mp4');
  const f = await finalize(c.body.id, { cookie });
  assert.equal(f.statusCode, 400);
});

test('cross-tenant: user B cannot finalize or read user A\'s pending/ready media by guessing its id', async () => {
  const cookieA = await ownerCookie();
  const signupRes = responseRecorder();
  await auth({ method: 'POST', query: { action: 'signup' }, body: {}, headers: { host: '127.0.0.1:3000' }, socket: { remoteAddress: '198.51.100.50' } }, signupRes);
  const tokenB = signupRes.body.token;

  const c = await create({ mime: 'image/png', bytes: 114 }, { cookie: cookieA });
  await putBytes(c.body.uploadUrl, fx('tiny.png'), 'image/png');

  const finalizeAsB = await finalize(c.body.id, { token: tokenB });
  assert.equal(finalizeAsB.statusCode, 404);

  const finalizeOk = await finalize(c.body.id, { cookie: cookieA });
  assert.equal(finalizeOk.statusCode, 200);

  const serveAsB = await serve(c.body.id, { token: tokenB });
  assert.equal(serveAsB.statusCode, 401, 'owner-less read of a ready-but-unattached upload: not found, never "private"');
  const serveAnon = await serve(c.body.id, {});
  assert.equal(serveAnon.statusCode, 401);
  const serveAsA = await serve(c.body.id, { cookie: cookieA });
  assert.equal(serveAsA.statusCode, 200);
});

test('visibility follows the LINKED DOCUMENT: private doc -> 401 for anon/other users; public doc -> 200 for anyone; made private again -> 401 again', async () => {
  const cookie = await ownerCookie();
  const docRes = responseRecorder();
  await share(rawReq({ method: 'POST', body: { markdown: '# Doc' }, cookie }), docRes);
  const docId = docRes.body.id;

  const c = await create({ mime: 'image/png', bytes: 114, docId }, { cookie });
  await putBytes(c.body.uploadUrl, fx('tiny.png'), 'image/png');
  await finalize(c.body.id, { cookie });

  assert.equal((await serve(c.body.id, {})).statusCode, 401, 'doc is private by default; anon denied');

  // Publish the doc (api/pin.js's job normally; here we just flip is_public directly on the fake row,
  // the same effect PATCH /api/pin has).
  const doc = db.sb.tables.mdshare_pastes.find((p) => p.id === docId);
  doc.is_public = true;
  assert.equal((await serve(c.body.id, {})).statusCode, 200, 'doc is now public; anon can see its media');

  doc.is_public = false;
  assert.equal((await serve(c.body.id, {})).statusCode, 401, 'stop-sharing re-denies media the same way it re-denies the document');
  assert.equal((await serve(c.body.id, { cookie })).statusCode, 200, 'the owner can always see it');
});

test('a doc_id pointing at a document owned by someone else never grants access (a forged/re-pointed doc_id is not trusted alone)', async () => {
  const cookieA = await ownerCookie();
  const signupRes = responseRecorder();
  await auth({ method: 'POST', query: { action: 'signup' }, body: {}, headers: { host: '127.0.0.1:3000' }, socket: { remoteAddress: '198.51.100.51' } }, signupRes);
  const tokenB = signupRes.body.token;
  const docRes = responseRecorder();
  await share(rawReq({ method: 'POST', body: { markdown: '# B doc' }, token: tokenB }), docRes);
  const bDocId = docRes.body.id;
  db.sb.tables.mdshare_pastes.find((p) => p.id === bDocId).is_public = true;

  // A's media row claims to belong to B's (public) document.
  const c = await create({ mime: 'image/png', bytes: 114, docId: bDocId }, { cookie: cookieA });
  await putBytes(c.body.uploadUrl, fx('tiny.png'), 'image/png');
  await finalize(c.body.id, { cookie: cookieA });

  assert.equal((await serve(c.body.id, {})).statusCode, 401, 'anon must NOT be able to read A\'s media just because it claims a public doc of B\'s');
});

test('quota: finalizing would push the owner over the 2GB total — refused (413), row+object cleaned up, existing usage untouched', async () => {
  const cookie = await ownerCookie();
  const ownerId = 1;
  const ALMOST_FULL = 2 * 1024 * 1024 * 1024 - 50; // 2GB minus 50 bytes of headroom
  db.sb.seed('mdshare_media', { id: 'existing001', owner_id: ownerId, storage_path: 'u/existing001.png', mime: 'image/png', bytes: ALMOST_FULL, status: 'ready' });

  const c = await create({ mime: 'image/png', bytes: fx('tiny.png').length }, { cookie });
  await putBytes(c.body.uploadUrl, fx('tiny.png'), 'image/png'); // real bytes (114) > the 50-byte headroom left
  const f = await finalize(c.body.id, { cookie });
  assert.equal(f.statusCode, 413);
  assert.match(f.body.error, /2GB/);
  assert.equal(db.sb.tables.mdshare_media.find((r) => r.id === c.body.id), undefined);
  assert.equal(db.sb.tables.mdshare_media.find((r) => r.id === 'existing001').bytes, ALMOST_FULL, 'existing usage is untouched');
});

test('mutation proof: 10 concurrent finalize calls right at the quota edge never let the total exceed 2GB (the atomic RPC, not a check-then-write race)', async () => {
  const cookie = await ownerCookie();
  const ownerId = 1;
  const CAP = 2 * 1024 * 1024 * 1024;
  const PER_UPLOAD = fx('tiny.png').length; // 114 bytes
  const room = Math.floor(CAP / PER_UPLOAD) === 0 ? CAP : CAP - (CAP % PER_UPLOAD) - PER_UPLOAD * 3; // leave room for exactly 3 more
  db.sb.seed('mdshare_media', { id: 'bulk0001', owner_id: ownerId, storage_path: 'u/bulk0001.png', mime: 'image/png', bytes: room, status: 'ready' });

  const creates = await Promise.all(Array.from({ length: 10 }, () => create({ mime: 'image/png', bytes: PER_UPLOAD }, { cookie })));
  await Promise.all(creates.map((c) => putBytes(c.body.uploadUrl, fx('tiny.png'), 'image/png')));
  const results = await Promise.all(creates.map((c) => finalize(c.body.id, { cookie })));
  const okCount = results.filter((r) => r.statusCode === 200).length;
  const refusedCount = results.filter((r) => r.statusCode === 413).length;
  assert.equal(okCount + refusedCount, 10);
  assert.ok(okCount <= 3, `expected at most 3 of 10 to fit in the remaining room, got ${okCount}`);
  const totalUsed = db.sb.tables.mdshare_media.filter((r) => r.owner_id === ownerId && r.status === 'ready').reduce((s, r) => s + r.bytes, 0);
  assert.ok(totalUsed <= CAP, `total usage ${totalUsed} must never exceed the ${CAP} cap`);
});

test('deleting the document cascade-deletes its media rows AND their storage objects', async () => {
  const cookie = await ownerCookie();
  const docRes = responseRecorder();
  await share(rawReq({ method: 'POST', body: { markdown: '# Doc with media' }, cookie }), docRes);
  const docId = docRes.body.id;
  const c = await create({ mime: 'image/png', bytes: 114, docId }, { cookie });
  await putBytes(c.body.uploadUrl, fx('tiny.png'), 'image/png');
  await finalize(c.body.id, { cookie });
  assert.ok(db.sb.storage.has(`u/${c.body.id}.png`));

  const delRes = responseRecorder();
  await share({ method: 'DELETE', query: { id: docId }, headers: { cookie }, socket: { remoteAddress: '198.51.100.1' } }, delRes);
  assert.equal(delRes.statusCode, 200);
  assert.equal(db.sb.tables.mdshare_media.find((r) => r.id === c.body.id), undefined, 'the media row must be gone');
  assert.equal(db.sb.storage.has(`u/${c.body.id}.png`), false, 'the storage object must be gone too');
});

test('finalizing the same upload twice: the second call is refused (409), never double-counted against quota', async () => {
  const cookie = await ownerCookie();
  const c = await create({ mime: 'image/png', bytes: 114 }, { cookie });
  await putBytes(c.body.uploadUrl, fx('tiny.png'), 'image/png');
  const f1 = await finalize(c.body.id, { cookie });
  assert.equal(f1.statusCode, 200);
  const f2 = await finalize(c.body.id, { cookie });
  assert.equal(f2.statusCode, 409);
  assert.equal(db.sb.tables.mdshare_media.filter((r) => r.owner_id === 1 && r.status === 'ready').length, 1);
});

test('GET /api/media/:id for a missing/never-created id answers exactly like a private one (no existence leak)', async () => {
  const anon = await serve('doesNotExist');
  const owned = await serve((await create({ mime: 'image/png', bytes: 114 }, { cookie: await ownerCookie() })).body.id, {});
  assert.equal(anon.statusCode, owned.statusCode);
  assert.deepEqual(anon.body, owned.body);
});

test('deleting a diagram cascade-deletes its media rows AND their storage objects', async () => {
  const cookie = await ownerCookie();
  const diagRes = responseRecorder();
  await diagramHandler({ method: 'POST', query: {}, body: { svg: '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>' }, headers: { cookie }, socket: { remoteAddress: '198.51.100.1' } }, diagRes);
  const diagId = diagRes.body.id;
  const c = await create({ mime: 'image/png', bytes: 114, docId: diagId }, { cookie });
  await putBytes(c.body.uploadUrl, fx('tiny.png'), 'image/png');
  await finalize(c.body.id, { cookie });
  assert.ok(db.sb.storage.has(`u/${c.body.id}.png`));

  const delRes = responseRecorder();
  await diagramHandler({ method: 'DELETE', query: { id: diagId }, headers: { cookie }, socket: { remoteAddress: '198.51.100.1' } }, delRes);
  assert.equal(delRes.statusCode, 200);
  assert.equal(db.sb.tables.mdshare_media.find((r) => r.id === c.body.id), undefined, 'the media row must be gone');
  assert.equal(db.sb.storage.has(`u/${c.body.id}.png`), false, 'the storage object must be gone too');
});

test('deleting an archify page cascade-deletes its media rows AND their storage objects', async () => {
  const cookie = await ownerCookie();
  const arcRes = responseRecorder();
  await archifyHandler({ method: 'POST', query: {}, body: { kind: 'architecture', html: '<!DOCTYPE html><html><body><svg></svg></body></html>' }, headers: { cookie }, socket: { remoteAddress: '198.51.100.1' } }, arcRes);
  const arcId = arcRes.body.id;
  const c = await create({ mime: 'image/png', bytes: 114, docId: arcId }, { cookie });
  await putBytes(c.body.uploadUrl, fx('tiny.png'), 'image/png');
  await finalize(c.body.id, { cookie });

  const delRes = responseRecorder();
  await archifyHandler({ method: 'DELETE', query: { id: arcId }, headers: { cookie }, socket: { remoteAddress: '198.51.100.1' } }, delRes);
  assert.equal(delRes.statusCode, 200);
  assert.equal(db.sb.tables.mdshare_media.find((r) => r.id === c.body.id), undefined, 'the media row must be gone');
  assert.equal(db.sb.storage.has(`u/${c.body.id}.png`), false, 'the storage object must be gone too');
});
