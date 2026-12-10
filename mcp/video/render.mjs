// Runs INSIDE the installed video runtime (see mcp/lib/video-runtime.mjs): bundles the templates
// (cached by source hash), renders one scene to an H.264 MP4 + a JPEG poster.
//   node render.mjs --setup                  download Remotion's own headless Chrome (one time)
//   node render.mjs <job.json>               job = { scene, skin, imageDataUrl?, outMp4, outPoster, srcHash, ... }
// Prints ONE json line on stdout when done: {"renderSeconds":..,"bytes":..,"frames":..}. Progress -> stderr.
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { bundle } = await import('@remotion/bundler');
const { renderMedia, renderStill, selectComposition, ensureBrowser } = await import('@remotion/renderer');

const arg = process.argv[2];
if (arg === '--setup') {
  let lastTen = -1; // one line per 10%: the download reports thousands of fractional updates
  await ensureBrowser({ onBrowserDownload: () => ({ version: null, onProgress: ({ percent }) => { const ten = Math.floor(percent * 10); if (ten !== lastTen) { lastTen = ten; process.stderr.write(`downloading Chrome headless shell ${ten * 10}%\n`); } } }) });
  process.stderr.write('browser ready\n');
  process.exit(0);
}
if (!arg) { process.stderr.write('usage: node render.mjs <job.json> | --setup\n'); process.exit(2); }

const job = JSON.parse(readFileSync(arg, 'utf8'));
const t0 = Date.now();
const browserExecutable = job.browserExecutable || process.env.MDSHARE_VIDEO_BROWSER || null;
const bundleDir = join(here, '.bundle', job.srcHash || 'dev');
if (!existsSync(join(bundleDir, 'index.html'))) {
  mkdirSync(dirname(bundleDir), { recursive: true });
  process.stderr.write('bundling templates (first render after an update, ~10 s)…\n');
  await bundle({ entryPoint: join(here, 'src', 'index.jsx'), outDir: bundleDir });
}
const inputProps = { scene: job.scene, skin: job.skin, imageDataUrl: job.imageDataUrl || '' };
const composition = await selectComposition({ serveUrl: bundleDir, id: 'mdshare', inputProps, browserExecutable });
let last = -1;
await renderMedia({
  composition, serveUrl: bundleDir, inputProps, browserExecutable,
  codec: 'h264', outputLocation: job.outMp4, crf: job.crf ?? 26, pixelFormat: 'yuv420p', x264Preset: 'medium', muted: true,
  concurrency: job.concurrency || 3, overwrite: true,
  onProgress: ({ progress }) => { const pct = Math.floor(progress * 10); if (pct !== last) { last = pct; process.stderr.write(`render ${pct * 10}%\n`); } },
});
await renderStill({ composition, serveUrl: bundleDir, inputProps, browserExecutable, frame: job.scene.posterFrame ?? 0, output: job.outPoster, imageFormat: 'jpeg', jpegQuality: 84, overwrite: true });
process.stdout.write(JSON.stringify({ renderSeconds: Math.round((Date.now() - t0) / 100) / 10, bytes: statSync(job.outMp4).size, frames: composition.durationInFrames }) + '\n');
