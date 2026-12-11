// Abuse reports on public pages (launch-2026-12-11 P2). Underscore directory: not a Vercel function.
//
//   GET  /report?id=…&type=paste|diagram|archify   the report form (rewritten to /api/render?kind=report)
//   POST /report                                   files one report, no account needed
//   the Inbox "Reports" section + the owner's Unpublish / Dismiss clicks (api/auth.js takedown, dismiss-report)
//
// Who sees what: the "Report" link is shown only on a PUBLIC page to someone who is not its owner
// (docFooterLinks); the form answers the same "can't report this" for a private, missing, expired or
// own page. A report is stored with a keyed hash of the reporter's address, never the address
// (migrations/036). The owner (user #1) reads reports in the Inbox; three OPEN reports from distinct
// addresses within 24 hours unpublish that one document automatically. Unpublishing always goes through
// patchVisibility in api/pin.js, the same write the Share toggle uses. No script runs on the form page
// (a plain HTML form), and nothing third-party loads.
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { isVisible, viewerOwns, tableFor, isValidId, setPrivacyHeaders } from './access.js';
import { readForView, rowOwner, uidOf, SITE_OWNER_UID, addAbuseReport, withdrawAbuseReport, abuseReportsForDoc, abuseReportsFromIp, openAbuseReports, abuseReportById, settleAbuseReports } from './tenant.js';
import { rateLimiter, clientIp } from './rate-limit.js';
import { keyedHash } from './session.js';
import { recordEvent } from './events.js';
import { patchVisibility } from '../pin.js';
import { head, header, esc, messagePage, unavailablePage, CSP_PAGE } from './ui.js';

export const REASONS = [
  { id: 'spam', label: 'Spam', hint: 'Ads, link farms, junk' },
  { id: 'phishing', label: 'Phishing or malware', hint: 'Tricks you into giving up passwords or running something harmful' },
  { id: 'illegal', label: 'Illegal content', hint: 'Content that is against the law' },
  { id: 'harassment', label: 'Harassment or hate', hint: 'Targets or threatens a person or group' },
  { id: 'other', label: 'Something else', hint: 'Tell us in the note' },
];
export const KINDS = ['paste', 'diagram', 'archify'];
const PATH_PREFIX = { paste: 'v', diagram: 'd', archify: 'a' };
export const THRESHOLD = 3; // distinct reporters, OPEN reports, inside WINDOW_MS
export const WINDOW_MS = 24 * 3600 * 1000;
export const PER_IP_DAILY = 10; // reports one address may file in 24 hours (durable, from the database)
export const REPORT_LIMIT = rateLimiter({ limit: 5, windowMs: 60 * 60 * 1000 }); // per instance, in memory
const NOTE_MAX = 500;
const BODY_MAX = 4096;

export const reportHref = (kind, id) => `/report?type=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`;

// The footer links of a document page: Terms always, Report only on a public page for someone who is
// not its owner. `owner`: does the viewer own the row (viewerOwns, which stays true under ?as=reader).
export function docFooterLinks({ kind, id, isPublic, owner }) {
  const report = isPublic === true && !owner ? `<a href="${reportHref(kind, id)}" rel="nofollow" id="report-link">Report</a>` : '';
  return `<a href="/terms">Terms</a>${report}`;
}

// The reporter's address as a stable key: IPv4 as is, IPv4-mapped IPv6 as its IPv4, any other IPv6 as its /64
// (one household or one host can rotate through a whole /64 at will, so it counts as one reporter).
export function ipKey(ip) {
  const s = String(ip || 'unknown').trim().toLowerCase();
  if (net.isIPv4(s)) return s;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (mapped && net.isIPv4(mapped[1])) return mapped[1];
  if (net.isIPv6(s)) {
    const [head6, tail6] = s.split('::');
    const a = head6 ? head6.split(':') : [];
    const b = tail6 === undefined ? [] : (tail6 ? tail6.split(':') : []);
    const groups = tail6 === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
    return `v6:${groups.slice(0, 4).map((g) => (g || '0').replace(/^0+(?=.)/, '')).join(':')}`;
  }
  return s.slice(0, 64);
}
export const reporterHash = (req) => keyedHash('abuse-ip', ipKey(clientIp(req)));

