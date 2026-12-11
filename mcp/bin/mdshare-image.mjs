#!/usr/bin/env node
// mcp/bin/mdshare-image.mjs -- `mdshare-cli image "<scene prompt>" [--style oil|ink|paper] [--aspect 16:9]
// [--doc ID] [--alt TEXT]`, `mdshare-cli image --status`, and the optional `--local-bedrock` path.
//
// DEFAULT (server-image-2026-12-11, Riley's decision "the agent installs nothing"): a THIN CLIENT of the
// mdshare server. It POSTs the scene to /api/image (the same action as the `generate_image` MCP tool);
// the server calls the image provider, stores the picture as your media and answers with the Markdown
// snippet, which this command prints. Needs only the agent token every other command already uses
// (documents:write). No AWS role, no image-model account, nothing to install. 50 free images per month
// per account (the owner is unlimited); an identical request is cached server-side and free; `--status`
// shows your quota.
//
// OPTIONAL ADVANCED PATH, only with `--local-bedrock`: the original behaviour (images-2026-12-09) --
// generate through Amazon Bedrock's Stability models from THIS machine (needs an EC2 instance role that
// can call bedrock:InvokeModel; `--model`, `--region`, `--force` apply only here), upload through the media
// API, cache in ~/.mdshare/image-cache. Documented below the server path.
//
// Credentials for the local path (images-2026-12-09 plan: "no keys are stored in the repo"): fetched live
// from EC2 IMDSv2 on every call (imdsCredentials() below) -- the instance role's temporary
// access/secret/session-token triple, never read from an env var, a flag, or a file, so there
// is nothing here to leak, rotate, or accidentally commit. This only works when run on an EC2
// instance (or anything else) with an attached IAM role that can call bedrock:InvokeModel; a
// laptop or a CI runner without that role gets a clear "IMDS token request failed" error, not a
// silent hang.
//
// Why no @aws-sdk dependency: every other file in mcp/bin/ is a zero-npm-dependency script (see
// local-render.mjs's own header comment) and this package's root has NO runtime dependencies at
// all (package.json). Pulling in @aws-sdk/client-bedrock-runtime for one POST request would be
// the single biggest dependency this repo has ever added for the smallest piece of it. Instead
// this signs the Bedrock request itself with plain AWS SigV4 (Node's built-in crypto/https only)
// -- signRequest() below is NOT a general-purpose signer, only exactly the one shape this
// command needs: a POST, a JSON body, no query string, one AWS service (bedrock-runtime).
//
// Refusing text-in-image requests: see mcp/lib/image-styles.mjs's requestsTextInImage() --
// image models render words (worst of all Chinese) as garbled nonsense, so a prompt asking for
// real text drawn INSIDE the image is refused up front with a pointer to write that text on the
// page instead, rather than spending money generating something that will need regenerating.
//
// Caching (local path): every (prompt, style, model, aspect) combination is hashed (sha256) and recorded in
// ~/.mdshare/image-cache/manifest.json the first time it succeeds; an identical later call reuses
// the same media:<id> and markdown snippet -- zero network calls, zero spend, zero duplicate
// uploads. Every call (hit or miss) appends one line to ~/.mdshare/image-costs.jsonl so spend is
// auditable without a dashboard: {ts, style, model, aspect, ms, price_usd, mediaId, docId,
// cacheHit, promptHash}.
import { createHash, createHmac } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { IMAGE_STYLES, PRICE_PER_IMAGE_USD, requestsTextInImage, DEFAULT_STYLE, ASPECT_SIZES, DEFAULT_ASPECT } from '../lib/image-styles.mjs';

const CACHE_DIR = join(homedir(), '.mdshare', 'image-cache');
const MANIFEST_PATH = join(CACHE_DIR, 'manifest.json');
const COST_LOG_PATH = join(homedir(), '.mdshare', 'image-costs.jsonl');
const IMDS_BASE = 'http://169.254.169.254';

