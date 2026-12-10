// POST /api/archify — accepts a full archify-rendered interactive HTML + markdown explainer (+
// kind, title, ir). Always creates a PRIVATE row (is_public: false) — visibility can only be
// changed via the auth-gated PATCH /api/visibility endpoint, never from this request body.
// GET  /api/archify?id=xxx — returns raw IR JSON. Private unless the signed-in user owns it, a token
// of that user may read it (tokenCanRead), or the row has is_public: true. DELETE: own rows only.
//
// Design (revised per Ryan, Jul 23): /a/:id is a NORMAL mdshare page — same structure as /d/:id
// (diagram on top + markdown explainer below + Pin + Save-to-Notion). The diagram at the top keeps
// archify's FULL interactivity (hover-to-trace, route probe, pan/zoom, theme toggle) by embedding the
// self-contained archify HTML in a sandboxed iframe (see api/archify-render.js) inside the mdshare
// .svg-frame. The markdown explainer renders below in mdshare's own warm-paper Notes styling.
//
// We store: html (full self-contained archify doc, powers the interactive iframe),
// markdown (the explainer rendered below), ir (source of truth, re-renderable), kind, title.

import { randomBytes } from 'crypto';
import { wantsKeep, expiryFields, baseUrl, FORMAT_GUIDE_PATH, CREATES_PER_HOUR, MAX_PASTE_SIZE, MAX_ARCHIFY_SIZE } from './_lib/content.js';
import { rateLimiter, clientIp } from './_lib/rate-limit.js';
import { isVisible, setPrivacyHeaders, setUserContentHeaders, tokenCanRead } from './_lib/access.js';
import { creatorOf, ownerOf, sessionOwner, readForView, insertOwned, deleteOwned } from './_lib/tenant.js';
import { parseJsonBody } from './_lib/body.js';
import { resolveAgentToken, hasScope, isLegacyToken } from './_lib/agent-tokens.js';
import { withErrors } from './_lib/events.js';
import { deleteMediaForDoc } from './_lib/media.js';
// Creates per IP and hour, like POST /api/share (ADV-MU-B 4: diagram and archify had no limit).
const CREATE_LIMIT = rateLimiter({ limit: CREATES_PER_HOUR, windowMs: 60 * 60 * 1000 });

function nanoid(size = 10) {
  return randomBytes(size).toString('base64url').slice(0, size);
}

const VALID_KINDS = ['architecture', 'workflow', 'sequence', 'dataflow', 'lifecycle'];

async function supabaseSet(me, { id, kind, ir, html, markdown, title, ttlSeconds, createdByToken, keep }) {
  const { expires_at: expiresAt, pinned } = expiryFields(ttlSeconds, keep);
  await insertOwned('mdshare_archify', me, {
    id, kind, ir: ir || null, html, markdown: markdown || null,
    // is_public is always false on create, regardless of anything in the request body.
    // created_by_token comes only from a server-validated bearer token, never the request body;
    // owner_id from `me` (creatorOf(req)) inside insertOwned().
    title: title || 'Diagram', expires_at: expiresAt, pinned, is_public: false, created_by_token: createdByToken || null,
  });
}

