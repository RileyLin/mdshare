// In-memory Supabase for unit tests: starts e2e/fake-supabase.mjs and points global.fetch at it
// through node:http (so this sandbox's egress proxy, which wraps undici fetch, is never involved).
// Every request is recorded in `calls` so tests can assert what was (and wasn't) written.
import http from 'node:http';
import { startFakeSupabase } from '../e2e/fake-supabase.mjs';

export async function useFakeDb(options = {}) {
  const sb = await startFakeSupabase(options);
  const calls = [];
  const original = global.fetch;
  process.env.SUPABASE_URL = sb.url;
  global.fetch = (url, opts = {}) => new Promise((resolve, reject) => {
    const u = new URL(String(url));
    const method = opts.method || 'GET';
    // media-2026-12-09: a storage PUT (createSignedUploadUrl's client step, or api/_lib/
    // storage.js's own uploadObject() re-upload) sends a raw Buffer body, not JSON — recording
    // calls must not throw on that; it just can't usefully show a binary body as JSON.
    let recordedBody = null;
    if (opts.body) {
      try { recordedBody = JSON.parse(opts.body); } catch { recordedBody = Buffer.isBuffer(opts.body) ? `<buffer:${opts.body.length}b>` : String(opts.body).slice(0, 200); }
    }
    calls.push({ method, path: u.pathname, query: u.search, body: recordedBody });
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: opts.headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const text = buf.toString('utf8');
        const headerGet = (name) => { const v = res.headers[String(name).toLowerCase()]; return Array.isArray(v) ? v[0] : (v ?? null); };
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, headers: { get: headerGet }, text: async () => text, json: async () => JSON.parse(text || 'null'), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) });
      });
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
  return {
    sb,
    calls,
    writes: () => calls.filter((c) => c.method !== 'GET'),
    async close() { global.fetch = original; await sb.close(); },
  };
}

export function responseRecorder() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    getHeader(name) { return this.headers[name.toLowerCase()]; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
    // media-2026-12-09: api/_lib/media.js's video-serve path uses Vercel's own res.redirect(code,
    // url) helper (VercelResponse extends Node's res with status/json/send/redirect) — mirrored
    // here the same way status/json/send already are, so a unit test can exercise that path.
    redirect(code, url) { this.statusCode = code; this.headers.location = url; return this; },
    end() { return this; },
  };
}

// Users (multi-user beta, migration 013). Lazy imports: tests set process.env before loading api/*.
// userCookie(uid): a valid v3 session cookie header value for user `uid` (user #1 is the owner,
// whose password login issues the same). asUser(uid): that user's tenant.js principal, for calling
// library functions (createToken, ...) directly.
export async function userCookie(uid) {
  const { signUserSession } = await import('../api/_lib/session.js');
  return `mdshare_auth=${encodeURIComponent(signUserSession(uid, Math.floor(Date.now() / 1000) + 3600))}`;
}

export async function asUser(uid = 1) {
  const { sessionOwner } = await import('../api/_lib/tenant.js');
  return sessionOwner({ headers: { cookie: await userCookie(uid) } });
}