// Same minimal `--key value` / `--key=value` parser mdshare-cli.mjs and local-render.mjs each
// already have their own copy of -- this package's stated convention is no cross-file coupling
// between CLI entrypoints (see local-render.mjs's own header), so this is a third copy, not an
// import.
function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; }
      else flags[key] = true;
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

async function imdsCredentials() {
  const tokRes = await fetch(`${IMDS_BASE}/latest/api/token`, { method: 'PUT', headers: { 'X-aws-ec2-metadata-token-ttl-seconds': '21600' } });
  if (!tokRes.ok) throw new Error(`IMDS token request failed (${tokRes.status}) -- this command only works on a host with an attached IAM role that can call bedrock:InvokeModel`);
  const token = await tokRes.text();
  const roleRes = await fetch(`${IMDS_BASE}/latest/meta-data/iam/security-credentials/`, { headers: { 'X-aws-ec2-metadata-token': token } });
  if (!roleRes.ok) throw new Error(`IMDS role lookup failed (${roleRes.status})`);
  const role = (await roleRes.text()).trim();
  const credRes = await fetch(`${IMDS_BASE}/latest/meta-data/iam/security-credentials/${role}`, { headers: { 'X-aws-ec2-metadata-token': token } });
  if (!credRes.ok) throw new Error(`IMDS credentials fetch failed (${credRes.status})`);
  const c = await credRes.json();
  return { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.Token };
}

function sha256Hex(data) { return createHash('sha256').update(data).digest('hex'); }
function hmac(key, data) { return createHmac('sha256', key).update(data).digest(); }

