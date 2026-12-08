// mdshare-cli reading-loop commands: the right request for each, publish checks summarised on
// stderr, --strict fails on problems, the token only ever travels in the Authorization header.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.MDSHARE_AGENT_TOKEN = 'mds_test_token_value';
const cli = await import('../mcp/bin/mdshare-cli.mjs');

function capture(fn) {
  const out = []; const err = [];
  const o = process.stdout.write; const e = process.stderr.write;
  process.stdout.write = (s) => { out.push(String(s)); return true; };
  process.stderr.write = (s) => { err.push(String(s)); return true; };
  return Promise.resolve().then(fn).finally(() => { process.stdout.write = o; process.stderr.write = e; }).then(() => ({ out: out.join(''), err: err.join('') }), (x) => { x.out = out.join(''); x.err = err.join(''); throw x; });
}
function mockFetch(reply) {
  const calls = [];
  global.fetch = async (url, opts = {}) => { calls.push({ url: String(url), opts }); return { ok: reply.status < 300, status: reply.status, json: async () => reply.body, text: async () => JSON.stringify(reply.body) }; };
  return calls;
}

test('create sends keep/parent/origin and summarises checks on stderr', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-'));
  const f = join(dir, 'a.md'); writeFileSync(f, '# A\n');
  const calls = mockFetch({ status: 200, body: { id: 'abc', url: 'u', kept: true, checks: { ok: false, warnings: [{ rule: 'unclosed-fence', severity: 'warn', line: 3, message: 'm' }, { rule: 'no-title', severity: 'info', line: 1, message: 'm' }] } } });
  const r = await capture(() => cli.cmdCreate(['paste', f], { keep: true, parent: 'old123', origin: 'agent:main:x' }));
  const body = JSON.parse(calls[0].opts.body);
  assert.deepEqual([body.keep, body.parent, body.origin], [true, 'old123', 'agent:main:x']);
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer ' + 'mds_test_token_value');
  assert.match(r.err, /checks: 1 problem\(s\): line 3 unclosed-fence/);
  assert.doesNotMatch(r.out + r.err, /mds_test_token_value/, 'token never printed');
  await assert.rejects(capture(() => cli.cmdCreate(['paste', f], { strict: true })), /publish checks found problems/);
});

// F7 (adversarial review, 2026-12-07 "chat corrections"): parseArgs() accepts --key=value,
// which is what makes a value starting with '--' (or containing backticks/$(...)  that a shell
// would otherwise need to interpret) safe to pass as a single argv token -- no shell
// interpolation ever happens inside THIS process either way (Node's argv is already split by
// the shell before this file ever runs), but a double-quoted shell command line
// (`--quote "-- 第一段太长了"`) used to lose everything after the leading '--' to the OLD
// space-separated-only parser reading it as the start of a new flag name.
test('parseArgs: --key=value is accepted, splitting on the FIRST = only, including a value that itself starts with --', () => {
  const { flags } = cli.parseArgs(['--quote=-- 第一段太长了', '--note=plain']);
  assert.equal(flags.quote, '-- 第一段太长了');
  assert.equal(flags.note, 'plain');
  const withEqualsInValue = cli.parseArgs(['--note=a=b=c']);
  assert.equal(withEqualsInValue.flags.note, 'a=b=c', 'only the FIRST = splits key from value');
});

test('cmdCorrection: --note-file/--quote-file read real text from a file, including backticks, $(...), and a value starting with --', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-correction-'));
  const noteFile = join(dir, 'note.txt');
  const quoteFile = join(dir, 'quote.txt');
  const dangerous = 'run `echo pwned` then $(echo pwned2) -- and a leading dash line\n-- 第一段太长了';
  writeFileSync(noteFile, dangerous);
  writeFileSync(quoteFile, '-- 第一段太长了');
  const calls = mockFetch({ status: 200, body: { ok: true, feedback: { id: 'fb_x' } } });
  await capture(() => cli.cmdCorrection([], { label: 'long', 'note-file': noteFile, 'quote-file': quoteFile, session: 's1' }));
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.note, dangerous, 'the exact file contents are sent verbatim, with no shell ever touching them');
  assert.equal(body.quote, '-- 第一段太长了', 'a value starting with -- survives completely intact when read from a file');
  assert.doesNotMatch(calls[0].url, /echo/, 'nothing here ever executed a shell command -- this is just string data in a POST body');
});

