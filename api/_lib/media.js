// api/_lib/media.js — images/video inside mdshare docs (media-2026-12-09). All three HTTP
// surfaces (create, finalize, serve) dispatch here from api/share.js (the 12-top-level-function
// cap is already at its limit — scripts/check-invariants.mjs's own "function-cap" error message
// says to merge a new endpoint into an existing handler or move helpers under api/_lib/, which is
// exactly what this file + that one dispatch block in share.js do).
//
// Every database access goes through api/_lib/tenant.js's own scoped helpers (insertOwned/
// readOwned/readForView/deleteOwnedWhere/finalizeMedia) — this file never builds a PostgREST URL
// or reads the service key itself (invariants "tenant-scoped" / "owner-on-insert"). Storage bytes
// go through api/_lib/storage.js (service-role only; no Supabase credential ever reaches a
// browser — Supabase's own "signed upload URL" mechanism lets the client PUT bytes straight to
// storage with no API key at all, authorized purely by the short-lived token embedded in the
// returned URL, which is exactly what's needed here and what keeps a 100MB video clear of the
// ~4.5MB Vercel request-body limit a proxied upload would hit).
import { randomBytes, createHash } from 'node:crypto';
import { parseJsonBody } from './body.js';
import { isValidId, ownerOf, readOwned, selectOwned, readForView, insertOwned, deleteOwnedWhere, owns, rowOwner, finalizeMedia } from './tenant.js';
import { hasScope, isLegacyToken } from './agent-tokens.js';
import { isVisible, setPrivacyHeaders } from './access.js';
import { rateLimiter, clientIp } from './rate-limit.js';
import { sniffMedia, stripJpegExif, ALLOWED_MIMES } from './media-sniff.js';
import { createSignedUploadUrl, createSignedDownloadUrl, downloadObject, uploadObject, deleteObject, storageConfigured } from './storage.js';

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
export const TOTAL_QUOTA_BYTES = 2 * 1024 * 1024 * 1024; // 2GB per owner, summed over 'ready' rows
export const DOWNLOAD_URL_TTL_SECONDS = 60; // short-lived (ADVERSARIAL.md "replaying a signed URL")

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm' };
const IS_VIDEO = (mime) => mime === 'video/mp4' || mime === 'video/webm';
const CAP_FOR = (mime) => (IS_VIDEO(mime) ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES);

// Create-rate limit: a separate bucket from api/share.js's own CREATES_PER_HOUR (uploads are a
// different cost shape — bigger bytes, a storage round trip — so they get their own, tighter cap).
const createLimiter = rateLimiter({ limit: 60, windowMs: 60 * 60 * 1000 });

function nanoid(size = 10) {
  return randomBytes(size).toString('base64url').slice(0, size);
}

// Same "a present Bearer decides" rule as every other write route; documents:write is the scope
// Kit's existing token already holds (api/share.js's own create path requires exactly this), so
// media upload needs no new token mint — see media-2026-12-09/PLAN.md.
async function requireWriter(req, res, agentAuth) {
  if (agentAuth.present && !agentAuth.valid) return { error: { status: 401, body: { error: 'Invalid or expired token' } } };
  if (agentAuth.valid && !isLegacyToken(agentAuth) && !hasScope(agentAuth, 'documents:write')) {
    return { error: { status: 403, body: { error: 'Token missing documents:write scope' } } };
  }
  const me = ownerOf(req, res, agentAuth);
  if (!me) return { error: { status: 401, body: { error: 'Unauthorized: sign in, or send an agent token with documents:write' } } };
  return { me };
}

function objectPath(id, mime) {
  const ext = EXT[mime] || 'bin';
  // No user input at all — just the row's own server-generated id. No path-traversal surface
  // (ADVERSARIAL.md "path traversal"): this is the ONLY place a storage path is ever built.
  return `u/${id}.${ext}`;
}