// SigV4 (non-S3 services) requires each path segment to be URI-encoded for the CANONICAL request
// used in signing -- and if a segment is already percent-encoded on the wire (our modelId's ':'
// is sent as literal %3A so Bedrock's router can parse it), it must be encoded AGAIN for the
// signature's canonical path only, never for the actual request line. Confirmed by trial: AWS's
// own 403 error message echoes back the canonical string it computed, which showed %253A (a
// re-encoded %3A) for a wire path that only had %3A once -- i.e. Bedrock expects the
// double-encoding this function applies; signing with a single-encoded path (the obvious first
// attempt) fails with a signature mismatch every time.
function canonicalUriEncode(path) {
  return path.split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

// Minimal AWS SigV4 for exactly one request shape: POST, JSON body, no query string, a single
// host -- Bedrock Runtime's InvokeModel. Not a general-purpose signer; do not reuse for anything
// that has query parameters or multiple headers beyond host/x-amz-date/x-amz-security-token.
function signRequest({ method, host, path, region, service, body, credentials }) {
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body);
  const headerEntries = [['host', host], ['x-amz-date', amzDate]];
  if (credentials.sessionToken) headerEntries.push(['x-amz-security-token', credentials.sessionToken]);
  headerEntries.sort((a, b) => a[0].localeCompare(b[0]));
  const canonicalHeaders = headerEntries.map(([k, v]) => `${k}:${v}\n`).join('');
  const signedHeaders = headerEntries.map(([k]) => k).join(';');
  const canonicalRequest = [method, canonicalUriEncode(path), '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac('AWS4' + credentials.secretAccessKey, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = hmac(kSigning, stringToSign).toString('hex');
  const authorization = `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const headers = { host, 'x-amz-date': amzDate, authorization, 'content-type': 'application/json' };
  if (credentials.sessionToken) headers['x-amz-security-token'] = credentials.sessionToken;
  return headers;
}

function httpsPostJson(host, path, bodyStr, headers) {
  return new Promise((resolve, reject) => {
    const req = httpsRequest({ host, path, method: 'POST', headers: { ...headers, 'content-length': Buffer.byteLength(bodyStr) } }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`Bedrock request failed (${res.statusCode}): ${text.slice(0, 500)}`));
        try { resolve(JSON.parse(text)); } catch (e) { reject(new Error('could not parse Bedrock response: ' + e.message)); }
      });
    });
    req.on('error', reject);
    req.write(bodyStr);
    req.end();
  });
}

async function invokeBedrockImage({ modelId, region, prompt, negativePrompt, aspect }) {
  const credentials = await imdsCredentials();
  const host = `bedrock-runtime.${region}.amazonaws.com`;
  const path = `/model/${encodeURIComponent(modelId)}/invoke`;
  const bodyObj = { prompt, aspect_ratio: aspect, output_format: 'png' };
  if (negativePrompt && modelId !== 'stability.stable-image-core-v1:1') bodyObj.negative_prompt = negativePrompt;
  const body = JSON.stringify(bodyObj);
  const headers = signRequest({ method: 'POST', host, path, region, service: 'bedrock', body, credentials });
  const json = await httpsPostJson(host, path, body, headers);
  if (!json.images || !json.images[0]) throw new Error('Bedrock response had no image: ' + JSON.stringify(json).slice(0, 300));
  return Buffer.from(json.images[0], 'base64');
}

function loadManifest() {
  try { return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')); } catch { return {}; }
}
function saveManifest(m) {
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(MANIFEST_PATH, JSON.stringify(m, null, 2));
}
function appendCostLog(entry) {
  mkdirSync(join(homedir(), '.mdshare'), { recursive: true });
  writeFileSync(COST_LOG_PATH, JSON.stringify(entry) + '\n', { flag: 'a' });
}

function usage() {
  return [
    'usage: mdshare-cli image "<scene prompt>" [--style ink|oil|paper] [--aspect 16:9] [--doc ID] [--alt TEXT]',
    '       mdshare-cli image --status',
    '       mdshare-cli image "<scene prompt>" --local-bedrock [--model ID] [--region R] [--force]   (advanced)',
    '',
    'The server draws the picture (nothing to install) and prints the Markdown to paste: ![alt](media:ID).',
    `  --style   ink (Anthropic hand-drawn line + one accent; default '${DEFAULT_STYLE}') | oil (classical oil painting)`,
    '            | paper (The Pudding paper-cutout collage).',
    `  --aspect  ${Object.keys(ASPECT_SIZES).join(' | ')} (default ${DEFAULT_ASPECT}).`,
    '  --doc     an existing paste id to attach the image to (optional).',
    '  --alt     alt text for the Markdown (default: the start of the prompt).',
    '  --status  show your quota (50 free per month; the owner is unlimited) and the default model.',
    '  --local-bedrock  generate from THIS machine through Amazon Bedrock instead (needs an EC2 instance role',
    '            that can call bedrock:InvokeModel); --model/--region/--force apply only here.',
    '',
    'The prompt should describe ONLY the visual scene (a life metaphor), never a request for text,',
    'words, or a caption to appear INSIDE the image -- image models render that as garbled nonsense.',
    'Never paste private document text into it: the scene goes to a third-party image provider.',
    'For an accurate chart/diagram with real text, use `mdshare-cli diagram` (an SVG you write) or',
    'embed an SVG inline as a data: URI image instead; see public/agents.md\'s image guidance.',
  ].join('\n');
}

const REFUSE_TEXT_IN_IMAGE = [
  'refusing: this prompt asks for text/words/a caption drawn INSIDE the generated image.',
  'Image models render Chinese (and often English) text as garbled nonsense -- write that',
  'sentence on the mdshare page instead (the alt text, a caption underneath, or the',
  'surrounding prose) and describe only the VISUAL SCENE in this prompt. For a chart or',
  'diagram that needs real, accurate text, use `mdshare-cli diagram` or an inline SVG data:',
  'URI image instead. See public/agents.md\'s image guidance for the full diagram-vs-metaphor',
  'split.',
].join('\n') + '\n';

// ---------- default path: a thin client of POST /api/image ----------
const SERVER_TOTAL_MS = 120000;
const sleepMs = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function readJson(res) {
  const text = await res.text().catch(() => '');
  try { return JSON.parse(text); } catch { return { error: text.slice(0, 300) || `HTTP ${res.status}` }; }
}

function printServerError(res, data) {
  const lines = [`image generation failed (${res.status}): ${data.error || 'unknown error'}`];
  if (data.hint) lines.push(data.hint);
  if (data.quota && data.quota.resets_at && data.code === 'image_quota_exhausted') lines.push(`Quota resets ${String(data.quota.resets_at).slice(0, 10)} (UTC).`);
  process.stderr.write(lines.join('\n') + '\n');
  process.exitCode = 1;
}

async function runServerStatus(deps) {
  const doFetch = deps.fetch || fetch;
  const res = await doFetch(`${deps.baseUrl}/api/image`, { headers: deps.authHeaders(deps.flags || {}) });
  const data = await readJson(res);
  if (!res.ok) return printServerError(res, data);
  const q = data.quota || {};
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
  process.stderr.write(`${q.unlimited ? 'unlimited' : `${q.used} of ${q.limit} used`} this month (UTC); default model ${data.default && data.default.model} (~$${data.default && data.default.price_usd}/image).\n`);
}

async function runServerImage(prompt, flags, deps) {
  const doFetch = deps.fetch || fetch;
  const styleName = typeof flags.style === 'string' ? flags.style : DEFAULT_STYLE;
  if (!IMAGE_STYLES[styleName]) { process.stderr.write(`--style must be one of: ${Object.keys(IMAGE_STYLES).join(', ')}\n\n${usage()}\n`); process.exitCode = 1; return; }
  const aspect = typeof flags.aspect === 'string' ? flags.aspect : DEFAULT_ASPECT;
  if (!ASPECT_SIZES[aspect]) { process.stderr.write(`--aspect must be one of: ${Object.keys(ASPECT_SIZES).join(', ')}\n`); process.exitCode = 1; return; }
  for (const f of ['model', 'region', 'force']) {
    if (flags[f] !== undefined) { process.stderr.write(`--${f} only applies with --local-bedrock (the server picks the model and caches identical requests itself).\n`); process.exitCode = 1; return; }
  }
  if (requestsTextInImage(prompt)) { process.stderr.write(REFUSE_TEXT_IN_IMAGE); process.exitCode = 1; return; }

  const headers = deps.authHeaders(flags);
  const body = { prompt, style: styleName, aspect, wait: 40 };
  if (typeof flags.doc === 'string') body.doc_id = flags.doc;
  if (typeof flags.alt === 'string') body.alt = flags.alt;
  const t0 = Date.now();
  let res;
  try {
    res = await doFetch(`${deps.baseUrl}/api/image`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(SERVER_TOTAL_MS) });
  } catch (e) {
    process.stderr.write(`could not reach ${deps.baseUrl}: ${e.message}\n`);
    process.exitCode = 1;
    return;
  }
  let data = await readJson(res);
  while (res.ok && data.status === 'pending' && Date.now() - t0 < SERVER_TOTAL_MS) {
    await sleepMs(deps.pollMs ?? 3000);
    try {
      res = await doFetch(`${deps.baseUrl}/api/image/${encodeURIComponent(data.job_id)}`, { headers, signal: AbortSignal.timeout(30000) });
    } catch (e) {
      process.stderr.write(`lost the connection while waiting (${e.message}); the job ${data.job_id} keeps running -- re-run the same command to collect it (an identical request is free).\n`);
      process.exitCode = 1;
      return;
    }
    data = await readJson(res);
  }
  if (!res.ok) return printServerError(res, data);
  if (data.status === 'pending') {
    process.stderr.write(`still generating (job ${data.job_id}); run the same command again in a minute to collect it -- an identical request is cached and costs nothing more.\n`);
    process.exitCode = 1;
    return;
  }
  const q = data.quota || {};
  const left = q.unlimited ? 'unlimited quota' : `${q.used} of ${q.limit} used this month`;
  process.stderr.write(data.cached
    ? `cache hit: reusing media:${data.media_id}, no regeneration, $0 spent (${left})\n`
    : `generated in ${Math.round((Date.now() - t0) / 100) / 10}s, model ${data.model}${data.fallback ? ' (fallback)' : ''}, $${data.cost_usd} (${left})\n`);
  process.stdout.write(data.markdown + '\n');
}

export async function runImageCli(argv, deps) {
  const [, ...rest] = argv; // argv[0] is 'image'
  const { positional, flags } = parseArgs(rest);
  if (flags.help) { process.stdout.write(usage() + '\n'); return; }
  if (flags.status) return runServerStatus({ ...deps, flags });
  const prompt = positional[0];
  if (!prompt) { process.stderr.write(usage() + '\n'); process.exitCode = 1; return; }
  if (!flags['local-bedrock']) return runServerImage(prompt, flags, deps);
  return runLocalBedrockImage(prompt, flags, deps);
}

// The optional advanced path (--local-bedrock): the original images-2026-12-09 behaviour, unchanged.
async function runLocalBedrockImage(prompt, flags, deps) {
  const { uploadMediaFile } = deps;
  const styleName = typeof flags.style === 'string' ? flags.style : DEFAULT_STYLE;
  if (!IMAGE_STYLES[styleName]) {
    process.stderr.write(`--style must be one of: ${Object.keys(IMAGE_STYLES).join(', ')}\n\n${usage()}\n`);
    process.exitCode = 1;
    return;
  }
  const style = IMAGE_STYLES[styleName];
  const model = typeof flags.model === 'string' ? flags.model : style.model;
  const aspect = typeof flags.aspect === 'string' ? flags.aspect : '16:9';
  const region = typeof flags.region === 'string' ? flags.region : 'us-west-2';

  if (requestsTextInImage(prompt)) {
    process.stderr.write(REFUSE_TEXT_IN_IMAGE);
    process.exitCode = 1;
    return;
  }

  const fullPrompt = `${style.promptSuffix} Scene depicted in this exact style: ${prompt} No text, no letters, no numbers, no words anywhere in the image. Not a photograph; this must look hand-made / painted / illustrated.`;
  const cacheKey = sha256Hex(JSON.stringify({ prompt, styleName, model, aspect }));
  const manifest = loadManifest();

  if (!flags.force && manifest[cacheKey]) {
    process.stderr.write(`cache hit (${cacheKey.slice(0, 12)}…): reusing media:${manifest[cacheKey].mediaId}, no regeneration, $0 spent\n`);
    appendCostLog({ ts: new Date().toISOString(), style: styleName, model: manifest[cacheKey].model, aspect, ms: 0, price_usd: 0, mediaId: manifest[cacheKey].mediaId, docId: typeof flags.doc === 'string' ? flags.doc : null, cacheHit: true, promptHash: cacheKey });
    process.stdout.write(manifest[cacheKey].markdown + '\n');
    return;
  }

  const t0 = Date.now();
  let pngBuffer;
  try {
    pngBuffer = await invokeBedrockImage({ modelId: model, region, prompt: fullPrompt, negativePrompt: style.negativePrompt, aspect });
  } catch (e) {
    process.stderr.write(`image generation failed: ${e.message}\n`);
    process.exitCode = 1;
    return;
  }
  const ms = Date.now() - t0;

  mkdirSync(CACHE_DIR, { recursive: true });
  const localPath = join(CACHE_DIR, `${cacheKey}.png`);
  writeFileSync(localPath, pngBuffer);

  const docId = typeof flags.doc === 'string' ? flags.doc : null;
  let uploaded;
  try {
    uploaded = await uploadMediaFile(localPath, { docId, flags });
  } catch (e) {
    process.stderr.write(`generated the image but upload failed: ${e.message}\nIt is saved locally at ${localPath} -- retry with the same prompt/style (--force) once the upload issue is fixed, or run \`mdshare-cli upload ${localPath}\` directly.\n`);
    process.exitCode = 1;
    return;
  }
  const price = PRICE_PER_IMAGE_USD[model] ?? null;

  manifest[cacheKey] = { mediaId: uploaded.id, markdown: uploaded.markdown, model, style: styleName, aspect, createdAt: new Date().toISOString() };
  saveManifest(manifest);
  appendCostLog({ ts: new Date().toISOString(), style: styleName, model, aspect, ms, price_usd: price, mediaId: uploaded.id, docId, cacheHit: false, promptHash: cacheKey });

  process.stderr.write(`generated in ${ms}ms, model ${model}, ~$${price ?? '?'}, cached as ${cacheKey.slice(0, 12)}…\n`);
  process.stdout.write(uploaded.markdown + '\n');
}