test('cmdCorrection: --note/--quote (inline) still work, and --note=... (equals form) works too', async () => {
  let calls = mockFetch({ status: 200, body: { ok: true, feedback: { id: 'fb_y' } } });
  await capture(() => cli.cmdCorrection([], { label: 'wrong', note: 'inline note', quote: 'inline quote', session: 's2' }));
  assert.deepEqual(JSON.parse(calls[0].opts.body), { label: 'wrong', note: 'inline note', agent_session: 's2', client: 'mdshare-cli', quote: 'inline quote' });
  calls = mockFetch({ status: 200, body: { ok: true, feedback: { id: 'fb_z' } } });
  const { flags } = cli.parseArgs(['--label=wrong', '--note=-- a note that starts with dashes', '--session=s3']);
  await capture(() => cli.cmdCorrection([], flags));
  assert.equal(JSON.parse(calls[0].opts.body).note, '-- a note that starts with dashes');
});

test('cmdCorrection: no note and no note-file is a usage error, never a silent empty POST', async () => {
  await assert.rejects(capture(() => cli.cmdCorrection([], { label: 'wrong' })), /usage: mdshare-cli correction/);
});

test('feedback, resolve, reads, versions hit /api/doc with the right action', async () => {
  let calls = mockFetch({ status: 200, body: { items: [] } });
  await capture(() => cli.cmdFeedback([], {}));
  assert.match(calls[0].url, /\/api\/doc\?action=feedback&status=open$/);
  calls = mockFetch({ status: 200, body: { items: [] } });
  await capture(() => cli.cmdFeedback(['doc1'], {}));
  assert.match(calls[0].url, /action=feedback&id=doc1$/);
  calls = mockFetch({ status: 200, body: { ok: true, updated: ['fb_1'] } });
  await capture(() => cli.cmdResolve(['fb_1', 'fb_2'], { in: 'new1' }));
  assert.equal(calls[0].opts.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { ids: ['fb_1', 'fb_2'], status: 'resolved', resolved_in: 'new1' });
  calls = mockFetch({ status: 200, body: { ok: true, updated: ['fb_3'] } });
  await capture(() => cli.cmdResolve(['fb_3'], { in: 'new2', reply: '改好了，谢谢' }));
  assert.deepEqual(JSON.parse(calls[0].opts.body), { ids: ['fb_3'], status: 'resolved', resolved_in: 'new2', reply: '改好了，谢谢' });
  calls = mockFetch({ status: 200, body: { ok: true, acked: ['fb_1'] } });
  await capture(() => cli.cmdAck(['fb_1'], { note: '看一下' }));
  assert.match(calls[0].url, /\/api\/doc\?action=ack$/);
  assert.equal(calls[0].opts.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { ids: ['fb_1'], note: '看一下' });
  calls = mockFetch({ status: 200, body: { ok: true, acked: ['fb_2'] } });
  await capture(() => cli.cmdAck(['fb_2'], {}));
  assert.deepEqual(JSON.parse(calls[0].opts.body), { ids: ['fb_2'] }, 'note is omitted entirely when not given');
  await assert.rejects(capture(() => cli.cmdAck([], {})), /usage: mdshare-cli ack/);
  calls = mockFetch({ status: 200, body: { items: [] } });
  await capture(() => cli.cmdReads([], { days: 3 }));
  assert.match(calls[0].url, /action=reads&unread=1&days=3$/);
  calls = mockFetch({ status: 200, body: { versions: [] } });
  await capture(() => cli.cmdVersions(['v2'], {}));
  assert.match(calls[0].url, /action=versions&id=v2$/);
  mockFetch({ status: 403, body: { error: 'This token needs the activity:read scope' } });
  await assert.rejects(capture(() => cli.cmdFeedback([], {})), /feedback failed \(403\): This token needs the activity:read scope/);
});

