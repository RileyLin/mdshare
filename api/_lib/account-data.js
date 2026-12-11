// Self-serve account data (launch P1, 2026-12-11): "Download all my data" and "Delete my account".
// Routed through api/auth.js (GET ?action=export, POST ?action=delete-account); underscore directory: not a
// Vercel function. Touches user tables only through tenant.js's owner-scoped helpers, so every query starts
// with `owner_id=eq.<uid>` of the caller's own principal and can never reach another user's rows.
//
// A table that is not classified here fails tests/account-data.test.mjs, which reads migrations/*.sql: a new
// user table must be added to USER_TABLES (tenant.js), EXPORT_PLAN and DELETE_ORDER in the same change.
import { selectOwned, deleteAllOwned, hasOwned, exportableRow, deleteUserRow, userProfile, uidOf, USER_TABLES, SITE_OWNER_UID, Refused } from './tenant.js';
import { removeObject } from './storage.js';

export const CONFIRM_PHRASE = 'delete my account';

// ---------- Export ----------
// Every USER_TABLE is either exported (under `section`) or omitted with a reason the file itself states.
//   order  stable PostgREST order (the table's primary key) so paging is deterministic
//   page   rows per request (content tables carry whole documents, so smaller pages)
//   drop   columns never exported: credentials and internal storage paths
// "Versions" are mdshare_pastes rows (root_id / version_no); "collections" are derived from
// mdshare_pastes.collection; "answers" and verdicts are mdshare_feedback rows.
export const EXPORT_PLAN = {
  mdshare_pastes: { section: 'documents', order: 'created_at.asc,id.asc', page: 25 },
  mdshare_diagrams: { section: 'diagrams', order: 'created_at.asc,id.asc', page: 25 },
  mdshare_archify: { section: 'archify', order: 'created_at.asc,id.asc', page: 5 },
  mdshare_feedback: { section: 'feedback', order: 'created_at.asc,id.asc', page: 200 },
  mdshare_inline_cards: { section: 'inline_cards', order: 'created_at.asc,id.asc', page: 100 },
  mdshare_reads: { section: 'reads', order: 'doc_id.asc', page: 500 },
  mdshare_skins: { section: 'skins', order: 'created_at.asc,id.asc', page: 50 },
  mdshare_topics: { section: 'topics', order: 'id.asc', page: 500 },
  mdshare_doc_topics: { section: 'doc_topics', order: 'doc_id.asc,topic_id.asc', page: 500 },
  mdshare_doc_structure: { section: 'doc_structure', order: 'id.asc', page: 50 },
  mdshare_quiz_results: { section: 'quiz_results', order: 'created_at.asc,id.asc', page: 100 },
  mdshare_rules: { section: 'rules', order: 'created_at.asc,id.asc', page: 200 },
  mdshare_media: { section: 'media', order: 'created_at.asc,id.asc', page: 200, drop: ['storage_path'], extra: (row) => ({ url: `/api/media/${row.id}` }) },
  mdshare_agent_tokens: { section: 'tokens', order: 'created_at.asc,id.asc', page: 200, drop: ['token_hash', 'refresh_hash', 'refresh_family'] },
  mdshare_events: { section: 'error_log', order: 'id.asc', page: 500 },
  mdshare_skin_generates: { section: 'usage_skin_generates', order: 'created_at.asc,id.asc', page: 500 },
  mdshare_structure_generates: { section: 'usage_structure_generates', order: 'created_at.asc,id.asc', page: 500 },
  mdshare_inline_card_generates: { section: 'usage_inline_card_generates', order: 'created_at.asc,id.asc', page: 500 },
  mdshare_quota_usage: { section: 'usage_daily_creates', order: 'day.asc', page: 500 },
  mdshare_image_jobs: { section: 'image_jobs', order: 'created_at.asc,id.asc', page: 200, drop: ['run_id', 'claim_at'] },
  mdshare_spend_user_day: { section: 'usage_provider_calls', order: 'day.asc,feature.asc', page: 500 },
  mdshare_doc_embeddings: { omit: 'Search vectors computed from your documents: a numeric index, not readable data. Deleted with the account.' },
  mdshare_oauth_codes: { omit: 'Single-use sign-in codes for connected apps: credentials, not content. Deleted with the account.' },
};