// `mdshare-cli diagram <file.svg> [--doc ID]` -- rasterizes an agent-written SVG to PNG and
// uploads it, for the one case an inline data: URI isn't enough: a :::gallery slot, which expects
// a real uploaded image reference, not a data: URI. MOST of the time an agent does NOT need this
// command at all -- embedding the SVG directly as `![alt](data:image/svg+xml;base64,<base64 of
// the SVG bytes>)` needs no upload, no browser, and stays a crisp vector at any zoom (confirmed
// working end to end: images-2026-12-09/samples.zh.md's "对比一下" section does exactly this).
// Uses playwright-core, already a devDependency here for e2e -- if it (or its browser binary)
// isn't available in whatever environment runs this, the error message below says exactly what
// to do instead (skip this command, use the data: URI form).
async function runDiagramCli(argv, deps) {
  const { uploadMediaFile } = deps;
  const [, ...rest] = argv;
  const { positional, flags } = parseArgs(rest);
  const file = positional[0];
  if (!file) {
    process.stderr.write([
      'usage: mdshare-cli diagram <file.svg> [--doc ID]',
      '',
      'Most of the time you do NOT need this command: embed the SVG directly as a markdown image',
      'with a data: URI instead -- ![alt](data:image/svg+xml;base64,<base64 of the SVG file>) --',
      'it needs no upload, no rasterizing, and stays a crisp vector at any size. Use this command',
      'only when you specifically need a raster PNG (e.g. for a :::gallery slot, which expects a',
      'real uploaded image, not a data: URI).',
    ].join('\n') + '\n');
    process.exitCode = 1;
    return;
  }
  let svg;
  try { svg = readFileSync(file, 'utf8'); } catch (e) { process.stderr.write(`could not read ${file}: ${e.message}\n`); process.exitCode = 1; return; }
  if (/<script\b|on[a-z]+\s*=/i.test(svg)) {
    process.stderr.write('refusing: this SVG contains a <script> tag or an on*= event handler. Rewrite it as pure markup (shapes, text, paths) with no executable content before rasterizing -- unsanitised SVG is a standing invariant this repo checks for.\n');
    process.exitCode = 1;
    return;
  }
  let browser;
  try {
    const { chromium } = await import('playwright-core');
    const widthMatch = svg.match(/viewBox="[\d.\s-]*\s(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)"/);
    const w = widthMatch ? Math.round(parseFloat(widthMatch[1])) : 1024;
    const h = widthMatch ? Math.round(parseFloat(widthMatch[2])) : 768;
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage({ viewport: { width: w, height: h } });
    await page.setContent(`<!doctype html><html><body style="margin:0;padding:0">${svg}</body></html>`);
    const pngPath = file.replace(/\.svg$/i, '') + '.diagram.png';
    await page.screenshot({ path: pngPath });
    await browser.close();
    const docId = typeof flags.doc === 'string' ? flags.doc : null;
    const uploaded = await uploadMediaFile(pngPath, { docId, flags });
    process.stdout.write(uploaded.markdown + '\n');
  } catch (e) {
    if (browser) { try { await browser.close(); } catch { /* best effort */ } }
    const b64 = Buffer.from(svg).toString('base64');
    process.stderr.write(`could not rasterize via Playwright (${e.message}).\nEasiest fix: skip this command and embed the SVG inline instead:\n![alt](data:image/svg+xml;base64,${b64.slice(0, 60)}...)\nusing the SVG's own full base64 -- that needs no browser at all.\n`);
    process.exitCode = 1;
  }
}

export { runDiagramCli };
