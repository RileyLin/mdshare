// tests/cli-upload.test.mjs — mdshare-cli's media-2026-12-09 additions: `upload` and
// `create paste --attach`, mocked fetch (no real network — same posture as tests/cli-loop.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.MDSHARE_AGENT_TOKEN = 'mds_test_token_value';
const cli = await import('../mcp/bin/mdshare-cli.mjs');

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'media');

function capture(fn) {
  const out = []; const err = [];
  const o = process.stdout.write; const e = process.stderr.write;
  process.stdout.write = (s) => { out.push(String(s)); return true; };
  process.stderr.write = (s) => { err.push(String(s)); return true; };
  return Promise.resolve().then(fn).finally(() => { process.stdout.write = o; process.stderr.write = e; }).then(() => ({ out: out.join(''), err: err.join('') }), (x) => { x.out = out.join(''); x.err = err.join(''); throw x; });
}

// Sequences the 3-step upload flow (POST /api/media -> client PUT -> POST .../finalize) by URL
// shape, recording every call so a test can assert on all three independently.
function mockUploadFlow({ id = 'media0001x', mime = 'image/png', bytes = 114, width = 32, height = 24 } = {}) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, opts });
    if (opts.method === 'POST' && /\/api\/media$/.test(u)) {
      return { ok: true, status: 200, json: async () => ({ id, uploadUrl: `https://fake.supabase.co/storage/v1/object/upload/sign/mdshare-media/u/${id}.png?token=t`, markdown: `![](media:${id})` }) };
    }
    if (opts.method === 'PUT' && u.includes('/storage/v1/')) {
      return { ok: true, status: 200, json: async () => ({ Key: 'ok' }) };
    }
    if (opts.method === 'POST' && /\/finalize$/.test(u)) {
      return { ok: true, status: 200, json: async () => ({ id, mime, bytes, width, height, duration_ms: null, markdown: `![](media:${id})` }) };
    }
    throw new Error(`mockUploadFlow: unexpected call ${opts.method} ${u}`);
  };
  return calls;
}

test('upload <file>: create -> PUT the real bytes -> finalize, prints {id, markdown, mime, ...}', async () => {
  const calls = mockUploadFlow({ id: 'img0000001' });
  const r = await capture(() => cli.cmdUpload([join(FIXTURE_DIR, 'tiny.png')], {}));
  const printed = JSON.parse(r.out);
  assert.equal(printed.id, 'img0000001');
  assert.equal(printed.markdown, '![](media:img0000001)');
  assert.equal(printed.mime, 'image/png');
  assert.equal(printed.width, 32);

  const createCall = calls.find((c) => c.opts.method === 'POST' && c.url.endsWith('/api/media'));
  const createBody = JSON.parse(createCall.opts.body);
  assert.equal(createBody.mime, 'image/png');
  assert.equal(createBody.bytes, readFileSync(join(FIXTURE_DIR, 'tiny.png')).length);
  assert.equal(createCall.opts.headers.Authorization, 'Bearer mds_test_token_value');

  const putCall = calls.find((c) => c.opts.method === 'PUT');
  assert.ok(Buffer.isBuffer(putCall.opts.body) && putCall.opts.body.equals(readFileSync(join(FIXTURE_DIR, 'tiny.png'))), 'the real file bytes are PUT, unmodified');
  // The client PUT to the signed storage URL carries NO Authorization header (Supabase's whole
  // point for this feature: the embedded token alone authorizes it) — same posture as
  // api/_lib/storage.js's createSignedUploadUrl() comment.
  assert.equal(putCall.opts.headers.Authorization, undefined);

  const finalizeCall = calls.find((c) => c.url.endsWith('/finalize'));
  assert.equal(finalizeCall.opts.method, 'POST');
  assert.equal(finalizeCall.opts.headers.Authorization, 'Bearer mds_test_token_value');
});

test('upload --doc <id>: the create request carries doc_id', async () => {
  const calls = mockUploadFlow({ id: 'img0000002' });
  await capture(() => cli.cmdUpload([join(FIXTURE_DIR, 'tiny.png')], { doc: 'theDoc123' }));
  const createBody = JSON.parse(calls[0].opts.body);
  assert.equal(createBody.doc_id, 'theDoc123');
});

