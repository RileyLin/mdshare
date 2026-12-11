// Hash of everything the :::motion island bundle is built from (no esbuild needed: CI's invariant check
// and tests/motion-island.test.mjs use it to fail when the sources changed but the bundle was not rebuilt).
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

export function sourceFiles() {
  const out = [];
  const walk = (d) => { for (const n of readdirSync(d).sort()) { const p = join(d, n); if (statSync(p).isDirectory()) { if (n !== 'node_modules') walk(p); } else if (/\.(jsx?|mjs)$/.test(n) && !/^render\.mjs$/.test(n)) out.push(p); } };
  walk(join(HERE, 'src'));
  walk(join(ROOT, 'mcp', 'video', 'src'));
  out.push(join(HERE, 'package.json')); // the pinned package versions the bundle contains
  return out;
}
export function sourceHash() {
  const h = createHash('sha256');
  for (const f of sourceFiles()) { h.update(relative(ROOT, f)); h.update('\0'); h.update(readFileSync(f)); h.update('\0'); }
  return h.digest('hex');
}
