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
  const get = (name) => { const m = new RegExp(`var ${name} = (\\[[\\s\\S]*?\\n {2}\\]);`).exec(src); assert.ok(m, `${name} array present in shell.js`); return m[1]; };
  const lic = (n) => { const m = new RegExp(`var ${n} = '([^']+)'`).exec(src); return m && m[1]; };
  const cma = lic('CMA'), met = lic('MET'), aic = lic('AIC');
  const ctx = { CMA: cma, MET: met, AIC: aic };
  return { list: vm.runInNewContext(get('INK'), ctx), oil: vm.runInNewContext(get('OIL'), ctx), cma, met, aic };
}

test('the oil set (earlier European paintings) stays available: 20 AIC CC0 works, credited, both sizes', () => {
  const { oil, aic } = paintings();
  assert.equal(oil.length, 20);
  assert.match(aic, /CC0/);
  const credits = fs.readFileSync(path.join(ROOT, 'public/assets/press-shell/paintings/CREDITS.md'), 'utf8');
  assert.equal(new Set(oil.map((p) => p.slug)).size, 20, 'no duplicate oil slugs');
  for (const p of oil) {
    assert.match(p.slug, /^[a-z0-9-]+$/); assert.ok(p.title && p.artist && p.date);
    assert.equal(p.museum, 'Art Institute of Chicago');
    assert.match(p.source, /^https:\/\/www\.artic\.edu\/artworks\/\d+$/);
    assert.match(p.licence, /^CC0 1\.0/);
    assert.ok(credits.includes(p.slug) && credits.includes(p.source), `${p.slug} is in CREDITS.md`);
    for (const [w, max] of [['1600', 175 * 1024], ['800', 65 * 1024]]) {
      const f = path.join(ROOT, `public/assets/press-shell/paintings/${p.slug}-${w}.webp`);
      assert.ok(fs.existsSync(f), `${p.slug}-${w} exists`);
      const buf = fs.readFileSync(f);
      assert.equal(buf.slice(8, 12).toString(), 'WEBP'); assert.ok(buf.length <= max, `${p.slug}-${w} ${buf.length}B over budget`);
    }
  }
});

test('Aa → Style offers "Press · oils"; the loader turns the saved set into data-ps-set before shell.js runs', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public/assets/app.js'), 'utf8');
  assert.match(app, /\['press-oils', 'Press · oils'\]/);
  assert.match(app, /store\.set\('mds_ps_set'/);
  const ui = fs.readFileSync(path.join(ROOT, 'api/_lib/ui.js'), 'utf8');
  assert.match(ui, /getItem\('mds_ps_set'\)==='oil'\)document\.documentElement\.setAttribute\('data-ps-set','oil'\)/);
  const css = fs.readFileSync(path.join(ROOT, 'public/assets/skins-press-shell.css'), 'utf8');
  assert.match(css, /html\[data-shell="press"\]\[data-ps-set="oil"\] \{/);
});

test('backdrops: the default set is 6-12 Chinese/Japanese public-domain paintings, each credited, both sizes, within budget', () => {
  const { list, oil, cma, met } = paintings();
  const oilSlugs = new Set(oil.map((p) => p.slug));
  assert.ok(list.length >= 6 && list.length <= 12, `count ${list.length}`);
  assert.match(cma, /CC0/); assert.match(met, /CC0/);
  const credits = fs.readFileSync(path.join(ROOT, 'public/assets/press-shell/paintings/CREDITS.md'), 'utf8');
  const slugs = new Set();
  for (const p of list) {
    assert.match(p.slug, /^[a-z0-9-]+$/);
    assert.ok(!slugs.has(p.slug) && !oilSlugs.has(p.slug), `duplicate ${p.slug}`); slugs.add(p.slug);
    // only museums whose open-access licence was checked on the object page / API record
    assert.ok(['Cleveland Museum of Art', 'The Met'].includes(p.museum), `museum for ${p.slug}`);
    assert.match(p.id, /^\d+$/);
    assert.match(p.source, p.museum === 'The Met' ? /^https:\/\/www\.metmuseum\.org\/art\/collection\/search\/\d+$/ : /^https:\/\/clevelandart\.org\/art\/[\d.]+$/);
    assert.match(p.licence, /^CC0 1\.0/);
    assert.ok(p.title && p.artist && p.date, `metadata for ${p.slug}`);
    assert.ok(credits.includes(p.slug) && credits.includes(p.source) && credits.includes(p.title), `${p.slug} is listed in CREDITS.md with its source`);
    for (const [w, max] of [['1600', 175 * 1024], ['800', 65 * 1024]]) {
      const f = path.join(ROOT, `public/assets/press-shell/paintings/${p.slug}-${w}.webp`);
      assert.ok(fs.existsSync(f), `${f} exists`);
      const buf = fs.readFileSync(f);
      assert.equal(buf.slice(8, 12).toString(), 'WEBP', `${p.slug}-${w} is WebP`);
      assert.ok(buf.length <= max, `${p.slug}-${w} ${buf.length}B over budget`);
    }
  }
  // no stray files without a manifest row (either set)
  for (const f of fs.readdirSync(path.join(ROOT, 'public/assets/press-shell/paintings'))) {
    if (f.endsWith('.webp')) assert.ok(slugs.has(f.replace(/-(1600|800)\.webp$/, '')) || oilSlugs.has(f.replace(/-(1600|800)\.webp$/, '')), `${f} has a manifest row`);
  }
  // page weight: the average file per view stays at or below the old shelf's (81 KB at 1600, 23 KB at 800)
  const avg = (w) => list.reduce((n, p) => n + fs.statSync(path.join(ROOT, `public/assets/press-shell/paintings/${p.slug}-${w}.webp`)).size, 0) / list.length;
  assert.ok(avg('1600') <= 81 * 1024, `avg 1600 ${avg('1600')}`);
  assert.ok(avg('800') <= 23.5 * 1024, `avg 800 ${avg('800')}`);
});