// Tier 2 (2026-11-26): full-text search and read-by-link.
test('search "<text>" calls the full-text action and prints hits; --json prints the response', async () => {
  let calls = mockFetch({ status: 200, body: { q: '缓存命中', results: [{ id: 'abc123', title: 'KV 缓存', snippet: '…提高缓存命中率…', kept: true, is_public: false }], total: 1, next_offset: null } });
  const r = await capture(() => cli.cmdSearch(['缓存命中'], { limit: '5' }));
  const u = new URL(calls[0].url);
  assert.equal(u.pathname, '/api/doc');
  assert.deepEqual([u.searchParams.get('action'), u.searchParams.get('q'), u.searchParams.get('limit')], ['search', '缓存命中', '5']);
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer ' + 'mds_test_token_value');
  assert.match(r.out, /abc123 {2}KV 缓存 {2}⭐/);
  assert.match(r.out, /\/v\/abc123/);
  assert.match(r.out, /…提高缓存命中率…/);
  assert.match(r.out, /1 match$/m);
  calls = mockFetch({ status: 200, body: { results: [], total: 0 } });
  const j = await capture(() => cli.cmdSearch(['a,b(c)*'], { json: true }));
  assert.equal(new URL(calls[0].url).searchParams.get('q'), 'a,b(c)*', 'special characters travel intact as one parameter');
  assert.deepEqual(JSON.parse(j.out), { results: [], total: 0 });
  // The old flag form still lists the catalog.
  calls = mockFetch({ status: 200, body: { ok: true, items: [] } });
  await capture(() => cli.cmdSearch([], { q: 'x', kind: 'paste' }));
  assert.match(calls[0].url, /\/api\/pastes\?q=x&kind=paste$/);
  mockFetch({ status: 403, body: { error: 'This token needs the documents:read scope' } });
  await assert.rejects(capture(() => cli.cmdSearch(['x'], {})), /search failed \(403\): This token needs the documents:read scope/);
  assert.doesNotMatch(r.out + r.err + j.out, /mds_test_token_value/, 'token never printed');
});

test('read accepts a full /v/ link on this site and refuses a link on another host', async () => {
  const base = (process.env.MDSHARE_BASE_URL || 'https://mdshare-rileylins-projects.vercel.app').replace(/\/$/, '');
  let calls = mockFetch({ status: 200, body: '# Doc' });
  await capture(() => cli.cmdRead([`${base}/v/AbC_12-x9`], {}));
  assert.equal(calls[0].url, `${base}/api/share?id=AbC_12-x9`);
  calls = mockFetch({ status: 200, body: '# Doc' });
  await capture(() => cli.cmdRead([`${base}/d/dg12345678`], {}));
  assert.equal(calls[0].url, `${base}/api/diagram?id=dg12345678`);
  calls = mockFetch({ status: 200, body: '# Doc' });
  await capture(() => cli.cmdRead(['plainId123'], {}));
  assert.equal(calls[0].url, `${base}/api/share?id=plainId123`, 'a bare id defaults to a document');
  calls = mockFetch({ status: 200, body: '# Doc' });
  await assert.rejects(capture(() => cli.cmdRead(['https://evil.example/v/abc123'], {})), /that link is on https:\/\/evil\.example/);
  assert.equal(calls.length, 0, 'no request (and no token) goes to another host');
  await assert.rejects(capture(() => cli.cmdRead([`${base}/settings`], {})), /not a document link/);
  await assert.rejects(capture(() => cli.cmdRead([`${base}/v/abc123`], { kind: 'diagram' })), /does not match/);
  mockFetch({ status: 404, body: { error: 'Not found or expired', hint: 'Private documents need the owner session or a token with documents:read' } });
  await assert.rejects(capture(() => cli.cmdRead(['abc123'], {})), /read failed \(404\): Not found or expired — Private documents need/);
});

