// Press shell P1 (press-full-2026-12-10, docs/ARCHITECTURE.md): the flag order, the default
// staying the default, the cover/backdrop derivation, and the painting manifest's licence + size
// budget. Browser behaviour (shelf, book page, fallbacks) is pinned in e2e (features.json
// press-shell-*).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { head, shellBootFn, docShellHint } from '../api/_lib/ui.js';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);

// Run the inline boot in a tiny fake browser: one <meta name="mds-shell">, a URL, localStorage.
function boot({ meta = 'doc', url = 'https://x.test/v/abc', stored = null, dflt = 'classic' } = {}) {
  const attrs = {}, store = new Map(stored ? [['mds_shell', stored]] : []), replaced = [];
  const ctx = {
    URL, location: { href: url },
    history: { state: null, replaceState: (_s, _t, u) => replaced.push(u) },
    document: {
      documentElement: { setAttribute: (k, v) => { attrs[k] = v; } },
      querySelector: () => (meta == null ? null : { getAttribute: (k) => (k === 'data-default' ? dflt : meta) }),
      createElement: () => ({}), head: { appendChild() {} },
    },
    window: {},
  };
  ctx.window.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  vm.runInNewContext(`var window = this.window; (${shellBootFn.toString()})();`, ctx);
  return { shell: ctx.window.MDS_SHELL, attrs, stored: store.get('mds_shell') ?? null, replaced };
}

test('with the site default set to classic, no flag anywhere -> no data-shell', () => {
  const r = boot();
  assert.equal(r.shell, 'classic');
  assert.equal(r.attrs['data-shell'], undefined);
});

test('flag order: frontmatter > ?shell= > localStorage > default', () => {
  assert.equal(boot({ stored: 'press' }).attrs['data-shell'], 'press');
  assert.equal(boot({ url: 'https://x.test/v/a?shell=press' }).attrs['data-shell'], 'press');
  assert.equal(boot({ meta: 'doc:press' }).attrs['data-shell'], 'press');
  // a document's classic hint (`shell: default|classic`, or its own skin) beats both a stored opt-in and the query
  assert.equal(boot({ meta: 'doc:default', stored: 'press', url: 'https://x.test/v/a?shell=press' }).attrs['data-shell'], undefined);
  assert.equal(boot({ meta: 'doc:classic', stored: 'press', dflt: 'press' }).attrs['data-shell'], undefined);
  // the query beats storage, and ?shell=default (alias of classic) saves the classic choice
  const off = boot({ stored: 'press', url: 'https://x.test/v/a?shell=default' });
  assert.equal(off.attrs['data-shell'], undefined);
  assert.equal(off.stored, 'classic');
});

test('?shell=press persists and is stripped from the URL so a copied link does not carry it', () => {
  const r = boot({ url: 'https://x.test/v/a?shell=press&x=1#h' });
  assert.equal(r.stored, 'press');
  assert.deepEqual(r.replaced, ['/v/a?x=1#h']);
});

test('only pages that carry the mds-shell meta (doc, shelf, page) ever get it', () => {
  assert.equal(boot({ meta: null, stored: 'press' }).attrs['data-shell'], undefined);
  assert.equal(boot({ meta: 'library', stored: 'press' }).attrs['data-shell'], undefined);
  const shelf = boot({ meta: 'shelf', stored: 'press' });
  assert.equal(shelf.attrs['data-shell'], 'press');
  assert.equal(shelf.attrs['data-shell-page'], 'shelf');
});

test('head(): every page carries the press CSS + boot; a page with no shell role is a token-only "page"', () => {
  const plain = head({ title: 't' });
  assert.ok(plain.includes('skins-press-shell.css'));
  assert.match(plain, /<meta name="mds-shell" content="page" data-default="(press|classic)">/);
  const doc = head({ title: 't', shell: 'doc:press' });
  assert.match(doc, /<meta name="mds-shell" content="doc:press" data-default=/);
  assert.ok(doc.includes('skins-press-shell.css'));
});

test('docShellHint reads only a valid `shell:` frontmatter value', () => {
  assert.equal(docShellHint('---\nshell: press\n---\n# T'), 'press');
  assert.equal(docShellHint('---\nshell: default\nask: decide\n---\n# T'), 'classic');
  assert.equal(docShellHint('---\nshell: neon\n---\n# T'), '');
  assert.equal(docShellHint('# T\n\nshell: press'), '');
});

