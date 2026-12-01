// e2e/fake-openai.mjs
//
// A tiny in-memory HTTP server implementing exactly the one OpenAI endpoint the real client
// (api/_lib/skins.js callOpenAI) calls: POST /chat/completions. No real network, no real OpenAI —
// pure Node http. The app is pointed at it via OPENAI_BASE_URL (e2e/run.mjs sets this before
// startServer(), the same pattern SUPABASE_URL uses for fake-supabase.mjs).
//
// Reply selection is deterministic and keyed off markers in the request's user message (never off
// call order, so concurrent/retried requests are still reproducible): a prompt containing
// "FORCE_MODEL_FAIL" makes the first call (gpt-5.5) answer like a broken model (404) so the e2e
// suite can drive the real gpt-5.5 -> gpt-4o fallback path too, not just the unit-tested one.
// "FORCE_OFFLINE" always answers 500 (every model). Otherwise the reply is chosen by matching the
// prompt against REPLIES (checked in order), falling back to a default — and a `variation` field
// on the request body (api/_lib/skins.js sends it as part of the user message text, "variation N")
// rotates through that match's `variants` array so "再来一个" visibly changes the result.
import http from 'node:http';

// The 3 probe outputs from SPEC.md's taste pass, plus one of this agent's own design (sunrise
// terminal), each with a second variant for "再来一个". Field names match openai-schema-probe.json.
export const REPLIES = [
  {
    match: /vice|neon|sunset|gta/i,
    variants: [
      { name: 'Vice Sunset Neon', base: 'studio', dark: true, paper: '#14051f', card: '#1a0826', ink: '#f3e7ff', ink2: '#caa6e6', line: '#3a1050', accent: '#ff2fb3', accent2: '#19f6ff', headFont: 'Inter', bodyFont: 'Inter', radius: 4, backdrop: 'sunset', why: '霓虹日落，大胆的洋红与青色对撞。' },
      { name: 'Miami Grid', base: 'studio', dark: true, paper: '#120a1f', card: '#1c1030', ink: '#f2e9ff', ink2: '#c7b3e0', line: '#3d2a55', accent: '#ff5fa8', accent2: '#5df0ff', headFont: 'Inter', bodyFont: 'Inter', radius: 6, backdrop: 'grid', why: '同一种霓虹感觉，换一种排版试试。' },
    ],
  },
  {
    match: /kinfolk|安静|静物|quiet/i,
    variants: [
      { name: 'Kinfolk 静物', base: 'warm', dark: false, paper: '#f4efe6', card: '#faf6ee', ink: '#2b241c', ink2: '#5a5143', line: '#e3d9c6', accent: '#9c6b4a', accent2: '#9c6b4a', headFont: 'Instrument Serif', bodyFont: 'DM Sans', radius: 10, backdrop: 'paper-grain', why: '安静的静物摄影，米色与木纹。' },
      { name: 'Quiet Linen', base: 'editorial', dark: false, paper: '#efe9dd', card: '#f7f2e8', ink: '#2e2a22', ink2: '#5e584a', line: '#dcd3bf', accent: '#8a7355', accent2: '#8a7355', headFont: 'Fraunces', bodyFont: 'DM Sans', radius: 8, backdrop: 'none', why: '还是安静，这次更有编辑感。' },
    ],
  },
  {
    match: /macintosh|80|复古|retro/i,
    variants: [
      { name: '80s Macintosh', base: 'terminal', dark: false, paper: '#e8e8e8', card: '#f4f4f4', ink: '#1a1a1a', ink2: '#3a3a3a', line: '#b8b8b8', accent: '#0047ab', accent2: '#0047ab', headFont: 'JetBrains Mono', bodyFont: 'JetBrains Mono', radius: 0, backdrop: 'scanlines', why: '像素味儿的灰白终端，蓝色强调色。' },
      { name: 'System 7', base: 'terminal', dark: false, paper: '#ded9c8', card: '#f0ecdf', ink: '#201c14', ink2: '#4a4432', line: '#a8a08a', accent: '#8a3324', accent2: '#8a3324', headFont: 'JetBrains Mono', bodyFont: 'JetBrains Mono', radius: 0, backdrop: 'none', why: '同一个年代，换成暖灰配色。' },
    ],
  },
  {
    match: /宣纸|水墨|ink wash|rice.?paper/i,
    variants: [
      { name: '宣纸水墨', base: 'editorial', dark: false, paper: '#f3efe4', card: '#faf8f0', ink: '#1c1c1c', ink2: '#454545', line: '#d8d2c0', accent: '#2f2f2f', accent2: '#8a8a8a', headFont: 'Fraunces', bodyFont: 'Instrument Serif', radius: 2, backdrop: 'paper-grain', why: '水墨的灰阶，留白多一些。' },
      { name: '墨 II', base: 'editorial', dark: false, paper: '#ece6d8', card: '#f6f1e4', ink: '#141414', ink2: '#3c3c3c', line: '#cfc6ac', accent: '#5a1f1a', accent2: '#5a1f1a', headFont: 'Fraunces', bodyFont: 'Instrument Serif', radius: 2, backdrop: 'none', why: '同一种水墨感，加一点朱红印章色。' },
    ],
  },
  {
    match: /bloomberg|终端|terminal/i,
    variants: [
      { name: 'Bloomberg 终端', base: 'terminal', dark: true, paper: '#000000', card: '#0a0a0a', ink: '#ff8c00', ink2: '#e0a040', line: '#2a2a2a', accent: '#ff8c00', accent2: '#00d4ff', headFont: 'JetBrains Mono', bodyFont: 'JetBrains Mono', radius: 0, backdrop: 'scanlines', why: '纯黑底配经典的终端橙。' },
      { name: 'Quant Green', base: 'terminal', dark: true, paper: '#020403', card: '#0a0f0a', ink: '#39ff6a', ink2: '#1fae4a', line: '#123018', accent: '#39ff6a', accent2: '#00d4ff', headFont: 'JetBrains Mono', bodyFont: 'JetBrains Mono', radius: 0, backdrop: 'scanlines', why: '同一台终端，换成经典的磷光绿。' },
    ],
  },
];
const DEFAULT_REPLY = {
  name: 'Custom Skin', base: 'warm', dark: false, paper: '#f6f2ea', card: '#fffdf9', ink: '#201a12', ink2: '#5a5143', line: '#e3dac8', accent: '#7a5a3a', accent2: '#7a5a3a', headFont: 'DM Sans', bodyFont: 'DM Sans', radius: 10, backdrop: 'none', why: 'A calm, readable default for whatever you described.',
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export async function startFakeOpenAI({ port = 0 } = {}) {
  let calls = [];
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || !/\/chat\/completions\/?$/.test(req.url)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `fake-openai: unsupported ${req.method} ${req.url}` }));
      return;
    }
    let body;
    try {
      body = JSON.parse((await readBody(req)) || '{}');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'bad json' }));
      return;
    }
    calls.push({ model: body.model, authorization: req.headers.authorization });
    // Opt-in only (unset in the real e2e suite): a believable "generating" screenshot/recording
    // needs the staged UI to actually be visible for a moment — on localhost this server would
    // otherwise answer within a millisecond or two, too fast to ever land a screenshot in.
    const delayMs = Number(process.env.FAKE_OPENAI_DELAY_MS || 0);
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    const userMsg = (body.messages || []).find((m) => m.role === 'user');
    const prompt = (userMsg && userMsg.content) || '';
    // A marker independent of FAKE_OPENAI_DELAY_MS (which is a global, test-suite-wide knob):
    // one e2e assertion needs to actually observe the generating state mid-flight (the real
    // round trip is sub-millisecond, too fast for any waitForTimeout window to land reliably on
    // its own), without slowing down every other call in the suite.
    if (/FORCE_SLOW/.test(prompt)) await new Promise((r) => setTimeout(r, 2600));
    if (/FORCE_OFFLINE/.test(prompt)) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'simulated outage' }));
      return;
    }
    if (/FORCE_MODEL_FAIL/.test(prompt) && body.model === 'gpt-5.5') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'simulated model error' }));
      return;
    }
    const group = REPLIES.find((r) => r.match.test(prompt));
    const vm = /variation\s+(\d+)/i.exec(prompt);
    const variantIdx = vm ? Number(vm[1]) % (group ? group.variants.length : 1) : 0;
    const reply = group ? group.variants[variantIdx] : DEFAULT_REPLY;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const actualPort = server.address().port;
  return {
    url: `http://127.0.0.1:${actualPort}`,
    get calls() { return calls; },
    reset() { calls = []; },
    close() { return new Promise((resolve) => server.close(resolve)); },
  };
}