// A browser says where a post came from (Origin, or Fetch Metadata when Origin is absent). A page on another site that
// makes its visitors' browsers submit this form would turn their addresses into "distinct reporters", so a browser
// post from elsewhere is refused. Scripts and agents send neither header and are not affected.
function crossSite(req) {
  const origin = req.headers && req.headers.origin;
  if (origin && origin !== 'null') {
    try { return new URL(origin).host !== String(req.headers.host || ''); } catch { return true; }
  }
  const site = req.headers && req.headers['sec-fetch-site'];
  return !!site && site !== 'same-origin' && site !== 'none';
}

// A report's own fields, from a form post (urlencoded string or object) or a JSON object. null when unusable.
function formBody(req) {
  let b = req.body;
  if (typeof b === 'string') {
    if (b.length > BODY_MAX) return null;
    try { b = JSON.parse(b); } catch { b = Object.fromEntries(new URLSearchParams(b)); }
  }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  if (JSON.stringify(b).length > BODY_MAX) return null;
  const str = (v) => (typeof v === 'string' ? v : '');
  return { id: str(b.id), type: str(b.type) || 'paste', reason: str(b.reason), note: str(b.note), website: str(b.website) };
}
// Control characters, and the invisible / direction-flipping marks (zero-width, bidi embeddings and overrides, BOM)
// that could make a note read differently from what it says in the owner's Inbox.
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
const cleanNote = (v) => [...String(v || '').replace(INVISIBLE, '')].map((c) => (c === '\n' || c === '\t' ? ' ' : (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? '' : c))).join('').replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX) || null;

// ---------- Pages ----------
const NOT_REPORTABLE = { title: 'Can’t report this', heading: 'This page can’t be reported', body: 'It may be private, expired, already removed, or your own. Nothing was sent.', glyph: '⌛' };

function formPage({ kind, id, error = '', reason = '', note = '' }) {
  const back = `/${PATH_PREFIX[kind]}/${encodeURIComponent(id)}`;
  const radios = REASONS.map((r) => `<label class="report-reason"><input type="radio" name="reason" value="${r.id}"${reason === r.id ? ' checked' : ''} required><span><b>${esc(r.label)}</b><small>${esc(r.hint)}</small></span></label>`).join('');
  return `${head({ title: 'Report a page — mdshare' })}
<body>${header({})}
<main class="center-page"><form class="report-card" id="report-form" method="post" action="/report">
  <h1>Report this page</h1>
  <p class="report-target">You’re reporting <a href="${back}" rel="nofollow">${esc(back)}</a>. No account needed.</p>
  ${error ? `<p class="error-msg" role="alert">${esc(error)}</p>` : ''}
  <fieldset class="report-reasons"><legend>What’s wrong with it?</legend>${radios}</fieldset>
  <label class="report-note" for="report-note">Anything else we should know? <small>(optional, up to ${NOTE_MAX} characters)</small></label>
  <textarea class="input" id="report-note" name="note" maxlength="${NOTE_MAX}" rows="4">${esc(note)}</textarea>
  <div class="report-hp" aria-hidden="true"><label>Leave this empty<input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>
  <input type="hidden" name="id" value="${esc(id)}"><input type="hidden" name="type" value="${esc(kind)}">
  <button class="btn primary" type="submit" id="report-submit">Send report</button>
  <p class="fine">We keep your reason, your note, and a scrambled (hashed) version of your network address, so one person can’t report the same page over and over. See <a href="/terms">Terms</a> and <a href="/privacy">Privacy</a>.</p>
</form></main>
</body></html>`;
}

function thanksPage(kind, id) {
  return messagePage({
    title: 'Report sent', heading: 'Thanks, we got your report',
    body: 'The site owner reviews every report. A page several different people report is hidden automatically until someone looks at it.',
    glyph: '✓', cta: `<a class="btn" href="/">Go to mdshare</a>`,
  }).replace('<h1>', `<h1 id="report-thanks" data-doc="${esc(`${kind}:${id}`)}">`);
}

// ---------- Unpublish (the same write as the Share toggle) ----------
// Only that one document: patchVisibility() filters by id and by the document's own owner (rowOwner).
// { ok: true, already?: true } | { ok: false, status, error }.
export async function unpublishDoc(kind, id) {
  const table = tableFor(kind);
  if (!table || !isValidId(id)) return { ok: false, status: 400, error: 'Invalid document' };
  const { row, dbError } = await readForView(table, id, 'is_public,expires_at');
  if (dbError) return { ok: false, status: 503, error: 'Temporarily unavailable' };
  if (!row) return { ok: false, status: 404, error: 'Not found' };
  if (row.is_public !== true) return { ok: true, already: true };
  return patchVisibility(table, rowOwner(row), id, { is_public: false });
}

