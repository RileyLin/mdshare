#!/usr/bin/env node
// mcp/bin/mdshare-video.mjs — `mdshare-cli video <template> (--data spec.json | --from diagram.mmd)
// [--doc ID] [--skin base] [--theme light|dark] [--caption "..."] [--force] [--no-upload] [--out file.mp4]`.
// Same shape as the AI image tool (mdshare-image.mjs): ONE command renders a short muted explainer
// video locally (Remotion, installed separately with `mdshare-cli video --setup`), uploads it through
// the existing media API (uploadMediaFile, the same path `upload` and `image` use) and prints a ready
// `:::video` block. Agents never write React: they pick a template and pass data.
//
// Zero npm dependencies here: Remotion/React live only in the runtime folder (see
// lib/video-runtime.mjs). Spec -> scene building is pure code in ../video/src/lib (unit-tested),
// so spec mistakes are reported before any browser starts, and a cache hit needs no runtime at all.
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, existsSync, statSync, copyFileSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';
import { buildScene, SpecError, TEMPLATES, LIMITS, VIDEO } from '../video/src/lib/scene.js';
import { resolveSkin, SKIN_BASES, THEMES } from '../video/src/lib/skins.js';
import { cacheDir, cacheKey, loadManifest, saveManifest, appendLog, isInstalled, installHint, setupRuntime, syncRuntime, sourceHash, renderInRuntime, runtimeDir } from '../lib/video-runtime.mjs';

function parseArgs(argv) {
  const positional = []; const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const key = a.slice(2); const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; } else flags[key] = true;
    } else positional.push(a);
  }
  return { positional, flags };
}

export function usage() {
  return [
    'usage: mdshare-cli video <template> (--data spec.json | --from diagram.mmd) [--doc ID] [--skin BASE]',
    '                         [--theme light|dark] [--caption "text under the player"] [--force] [--no-upload] [--out file.mp4]',
    '       mdshare-cli video --setup        one-time install of the Remotion runtime (see below)',
    '',
    'Renders a 10-30 s muted 720p MP4 (+ poster) locally, uploads both through the media API and prints a',
    'ready-to-paste :::video block. Use video ONLY for change over time / a sequence / a flow, max 1-2 per doc.',
    'NOTE: to animate something INSIDE a document, write `:::motion <template>` instead (same data, played by the reader\'s',
    'browser, no render/upload; see /motion.md). Use this command only when you need a real MP4 file to share elsewhere.',
    '',
    'templates:',
    '  flow          --from diagram.mmd (a Mermaid flowchart) or --data {mermaid|nodes+edges, title?, captions?}',
    '                nodes light up in order, a token travels each edge, one caption per step',
    '                (add `%% caption: A = text` and `%% title: text` lines to the .mmd for your own captions)',
    `  compare       --data {title?, items:[{label,value,note?,highlight?}], prefix?, suffix?, decimals?, caption?}  (2-${LIMITS.compareItems} items; bars grow + count up)`,
    `  timeline      --data {title?, events:[{when,title,detail?}]}  (2-${LIMITS.timelineEvents} events)`,
    `  architecture  --data {title?, nodes:[{id,label}], flows:[{from,to,label?,reply?}]}  (request/reply packets between service boxes)`,
    `  metaphor      --data {image:"./a.png"|"media:ID", captions:[...], title?}  (slow Ken Burns over an existing image, e.g. from \`mdshare-cli image\`)`,
    '',
    `--skin BASE   one of ${SKIN_BASES.join('|')} (the classic look of that skin). Default: the press shell, mdshare's default`,
    '              look (or the skin: in --doc\'s frontmatter if it sets one). Colours and fonts are READ from the tokens at',
    '              render time, so the video matches the page.',
    '--force       re-render and re-upload even if an identical (template, data, skin) is cached.',
    '--no-upload   render only; prints the local file paths.',
    '',
    'Setup: `mdshare-cli video --setup` installs Remotion into ~/.mdshare/video-runtime (or $MDSHARE_VIDEO_DIR).',
    'Everything the video says must be in the text of the doc as well: the video is baked, a reader who',
    'switches skin does not get a re-coloured video, so always pass a caption that states the point.',
  ].join('\n');
}

function fail(msg, code = 1) { process.stderr.write(msg.replace(/\n?$/, '\n')); process.exitCode = code; return null; }