// ---------- POST /api/media (dispatch: req.query.resource === 'media', no id, no action) ----------
async function handleCreate(req, res, agentAuth, body) {
  const auth = await requireWriter(req, res, agentAuth);
  if (auth.error) return res.status(auth.error.status).json(auth.error.body);
  const me = auth.me;

  const rl = createLimiter.check(`${clientIp(req)}:${me.uid}`);
  res.setHeader('X-RateLimit-Limit', '60');
  res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(rl.retryAfter));
    return res.status(429).json({ error: 'Too many uploads; try again shortly.', retry_after: rl.retryAfter });
  }

  const mime = typeof body?.mime === 'string' ? body.mime : '';
  if (!ALLOWED_MIMES.includes(mime)) return res.status(400).json({ error: `mime must be one of ${ALLOWED_MIMES.join(', ')}` });
  const declaredBytes = Number(body?.bytes);
  if (!Number.isSafeInteger(declaredBytes) || declaredBytes <= 0) return res.status(400).json({ error: 'bytes must be a positive integer (the file size you are about to upload)' });
  const cap = CAP_FOR(mime);
  if (declaredBytes > cap) return res.status(413).json({ error: `${IS_VIDEO(mime) ? 'Video' : 'Image'} too large: ${Math.ceil(declaredBytes / 1024 / 1024)}MB. Max ${Math.ceil(cap / 1024 / 1024)}MB.` });
  const docId = typeof body?.doc_id === 'string' && isValidId(body.doc_id) ? body.doc_id : null;

  const id = nanoid();
  const path = objectPath(id, mime);
  try {
    await insertOwned('mdshare_media', me, { id, doc_id: docId, storage_path: path, mime, bytes: declaredBytes, status: 'pending' });
  } catch {
    return res.status(503).json({ error: 'Temporarily unavailable' });
  }

  const signed = await createSignedUploadUrl(path);
  if (signed.error) {
    await deleteOwnedWhere('mdshare_media', me, `id=eq.${encodeURIComponent(id)}`).catch(() => {});
    return res.status(503).json({ error: 'Temporarily unavailable (storage)' });
  }
  return res.status(200).json({ id, uploadUrl: signed.url, markdown: `![](media:${id})` });
}

// ---------- POST /api/media/:id/finalize ----------
async function handleFinalize(req, res, agentAuth, id) {
  const auth = await requireWriter(req, res, agentAuth);
  if (auth.error) return res.status(auth.error.status).json(auth.error.body);
  const me = auth.me;

  const { row, dbError } = await readOwned('mdshare_media', me, id, 'status,storage_path,mime,bytes,doc_id');
  if (dbError) return res.status(503).json({ error: 'Temporarily unavailable' });
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (row.status !== 'pending') return res.status(409).json({ error: 'Already finalized' });

  // Download the REAL bytes (service key; never trusts the client's declared mime/bytes from
  // create time) — bounded at the global video cap so a lie at create time can't make this
  // buffer more than the largest thing the app ever accepts.
  const dl = await downloadObject(row.storage_path, MAX_VIDEO_BYTES);
  if (dl.error) {
    await cleanupFailedUpload(me, id, row.storage_path);
    return res.status(400).json({ error: `Could not read the uploaded bytes: ${dl.error}` });
  }
  const sniffed = sniffMedia(dl.buffer);
  if (!sniffed || !ALLOWED_MIMES.includes(sniffed.mime)) {
    await cleanupFailedUpload(me, id, row.storage_path);
    return res.status(400).json({ error: 'The uploaded bytes are not a recognised png/jpeg/webp/gif/mp4(h264)/webm file (checked by content, not by name or declared type).' });
  }
  const realCap = CAP_FOR(sniffed.mime);
  if (dl.buffer.length > realCap) {
    await cleanupFailedUpload(me, id, row.storage_path);
    return res.status(413).json({ error: `${IS_VIDEO(sniffed.mime) ? 'Video' : 'Image'} too large: ${Math.ceil(dl.buffer.length / 1024 / 1024)}MB. Max ${Math.ceil(realCap / 1024 / 1024)}MB.` });
  }

  // Best-effort EXIF/GPS strip for JPEGs (api/_lib/media-sniff.js stripJpegExif — pure JS, never
  // throws); re-upload only when it actually changed something, to avoid a pointless extra write.
  let finalBuffer = dl.buffer;
  if (sniffed.mime === 'image/jpeg') {
    const stripped = stripJpegExif(dl.buffer);
    if (stripped.length !== dl.buffer.length || !stripped.equals(dl.buffer)) {
      finalBuffer = stripped;
      await uploadObject(row.storage_path, sniffed.mime, finalBuffer);
    }
  }
  const sha256 = createHash('sha256').update(finalBuffer).digest('hex');

  let finalized;
  try {
    finalized = await finalizeMedia(me.uid, id, {
      storagePath: row.storage_path, mime: sniffed.mime, bytes: finalBuffer.length,
      width: sniffed.width || null, height: sniffed.height || null, durationMs: sniffed.durationMs || null, sha256,
    }, TOTAL_QUOTA_BYTES);
  } catch {
    return res.status(503).json({ error: 'Temporarily unavailable' });
  }
  if (!finalized) {
    // Over quota, already finalized by a concurrent call, or (impossibly, since we just read it
    // as our own) not our row — the quota case is by far the common one, so that's the message.
    await cleanupFailedUpload(me, id, row.storage_path);
    return res.status(413).json({ error: 'This would put you over the 2GB media quota. Delete some media first.' });
  }

  return res.status(200).json({
    id, mime: sniffed.mime, bytes: finalBuffer.length, width: sniffed.width || null, height: sniffed.height || null,
    duration_ms: sniffed.durationMs || null, markdown: `![](media:${id})`,
  });
}