// 3+ OPEN reports from distinct reporters inside 24h -> unpublish that document. Returns the distinct count and
// whether it fired. Never throws on a failed unpublish: the report itself is already stored.
// Never automatic for the site owner's own pages (three addresses are cheap, and the owner is the moderator: the
// reports still reach the Inbox), nor for a document the owner dismissed in the last 30 days ("this page is fine"):
// both would let anyone with three addresses take a page down again and again.
export async function autoUnpublishIfNeeded(kind, id, { now = Date.now(), authorId = null } = {}) {
  const rows = await abuseReportsForDoc(kind, id, new Date(now - WINDOW_MS).toISOString());
  const distinct = new Set(rows.filter((r) => r.status === 'open').map((r) => r.ip_hash)).size;
  if (distinct < THRESHOLD) return { distinct, fired: false };
  if (authorId === SITE_OWNER_UID) return { distinct, fired: false, exempt: 'owner' };
  if (rows.some((r) => r.status === 'dismissed')) return { distinct, fired: false, exempt: 'reviewed' };
  const r = await unpublishDoc(kind, id);
  if (!r.ok) {
    await recordEvent('abuse_report', `auto-unpublish FAILED for ${kind}/${id}: ${r.error}`, { auto: true, failed: true, doc_kind: kind, doc_id: id, distinct }, null);
    return { distinct, fired: false, failed: true };
  }
  await settleAbuseReports('auto', kind, id, 'auto_unpublished');
  await recordEvent('abuse_report', `auto-unpublished ${kind}/${id}: ${distinct} reporters in 24h`, { auto: true, doc_kind: kind, doc_id: id, distinct }, null);
  return { distinct, fired: true };
}

// ---------- The report route (GET form, POST file) ----------
// A reportable document: public, readable by this viewer, and not the viewer's own. { row } | { row: null } | { dbError }.
async function reportable(req, res, kind, id) {
  const table = tableFor(kind);
  if (!table || !isValidId(id)) return { row: null };
  const { row, dbError } = await readForView(table, id, 'is_public,expires_at');
  if (dbError) return { dbError: true };
  if (!isVisible(row, req, res) || row.is_public !== true || viewerOwns(row, req, res)) return { row: null };
  return { row };
}

export async function reportRoute(req, res) {
  setPrivacyHeaders(res);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', CSP_PAGE);
  if (req.method === 'POST') return fileReport(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).send(messagePage({ title: 'Not allowed', heading: 'Not allowed', body: 'Use the form on the page.' }));
  const kind = KINDS.includes(req.query.type) ? req.query.type : 'paste';
  const id = typeof req.query.id === 'string' ? req.query.id : '';
  const found = await reportable(req, res, kind, id);
  if (found.dbError) return res.status(503).send(unavailablePage());
  if (!found.row) return res.status(404).send(messagePage(NOT_REPORTABLE));
  return res.status(200).send(formPage({ kind, id }));
}