async function handler(req, res) {
  const origin = req.headers.origin;
  const ALLOWED_ORIGINS = ['https://mdshare-rileylins-projects.vercel.app', 'http://localhost:3000', 'http://localhost:5173'];
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  if (req.method === 'POST') {
    const agentAuth = await resolveAgentToken(req);
    if (agentAuth.present && !agentAuth.valid) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    // Scoped tokens need documents:write to create; legacy tokens (scopes === null) are
    // unaffected — see api/share.js for the full rationale (AGENT-SEARCH-PLAN.md constraint 3).
    if (agentAuth.valid && !isLegacyToken(agentAuth) && !hasScope(agentAuth, 'documents:write')) {
      return res.status(403).json({ error: 'Token missing documents:write scope' });
    }

    const rate = CREATE_LIMIT.check(clientIp(req));
    res.setHeader('X-RateLimit-Limit', String(CREATE_LIMIT.limit));
    res.setHeader('X-RateLimit-Remaining', String(rate.remaining));
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfter));
      return res.status(429).json({ error: `Rate limit exceeded. Max ${CREATE_LIMIT.limit} archifys per hour.`, retry_after: rate.retryAfter });
    }

    let body = parseJsonBody(req.body);

    const kind = body?.kind;
    if (!kind || !VALID_KINDS.includes(kind)) {
      return res.status(400).json({ error: `Missing/invalid kind. Must be one of: ${VALID_KINDS.join(', ')}` });
    }

    const html = typeof body?.html === 'string' ? body.html : null;
    if (!html || !html.includes('<svg')) {
      return res.status(400).json({ error: 'Missing html (full archify-rendered interactive document)' });
    }

    let ir = body?.ir;
    if (typeof ir === 'string') { try { ir = JSON.parse(ir); } catch { ir = null; } }

    const markdown = typeof body?.markdown === 'string' ? body.markdown : null;
    // Size: an anonymous create gets the paste cap; a signed-in one (token or session) the archify
    // ceiling (stored archify pages are ~600 KB). Counted over html + markdown + the IR's JSON.
    const size = html.length + (markdown ? markdown.length : 0) + (ir == null ? 0 : JSON.stringify(ir).length);
    const maxSize = ownerOf(req, res, agentAuth) ? MAX_ARCHIFY_SIZE : MAX_PASTE_SIZE;
    if (size > maxSize) {
      return res.status(413).json({ error: `Archify diagram too large. Max ${maxSize / 1000}KB${maxSize === MAX_PASTE_SIZE ? ' without an account (sign up or send a Bearer token for more)' : ''}.` });
    }
    const title = body?.title || ir?.meta?.title || 'Diagram';
    const ttl = Math.min(parseInt(body?.ttl) || 604800, 2592000); // default 7d, max 30d
    const id = nanoid();

    const keep = wantsKeep(body, req, res, agentAuth);
    await supabaseSet(creatorOf(req, res, agentAuth), { id, kind, ir, html, markdown, title, ttlSeconds: ttl, createdByToken: agentAuth.valid ? agentAuth.id : null, keep });

    const base = baseUrl(req);
    return res.status(200).json({ url: `${base}/a/${id}`, id, kind, expires_in: keep ? null : ttl, kept: keep, format_guide: `${base}${FORMAT_GUIDE_PATH}` });
  }

  if (req.method === 'DELETE') {
    const me = sessionOwner(req, res);
    if (!me) return res.status(401).json({ error: 'Unauthorized' });
    const id = req.query?.id;
    if (!id || typeof id !== 'string') return res.status(400).json({ error: 'Missing id' });
    await deleteOwned('mdshare_archify', me, id);
    // Media (media-2026-12-09): best-effort cascade, same as api/share.js's own paste delete.
    await deleteMediaForDoc(me, id).catch(() => {});
    return res.status(200).json({ ok: true, deleted: id });
  }

  if (req.method === 'GET') {
    const { id } = req.query;
    if (!id) return res.status(400).json({ error: 'Missing id' });

    const agentAuth = await resolveAgentToken(req);
    if (agentAuth.present && !agentAuth.valid) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    setPrivacyHeaders(res);
    setUserContentHeaders(res);
    const { row, dbError } = await readForView('mdshare_archify', id, 'ir,kind,title,expires_at,is_public,created_by_token');
    if (dbError) return res.status(503).json({ error: 'Temporarily unavailable' });
    const agentOwns = tokenCanRead(agentAuth, row);
    if (!row || !isVisible(row, req, res, { agentOwns })) return res.status(404).json({ error: 'Not found or expired' });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.json({ kind: row.kind, title: row.title, ir: row.ir });
  }

  return res.status(405).json({ error: 'Method not allowed' });
}

export default withErrors('archify', handler);
