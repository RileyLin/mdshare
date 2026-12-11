// Press as the site default (press-full-2026-12-10/TASK-default.md): the resolution order, the
// static pages' copy of the boot, and the env revert. tests/press-shell.test.mjs covers the boot's
// query/storage mechanics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { head, shellBootFn, docShellHint, DEFAULT_SHELL, defaultShell } from '../api/_lib/ui.js';
process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
const { SHELLS, buildContract } = await import('../api/_lib/contract.js');

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
function boot({ meta = 'doc', url = 'https://x.test/v/abc', stored = null, dflt = DEFAULT_SHELL } = {}) {
  const attrs = {}, store = new Map(stored ? [['mds_shell', stored]] : []);
  const ctx = {
    URL, location: { href: url }, history: { state: null, replaceState() {} },
    document: { documentElement: { setAttribute: (k, v) => { attrs[k] = v; } }, querySelector: () => ({ getAttribute: (k) => (k === 'data-default' ? dflt : meta) }), createElement: () => ({}), head: { appendChild() {} } },
    window: { addEventListener() {} },
  };
  ctx.window.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  vm.runInNewContext(`var window = this.window; (${shellBootFn.toString()})();`, ctx);
  return { shell: ctx.window.MDS_SHELL, press: attrs['data-shell'] === 'press', page: attrs['data-shell-page'], stored: store.get('mds_shell') ?? null };
}

test('resolution order: document hint > ?shell= > saved choice > site default', () => {
  for (const dflt of ['press', 'classic']) {
    assert.equal(boot({ dflt }).shell, dflt, `no hint, nothing saved -> the site default (${dflt})`);
    assert.equal(boot({ dflt, stored: 'classic' }).shell, 'classic', 'a saved classic choice beats the default');
    assert.equal(boot({ dflt, stored: 'press' }).shell, 'press', 'a saved press choice beats the default');
    assert.equal(boot({ dflt, stored: 'press', url: 'https://x.test/v/a?shell=classic' }).shell, 'classic', '?shell= beats the saved choice');
    assert.equal(boot({ dflt, meta: 'doc:classic', stored: 'press', url: 'https://x.test/v/a?shell=press' }).shell, 'classic', 'a styled document keeps its look');
    assert.equal(boot({ dflt, meta: 'doc:press', stored: 'classic' }).shell, 'press', '`shell: press` beats a saved classic choice');
    assert.equal(boot({ dflt, stored: 'neon' }).shell, dflt, 'an unknown saved value falls back to the default');
  }
});

test('?shell=press|classic|default persist the normalised choice', () => {
  assert.equal(boot({ url: 'https://x.test/v/a?shell=classic' }).stored, 'classic');
  assert.equal(boot({ url: 'https://x.test/v/a?shell=default' }).stored, 'classic');
  assert.equal(boot({ url: 'https://x.test/v/a?shell=press' }).stored, 'press');
  assert.equal(boot({ url: 'https://x.test/v/a?shell=neon', stored: 'press' }).stored, 'press', 'junk never overwrites');
});

test('"page" pages (settings, inbox, login, 404, static pages) take the press look too', () => {
  const r = boot({ meta: 'page', stored: 'press' });
  assert.ok(r.press);
  assert.equal(r.page, 'page');
  assert.equal(boot({ meta: 'page:press', stored: 'classic' }).shell, 'classic', 'only doc pages read a document hint');
});

test('docShellHint: shell: wins; any skin (frontmatter or stored) keeps the classic shell', () => {
  assert.equal(docShellHint('---\nshell: press\nskin: research\n---\n# T'), 'press');
  assert.equal(docShellHint('---\nshell: classic\n---\n# T'), 'classic');
  assert.equal(docShellHint('---\nskin: research\n---\n# T'), 'classic');
  assert.equal(docShellHint('---\nskin: auto\n---\n# T'), '');
  assert.equal(docShellHint('# T', 'editorial'), 'classic');
  assert.equal(docShellHint('# T', null), '');
  assert.equal(docShellHint('# T'), '');
});

test('MDSHARE_DEFAULT_SHELL reverts server-rendered pages without a code change', () => {
  const before = process.env.MDSHARE_DEFAULT_SHELL;
  try {
    process.env.MDSHARE_DEFAULT_SHELL = 'classic';
    assert.equal(defaultShell(), 'classic');
    assert.match(head({ title: 't', shell: 'doc' }), /data-default="classic"/);
    process.env.MDSHARE_DEFAULT_SHELL = 'press';
    assert.match(head({ title: 't', shell: 'doc' }), /data-default="press"/);
    delete process.env.MDSHARE_DEFAULT_SHELL;
    assert.equal(defaultShell(), DEFAULT_SHELL);
  } finally { if (before == null) delete process.env.MDSHARE_DEFAULT_SHELL; else process.env.MDSHARE_DEFAULT_SHELL = before; }
});

// /enter is excluded on purpose: it may read nothing but its fragment (invariant entry-secret-hashed).
test('static public/*.html pages carry an identical copy of the boot + the press CSS', () => {
  const want = `<script>(${shellBootFn.toString()})();</script>`;
  for (const f of ['index', 'guide', 'agents', 'privacy', 'terms']) {
    const s = fs.readFileSync(path.join(ROOT, 'public', `${f}.html`), 'utf8');
    assert.ok(s.includes(want), `${f}.html: its press-shell block is stale; re-copy shellBootFn from api/_lib/ui.js between the press-shell:begin/end markers`);
    assert.ok(s.includes(`<meta name="mds-shell" content="page" data-default="${DEFAULT_SHELL}">`), `${f}.html: data-default must equal DEFAULT_SHELL (${DEFAULT_SHELL})`);
    assert.match(s, /<link rel="stylesheet" href="\/assets\/skins-press-shell\.css(\?v=\w+)?">/, `${f}.html: link the press CSS`);
  }
});

test('press is the site default (Riley, 2026-12-10), and the style contract says so', () => {
  assert.equal(DEFAULT_SHELL, 'press');
  assert.equal(SHELLS.default, DEFAULT_SHELL, 'contract.js SHELLS.default must equal ui.js DEFAULT_SHELL');
  assert.deepEqual(Object.keys(buildContract().shells.choices), ['press', 'classic']);
  assert.equal(boot({}).shell, 'press', 'a first-time visitor (nothing saved, no hint) gets press');
});

test('the four agent/human docs document the default and how to choose another', () => {
  for (const f of ['guide.md', 'agents.md', 'llms.txt']) {
    const s = fs.readFileSync(path.join(ROOT, 'public', f), 'utf8');
    assert.match(s, /shell: classic/, `${f}: show the frontmatter opt-out`);
    assert.match(s, /Style/, `${f}: name the Aa → Style picker`);
    assert.match(s, /\?shell=/, `${f}: mention the ?shell= link form`);
  }
  assert.match(SHELLS.howToChoose, /shell: classic/);
});
