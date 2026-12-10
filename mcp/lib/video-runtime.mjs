// mcp/lib/video-runtime.mjs — everything `mdshare-cli video` needs that is not the command itself:
// where the Remotion runtime lives, how it gets installed/synced, how a render is spawned, and the
// render cache + call log. Zero npm dependencies: Remotion and React live ONLY in the runtime dir
// (mcp/video/package.json is copied there and installed with npm), never in this package's or the
// web app's dependencies.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

export const VIDEO_VERSION = 1; // bump to invalidate every cached render regardless of source changes

export function mdshareHome() { return join(process.env.MDSHARE_HOME || homedir(), '.mdshare'); }
export function runtimeDir() { return process.env.MDSHARE_VIDEO_DIR ? resolve(process.env.MDSHARE_VIDEO_DIR) : join(mdshareHome(), 'video-runtime'); }
export function videoSrcDir() { return process.env.MDSHARE_VIDEO_SRC ? resolve(process.env.MDSHARE_VIDEO_SRC) : fileURLToPath(new URL('../video/', import.meta.url)); }
export function cacheDir() { return join(mdshareHome(), 'video-cache'); }
export function logPath() { return join(mdshareHome(), 'video-log.jsonl'); }

export function isInstalled(dir = runtimeDir()) {
  return existsSync(join(dir, 'node_modules', '@remotion', 'renderer', 'package.json')) && existsSync(join(dir, 'node_modules', 'react', 'package.json'));
}

export function installHint() {
  return [
    'mdshare-cli video: the Remotion runtime is not installed (it is deliberately not part of mdshare-cli).',
    '  Run once:   mdshare-cli video --setup',
    `  That copies the templates to ${runtimeDir()}, runs npm install there (~250 MB) and downloads`,
    "  Remotion's own headless Chrome (~100 MB). Needs Node 18+, npm and ~1 GB free disk; Linux or macOS, x64 or arm64.",
    '  Use another folder with MDSHARE_VIDEO_DIR=/path (e.g. a persistent tools directory).',
  ].join('\n');
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    if (name === 'node_modules' || name === '.bundle') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
// Hash of everything that can change how a video looks: any template/lib/render source file.
export function sourceHash(src = videoSrcDir()) {
  const h = createHash('sha256');
  for (const f of walk(src)) { h.update(f.slice(src.length)); h.update(readFileSync(f)); }
  return h.digest('hex').slice(0, 16);
}

export function syncRuntime(src = videoSrcDir(), dir = runtimeDir()) {
  if (!existsSync(join(src, 'render.mjs'))) throw new Error(`video templates not found at ${src} (reinstall mdshare-cli, or set MDSHARE_VIDEO_SRC)`);
  mkdirSync(dir, { recursive: true });
  rmSync(join(dir, 'src'), { recursive: true, force: true });
  cpSync(join(src, 'src'), join(dir, 'src'), { recursive: true });
  cpSync(join(src, 'render.mjs'), join(dir, 'render.mjs'));
  cpSync(join(src, 'package.json'), join(dir, 'package.json'));
}

export function setupRuntime(log = (m) => process.stderr.write(m + '\n')) {
  const dir = runtimeDir();
  log(`syncing templates to ${dir}`);
  syncRuntime();
  log('npm install (Remotion, React) …');
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const r = spawnSync(npm, ['install', '--no-audit', '--no-fund', '--include=dev'], { cwd: dir, stdio: ['ignore', 2, 2], env: { ...process.env, NODE_ENV: 'development' } });
  if (r.status !== 0) throw new Error('npm install failed in ' + dir);
  log("downloading Remotion's headless Chrome …");
  const b = spawnSync(process.execPath, ['render.mjs', '--setup'], { cwd: dir, stdio: ['ignore', 2, 2] });
  if (b.status !== 0) throw new Error('browser download failed (set MDSHARE_VIDEO_BROWSER=/path/to/chrome to use an existing Chrome/Chromium instead)');
  log('video runtime ready: ' + dir);
}

// Spawns render.mjs in the runtime; resolves with its one-line JSON result.
export function renderInRuntime(job) {
  const dir = runtimeDir();
  const jobFile = join(job.workDir, 'job.json');
  mkdirSync(job.workDir, { recursive: true });
  writeFileSync(jobFile, JSON.stringify(job.payload));
  // A stuck render (Chrome that never starts on a starved machine) must fail loudly, not hang an agent forever.
  const limitS = Number(process.env.MDSHARE_VIDEO_TIMEOUT_S) || 420;
  return new Promise((res, rej) => {
    const child = spawn(process.execPath, ['render.mjs', jobFile], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let out = ''; let err = ''; let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }, limitS * 1000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; process.stderr.write(d); });
    child.on('error', (e) => { clearTimeout(timer); rej(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return rej(new Error(`render timed out after ${limitS}s (the machine may be busy or Chrome got stuck). Retry; raise the limit with MDSHARE_VIDEO_TIMEOUT_S=<seconds>.`));
      if (code !== 0) return rej(new Error(`render failed (exit ${code}): ${err.trim().split('\n').slice(-6).join('\n')}`));
      try { res(JSON.parse(out.trim().split('\n').pop())); } catch { rej(new Error('render produced no result line: ' + out.slice(-300))); }
    });
  });
}

export function cacheKey({ template, scene, skin, theme, site, srcHash }) {
  return createHash('sha256').update(JSON.stringify({ v: VIDEO_VERSION, template, scene, skin, theme, site, srcHash })).digest('hex');
}
export function loadManifest() { try { return JSON.parse(readFileSync(join(cacheDir(), 'manifest.json'), 'utf8')); } catch { return {}; } }
export function saveManifest(m) { mkdirSync(cacheDir(), { recursive: true }); writeFileSync(join(cacheDir(), 'manifest.json'), JSON.stringify(m, null, 2)); }
export function appendLog(entry) { mkdirSync(mdshareHome(), { recursive: true }); writeFileSync(logPath(), JSON.stringify(entry) + '\n', { flag: 'a' }); }
