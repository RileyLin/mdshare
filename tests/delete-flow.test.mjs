import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

process.env.MDSHARE_PASSWORD = 'test-password';
process.env.MDSHARE_HMAC_SECRET = 'test-hmac-secret';
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key';

const { default: authHandler } = await import('../api/auth.js');
const { default: shareHandler } = await import('../api/share.js');

function responseRecorder() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
    end() { return this; },
  };
}

async function authenticatedCookie() {
  const req = {
    method: 'POST',
    body: { password: 'test-password' },
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
  };
  const res = responseRecorder();
  await authHandler(req, res);
  assert.equal(res.statusCode, 200);
  return res.headers['set-cookie'].split(';')[0];
}

test('DELETE rejects unauthenticated requests before touching Supabase', async () => {
  const originalFetch = global.fetch;
  let fetchCalled = false;
  global.fetch = async () => { fetchCalled = true; throw new Error('must not run'); };
  try {
    const req = { method: 'DELETE', query: { id: 'paste-1' }, headers: {} };
    const res = responseRecorder();
    await shareHandler(req, res);
    assert.equal(res.statusCode, 401);
    assert.deepEqual(res.body, { error: 'Unauthorized' });
    assert.equal(fetchCalled, false);
  } finally {
    global.fetch = originalFetch;
  }
});

test('authenticated DELETE requires an id', async () => {
  const cookie = await authenticatedCookie();
  const req = { method: 'DELETE', query: {}, headers: { cookie } };
  const res = responseRecorder();
  await shareHandler(req, res);
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { error: 'Missing id' });
});

test('authenticated DELETE removes the requested paste', async () => {
  const cookie = await authenticatedCookie();
  const originalFetch = global.fetch;
  // media-2026-12-09: deleting a paste also best-effort cascade-deletes its mdshare_media rows
  // (api/_lib/media.js deleteMediaForDoc(), called right after the paste delete) — this mock now
  // records EVERY fetch call (not just the last) so this test can still pin the paste delete's
  // own request exactly, alongside the new cascade call.
  const requests = [];
  global.fetch = async (url, options) => {
    requests.push({ url, options });
    return { ok: true, json: async () => [] };
  };
  try {
    const req = { method: 'DELETE', query: { id: 'paste/with spaces' }, headers: { cookie } };
    const res = responseRecorder();
    await shareHandler(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true, deleted: 'paste/with spaces' });
    const pasteDelete = requests.find((r) => /mdshare_pastes\?/.test(r.url));
    assert.ok(pasteDelete, 'expected a DELETE to mdshare_pastes');
    assert.equal(pasteDelete.options.method, 'DELETE');
    // Only the signed-in user's row (multi-user, 2026-11-27): the owner filter comes first.
    assert.match(pasteDelete.url, /mdshare_pastes\?owner_id=eq\.1&id=eq\.paste%2Fwith%20spaces$/);
    assert.equal(pasteDelete.options.headers.Authorization, 'Bearer test-service-key');
    // The media cascade (api/_lib/media.js deleteMediaForDoc): same owner filter, same encoding,
    // scoped by doc_id instead of id — never blocks or changes the paste-delete response above.
    const mediaDelete = requests.find((r) => /mdshare_media\?/.test(r.url));
    assert.ok(mediaDelete, 'expected a DELETE to mdshare_media (the cascade)');
    assert.match(mediaDelete.url, /mdshare_media\?owner_id=eq\.1&doc_id=eq\.paste%2Fwith%20spaces$/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('reader delete control has a complete browser-side handler', () => {
  const ui = fs.readFileSync(new URL('../api/_lib/ui.js', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../public/assets/app.js', import.meta.url), 'utf8');
  // The owner ⋯ menu renders the Delete item; app.js wires it.
  assert.match(ui, /id="btn-delete"/);
  assert.match(app, /\$\('btn-delete'\)/);
  assert.match(app, /async function deleteItem\(\)/);
  assert.match(app, /window\.confirm\('Delete this ' \+ what \+ ' permanently\? This cannot be undone\.'\)/);
  assert.match(app, /method: 'DELETE'/);
  assert.match(app, /encodeURIComponent\(D\.id\)/);
  assert.match(app, /window\.location\.replace\('\/dashboard\?deleted=1'\)/);
  assert.match(app, /paste: '\/api\/share\?id='/);
});
