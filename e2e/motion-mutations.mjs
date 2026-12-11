#!/usr/bin/env node
// e2e/motion-mutations.mjs: prove the `motion-block` e2e feature can fail. For each mutation: copy the app, break exactly
// one thing in the copy (rebuilding the player bundle when the break is in its sources), run the feature against the copy
// and require (a) a failing run and (b) the failed assertion the break should trip. Not part of CI (about 70 s per mutation);
// run it after changing the block:  node e2e/motion-mutations.mjs [--only name] [--out file.json]
import { ensureNoProxyEnv } from './_proxy-guard.mjs';
await ensureNoProxyEnv();
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const outFile = args.includes('--out') ? args[args.indexOf('--out') + 1] : null;

const MUTATIONS = [
  { name: 'no-lazy-load (the player is requested on every page)', file: 'public/assets/blocks.js', find: 'function defineMotion() {\n    if (customElements.get(\'mdshare-motion\')) return;', replace: 'function defineMotion() {\n    loadMotionIsland();\n    if (customElements.get(\'mdshare-motion\')) return;', expect: /lazy: a page WITHOUT :::motion never requests the player/ },
  { name: 'autoplay under reduced motion', file: 'motion-island/src/entry.jsx', find: "function readAnimate() {\n  const html = document.documentElement;", replace: "function readAnimate() {\n  return true;\n  // eslint-disable-next-line no-unreachable\n  const html = document.documentElement;", rebuild: true, expect: /reduced motion -> state static/ },
  { name: 'caption not rendered under the player', file: 'public/assets/blocks.js', find: "      el.setAttribute('aria-describedby', capId);\n      el.appendChild(caption);", replace: "      el.setAttribute('aria-describedby', capId);", expect: /caption is real, visible text under the player/ },
  { name: 'does not pause offscreen', file: 'motion-island/src/entry.jsx', find: ' else if (!f.visible && p.isPlaying()) p.pause();', replace: '', rebuild: true, expect: /pauses when scrolled out of view/ },
  { name: 'bad data renders a blank box', file: 'motion-island/src/entry.jsx', find: 'const Fallback = ({ message, body }) => (', replace: 'const Fallback = ({ message, body }) => (<div className="mds-motion-fallback" />) || (', rebuild: true, expect: /bad data shows a readable note/ },
  { name: 'low-contrast text (no readable-colour guard)', file: 'mcp/video/src/lib/tokens.js', find: "  for (const c of cands) { const score", replace: "  if (cands.length) return cands[0];\n  for (const c of cands) { const score", rebuild: true, expect: /every text >= 4\.5:1/ },
  { name: 'tokens not re-read on skin/theme change (no observer, no font-load refresh)', file: 'motion-island/src/entry.jsx', find: "    mo.observe(document.documentElement, opts);\n    if (document.body) mo.observe(document.body, opts);\n    const fonts = document.fonts; if (fonts && fonts.addEventListener) fonts.addEventListener('loadingdone', again);", replace: '', rebuild: true, expect: /re-read the tokens/ },
];

const results = [];
for (const m of MUTATIONS) {
  if (only && !m.name.includes(only)) continue;
  const dir = fs.mkdtempSync(path.join(process.env.MOTION_MUT_DIR || os.homedir(), 'motion-mut-'));
  try {
    const tar = spawnSync('sh', ['-c', `tar -C "${ROOT}" --exclude=node_modules --exclude=.git --exclude=e2e/proof -cf - . | tar -C "${dir}" -xf -`]);
    if (tar.status !== 0) throw new Error(`copy failed: ${tar.stderr}`);
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
    fs.symlinkSync(path.join(ROOT, 'motion-island', 'node_modules'), path.join(dir, 'motion-island', 'node_modules'));
    const p = path.join(dir, m.file);
    const before = fs.readFileSync(p, 'utf8');
    if (!before.includes(m.find)) throw new Error(`mutation target not found in ${m.file}: ${JSON.stringify(m.find.slice(0, 60))}`);
    fs.writeFileSync(p, before.replace(m.find, m.replace));
    if (m.rebuild) { const b = spawnSync(process.execPath, ['build.mjs'], { cwd: path.join(dir, 'motion-island'), encoding: 'utf8' }); if (b.status !== 0) throw new Error(`rebuild failed: ${b.stderr || b.stdout}`); }
    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['e2e/run.mjs', '--feature', 'motion-block'], { cwd: dir, encoding: 'utf8', timeout: 400000, env: { ...process.env, MOTION_E2E_FAST: '1' } });
    const out = `${r.stdout}\n${r.stderr}`;
    const failed = out.split('\n').filter((l) => /FAILED ASSERTION|^FAIL /.test(l));
    const caught = /^FAIL motion-block/m.test(out) && m.expect.test(out);
    results.push({ mutation: m.name, caught, seconds: Math.round((Date.now() - t0) / 1000), failedAssertions: failed.length, firstFailures: failed.slice(0, 3).map((l) => l.trim().slice(0, 160)) });
    console.log(`${caught ? 'CAUGHT ' : 'MISSED '} ${m.name} (${failed.length} failed assertions; first: ${(failed[1] || failed[0] || '').trim().slice(0, 120)})`);
  } catch (e) {
    results.push({ mutation: m.name, caught: false, error: String(e.message || e) });
    console.log(`ERROR  ${m.name}: ${e.message}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
if (outFile) fs.writeFileSync(outFile, JSON.stringify(results, null, 2) + '\n');
process.exitCode = results.every((r) => r.caught) ? 0 : 1;