async function fileReport(req, res) {
  const wantsJson = /application\/json/.test(String(req.headers.accept || ''));
  const done = (status, html, json) => (wantsJson ? res.status(status).json(json) : res.status(status).send(html));
  if (crossSite(req)) return done(403, messagePage({ title: 'Not sent', heading: 'This report didn’t go through', body: 'Send it from the report form on mdshare itself.', glyph: '⚠' }), { error: 'Cross-site post refused' });
  const body = formBody(req);
  if (!body) return done(400, messagePage({ title: 'Bad request', heading: 'Couldn’t read that', body: 'Use the form on the page.' }), { error: 'Bad request' });
  if (!body.id) return done(400, messagePage({ title: 'Bad request', heading: 'Couldn’t read that', body: 'Use the form on the page.' }), { error: 'id is required' });
  const kind = KINDS.includes(body.type) ? body.type : null;
  if (!kind || !isValidId(body.id)) return done(404, messagePage(NOT_REPORTABLE), { error: 'Not reportable' });
  // A bot that fills the hidden field gets the same thank-you, and nothing is stored.
  if (body.website) return done(200, thanksPage(kind, body.id), { ok: true });

  const rate = REPORT_LIMIT.check(clientIp(req));
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfter));
    return done(429, messagePage({ title: 'Slow down', heading: 'Too many reports', body: `Please try again in ${Math.ceil(rate.retryAfter / 60)} minutes.`, glyph: '⌛' }), { error: 'Too many reports', retry_after: rate.retryAfter });
  }
  const reason = REASONS.find((r) => r.id === body.reason);
  if (!reason) {
    return done(400, formPage({ kind, id: body.id, error: 'Pick what’s wrong with the page.', note: cleanNote(body.note) || '' }), { error: 'reason must be one of: ' + REASONS.map((r) => r.id).join(', ') });
  }
  const found = await reportable(req, res, kind, body.id);
  if (found.dbError) return done(503, unavailablePage(), { error: 'Temporarily unavailable' });
  if (!found.row) return done(404, messagePage(NOT_REPORTABLE), { error: 'Not reportable' });

  const ipHash = reporterHash(req);
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  let report;
  const authorId = uidOf(rowOwner(found.row));
  try {
    const mine = await abuseReportsFromIp(ipHash, since);
    if (mine.some((r) => r.doc_kind === kind && r.doc_id === body.id)) return done(200, thanksPage(kind, body.id), { ok: true, duplicate: true });
    if (mine.length >= PER_IP_DAILY) {
      res.setHeader('Retry-After', '3600');
      return done(429, messagePage({ title: 'Slow down', heading: 'Too many reports today', body: 'Please try again tomorrow, or contact us through GitHub if this is urgent.', glyph: '⌛' }), { error: 'Too many reports' });
    }
    report = await addAbuseReport({ id: `rpt_${randomBytes(9).toString('base64url')}`, doc_kind: kind, doc_id: body.id, author_id: authorId, reason: reason.id, note: cleanNote(body.note), ip_hash: ipHash });
    // The checks above ran before this report existed: a burst of parallel posts all passes them. Count again now
    // that it is stored; whoever lands over the cap takes their own report back (the survivors are at most PER_IP_DAILY).
    if (report && (await abuseReportsFromIp(ipHash, since)).length > PER_IP_DAILY) {
      await withdrawAbuseReport(report.id, ipHash);
      res.setHeader('Retry-After', '3600');
      return done(429, messagePage({ title: 'Slow down', heading: 'Too many reports today', body: 'Please try again tomorrow, or contact us through GitHub if this is urgent.', glyph: '⌛' }), { error: 'Too many reports' });
    }
  } catch (e) {
    // The same address, the same page, filed twice at once: the database keeps one open report per (address, page).
    if (/\b(409|23505)\b/.test(e.message)) return done(200, thanksPage(kind, body.id), { ok: true, duplicate: true });
    // Most likely migration 036 has not been applied yet: say so plainly, keep the page usable.
    await recordEvent('server_error', `report: ${e.message}`.slice(0, 300), { route: 'report' }, null);
    return done(503, unavailablePage(), { error: 'Temporarily unavailable' });
  }
  await recordEvent('abuse_report', `report on ${kind}/${body.id}: ${reason.id}`, { report_id: report && report.id, doc_kind: kind, doc_id: body.id, reason: reason.id, author_id: report ? report.author_id : null }, null);
  try {
    await autoUnpublishIfNeeded(kind, body.id, { authorId });
  } catch (e) {
    await recordEvent('abuse_report', `threshold check failed for ${kind}/${body.id}: ${e.message}`.slice(0, 300), { auto: true, failed: true, doc_kind: kind, doc_id: body.id }, null);
  }
  return done(200, thanksPage(kind, body.id), { ok: true });
}

// ---------- The owner's actions (api/auth.js checks isAdmin before calling these) ----------
// One click: unpublish the reported document, then close its open reports. `me`: the owner's session principal.
export async function takedownReport(me, reportId) {
  const report = await abuseReportById(me, reportId);
  if (!report) return { status: 404, body: { error: 'No such report' } };
  const r = await unpublishDoc(report.doc_kind, report.doc_id);
  // A document already gone (deleted, expired, author disabled) has nothing left to unpublish: still close the reports.
  if (!r.ok && r.status !== 404) return { status: r.status || 502, body: { error: r.error || 'Unpublish failed' } };
  const settled = await settleAbuseReports(me, report.doc_kind, report.doc_id, 'taken_down');
  await recordEvent('abuse_report', `owner unpublished ${report.doc_kind}/${report.doc_id}`, { owner_action: 'takedown', doc_kind: report.doc_kind, doc_id: report.doc_id, reports: settled }, null);
  return { status: 200, body: { ok: true, doc_kind: report.doc_kind, doc_id: report.doc_id, unpublished: r.ok && !r.already, gone: !r.ok, closed: settled, author_id: report.author_id } };
}

