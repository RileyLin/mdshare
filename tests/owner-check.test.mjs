// The release check's G1 owner probe (ownerlessTables) failed on production on 2026-12-10:
// it selected `id`, and mdshare_oauth_codes (PK code_hash) has no `id` column, so PostgREST
// answered 400 and the release rolled back. The fake DB accepts any column, so pin both halves:
// the probe selects owner_id only, and every owned table really has an owner_id column.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
const { OWNED_TABLES } = await import('../api/_lib/tenant.js');

const root = new URL('..', import.meta.url);
const tenantSrc = readFileSync(fileURLToPath(new URL('api/_lib/tenant.js', root)), 'utf8');
const migDir = fileURLToPath(new URL('migrations/', root));
const sql = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(migDir + f, 'utf8')).join('\n');

test('the owner probe selects only owner_id, never a primary key that some tables lack', () => {
  const body = tenantSrc.slice(tenantSrc.indexOf('export async function ownerlessTables'));
  const fn = body.slice(0, body.indexOf('\n}\n'));
  assert.match(fn, /select=owner_id&owner_id=is\.null&limit=1/);
  assert.doesNotMatch(fn, /select=\$\{|select=id|select=doc_id/);
});

test('every owned table has an owner_id column in the migrations', () => {
  for (const t of OWNED_TABLES) {
    const create = new RegExp(`CREATE TABLE[^;]*?\\b${t}\\s*\\(([\\s\\S]*?)\\n\\);`, 'i').exec(sql);
    const inCreate = create && /\bowner_id\b/.test(create[1]);
    const added = new RegExp(`ALTER TABLE[^;]*\\b${t}\\b[^;]*ADD COLUMN[^;]*\\bowner_id\\b`, 'i').test(sql);
    assert.ok(inCreate || added, `${t} has no owner_id column in migrations/`);
  }
});
