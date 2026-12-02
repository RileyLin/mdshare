#!/usr/bin/env node
// scripts/design-critic.mjs — an independent "design critic" loop (method: Anshu Chimala,
// Lenny's Newsletter, 2026-12-01, reference/lenny-ai-designer-2026-12-01.md). Every call is a
// FRESH context containing only images + one fixed prompt — never this repo's code or any prior
// conversation — so the critic can't defend work it "wrote" (self-review is the failure mode
// this tool exists to avoid).
//
// Two modes:
//   rank      N reference screenshots + 1 candidate, shuffled with a seeded order, labeled
//             generically (Image A, Image B, ...) so the critic is never told which image is
//             "ours" or that a pass/fail threshold exists. Every image gets a score /10; the
//             lowest-ranked image gets specific, bold gaps.
//   distinct  a set of thumbnails (e.g. a contact sheet's cells); asks which pairs read as the
//             same design at a glance and why.
//
//   node scripts/design-critic.mjs rank     --refs a.png,b.png --candidate c.png --out x.json --log critic-log.json
//   node scripts/design-critic.mjs distinct --images a.png,b.png,c.png          --out y.json --log critic-log.json
//
// Model: gpt-5.5, one fallback to gpt-4o on a model-shaped error (same convention as
// api/_lib/skins.js's callOpenAI). The API key is read at runtime from
// /home/node/.openclaw/tools/config/openai-key — never printed, logged, or written to the repo.
// Every call (real or faked in a test) is appended to the --log JSON file: model, image
// filenames, usage, and the mapped result. A hard cap of 60 total logged calls refuses any
// further call (reads the existing log first) — this is a whole-task budget, so every real
// invocation during this task must share one --log file.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { basename, extname } from 'node:path';

export const DEFAULT_KEY_PATH = '/home/node/.openclaw/tools/config/openai-key';
export const CALL_BUDGET = 60;
const MODELS = [{ model: 'gpt-5.5', reasoning_effort: 'low' }, { model: 'gpt-4o' }];
const TIMEOUT_MS = 60000;
const MAX_COMPLETION_TOKENS = 1600;

// ---------- fixed prompts (never templated per-call beyond the image count/labels) ----------
export const RANK_SYSTEM_PROMPT = 'You are a world-class, independent design critic reviewing a '
  + 'blind set of screenshots. You were not shown any code, brief, or prior conversation — only '
  + 'these images. You do not know which image, if any, is a work-in-progress candidate versus a '
  + 'finished reference; treat every image as a finished piece of work submitted for review. Be '
  + 'bold and opinionated, never diplomatic softening. Penalize generic, overdone, obviously '
  + 'AI-generated-looking patterns hard: soft decorative colour gradients, glassy glows, generic '
  + 'rounded "card" components with default shadows, centered hero text, template-feeling layouts '
  + '— unless the aesthetic genuinely and specifically calls for exactly that. Reply with strict '
  + 'JSON only: no markdown fences, no commentary before or after the JSON.';
export const RANK_USER_PROMPT = 'Here are several images, each labeled with a tag before it '
  + '(Image A, Image B, ...), in no meaningful order. Do this: '
  + '1) Name the specific aesthetic or design language this whole set is going for, in one or '
  + 'two sentences. '
  + '2) Imagine how a top-tier design studio would execute that exact aesthetic at its best. '
  + '3) Rank ALL of the images from most to least polished and tasteful, judged against that '
  + 'imagined ideal. '
  + '4) Give every image a score out of 10 (10 = indistinguishable from the best real-world '
  + 'execution of this aesthetic). '
  + '5) For the image that ranks LOWEST, give tight, specific, actionable gaps: both structural '
  + '/ composition issues (layout, hierarchy, spacing, colour relationships) and fine-detail '
  + 'issues (type, alignment, consistency). Name any generic AI-tell patterns specifically '
  + '(gradients, glows, glassmorphism, generic rounded cards, centered hero text, default drop '
  + 'shadows) and penalize them in that image\'s score. '
  + 'Do not reveal or speculate about which image might be a work-in-progress candidate. Do not '
  + 'mention any passing score or threshold. '
  + 'Reply with strict JSON only, in exactly this shape: {"aesthetic": string, '
  + '"ranking": [string, ...] (image tags, best first), "scores": {"Image A": number, ...}, '
  + '"gaps": [string, ...]}';
export const DISTINCT_SYSTEM_PROMPT = 'You are a world-class, independent design critic. You '
  + 'were not shown any code, brief, or prior conversation — only these images. Be bold and '
  + 'specific. Reply with strict JSON only: no markdown fences, no commentary before or after '
  + 'the JSON.';
