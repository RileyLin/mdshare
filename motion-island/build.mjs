// Builds public/vendor/motion-island-<VERSION>.js (IIFE, minified) from src/entry.jsx + the mdshare-cli
// video templates in ../mcp/video/src (shared source, not copied). Run: `cd motion-island && npm ci && npm run build`.
// Also writes public/vendor/motion-island.manifest.json with a hash of every source file, so
// tests/motion-island.test.mjs can fail when the sources changed and the bundle was not rebuilt.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { sourceHash } from './hash.mjs';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const VERSION = '1';
const OUT = join(ROOT, 'public', 'vendor', `motion-island-${VERSION}.js`);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await build({
    entryPoints: [join(HERE, 'src', 'entry.jsx')], outfile: OUT, bundle: true, format: 'iife', minify: true, target: 'es2020',
    jsx: 'automatic', loader: { '.js': 'jsx' }, nodePaths: [join(HERE, 'node_modules')], legalComments: 'eof',
    define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'info',
  });
  const bytes = readFileSync(OUT);
  const manifest = { version: VERSION, file: `motion-island-${VERSION}.js`, sourceSha256: sourceHash(), bytes: bytes.length, gzipBytes: gzipSync(bytes).length, remotion: JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8')).dependencies };
  writeFileSync(join(ROOT, 'public', 'vendor', 'motion-island.manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(manifest);
}