async function docLook(docId, deps, flags) {
  const none = { skin: '', shell: '' };
  if (!docId || !deps.baseUrl || !deps.authHeaders) return none;
  try {
    const res = await fetch(`${deps.baseUrl}/raw/${encodeURIComponent(docId)}`, { headers: deps.authHeaders(flags) });
    if (!res.ok) return none;
    const md = await res.text();
    const fm = /^---[ \t]*\r?\n([\s\S]{0,800}?)\r?\n---/.exec(md);
    const pick = (k) => { const m = fm && new RegExp(`^\\s*${k}\\s*:\\s*(\\S+)`, 'm').exec(fm[1]); return m ? m[1].replace(/^["']|["']$/g, '') : ''; };
    return { skin: pick('skin'), shell: pick('shell') };
  } catch { return none; }
}

async function loadImage(ref, deps, flags) {
  let buf; let name = ref;
  if (/^media:[A-Za-z0-9_-]{1,64}$/.test(ref)) {
    if (!deps.baseUrl) throw new SpecError('media: images need a reachable mdshare site');
    const res = await fetch(`${deps.baseUrl}/api/media/${ref.slice(6)}`, { headers: deps.authHeaders ? deps.authHeaders(flags) : {} });
    if (!res.ok) throw new SpecError(`could not download ${ref} (${res.status}); is it visible to your token?`);
    buf = Buffer.from(await res.arrayBuffer()); name = ref;
  } else {
    if (!existsSync(ref)) throw new SpecError(`image not found: ${ref}`);
    buf = readFileSync(ref);
  }
  if (buf.length > 12 * 1024 * 1024) throw new SpecError('image is over 12 MB; use a smaller one');
  const sig = buf.subarray(0, 4).toString('hex');
  const mime = sig.startsWith('89504e47') ? 'image/png' : sig.startsWith('ffd8') ? 'image/jpeg' : buf.subarray(0, 4).toString() === 'RIFF' ? 'image/webp' : null;
  if (!mime) throw new SpecError(`${name} is not a png/jpeg/webp image`);
  return { sha: createHash('sha256').update(buf).digest('hex'), dataUrl: `data:${mime};base64,${buf.toString('base64')}` };
}

export async function runVideoCli(argv, deps = {}) {
  const [, ...rest] = argv;
  const { positional, flags } = parseArgs(rest);
  if (flags.help || flags.h) { process.stdout.write(usage() + '\n'); return; }
  if (flags.setup) {
    try { setupRuntime(); } catch (e) { return fail(`setup failed: ${e.message}`); }
    return;
  }
  const template = positional[0];
  if (!template) return fail(usage());
  if (!TEMPLATES.includes(template)) return fail(`unknown template "${template}"; use one of: ${TEMPLATES.join(', ')}\n\n${usage()}`);

  // ---- spec -> scene (pure; reports mistakes before any browser starts)
  let spec;
  try {
    if (typeof flags.from === 'string') {
      if (template !== 'flow') return fail('--from <diagram.mmd> only works with the flow template; the others take --data spec.json');
      spec = { mermaid: readFileSync(flags.from, 'utf8') };
      if (typeof flags.title === 'string') spec.title = flags.title;
    } else if (typeof flags.data === 'string') {
      spec = JSON.parse(readFileSync(flags.data, 'utf8'));
    } else return fail(`give the content with --data spec.json${template === 'flow' ? ' or --from diagram.mmd' : ''}\n\n${usage()}`);
  } catch (e) {
    return fail(`could not read the spec: ${e.message}`);
  }
  let image = null;
  try {
    if (template === 'metaphor') image = await loadImage(String(spec.image || ''), deps, flags);
  } catch (e) { return fail(`spec error: ${e.message}`); }
  let scene;
  try {
    scene = buildScene(template, spec, image ? { imageSha256: image.sha } : {});
  } catch (e) {
    if (e instanceof SpecError || e.code === 'SPEC' || e.code === 'TOO_LARGE') return fail(`spec error: ${e.message}`);
    throw e;
  }

  // ---- skin
  const docId = typeof flags.doc === 'string' ? flags.doc : null;
  // Look: --skin wins, then the doc's `skin:` (classic look of that skin), then `shell: default` (classic warm),
  // else the press shell, which is the default look of mdshare since 2026-12-10.
  const look = typeof flags.skin === 'string' ? { skin: flags.skin, shell: '' } : await docLook(docId, deps, flags);
  const skin = resolveSkin(look.skin, look.shell);
  if (skin.note) process.stderr.write(`note: ${skin.note}\n`);
  const theme = typeof flags.theme === 'string' ? flags.theme : 'light';
  if (!THEMES.includes(theme)) return fail(`--theme must be one of ${THEMES.join(', ')}`);
  const site = (typeof flags.site === 'string' ? flags.site : deps.baseUrl || 'https://mdshare-rileylins-projects.vercel.app').replace(/\/$/, '');

  let srcHash;
  try { srcHash = sourceHash(); } catch (e) { return fail(e.message); }
  const key = cacheKey({ template, scene, skin: skin.label, theme, site, srcHash });
  const seconds = Math.round((scene.durationInFrames / scene.fps) * 10) / 10;
  const caption = (typeof flags.caption === 'string' ? flags.caption : (typeof spec.blockCaption === 'string' ? spec.blockCaption : scene.title || '')).trim().replace(/\s*\n\s*/g, ' ');
  const block = (videoId, posterId) => [`:::video autoplay${posterId ? ` poster=${posterId}` : ''}`, `media:${videoId}`, ...(caption ? [caption] : []), ':::'].join('\n');
  const noUpload = flags['no-upload'] === true;

  // ---- cache
  const manifest = loadManifest();
  const hit = manifest[key];
  const mp4 = join(cacheDir(), `${key}.mp4`); const poster = join(cacheDir(), `${key}.jpg`);
  const upload = deps.uploadMediaFile;
  if (!flags.force && hit && (noUpload ? existsSync(mp4) : hit.mediaId)) {
    process.stderr.write(`cache hit (${key.slice(0, 12)}…): ${noUpload ? 'local file' : `reusing media:${hit.mediaId}`}, no render, no upload\n`);
    appendLog({ ts: new Date().toISOString(), template, skin: skin.label, theme, renderSeconds: 0, bytes: hit.bytes ?? null, seconds, mediaId: hit.mediaId ?? null, posterId: hit.posterId ?? null, docId, cacheHit: true, key });
    process.stdout.write((noUpload ? `${mp4}\n${poster}` : block(hit.mediaId, hit.posterId)) + '\n');
    return;
  }

  // ---- render
  if (!isInstalled()) return fail(installHint());
  try { syncRuntime(); } catch (e) { return fail(e.message); }
  mkdirSync(cacheDir(), { recursive: true });
  const t0 = Date.now();
  let result;
  try {
    result = await (deps.render || renderInRuntime)({
      workDir: join(cacheDir(), 'work', key.slice(0, 12)),
      payload: { scene, skin: { site, base: skin.base, shell: skin.shell, theme }, imageDataUrl: image ? image.dataUrl : '', outMp4: mp4, outPoster: poster, srcHash, browserExecutable: process.env.MDSHARE_VIDEO_BROWSER || null },
    });
  } catch (e) { return fail(`render failed: ${e.message}`); }
  const renderSeconds = result.renderSeconds ?? Math.round((Date.now() - t0) / 100) / 10;
  const bytes = result.bytes ?? statSync(mp4).size;
  process.stderr.write(`rendered ${seconds}s video in ${renderSeconds}s (${(bytes / 1048576).toFixed(2)} MB, ${skin.label}/${theme})\n`);

  if (typeof flags.out === 'string') { copyFileSync(mp4, resolve(flags.out)); copyFileSync(poster, resolve(flags.out).replace(/\.mp4$/i, '') + '.poster.jpg'); }
  if (noUpload) {
    appendLog({ ts: new Date().toISOString(), template, skin: skin.label, theme, renderSeconds, bytes, seconds, mediaId: null, posterId: null, docId, cacheHit: false, key });
    manifest[key] = { bytes, seconds, createdAt: new Date().toISOString() }; saveManifest(manifest);
    process.stdout.write(`${mp4}\n${poster}\n`);
    return;
  }
  if (!upload) return fail('internal: no upload function');
  let up; let pup = null;
  try { up = await upload(mp4, { docId, flags }); } catch (e) {
    return fail(`rendered the video but upload failed: ${e.message}\nIt is saved at ${mp4}; retry the same command (the render is cached) or run \`mdshare-cli upload ${mp4}\`.`);
  }
  try { pup = await upload(poster, { docId, flags }); } catch (e) { process.stderr.write(`note: poster upload failed (${e.message}); the block works without it\n`); }
  manifest[key] = { mediaId: up.id, posterId: pup ? pup.id : null, bytes, seconds, template, skin: skin.label, createdAt: new Date().toISOString() };
  saveManifest(manifest);
  appendLog({ ts: new Date().toISOString(), template, skin: skin.label, theme, renderSeconds, bytes, seconds, mediaId: up.id, posterId: pup ? pup.id : null, docId, cacheHit: false, key });
  process.stdout.write(block(up.id, pup ? pup.id : null) + '\n');
}