export const DISTINCT_USER_PROMPT = 'Here are several images, each a different design, each '
  + 'labeled with a tag before it (Image A, Image B, ...). At a glance, at thumbnail size, which '
  + 'pairs of these images could be mistaken for the same design or product — and why (same '
  + 'colour palette, same layout, same type treatment, same motif, etc)? List every pair you '
  + 'would genuinely call a look-alike, even a partial one; an empty list is a fine answer if '
  + 'none read alike. '
  + 'Reply with strict JSON only, in exactly this shape: {"lookAlikePairs": '
  + '[{"images": [string, string], "reason": string}, ...], "notes": string}';

// ---------- seeded shuffle (deterministic given a seed; mulberry32 PRNG, no deps) ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function seededShuffle(arr, seed) {
  const a = arr.slice();
  const rand = mulberry32(Number(seed) || 0);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
export function labelFor(i) {
  // A, B, C, ... Z, AA, AB, ... — plenty for any realistic image set.
  let n = i; let s = '';
  do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0);
  return s;
}

// ---------- images -> data URLs ----------
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
export function imageDataUrl(file, readFileImpl = readFileSync) {
  const mime = MIME[extname(file).toLowerCase()] || 'image/png';
  const b64 = readFileImpl(file).toString('base64');
  return `data:${mime};base64,${b64}`;
}

// ---------- prompt builders (exported so tests can assert the exact shape/order without a
// network call) ----------
export function buildRankMessages(labeledFiles, { readFileImpl } = {}) {
  const content = [{ type: 'text', text: RANK_USER_PROMPT }];
  for (const { label, file } of labeledFiles) {
    content.push({ type: 'text', text: `Image ${label}:` });
    content.push({ type: 'image_url', image_url: { url: imageDataUrl(file, readFileImpl), detail: 'high' } });
  }
  return [{ role: 'system', content: RANK_SYSTEM_PROMPT }, { role: 'user', content }];
}
export function buildDistinctMessages(labeledFiles, { readFileImpl } = {}) {
  const content = [{ type: 'text', text: DISTINCT_USER_PROMPT }];
  for (const { label, file } of labeledFiles) {
    content.push({ type: 'text', text: `Image ${label}:` });
    content.push({ type: 'image_url', image_url: { url: imageDataUrl(file, readFileImpl), detail: 'high' } });
  }
  return [{ role: 'system', content: DISTINCT_SYSTEM_PROMPT }, { role: 'user', content }];
}

// ---------- JSON extraction (model sometimes wraps JSON in a fence despite instructions) ----------
export function extractJson(text) {
  if (typeof text !== 'string') throw new Error('extractJson: not a string');
  try { return JSON.parse(text); } catch { /* fall through */ }
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) {
    try { return JSON.parse(fence[1]); } catch { /* fall through */ }
  }
  const brace = text.match(/\{[\s\S]*\}/);
  if (brace) return JSON.parse(brace[0]);
  throw new Error('extractJson: no JSON found in model output');
}

// ---------- filename mapping (labels like "Image A" / "A" / "image a" all resolve) ----------
function normLabel(s) {
  return String(s).trim().replace(/^image\s*/i, '').toUpperCase();
}
export function buildLabelMap(labeledFiles) {
  const map = {};
  for (const { label, file } of labeledFiles) map[normLabel(label)] = file;
  return map;
}
export function mapRankResult(parsed, labeledFiles) {
  const map = buildLabelMap(labeledFiles);
  const toFile = (l) => map[normLabel(l)] || l;
  const scores = {};
  for (const [k, v] of Object.entries(parsed.scores || {})) scores[toFile(k)] = v;
  return {
    aesthetic: parsed.aesthetic,
    ranking: (parsed.ranking || []).map(toFile),
    scores,
    gaps: parsed.gaps || [],
  };
}
export function mapDistinctResult(parsed, labeledFiles) {
  const map = buildLabelMap(labeledFiles);
  const toFile = (l) => map[normLabel(l)] || l;
  return {
    lookAlikePairs: (parsed.lookAlikePairs || []).map((p) => ({
      images: (p.images || []).map(toFile),
      reason: p.reason,
    })),
    notes: parsed.notes || '',
  };
}

// ---------- call budget + log (shared JSON array file, cumulative across the whole task) ----------
export function readLog(logPath) {
  if (!existsSync(logPath)) return [];
  try { return JSON.parse(readFileSync(logPath, 'utf8')); } catch { return []; }
}
export function checkBudget(logPath) {
  const n = readLog(logPath).length;
  if (n >= CALL_BUDGET) {
    throw new Error(`design-critic: call budget reached (${n}/${CALL_BUDGET} logged in ${logPath}). Stopping.`);
  }
  return n;
}
export function appendLog(logPath, entry) {
  const log = readLog(logPath);
  log.push(entry);
  writeFileSync(logPath, JSON.stringify(log, null, 2));
  return log.length;
}

// ---------- key (never logged/printed/committed) ----------
export function readApiKey(keyPath = DEFAULT_KEY_PATH) {
  const key = readFileSync(keyPath, 'utf8').trim();
  if (!key) throw new Error('design-critic: empty API key file');
  return key;
}

