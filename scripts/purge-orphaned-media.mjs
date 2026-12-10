#!/usr/bin/env node
// scripts/purge-orphaned-media.mjs — media-2026-12-09. Deletes mdshare_media rows that were
// never finalized (status='pending': a signed upload URL was issued but finalize was never
// called, or finalize rejected the bytes and already cleaned up — a 'pending' row surviving this
// long means the client gave up or crashed mid-upload) once they are older than 24h, plus their
// storage objects. A 'ready' row is NEVER touched here, no matter how old or unreferenced —
// deleting a document's media is the publish/delete flow's own job (api/_lib/media.js
// deleteMediaForDoc(), called from api/share.js's DELETE handler), not this script's.
//
// Cross-owner by design (every owner's orphans, not one) — this is an operational script outside
// api/**, run with the service key already in the environment (the same trust level as holding
// the key directly; see api/_lib/tenant.js's own comment on scriptPrincipal() for the same
// reasoning). It talks to PostgREST/Storage directly rather than through tenant.js's per-request
// scoped helpers, because there is no single request-time owner to scope to here.
//
// Safety:
//   - DRY RUN BY DEFAULT. Prints what it WOULD delete; nothing is deleted unless --apply.
//   - Requires SUPABASE_URL and SUPABASE_SERVICE_KEY in the environment (same variables the
//     deployed app reads); never printed, never logged.
//
// Usage:
//   node scripts/purge-orphaned-media.mjs                 # dry run
//   node scripts/purge-orphaned-media.mjs --apply         # really deletes
//
// Scheduling: NOT yet wired into an automated cron. .github/workflows/monitor.yml's existing
// schedule has no SUPABASE_SERVICE_KEY available to it (by design — no GitHub Actions workflow
// in this repo holds a Supabase credential today; only Vercel's own runtime env does), and adding
// that secret is an owner-level decision this change does not make unilaterally. Run this by hand
// periodically (or from an OpenClaw cron that already has the key available the way this
// container does) until that decision is made — see media-2026-12-09/REPORT.md's limits section.
const BUCKET = 'mdshare-media';
const DAY_MS = 24 * 3600 * 1000;

function dbHeaders() {
  const key = process.env.SUPABASE_SERVICE_KEY;
  return { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' };
}

async function findOrphans() {
  const url = process.env.SUPABASE_URL;
  const cutoff = new Date(Date.now() - DAY_MS).toISOString();
  const res = await fetch(`${url}/rest/v1/mdshare_media?status=eq.pending&created_at=lt.${encodeURIComponent(cutoff)}&select=id,storage_path,owner_id,created_at&order=created_at.asc&limit=500`, {
    headers: dbHeaders(),
  });
  if (!res.ok) throw new Error(`list failed: ${res.status} ${await res.text()}`);
  return res.json();
}

async function deleteStorageObject(path) {
  const url = process.env.SUPABASE_URL;
  await fetch(`${url}/storage/v1/object/${BUCKET}/${path}`, { method: 'DELETE', headers: dbHeaders() }).catch(() => {});
}

async function deleteRow(id) {
  const url = process.env.SUPABASE_URL;
  const res = await fetch(`${url}/rest/v1/mdshare_media?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: dbHeaders() });
  if (!res.ok) throw new Error(`delete failed for ${id}: ${res.status} ${await res.text()}`);
}

async function main() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY must be set (same as the deployed app).');
  }
  const apply = process.argv.includes('--apply');
  const orphans = await findOrphans();
  console.log(`found ${orphans.length} orphaned (pending, >24h old) media row(s)${apply ? '' : ' (dry run — pass --apply to actually delete)'}`);
  for (const row of orphans) {
    console.log(`  ${row.id}  owner=${row.owner_id}  created=${row.created_at}  path=${row.storage_path}`);
    if (apply) {
      await deleteStorageObject(row.storage_path);
      await deleteRow(row.id);
    }
  }
  if (apply) console.log(`deleted ${orphans.length} row(s) and their storage objects.`);
}

main().catch((e) => { console.error(e.message || e); process.exitCode = 1; });