test('docCoverInfo: cover art only from frontmatter `cover:`, never the first body image (a shelf screenshot put other books on the jacket); length excludes frontmatter', async () => {
  process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
  const { docCoverInfo } = await import('../api/_lib/topics.js');
  assert.deepEqual(docCoverInfo('---\ncover: abc_123\nbackdrop: cole-niagara\n---\n# T\n\n![x](media:zzz)'), { chars: '# T\n\n![x](media:zzz)'.length, cover: '/api/media/abc_123', backdrop: 'cole-niagara' });
  assert.equal(docCoverInfo('# T\n\n![a](media:Med_1)').cover, '', 'a body media image is content, not a jacket');
  assert.equal(docCoverInfo('# T\n\n![a](https://img.example/x.png "t")').cover, '', 'a body URL image is content, not a jacket');
  assert.equal(docCoverInfo('---\ncover: bad/slug\n---\n# T').cover, '', 'an invalid cover id is ignored');
  assert.equal(docCoverInfo('# T\n\n![a](javascript:alert(1))').cover, '');
  assert.equal(docCoverInfo('# T\n\n![a](data:image/png;base64,AAAA)').cover, '');
  assert.equal(docCoverInfo('# T\n\n![a](./rel.png)').cover, '');
  assert.equal(docCoverInfo('# Just text').cover, '');
});

function paintings() {
  const src = fs.readFileSync(path.join(ROOT, 'public/assets/press-shell/shell.js'), 'utf8');
  const m = /var PAINTINGS = (\[[\s\S]*?\n {2}\]);/.exec(src);
  assert.ok(m, 'PAINTINGS array present in shell.js');
  const lic = /var LICENCE = '([^']+)'/.exec(src);
  return { list: vm.runInNewContext(m[1]), licence: lic && lic[1] };
}

test('backdrops: 16-24 public-domain paintings, each with source, both sizes, within budget', () => {
  const { list, licence } = paintings();
  assert.ok(list.length >= 16 && list.length <= 24, `count ${list.length}`);
  assert.match(licence, /CC0/);
  const slugs = new Set();
  for (const p of list) {
    assert.match(p.slug, /^[a-z0-9-]+$/);
    assert.ok(!slugs.has(p.slug), `duplicate ${p.slug}`); slugs.add(p.slug);
    assert.match(p.source, /^https:\/\/www\.artic\.edu\/artworks\/\d+$/);
    assert.ok(p.title && p.artist && p.date, `metadata for ${p.slug}`);
    for (const [w, max] of [['1600', 175 * 1024], ['800', 65 * 1024]]) {
      const f = path.join(ROOT, `public/assets/press-shell/paintings/${p.slug}-${w}.webp`);
      assert.ok(fs.existsSync(f), `${f} exists`);
      const buf = fs.readFileSync(f);
      assert.equal(buf.slice(8, 12).toString(), 'WEBP', `${p.slug}-${w} is WebP`);
      assert.ok(buf.length <= max, `${p.slug}-${w} ${buf.length}B over budget`);
    }
  }
  // no stray files without a manifest row
  for (const f of fs.readdirSync(path.join(ROOT, 'public/assets/press-shell/paintings'))) {
    if (f.endsWith('.webp')) assert.ok(slugs.has(f.replace(/-(1600|800)\.webp$/, '')), `${f} has a manifest row`);
  }
});

test('three.js is vendored and only the lazy scene module imports it', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'public/vendor/three-press-0.169.0.min.js')));
  const scene = fs.readFileSync(path.join(ROOT, 'public/assets/press-shell/scene.mjs'), 'utf8');
  assert.match(scene, /from '\/vendor\/three-press-0\.169\.0\.min\.js'/);
  const shell = fs.readFileSync(path.join(ROOT, 'public/assets/press-shell/shell.js'), 'utf8');
  assert.match(shell, /import\('\/assets\/press-shell\/scene\.mjs/);
  assert.ok(!/three-press/.test(fs.readFileSync(path.join(ROOT, 'api/_lib/ui.js'), 'utf8')), 'no page loads three.js eagerly');
});

test('the default shell downloads none of the press JS (inline loader only)', async () => {
  const { scripts } = await import('../api/_lib/ui.js');
  const out = scripts(['app', 'pressShell']);
  assert.ok(!/<script src="\/assets\/press-shell/.test(out), 'shell.js is never a static <script src>');
  assert.match(out, /getAttribute\('data-shell'\)==='press'/);
});

// A press rule that is not scoped to html[data-shell="press"] leaks into the default shell (an
// unscoped ::view-transition-old(root) rule once shortened the default Restyle cross-fade).
test('every rule in skins-press-shell.css is scoped to html[data-shell="press"]', () => {
  const css = fs.readFileSync(path.join(ROOT, 'public/assets/skins-press-shell.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const bad = [];
  let inKeyframes = 0;
  for (const m of css.matchAll(/([^{};]+)\{|\}/g)) {
    if (!m[1]) { if (inKeyframes) inKeyframes--; continue; }
    const pre = m[1].trim();
    if (pre.startsWith('@keyframes')) { inKeyframes = 2; continue; }
    if (inKeyframes || pre.startsWith('@')) continue;
    let depth = 0, cur = '';
    const parts = [];
    for (const ch of pre) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && !depth) { parts.push(cur); cur = ''; } else cur += ch; }
    parts.push(cur);
    for (const sel of parts.map((x) => x.trim())) if (!sel.startsWith('html[data-shell="press"]')) bad.push(sel);
  }
  assert.deepEqual(bad, []);
});