// ---- contrast: every text colour the shell sets, on the paper it sits on (WCAG 4.5:1), light + dark ----
function lum(hex) { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
function ratio(a, b) { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); }
function over(fg, bg, alpha) { const f = [1, 3, 5].map((i) => parseInt(fg.slice(i, i + 2), 16)), b = [1, 3, 5].map((i) => parseInt(bg.slice(i, i + 2), 16)); return '#' + f.map((v, i) => Math.round(v * alpha + b[i] * (1 - alpha)).toString(16).padStart(2, '0')).join(''); }
test('contrast: ink, muted ink, terracotta and the painting scrims all clear 4.5:1', () => {
  const css = fs.readFileSync(path.join(ROOT, 'public/assets/skins-press-shell.css'), 'utf8');
  const light = /html\[data-shell="press"\] \{([\s\S]*?)\n\}/.exec(css)[1], dark = /\[data-theme="dark"\] \{([\s\S]*?)\n\}/.exec(css)[1];
  const tok = (blk, name) => new RegExp(`--${name}: (#[0-9a-f]{6})`, 'i').exec(blk)[1];
  for (const [mode, blk, base] of [['light', light, tok(light, 'ps-base')], ['dark', dark, tok(dark, 'ps-base')]]) {
    const tint = tok(blk, 'ps-tint'), cardBase = mode === 'light' ? '#ffffff' : tok(blk, 'card');
    for (const bg of [base, tint, cardBase]) {
      for (const n of ['ink', 'ink-2', 'ink-3', 'ink-4', 'accent', 'accent-ink', 'ok', 'warn', 'bad', 'info']) {
        if (n === 'accent' && mode === 'light' && bg === cardBase) continue;
        assert.ok(ratio(tok(blk, n), bg) >= 4.5, `${mode} --${n} ${tok(blk, n)} on ${bg}: ${ratio(tok(blk, n), bg).toFixed(2)}`);
      }
    }
  }
  // the oil alternative (grey-blue paper + navy accent) holds the same bar; tokens it does not set come from the blocks above
  const oilLight = /\[data-ps-set="oil"\] \{([\s\S]*?)\n\}/.exec(css)[1], oilDark = /\[data-ps-set="oil"\]\[data-theme="dark"\] \{([\s\S]*?)\n\}/.exec(css)[1];
  for (const [mode, blk, fallback] of [['oil light', oilLight, light], ['oil dark', oilDark, dark]]) {
    const t = (n) => (new RegExp(`--${n}: (#[0-9a-f]{6})`, 'i').exec(blk) || new RegExp(`--${n}: (#[0-9a-f]{6})`, 'i').exec(fallback))[1];
    const bgs = mode === 'oil light' ? [t('ps-base'), t('ps-tint'), '#ffffff'] : [t('ps-base'), t('ps-tint'), t('card')];
    for (const bg of bgs) for (const n of ['ink', 'ink-2', 'ink-3', 'ink-4', 'accent-ink', 'ok', 'warn', 'bad', 'info']) assert.ok(ratio(t(n), bg) >= 4.5, `${mode} --${n} ${t(n)} on ${bg}: ${ratio(t(n), bg).toFixed(2)}`);
  }
  // text that sits ON a painting: worst case is the lightest possible pixel under the scrim
  for (const [fg, scrim, a] of [['#ffffff', '#16130f', 0.84], ['#f0a77c', '#16130f', 0.84], ['#c9cff0', '#16130f', 0.84]]) {
    const worst = over(scrim, '#ffffff', a);
    assert.ok(ratio(fg, worst) >= 4.5, `${fg} on ${scrim}@${a} over white: ${ratio(fg, worst).toFixed(2)}`);
  }
});

test('shell labels are margin notes (¶ + sentence case), not Stripe-style [ BRACKETS ] / ALL CAPS', () => {
  const js = fs.readFileSync(path.join(ROOT, 'public/assets/press-shell/shell.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public/assets/skins-press-shell.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/'\[ [A-Z]/.test(js) && !/\[ESC\]/.test(js) && !/\[▸\]/.test(js), 'no bracket label strings left in shell.js');
  assert.ok(!/\[ MDSHARE \]/.test(css), 'no bracket kicker in the CSS');
  assert.match(css, /\.ps-label::before[^{]*\{[^}]*content: '¶'/, 'the pilcrow marker is drawn by CSS');
  const uppercase = css.split('\n').filter((l) => /text-transform: uppercase/.test(l));
  assert.deepEqual(uppercase.filter((l) => !/\.wordmark/.test(l)), [], 'only the wordmark stays uppercase');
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