async function cleanupFailedUpload(me, id, storagePath) {
  await Promise.all([
    deleteOwnedWhere('mdshare_media', me, `id=eq.${encodeURIComponent(id)}`).catch(() => {}),
    deleteObject(storagePath).catch(() => {}),
  ]);
}

// ---------- GET /api/media/:id ----------
async function handleServe(req, res, agentAuth, id) {
  setPrivacyHeaders(res);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!isValidId(id)) return res.status(404).json({ error: 'Not found' });

  const { row, dbError } = await readForView('mdshare_media', id, 'doc_id,storage_path,mime,bytes,status');
  if (dbError) return res.status(503).json({ error: 'Temporarily unavailable' });
  if (!row || row.status !== 'ready') return res.status(404).json({ error: 'Not found' });

  const allowed = await mediaIsVisible(row, req, res, agentAuth);
  if (!allowed) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="mdshare"');
    return res.status(401).json({ error: 'Not found' }); // same answer as "missing", never "private"
  }

  if (IS_VIDEO(row.mime)) {
    // Native <video> needs Range requests for seeking — a short-lived (60s) signed URL straight
    // to Supabase's CDN supports that; a captured URL stops working within a minute even if
    // copied out of the page (ADVERSARIAL.md "replaying a signed URL after the doc goes private").
    const signed = await createSignedDownloadUrl(row.storage_path, DOWNLOAD_URL_TTL_SECONDS);
    if (signed.error) return res.status(503).json({ error: 'Temporarily unavailable' });
    res.setHeader('Cache-Control', 'private, no-store');
    return res.redirect(302, signed.url);
  }

  // Images: stream through this function so every header is ours (nosniff + exact Content-Type
  // from the FINALIZE-verified mime column, never the client's declared one; inline disposition
  // only because `row.mime` is already allowlisted — ADVERSARIAL.md "content-type spoofing").
  const dl = await downloadObject(row.storage_path, MAX_IMAGE_BYTES);
  if (dl.error) return res.status(503).json({ error: 'Temporarily unavailable' });
  res.setHeader('Content-Type', row.mime);
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.status(200).send(dl.buffer);
}

// The same visibility rule every content route uses (api/_lib/access.js isVisible): the owner
// always; anyone else only if the LINKED DOCUMENT is public. No doc_id (an upload not yet
// attached to any document) -> owner-only, since there is no document to check publicness
// against (ADVERSARIAL.md "cross-tenant reads").
async function mediaIsVisible(mediaRow, req, res, agentAuth) {
  if (owns(ownerOf(req, res, agentAuth), mediaRow)) return true;
  if (!mediaRow.doc_id) return false;
  const { row } = await readForView('mdshare_pastes', mediaRow.doc_id, 'is_public,expires_at');
  if (!row || !owns(rowOwner(mediaRow), row)) return false; // a deleted/re-pointed doc_id never grants access
  return isVisible(row, req, res);
}

