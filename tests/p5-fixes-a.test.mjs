// P5 fresh-user bug batch A (2026-12-11): text/server-side proofs. The browser-side geometry proofs
// (phone menu, editor contrast, no sideways scroll, button ellipsis, pill vs H1) are the `p5-fixes-a` e2e feature.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

process.env.MDSHARE_PASSWORD ||= 'test-password';
process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';

const { stripFrontmatter, plainText } = await import('../api/_lib/search.js');
const { libraryNav, privateGatePage, hiddenGatePage, ENTRY_LINK_HINT } = await import('../api/_lib/ui.js');
const { lintMarkdown } = await import('../api/_lib/lint.js');

test('B12: stripFrontmatter drops a leading key: value block only, and plainText never shows it', () => {
  assert.equal(stripFrontmatter('---\nask: decide\n---\n# T\n\nbody'), '# T\n\nbody');
  assert.equal(stripFrontmatter('---\r\nask: decide\r\nskin: press\r\n---\r\nbody'), 'body');
  // a horizontal rule that opens a text window is not frontmatter
  assert.equal(stripFrontmatter('---\n\nSome text\n\n---\nmore'), '---\n\nSome text\n\n---\nmore');
  assert.equal(stripFrontmatter('no fm here'), 'no fm here');
  assert.ok(!/ask|decide/.test(plainText('---\nask: decide\n---\nTest document from the journey.')));
  assert.match(plainText('---\nask: decide\n---\nTest document from the journey.'), /^Test document from the journey\.$/);
});

test('B12: the owner library preview (api/pastes.js) is built from the frontmatter-free text', () => {
  const src = read('api/pastes.js');
  assert.equal((src.match(/stripFrontmatter\(/g) || []).length, 2, 'both paste and diagram previews strip frontmatter');
});

test('B6: libraryNav keeps the desktop row and adds a no-JS phone menu with the same five links', () => {
  const html = libraryNav('library');
  assert.match(html, /<nav class="hdr-nav hide-sm"/);
  assert.match(html, /<details class="hdr-menu"><summary[^>]*>Menu<\/summary>/);
  for (const href of ['/shelf', '/inbox', '/dashboard', '/c', '/settings']) {
    assert.equal((html.match(new RegExp(`href="${href}"`, 'g')) || []).length, 2, `${href} is in the row and in the menu`);
  }
  assert.match(read('public/assets/mdshare.css'), /\.hdr-menu \{ display: none;/);
  const css = read('public/assets/mdshare.css');
  const phone = css.slice(css.indexOf('/* ---------- Responsive header'));
  assert.ok(/@media \(max-width: 720px\) \{[^@]*?\.hdr-menu \{ display: block; \}/.test(phone), 'the menu button shows at phone width');
});

test('B13: the private and expired pages tell an entry-link user what to do', () => {
  assert.match(ENTRY_LINK_HINT, /^Not the owner\? Open your private entry link in this browser first/);
  assert.ok(privateGatePage().includes(ENTRY_LINK_HINT));
  assert.ok(hiddenGatePage({ what: 'document' }).includes(ENTRY_LINK_HINT));
  assert.match(read('api/dashboard.js'), /fine: ENTRY_LINK_HINT/);
});

test('B14: the toast never repeats the agent label (one %s only) in either language', () => {
  const loop = read('public/assets/loop.js');
  const en = loop.match(/sentToKitToken: '([^']*)'/g);
  assert.equal(en.length, 2);
  for (const e of en) assert.equal((e.match(/%s/g) || []).length, 1, e);
});

test('B18: the no-image check does not send a skill-only agent to tools it lacks', () => {
  const w = lintMarkdown('# T\n\ntext with no image anywhere.\n').warnings.find((x) => x.rule === 'no-image');
  assert.equal(w.severity, 'info');
  assert.match(w.message, /OpenClaw skill/);
  assert.match(w.message, /can ignore/);
  assert.doesNotMatch(w.message, /public\/agents\.md/);
});

test('B3 + B9 docs: the OpenClaw new-user install line, owner-only login, Claude Code hosted /mcp line', () => {
  const agents = read('public/agents.md');
  const readme = read('skills/openclaw/mdshare/README.md');
  const line = 'openclaw skills install git:RileyLin/mdshare/skills/openclaw/mdshare';
  assert.ok(readme.includes(line), 'the install line must match the skill README exactly');
  assert.ok(agents.includes(line));
  assert.match(agents, /`mdshare-cli login` asks for the owner password/);
  const cc = 'claude mcp add --transport http mdshare https://mdshare-rileylins-projects.vercel.app/mcp --header "Authorization: Bearer <your-token>"';
  for (const f of ['public/agents.md', 'public/guide.md', 'public/llms.txt']) assert.ok(read(f).includes(cc), `${f} carries the Claude Code line`);
  assert.doesNotMatch(agents + read('public/guide.md') + read('public/llms.txt'), /mds_[A-Za-z0-9_-]{20,}/);
});

test('B5: /settings preselects the recommended scopes and the client resets to the same preset', async () => {
  const { useFakeDb, responseRecorder } = await import('./_fakedb.mjs');
  const db = await useFakeDb();
  try {
    const { default: authHandler } = await import('../api/auth.js');
    const { default: dashboardHandler } = await import('../api/dashboard.js');
    const r0 = responseRecorder();
    await authHandler({ method: 'POST', body: { password: 'test-password' }, headers: {}, socket: { remoteAddress: '127.0.0.91' } }, r0);
    const cookie = r0.headers['set-cookie'].split(';')[0];
    const r = responseRecorder();
    await dashboardHandler({ method: 'GET', query: { view: 'settings' }, headers: { cookie }, socket: { remoteAddress: '127.0.0.1' } }, r);
    const checked = [...r.body.matchAll(/<input type="checkbox" id="(scope-[a-z-]+)" checked>/g)].map((m) => m[1]).sort();
    assert.deepEqual(checked, ['scope-activity-read', 'scope-activity-write', 'scope-read', 'scope-write']);
    const cat = JSON.parse(r.body.match(/id="scope-catalog">([^<]*)<\/script>/)[1]);
    assert.deepEqual(cat.filter((x) => x.rec).map((x) => x.scope).sort(), ['activity:read', 'activity:write', 'documents:read', 'documents:write']);
    assert.match(read('public/assets/library.js'), /checked = !!x\.rec/);
  } finally { await db.close(); }
});