// "This page is fine": close the open and auto-unpublished reports of that document. Does not republish.
export async function dismissReport(me, reportId) {
  const report = await abuseReportById(me, reportId);
  if (!report) return { status: 404, body: { error: 'No such report' } };
  const settled = await settleAbuseReports(me, report.doc_kind, report.doc_id, 'dismissed');
  await recordEvent('abuse_report', `owner dismissed reports on ${report.doc_kind}/${report.doc_id}`, { owner_action: 'dismiss', doc_kind: report.doc_kind, doc_id: report.doc_id, reports: settled }, null);
  return { status: 200, body: { ok: true, closed: settled } };
}

// ---------- The owner's Inbox section ----------
const ago = (iso, now = Date.now()) => {
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
  if (!Number.isFinite(m)) return '';
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

// Group the Inbox rows by document. Pure: tests call it with plain rows.
export function groupReports(rows) {
  const groups = new Map();
  for (const r of rows || []) {
    const key = `${r.doc_kind}:${r.doc_id}`;
    if (!groups.has(key)) groups.set(key, { kind: r.doc_kind, id: r.doc_id, author: r.author_id, reports: [], auto: false, latest: r });
    const g = groups.get(key);
    g.reports.push(r);
    if (r.status === 'auto_unpublished') g.auto = true;
  }
  return [...groups.values()];
}

export function inboxSectionHtml(rows, { now = Date.now() } = {}) {
  const groups = groupReports(rows);
  const reasonLabel = (id) => (REASONS.find((r) => r.id === id) || { label: id }).label;
  const items = groups.map((g) => {
    const counts = {};
    for (const r of g.reports) counts[r.reason] = (counts[r.reason] || 0) + 1;
    const notes = g.reports.filter((r) => r.note).slice(0, 3).map((r) => `<blockquote>${esc(r.note)}</blockquote>`).join('');
    const href = `/${PATH_PREFIX[g.kind] || 'v'}/${encodeURIComponent(g.id)}`;
    const author = Number.isSafeInteger(g.author) && g.author > 1 ? g.author : null;
    return `<article class="abuse-item${g.auto ? ' auto' : ''}" data-report="${esc(g.latest.id)}" data-author="${author || ''}">
  <div class="abuse-main"><a href="${href}" rel="nofollow">${esc(href)}</a><span class="tag">${g.reports.length} report${g.reports.length === 1 ? '' : 's'}</span>${g.auto ? '<span class="tag soon">auto-unpublished</span>' : ''}</div>
  <div class="abuse-meta">${Object.entries(counts).map(([k, n]) => `${esc(reasonLabel(k))} ×${n}`).join(' · ')} · latest ${esc(ago(g.latest.created_at, now))}${author ? ` · author #${author}` : ' · your own page'}</div>
  ${notes}
  <div class="abuse-acts">${g.auto ? '' : '<button type="button" class="btn sm primary" data-act="takedown">Unpublish</button>'}<button type="button" class="btn sm" data-act="dismiss">${g.auto ? 'Got it' : 'Dismiss'}</button>${author ? '<button type="button" class="btn sm danger" data-act="disable">Disable author’s account</button>' : ''}<span class="abuse-status" role="status" aria-live="polite"></span></div>
</article>`;
  }).join('');
  return `<section class="abuse-reports" id="abuse-reports" aria-label="Abuse reports">
  <div class="abuse-head"><h2>Reports <span class="tag">${groups.length}</span></h2><p>People flagged these public pages. Unpublish hides a page at once (its author can publish it again); Disable stops the author’s whole account.</p></div>
  ${items || '<p class="abuse-empty">No open reports.</p>'}
</section>`;
}

// The Inbox rows for the owner; null when the table is not there yet (migration 036 unapplied), so /inbox still loads.
export async function inboxReports(me) {
  try { return await openAbuseReports(me); } catch { return null; }
}