// Streams the export through write(chunk): one JSON object, one section at a time, page by page. `me` must be
// the caller's own principal (tenant.js). Never holds more than one page in memory (plus the id list used to
// derive collections).
export async function streamExport(me, write) {
  const uid = uidOf(me);
  const profile = await userProfile(uid);
  const exportedAt = new Date().toISOString();
  const omitted = Object.entries(EXPORT_PLAN).filter(([, p]) => p.omit).map(([table, p]) => ({ table, reason: p.omit }));
  await write(`{"format":"mdshare-export","version":1,"exported_at":${JSON.stringify(exportedAt)},"user":${JSON.stringify({ id: uid, label: profile ? profile.label : null, created_at: profile ? profile.created_at : null })}`);
  await write(`,"notes":${JSON.stringify({
    documents: 'Every version of every document is a row here (root_id and version_no link versions of one document).',
    feedback: 'Your page labels, answers, verdicts and drafts.',
    media: 'The list of uploaded files with their /api/media/<id> addresses. The files themselves are not inside this export: download them while your account exists.',
    tokens: 'Names, scopes and dates only. Token values are stored as hashes and are never exported.',
    omitted,
  })}`);
  const collections = new Map();
  const counts = {};
  for (const table of USER_TABLES) {
    const plan = EXPORT_PLAN[table];
    if (!plan || plan.omit) continue;
    await write(`,${JSON.stringify(plan.section)}:[`);
    let n = 0;
    for (let offset = 0; ; offset += plan.page) {
      const rows = await selectOwned(table, me, `select=*&order=${plan.order}&limit=${plan.page}&offset=${offset}`);
      for (const row of rows) {
        const out = exportableRow(me, row); // null for a row that is not the caller's: never happens, never exported
        if (!out) continue;
        if (table === 'mdshare_pastes' && row.collection) {
          if (!collections.has(row.collection)) collections.set(row.collection, []);
          collections.get(row.collection).push({ id: row.id, lang: row.lang ?? null, version_no: row.version_no ?? null, root_id: row.root_id ?? null });
        }
        for (const c of plan.drop || []) delete out[c];
        await write(`${n ? ',' : ''}${JSON.stringify(plan.extra ? { ...out, ...plan.extra(row) } : out)}`);
        n += 1;
      }
      if (rows.length < plan.page) break;
    }
    counts[plan.section] = n;
    await write(']');
  }
  await write(`,"collections":${JSON.stringify([...collections].map(([slug, documents]) => ({ slug, documents })))}`);
  await write(`,"counts":${JSON.stringify({ ...counts, collections: collections.size })}}`);
}

// ---------- Deletion ----------
// Credentials first (nothing can act for the account once they go), then media (bytes before rows), then
// content and bookkeeping. mdshare_pastes goes late: doc_structure / quiz_results cascade from it in the
// database and are removed explicitly first anyway. The users row itself goes last (foreign keys).
export const DELETE_ORDER = [
  'mdshare_agent_tokens', 'mdshare_oauth_codes', 'mdshare_media', 'mdshare_image_jobs',
  'mdshare_inline_cards', 'mdshare_quiz_results', 'mdshare_doc_structure', 'mdshare_doc_embeddings', 'mdshare_doc_topics', 'mdshare_topics',
  'mdshare_feedback', 'mdshare_reads', 'mdshare_rules', 'mdshare_skins',
  'mdshare_skin_generates', 'mdshare_structure_generates', 'mdshare_inline_card_generates', 'mdshare_quota_usage', 'mdshare_spend_user_day',
  'mdshare_pastes', 'mdshare_diagrams', 'mdshare_archify', 'mdshare_events',
];
// A table someone added to USER_TABLES but not to DELETE_ORDER is still deleted (last); the test says to list it.
const ORDER = () => [...DELETE_ORDER, ...USER_TABLES.filter((t) => !DELETE_ORDER.includes(t))];

const failed = (what) => new Refused(502, `We couldn't remove all of your data (${what}). Your account is still open and nothing else changed: wait a minute and try again.`);

async function removeMediaFiles(me) {
  let files = 0;
  for (let offset = 0; ; offset += 100) {
    const rows = await selectOwned('mdshare_media', me, `select=id,storage_path&order=id.asc&limit=100&offset=${offset}`);
    for (let i = 0; i < rows.length; i += 10) {
      const batch = rows.slice(i, i + 10).filter((r) => typeof r.storage_path === 'string' && r.storage_path);
      const gone = await Promise.all(batch.map((r) => removeObject(r.storage_path)));
      if (gone.includes(false)) throw failed('uploaded files');
      files += batch.length;
    }
    if (rows.length < 100) return files;
  }
}

async function deletePass(me, deleted) {
  for (const table of ORDER()) {
    if (table === 'mdshare_media') deleted.media_files = (deleted.media_files || 0) + await removeMediaFiles(me);
    deleted[table] = (deleted[table] || 0) + await deleteAllOwned(table, me).catch(() => { throw failed(table.replace(/^mdshare_/, '')); });
  }
}

async function leftover(me) {
  const left = [];
  for (const table of USER_TABLES) {
    if (await hasOwned(table, me)) left.push(table);
  }
  return left;
}

// Deletes every row `me` owns in every user table, their uploaded files in storage, and finally their users
// row. Throws Refused: 403 for user #1 (the owner can never delete itself this way), 502 when something could
// not be removed (the account is left open and the whole call can simply be repeated). Returns what was removed.
export async function deleteAccount(me) {
  const uid = uidOf(me);
  if (uid === SITE_OWNER_UID) throw new Refused(403, 'The owner account (user #1) cannot be deleted here.');
  const deleted = {};
  let left = [];
  for (let pass = 1; pass <= 2; pass += 1) {
    await deletePass(me, deleted);
    left = await leftover(me); // a write racing the first pass (a request already in flight) gets one more sweep
    if (!left.length) break;
  }
  if (left.length) throw failed(left.map((t) => t.replace(/^mdshare_/, '')).join(', '));
  // A write that lands after the sweep (a second tab, an agent still holding a cookie) makes the foreign keys
  // refuse the users row. Everything else is already gone, so say "try again" (502) instead of a bare 500.
  await deleteUserRow(me).catch(() => { throw failed('account'); });
  return deleted;
}