test('upload: an unrecognised extension fails with a clear error before any network call', async () => {
  const calls = mockUploadFlow();
  const dir = mkdtempSync(join(tmpdir(), 'cli-upload-'));
  const f = join(dir, 'notes.txt'); writeFileSync(f, 'hello');
  await assert.rejects(capture(() => cli.cmdUpload([f], {})), /unrecognized file extension/);
  assert.equal(calls.length, 0, 'no network call before the extension is validated');
});

test('create paste --attach: uploads a local relative image path and rewrites it to media:<id>, resolved against the MARKDOWN FILE\'s own directory', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-attach-'));
  writeFileSync(join(dir, 'shot.png'), readFileSync(join(FIXTURE_DIR, 'tiny.png')));
  const mdFile = join(dir, 'report.md');
  writeFileSync(mdFile, '# Report\n\n![A screenshot](./shot.png)\n\nSome text.\n');

  // mockUploadFlow handles the upload leg; the FINAL POST /api/share (the actual document create)
  // needs its own response.
  const uploadCalls = mockUploadFlow({ id: 'shot0000001' });
  const originalFetch = global.fetch;
  global.fetch = async (url, opts = {}) => {
    if (String(url).endsWith('/api/share') && opts.method === 'POST') return { ok: true, status: 200, json: async () => ({ id: 'doc001', url: 'https://x/v/doc001', checks: { ok: true, warnings: [] } }) };
    return originalFetch(url, opts);
  };
  const r = await capture(() => cli.cmdCreate(['paste', mdFile], { attach: true }));
  assert.match(r.err, /attached: \.\/shot\.png -> media:shot0000001/);
  const createCall = uploadCalls.find((c) => c.opts.method === 'POST' && c.url.endsWith('/api/media'));
  assert.ok(createCall, 'the attach step must have actually uploaded the referenced file');
  const printed = JSON.parse(r.out);
  assert.equal(printed.id, 'doc001');
});

test('create paste --attach: a path that does not exist on disk, or is not an image/video extension, is left exactly as written', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-attach-'));
  const mdFile = join(dir, 'report.md');
  writeFileSync(mdFile, '# Report\n\n![missing](./nope.png)\n\n![remote](https://example.com/a.png)\n\n![doc](./notes.pdf)\n');
  const calls = mockUploadFlow();
  global.fetch = async (url, opts = {}) => {
    if (String(url).endsWith('/api/share') && opts.method === 'POST') { calls.push({ url: String(url), opts }); return { ok: true, status: 200, json: async () => ({ id: 'doc002', url: 'https://x/v/doc002', checks: { ok: true, warnings: [] } }) }; }
    throw new Error('unexpected call: ' + url);
  };
  await capture(() => cli.cmdCreate(['paste', mdFile], { attach: true }));
  const shareCall = calls.find((c) => c.url.endsWith('/api/share'));
  const body = JSON.parse(shareCall.opts.body);
  assert.match(body.markdown, /!\[missing\]\(\.\/nope\.png\)/, 'a missing local file is left untouched');
  assert.match(body.markdown, /!\[remote\]\(https:\/\/example\.com\/a\.png\)/, 'a remote URL is never treated as a local upload');
  assert.match(body.markdown, /!\[doc\]\(\.\/notes\.pdf\)/, 'a non-media extension is left untouched');
});

test('attachLocalMedia: the SAME local file referenced twice is uploaded only once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-attach-dup-'));
  writeFileSync(join(dir, 'shot.png'), readFileSync(join(FIXTURE_DIR, 'tiny.png')));
  const calls = mockUploadFlow({ id: 'dedup0001' });
  const md = '![one](./shot.png) and again ![two](./shot.png)';
  const out = await cli.attachLocalMedia(md, dir, {});
  assert.equal(out, '![one](media:dedup0001) and again ![two](media:dedup0001)');
  assert.equal(calls.filter((c) => c.opts.method === 'POST' && c.url.endsWith('/api/media')).length, 1, 'only one create call for the same file');
});

test('attachLocalMedia: a :::video block\'s own bare local path line is uploaded and rewritten to media:<id>, caption line untouched', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-attach-video-'));
  writeFileSync(join(dir, 'clip.mp4'), readFileSync(join(FIXTURE_DIR, 'tiny.mp4')));
  mockUploadFlow({ id: 'vidE2E0009', mime: 'video/mp4' });
  const md = '# T\n\n:::video autoplay\n./clip.mp4\nA caption line.\n:::\n';
  const out = await cli.attachLocalMedia(md, dir, {});
  assert.match(out, /:::video autoplay\nmedia:vidE2E0009\nA caption line\.\n:::/);
});