// ---------- the actual model call, with gpt-5.5 -> gpt-4o fallback on a model-shaped error ----------
class ModelError extends Error {}
async function callOnce(messages, model, apiKey, fetchImpl) {
  const url = `${process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1'}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  timer.unref?.();
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: model.model,
        ...(model.reasoning_effort ? { reasoning_effort: model.reasoning_effort } : {}),
        max_completion_tokens: MAX_COMPLETION_TOKENS,
        messages,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const isModelIssue = res.status === 404 || res.status === 400 || res.status >= 500;
    const text = await res.text().catch(() => '');
    if (isModelIssue) throw new ModelError(`model error ${res.status}: ${text.slice(0, 300)}`);
    throw new Error(`design-critic: API error ${res.status}: ${text.slice(0, 300)}`);
  }
  const body = await res.json();
  const content = body?.choices?.[0]?.message?.content;
  if (!content) throw new ModelError('empty content');
  return { content, usage: body.usage || null, model: model.model };
}
async function callWithFallback(messages, apiKey, fetchImpl) {
  let lastErr;
  for (let i = 0; i < MODELS.length; i++) {
    try {
      return await callOnce(messages, MODELS[i], apiKey, fetchImpl);
    } catch (e) {
      lastErr = e;
      if (!(e instanceof ModelError) || i === MODELS.length - 1) throw e;
    }
  }
  throw lastErr;
}

// ---------- orchestration ----------
async function runCritic({
  mode, labeledFiles, logPath, apiKeyPath, fetchImpl, seed,
}) {
  checkBudget(logPath);
  const apiKey = readApiKey(apiKeyPath);
  const messages = mode === 'rank' ? buildRankMessages(labeledFiles) : buildDistinctMessages(labeledFiles);
  const { content, usage, model } = await callWithFallback(messages, apiKey, fetchImpl);
  const parsed = extractJson(content);
  const mapped = mode === 'rank' ? mapRankResult(parsed, labeledFiles) : mapDistinctResult(parsed, labeledFiles);
  appendLog(logPath, {
    ts: new Date().toISOString(),
    mode,
    model,
    seed,
    images: labeledFiles.map((l) => ({ label: l.label, file: basename(l.file), isCandidate: !!l.isCandidate })),
    usage,
    result: mapped,
  });
  return mapped;
}

export async function rank({ refs, candidate, seed, logPath, apiKeyPath, fetchImpl = fetch }) {
  const items = [...refs.map((file) => ({ file, isCandidate: false })), { file: candidate, isCandidate: true }];
  const shuffled = seededShuffle(items, seed);
  const labeledFiles = shuffled.map((it, i) => ({ ...it, label: labelFor(i) }));
  const mapped = await runCritic({ mode: 'rank', labeledFiles, logPath, apiKeyPath, fetchImpl, seed });
  const candidateFile = candidate;
  return { ...mapped, candidate: { file: candidateFile, score: mapped.scores[candidateFile] ?? null, rank: mapped.ranking.indexOf(candidateFile) + 1 || null } };
}

export async function distinct({ images, seed, logPath, apiKeyPath, fetchImpl = fetch }) {
  const items = images.map((file) => ({ file }));
  const shuffled = seededShuffle(items, seed);
  const labeledFiles = shuffled.map((it, i) => ({ ...it, label: labelFor(i) }));
  return runCritic({ mode: 'distinct', labeledFiles, logPath, apiKeyPath, fetchImpl, seed });
}

// ---------- CLI ----------
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2); const n = argv[i + 1];
      if (n !== undefined && !n.startsWith('--')) { out[k] = n; i++; } else out[k] = true;
    } else out._.push(argv[i]);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const mode = args._[0];
  const logPath = String(args.log || 'critic-log.json');
  const seed = args.seed !== undefined ? Number(args.seed) : Math.floor(Math.random() * 1e9);
  let result;
  if (mode === 'rank') {
    const refs = String(args.refs || '').split(',').filter(Boolean);
    const candidate = String(args.candidate || '');
    if (!refs.length || !candidate) { console.error('Usage: design-critic.mjs rank --refs a.png,b.png --candidate c.png --out x.json [--log log.json] [--seed N]'); process.exit(2); }
    result = await rank({ refs, candidate, seed, logPath });
  } else if (mode === 'distinct') {
    const images = String(args.images || '').split(',').filter(Boolean);
    if (images.length < 2) { console.error('Usage: design-critic.mjs distinct --images a.png,b.png,c.png --out y.json [--log log.json] [--seed N]'); process.exit(2); }
    result = await distinct({ images, seed, logPath });
  } else {
    console.error('Usage: design-critic.mjs <rank|distinct> ... (see file header)');
    process.exit(2);
  }
  const payload = { seed, ...result };
  if (args.out) writeFileSync(String(args.out), JSON.stringify(payload, null, 2));
  console.log(JSON.stringify(payload, null, 2));
}

const isMain = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  main().catch((e) => { console.error('design-critic:', e.message); process.exit(1); });
}