// Tier 2 Batch B (2026-11-26): translations and collections.
test('create sends --lang/--translation-of/--collection; translate, collection, collections hit /api/doc', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-'));
  const f = join(dir, 'zh.md'); writeFileSync(f, '# 中文\n');
  let calls = mockFetch({ status: 200, body: { id: 'zh1', url: 'u', kept: true, lang: 'zh', translation_of: 'en1', collection: 'glm-study', checks: { ok: true, warnings: [] } } });
  await capture(() => cli.cmdCreate(['paste', f], { lang: 'zh', 'translation-of': 'en1', collection: 'glm-study' }));
  const body = JSON.parse(calls[0].opts.body);
  assert.deepEqual([body.lang, body.translation_of, body.collection], ['zh', 'en1', 'glm-study']);
  calls = mockFetch({ status: 200, body: { id: 'a', collection_ignored: 'collection needs the owner session or an agent token', checks: { ok: true, warnings: [] } } });
  const ign = await capture(() => cli.cmdCreate(['paste', f], { collection: 'x' }));
  assert.equal(JSON.parse(calls[0].opts.body).collection, 'x');
  assert.match(ign.err, /collection: collection needs the owner session/);

  calls = mockFetch({ status: 200, body: { ok: true } });
  await capture(() => cli.cmdTranslate(['zh1'], { of: 'en1', lang: 'zh' }));
  assert.match(calls[0].url, /\/api\/doc\?action=translation$/);
  assert.equal(calls[0].opts.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { id: 'zh1', translation_of: 'en1', lang: 'zh' });
  calls = mockFetch({ status: 200, body: { ok: true } });
  await capture(() => cli.cmdTranslate(['zh1'], { unlink: true }));
  assert.deepEqual(JSON.parse(calls[0].opts.body), { id: 'zh1', translation_of: null });
  await assert.rejects(capture(() => cli.cmdTranslate(['zh1'], {})), /usage: mdshare-cli translate/);

  calls = mockFetch({ status: 200, body: { ok: true } });
  await capture(() => cli.cmdCollection(['doc1', 'glm-study'], {}));
  assert.match(calls[0].url, /action=collection$/);
  assert.deepEqual(JSON.parse(calls[0].opts.body), { id: 'doc1', collection: 'glm-study' });
  calls = mockFetch({ status: 200, body: { ok: true } });
  await capture(() => cli.cmdCollection(['doc1'], { none: true }));
  assert.deepEqual(JSON.parse(calls[0].opts.body), { id: 'doc1', collection: null });
  await assert.rejects(capture(() => cli.cmdCollection(['doc1'], {})), /usage: mdshare-cli collection/);

  calls = mockFetch({ status: 200, body: { collections: [{ slug: 'glm-study', count: 3, updated_at: '2026-11-26T00:00:00Z' }] } });
  const list = await capture(() => cli.cmdCollections([], {}));
  assert.match(calls[0].url, /action=collection$/);
  assert.match(list.out, /^glm-study\t3\t2026-11-26\t\S+\/c\/glm-study\n$/);
  calls = mockFetch({ status: 200, body: { slug: 'glm-study', items: [{ title: 'Part 1', opened: true, kept: true, updated_at: '2026-11-26T00:00:00Z', links: [{ lang: 'zh', id: 'zh1' }, { lang: 'en', id: 'en2' }] }] } });
  const toc = await capture(() => cli.cmdCollections(['glm-study'], {}));
  assert.match(calls[0].url, /action=collection&slug=glm-study$/);
  assert.match(toc.out, /^read {4}⭐ 2026-11-26 {2}Part 1 {2}zh:\S+\/v\/zh1 {2}en:\S+\/v\/en2\n$/);
  mockFetch({ status: 403, body: { error: 'This token needs the documents:write or documents:publish scope' } });
  await assert.rejects(capture(() => cli.cmdCollection(['doc1', 'x'], {})), /collection failed \(403\): This token needs the documents:write or documents:publish scope/);
  assert.doesNotMatch(list.out + toc.out + ign.err, /mds_test_token_value/, 'token never printed');
});
