// api/_lib/storage.js — the only module that talks to Supabase Storage's REST API (service-role
// only; the SAME trust boundary tenant.js already holds for PostgREST — invariant "service-key
// readers" extends to this file too, see scripts/check-invariants.mjs KEY_FILES). No Supabase
// credential of any kind is ever sent to a browser: a "signed upload URL"
// (POST /storage/v1/object/upload/sign/{bucket}/{path}, service-role auth) is Supabase's own
// documented mechanism for letting a client with ZERO API key PUT bytes straight to storage — the
// short-lived token Storage itself validates is embedded in the URL's own `?token=` query string,
// not in a header the client would otherwise need to hold. Likewise "signed download URL"
// (POST /storage/v1/object/sign/{bucket}/{path}) lets a reader's browser GET/stream the bytes
// directly from Supabase's CDN after api/_lib/media.js's own isVisible() check, without ever
// routing the bytes through a Vercel function (which would hit the ~4.5MB body/response limits
// the whole direct-to-storage design exists to avoid).
import { dbConfigured as _dbConfigured } from './tenant.js';

export const BUCKET = 'mdshare-media';

export function storageConfigured() {
  return _dbConfigured();
}

function baseUrl() {
  return `${process.env.SUPABASE_URL}/storage/v1`;
}

function authHeaders(extra) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  return { Authorization: `Bearer ${key}`, apikey: key, ...(extra || {}) };
}

// `path` is always server-built (api/_lib/media.js objectPath(): the row's own nanoid + a fixed,
// server-chosen extension — never a caller-supplied string), so there is no path-traversal
// surface in what reaches these functions (ADVERSARIAL.md "path traversal").
function assertSafePath(path) {
  if (typeof path !== 'string' || !/^[A-Za-z0-9_/.-]{1,200}$/.test(path) || path.includes('..') || path.startsWith('/')) {
    throw new Error(`storage: refusing an unsafe object path: ${JSON.stringify(path)}`);
  }
}

// A short-lived signed URL the CLIENT may PUT raw bytes to, with no Authorization header at all —
// Storage validates the embedded token. { url } | { error }.
export async function createSignedUploadUrl(path) {
  assertSafePath(path);
  const res = await fetch(`${baseUrl()}/object/upload/sign/${BUCKET}/${path}`, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  }).catch(() => null);
  if (!res || !res.ok) return { error: `createSignedUploadUrl failed: ${res ? res.status : 'network error'}` };
  const data = await res.json().catch(() => null);
  if (!data || typeof data.url !== 'string') return { error: 'createSignedUploadUrl: unexpected response shape' };
  // data.url is already rooted at /storage/v1 (Supabase's own convention, e.g.
  // "/object/upload/sign/<bucket>/<path>?token=..."), so the absolute URL is this host + that path.
  return { url: `${baseUrl()}${data.url}` };
}

// A short-lived signed URL a READER's browser may GET directly (302 target of GET /api/media/:id).
// `expiresIn` seconds — kept short (api/_lib/media.js MEDIA_URL_TTL_SECONDS) so a copied/leaked
// URL stops working quickly, same reasoning as every other share-link expiry in this app.
export async function createSignedDownloadUrl(path, expiresIn) {
  assertSafePath(path);
  if (!Number.isSafeInteger(expiresIn) || expiresIn <= 0 || expiresIn > 3600) throw new Error('storage: expiresIn must be a positive integer <= 3600 seconds');
  const res = await fetch(`${baseUrl()}/object/sign/${BUCKET}/${path}`, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ expiresIn }),
  }).catch(() => null);
  if (!res || !res.ok) return { error: `createSignedDownloadUrl failed: ${res ? res.status : 'network error'}` };
  const data = await res.json().catch(() => null);
  if (!data || typeof data.signedURL !== 'string') return { error: 'createSignedDownloadUrl: unexpected response shape' };
  return { url: `${baseUrl()}${data.signedURL}` };
}

// Server-side download of the real bytes (service key; bypasses RLS, same trust level as every
// other service-key read in this app) — used only by finalize to sniff/verify what the client
// actually uploaded. Bounded by `maxBytes` (the caller's own cap check): a response whose
// Content-Length already exceeds it is refused before reading the body, so a client that lied
// about size at create time can't make finalize itself buffer an unbounded amount.
export async function downloadObject(path, maxBytes) {
  assertSafePath(path);
  const res = await fetch(`${baseUrl()}/object/${BUCKET}/${path}`, { headers: authHeaders() }).catch(() => null);
  if (!res || !res.ok) return { error: `downloadObject failed: ${res ? res.status : 'network error'}` };
  const len = Number(res.headers.get('content-length') || '0');
  if (Number.isSafeInteger(maxBytes) && len > maxBytes) return { error: `object exceeds the allowed size (${len} > ${maxBytes} bytes)` };
  const buf = Buffer.from(await res.arrayBuffer());
  if (Number.isSafeInteger(maxBytes) && buf.length > maxBytes) return { error: `object exceeds the allowed size (${buf.length} > ${maxBytes} bytes)` };
  return { buffer: buf };
}

// Overwrites an existing object's bytes (EXIF-stripped re-upload after finalize's sniff; same
// path, service key, so no new signed token is needed). Best-effort — a failed re-upload just
// means the original (still-valid, already-verified) bytes keep whatever EXIF they had; never
// throws, since finalize's own correctness never depends on this succeeding.
export async function uploadObject(path, mime, buffer) {
  assertSafePath(path);
  try {
    await fetch(`${baseUrl()}/object/${BUCKET}/${path}`, {
      method: 'PUT',
      headers: { ...authHeaders({ 'Content-Type': mime, 'x-upsert': 'true' }) },
      body: buffer,
    });
  } catch {
    // best-effort
  }
}

// Best-effort delete (cascade on doc delete, orphan purge, finalize-reject cleanup) — never throws;
// callers already treat storage cleanup as best-effort (the row is the source of truth).
export async function deleteObject(path) {
  assertSafePath(path);
  try {
    await fetch(`${baseUrl()}/object/${BUCKET}/${path}`, { method: 'DELETE', headers: authHeaders() });
  } catch {
    // best-effort
  }
}

// Strict delete for account deletion: true when the object is gone (200, 404, or the 400 "not found" some Storage
// versions answer for a missing object, so a retry after a half-finished deletion is never stuck on a file that
// is already gone), false on any other answer or a network error, so the caller can stop and let the user retry
// instead of orphaning bytes.
export async function removeObject(path) {
  assertSafePath(path);
  const res = await fetch(`${baseUrl()}/object/${BUCKET}/${path}`, { method: 'DELETE', headers: authHeaders() }).catch(() => null);
  if (!res) return false;
  if (res.ok || res.status === 404) return true;
  if (res.status === 400) return /not[ _-]?found|no[ _]such|does ?n.t exist/i.test(await res.text().catch(() => ''));
  return false;
}