// Cascade on document delete (called from api/share.js's DELETE handler, with the SAME `me`
// principal that is deleting the document) — best-effort, never blocks or fails the document
// delete itself.
export async function deleteMediaForDoc(me, docId) {
  if (!storageConfigured() || !docId) return;
  try {
    const r = await deleteOwnedWhere('mdshare_media', me, `doc_id=eq.${encodeURIComponent(docId)}`);
    if (r.ok) await Promise.all(r.rows.map((row) => deleteObject(row.storage_path).catch(() => {})));
  } catch {
    // best-effort
  }
}

// Bytes of media space the owner has left (the 2 GB cap is over 'ready' rows). api/_lib/image-gen.js asks BEFORE it
// starts a billed run, so a full media store can never turn into provider spend that cannot be kept.
export async function mediaHeadroom(me) {
  const rows = await selectOwned('mdshare_media', me, 'status=eq.ready&select=bytes&limit=20000');
  const used = rows.reduce((sum, r) => sum + (Number(r.bytes) || 0), 0);
  return Math.max(0, TOTAL_QUOTA_BYTES - used);
}

// ---------- server-generated images (server-image-2026-12-11) ----------
// api/_lib/image-gen.js downloads the finished picture from the image provider and stores it HERE, so
// a generated image is exactly the same kind of row as an uploaded one (same table, same finalize
// quota, same serve path, same cascade on document delete), owned by the requesting user. Mirrors
// handleCreate + the client's PUT + handleFinalize with the server doing the upload itself, through
// the same signed-upload mechanism a browser uses (so nothing new is trusted from storage).
// Returns { id, mime, bytes, width, height } or { error: <short code> }; never throws.
const GENERATED_MIMES = ['image/png', 'image/jpeg', 'image/webp'];
export async function storeGeneratedImage(me, buffer, { docId = null } = {}) {
  if (!storageConfigured()) return { error: 'storage_unconfigured' };
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return { error: 'empty' };
  const sniffed = sniffMedia(buffer);
  if (!sniffed || !GENERATED_MIMES.includes(sniffed.mime)) return { error: 'not_an_image' };
  if (buffer.length > MAX_IMAGE_BYTES) return { error: 'too_large' };
  const bytes = sniffed.mime === 'image/jpeg' ? stripJpegExif(buffer) : buffer;
  const id = nanoid();
  const path = objectPath(id, sniffed.mime);
  const safeDoc = typeof docId === 'string' && isValidId(docId) ? docId : null;
  try {
    await insertOwned('mdshare_media', me, { id, doc_id: safeDoc, storage_path: path, mime: sniffed.mime, bytes: bytes.length, status: 'pending' });
  } catch {
    return { error: 'db' };
  }
  const signed = await createSignedUploadUrl(path);
  if (signed.error) { await cleanupFailedUpload(me, id, path); return { error: 'storage' }; }
  const put = await fetch(signed.url, { method: 'PUT', headers: { 'Content-Type': sniffed.mime }, body: bytes, signal: AbortSignal.timeout(20000) }).catch(() => null);
  if (!put || !put.ok) { await cleanupFailedUpload(me, id, path); return { error: 'storage' }; }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let finalized;
  try {
    finalized = await finalizeMedia(me.uid, id, { storagePath: path, mime: sniffed.mime, bytes: bytes.length, width: sniffed.width || null, height: sniffed.height || null, durationMs: null, sha256 }, TOTAL_QUOTA_BYTES);
  } catch {
    await cleanupFailedUpload(me, id, path);
    return { error: 'db' };
  }
  if (!finalized) { await cleanupFailedUpload(me, id, path); return { error: 'media_quota' }; }
  return { id, mime: sniffed.mime, bytes: bytes.length, width: sniffed.width || null, height: sniffed.height || null };
}

// ---------- the one entry point api/share.js dispatches to ----------
export async function handleMediaRequest(req, res, agentAuth) {
  if (!storageConfigured()) return res.status(503).json({ error: 'Media storage is not configured' });
  const { id, action } = req.query || {};

  if (req.method === 'POST' && !id) return handleCreate(req, res, agentAuth, parseJsonBody(req.body) || {});
  if (req.method === 'POST' && id && action === 'finalize') {
    if (!isValidId(id)) return res.status(404).json({ error: 'Not found' });
    return handleFinalize(req, res, agentAuth, id);
  }
  if (req.method === 'GET' && id) return handleServe(req, res, agentAuth, id);
  return res.status(405).json({ error: 'Method not allowed' });
}
