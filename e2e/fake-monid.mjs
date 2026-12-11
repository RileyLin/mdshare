// e2e/fake-monid.mjs: a stand-in for Monid (https://api.monid.ai) so unit tests and the e2e never make a
// real, paid call (server-image-2026-12-11). It speaks exactly the parts api/_lib/image-gen.js uses:
//   POST /v1/run                 {provider, endpoint, input:{body}} -> 202 {runId} | 402 | 5xx | ...
//   GET  /v1/runs/:id            -> {status, cost:{value}, output} (COMPLETED after `pollsToComplete` polls)
//   POST /v1/runs/:id/stop
//   GET  /v1/wallet/balance
//   GET  /files/:id.png          the "download_link" target: a real 1280x720 PNG (a cream sheet, one ink
//                                 squiggle, one terracotta circle), so e2e screenshots show a picture
// Behaviour per endpoint is scripted with setBehavior(); every request is recorded in `calls`.
import http from 'node:http';
import zlib from 'node:zlib';

export const FAKE_MONID_KEY = 'e2e-fake-monid-key';

function chunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([t, data])) >>> 0);
  return Buffer.concat([len, t, data, crc]);
}

// A real, decodable PNG. `seed` shifts the circle so two images differ.
export function makePng(w = 1280, h = 720, seed = 0) {
  const row = 1 + w * 3;
  const raw = Buffer.alloc(row * h);
  const cx = Math.round(w * (0.3 + 0.1 * (seed % 5))), cy = Math.round(h * 0.55), r = Math.round(h * 0.2);
  for (let y = 0; y < h; y++) {
    raw[y * row] = 0;
    for (let x = 0; x < w; x++) {
      let px = [245, 239, 227];
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy < r * r) px = [201, 100, 66];
      else if (Math.abs(y - (h * 0.3 + 40 * Math.sin(x / 90))) < 3) px = [30, 28, 26];
      raw.set(px, y * row + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const DEFAULT_BEHAVIOR = {
  // 'ok' | 'http-402' | 'http-401' | 'http-500' | 'http-429' | 'http-400' | 'run-failed' | 'blocked' | 'never'
  //   | 'bad-url:<loopback|metadata|evilhost|userinfo|http|suffix|port>' | 'not-an-image' | 'redirect' | 'huge' | 'no-image'
  'gpt-image-2': 'ok',
  'qwen-image-3.0': 'ok',
};

export async function startFakeMonid({ key = FAKE_MONID_KEY, pollsToComplete = 1 } = {}) {
  const calls = [];
  const runs = new Map();
  const behavior = { ...DEFAULT_BEHAVIOR };
  let balance = 5;
  let counter = 0;
  const png = new Map();

  const send = (res, status, body, headers = {}) => {
    const raw = typeof body === 'string' || Buffer.isBuffer(body);
    res.writeHead(status, { 'Content-Type': raw ? (headers['Content-Type'] || 'text/plain') : 'application/json', ...headers });
    res.end(raw ? body : JSON.stringify(body));
  };
  const readBody = (req) => new Promise((resolve) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => resolve(Buffer.concat(c).toString('utf8'))); });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const record = { method: req.method, path: url.pathname, auth: req.headers.authorization === `Bearer ${key}` ? 'ok' : (req.headers.authorization ? 'wrong' : 'none'), body: null };
    calls.push(record);
    if (url.pathname.startsWith('/files/')) {
      const id = url.pathname.slice('/files/'.length).replace(/\.png$/, '');
      const run = runs.get(id);
      if (run && run.mode === 'redirect') return send(res, 302, '', { Location: 'http://169.254.169.254/latest/meta-data/' });
      if (run && run.mode === 'not-an-image') return send(res, 200, Buffer.from('<html>not an image</html>'), { 'Content-Type': 'image/png' });
      if (run && run.mode === 'huge') return send(res, 200, Buffer.alloc(16 * 1024 * 1024), { 'Content-Type': 'image/png' }); // over the 15 MB cap
      const n = Number(id.replace(/\D/g, '')) || 0;
      if (!png.has(n % 5)) png.set(n % 5, makePng(1280, 720, n % 5));
      return send(res, 200, png.get(n % 5), { 'Content-Type': 'image/png' });
    }
    if (record.auth !== 'ok') return send(res, 401, { code: 401, message: 'Invalid API key' });
    if (req.method === 'GET' && url.pathname === '/v1/wallet/balance') return send(res, 200, { balance: { value: balance, currency: 'USD' }, held: { value: 0, currency: 'USD' } });
    if (req.method === 'POST' && url.pathname === '/v1/run') {
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { return send(res, 400, { code: 400, message: 'bad json' }); }
      record.body = body;
      const which = String(body.endpoint || '').includes('qwen') ? 'qwen-image-3.0' : 'gpt-image-2';
      const mode = behavior[which];
      if (mode === 'http-400-moderation') return send(res, 400, { code: 400, errorCode: 'moderation_blocked', message: 'Your request was rejected by the content moderation system.' });
      if (mode.startsWith('http-')) {
        const code = Number(mode.slice(5));
        return send(res, code, code === 402 ? { code: 402, errorCode: 'WALLET_INSUFFICIENT_FUNDS', message: 'Not enough wallet balance: this run requires ~$0.0123, but your wallet has $0.00.' } : { code, message: `scripted ${code}` });
      }
      const runId = `RUN${String(++counter).padStart(6, '0')}`;
      runs.set(runId, { which, mode, polls: 0 });
      return send(res, 202, { runId });
    }
    const m = url.pathname.match(/^\/v1\/runs\/([A-Z0-9]+)(\/stop)?$/);
    if (m && req.method === 'POST' && m[2]) { const r = runs.get(m[1]); if (r) r.stopped = true; return send(res, 202, { runId: m[1] }); }
    if (m && req.method === 'GET') {
      const run = runs.get(m[1]);
      if (!run) return send(res, 404, { code: 404, message: 'run not found' });
      run.polls += 1;
      if (run.mode === 'never' || run.polls < pollsToComplete) return send(res, 200, { runId: m[1], status: 'RUNNING' });
      if (run.mode === 'run-failed') return send(res, 200, { runId: m[1], status: 'FAILED', reason: 'upstream error' });
      if (run.mode === 'blocked') return send(res, 200, { runId: m[1], status: 'BLOCKED', reason: 'moderation' });
      const origin = `http://${req.headers.host}`;
      const cost = run.which === 'qwen-image-3.0' ? 0.03 : 0.00405;
      let fileUrl = `${origin}/files/${m[1]}.png`;
      if (run.mode.startsWith('bad-url:')) {
        const kind = run.mode.slice(8);
        fileUrl = ({ loopback: 'http://127.0.0.1:1/x.png', metadata: 'http://169.254.169.254/latest/meta-data/', evilhost: 'https://evil.example.com/x.png', userinfo: 'https://sfs.monid.ai@evil.example.com/x.png', http: 'http://sfs.monid.ai/x.png', suffix: 'https://notaliyuncs.com/x.png', port: 'https://sfs.monid.ai:8443/x.png' })[kind] || 'file:///etc/passwd';
      }
      const noImage = run.mode === 'no-image';
      const output = run.which === 'qwen-image-3.0'
        ? { request_id: 'r', output: { choices: [{ message: { role: 'assistant', content: noImage ? [{ text: 'sorry' }] : [{ type: 'image', image: fileUrl }] }, finish_reason: 'stop' }] }, usage: { output_image_count: 1 } }
        : (noImage ? { usage: {} } : { model: 'gpt-image-2-2026-04-21', size: '1280x720', quality: 'low', image: { download_link: fileUrl, content_type: 'image/png' } });
      return send(res, 200, { runId: m[1], status: 'COMPLETED', providerResponse: { httpStatus: 200 }, cost: { value: cost, currency: 'USD' }, output });
    }
    return send(res, 404, { code: 404, message: 'unknown route' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url, key, calls, runs,
    runCalls: () => calls.filter((c) => c.method === 'POST' && c.path === '/v1/run'),
    setBehavior(which, mode) { behavior[which] = mode; },
    reset() { calls.length = 0; runs.clear(); Object.assign(behavior, DEFAULT_BEHAVIOR); counter = 0; },
    setBalance(v) { balance = v; },
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}
