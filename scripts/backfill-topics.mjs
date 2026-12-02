#!/usr/bin/env node
// scripts/backfill-topics.mjs — Bookshelf v0 (migration 019, api/_lib/topics.js). Tags existing
// documents that have no mdshare_doc_topics rows yet, through the exact same tagger the publish
// hook uses (tagDocumentForBackfill) — never a second, divergent tagging implementation.
//
// Safety:
//   - DRY RUN BY DEFAULT. Nothing is written to mdshare_doc_topics (or mdshare_topics, beyond
//     reading/seeding the vocabulary) unless --apply is passed.
//   - --budget=N caps how many documents this invocation will call the model for (default 20),
//     so a run's cost is bounded and known before it starts.
//   - Resumable: --state=<path> (default ./backfill-topics-state.json next to this script) records
//     every document id this run (or a previous one) has already resolved -- tagged, found empty,
//     or errored -- written to disk after EACH document, not buffered to the end, so a crash or a
//     Ctrl-C mid-run loses at most the one document in flight, never the ones already done. A
//     second invocation with the same --state skips everything already recorded and only spends
//     budget on what's left.
//   - Requires SUPABASE_URL, SUPABASE_SERVICE_KEY, OPENAI_API_KEY in the environment (same
//     variables the deployed app reads); never printed, never logged, never written to the state
//     file.
//
// Usage:
//   node scripts/backfill-topics.mjs --owner=1 --budget=20                  # dry run, 20 docs
//   node scripts/backfill-topics.mjs --owner=1 --budget=200 --apply         # really tags them
//   node scripts/backfill-topics.mjs --owner=1 --state=/tmp/bf.json --apply # explicit state file
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { scriptPrincipal, selectOwned } from '../api/_lib/tenant.js';
import { tagDocumentForBackfill } from '../api/_lib/topics.js';

const HERE = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const out = { owner: 1, budget: 20, apply: false, state: join(HERE, 'backfill-topics-state.json') };
  for (const a of argv) {
    const m = /^--([a-z]+)(?:=(.*))?$/.exec(a);
    if (!m) continue;
    const [, k, v] = m;
    if (k === 'owner') out.owner = Number.parseInt(v, 10);
    else if (k === 'budget') out.budget = Number.parseInt(v, 10);
    else if (k === 'apply') out.apply = true;
    else if (k === 'state') out.state = v;
  }
  return out;
}

function loadState(path) {
  if (!existsSync(path)) return {};
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; }
}
function saveEntry(path, state, id, entry) {
  state[id] = entry;
  writeFileSync(path, JSON.stringify(state, null, 2));
}

const alive = (r) => !!r && (r.pinned === true || !r.expires_at || new Date(r.expires_at) >= new Date());

async function main(argv = process.argv.slice(2)) {
  const { owner, budget, apply, state: statePath } = parseArgs(argv);
  if (!Number.isInteger(owner) || owner < 1) throw new Error('--owner must be a positive integer');
  if (!Number.isInteger(budget) || budget < 1) throw new Error('--budget must be a positive integer');
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY must be set (same as the deployed app).');
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY must be set.');

  const me = scriptPrincipal(owner);
  const state = loadState(statePath);

  const [docs, links] = await Promise.all([
    selectOwned('mdshare_pastes', me, 'select=id,title,content,created_at,expires_at,pinned&order=created_at.desc&limit=5000'),
    selectOwned('mdshare_doc_topics', me, 'select=doc_id&limit=10000'),
  ]);
  const alreadyTagged = new Set(links.map((l) => l.doc_id));
  const candidates = docs.filter((d) => alive(d) && !alreadyTagged.has(d.id) && !state[d.id]);

  console.log(`mode: ${apply ? 'APPLY (writing)' : 'DRY RUN (nothing written)'}`);
  console.log(`owner ${owner}: ${docs.length} alive documents, ${alreadyTagged.size} already tagged, ${Object.keys(state).length} already in state, ${candidates.length} candidates, budget ${budget}.`);

  const batch = candidates.slice(0, budget);
  let tagged = 0, empty = 0, errors = 0;
  for (const doc of batch) {
    try {
      const r = await tagDocumentForBackfill(me, doc.id, { title: doc.title, markdown: doc.content }, { dryRun: !apply });
      if (r.entries.length) { tagged++; console.log(`  ✓ ${doc.id}  ${(doc.title || 'Untitled').slice(0, 50)}  -> ${r.entries.map((e) => e.slug).join(', ')}  [${r.model}]`); }
      else { empty++; console.log(`  · ${doc.id}  ${(doc.title || 'Untitled').slice(0, 50)}  -> (no confident topic)  [${r.model}]`); }
      saveEntry(statePath, state, doc.id, { status: r.entries.length ? 'tagged' : 'empty', topics: r.entries.map((e) => e.slug), model: r.model, applied: apply, at: new Date().toISOString() });
    } catch (e) {
      errors++;
      console.log(`  ✗ ${doc.id}  ${(doc.title || 'Untitled').slice(0, 50)}  -> error: ${e.message}`);
      saveEntry(statePath, state, doc.id, { status: 'error', error: e.message, at: new Date().toISOString() });
    }
  }

  const remaining = candidates.length - batch.length;
  console.log(`\nDone this run: ${batch.length} processed (${tagged} tagged, ${empty} no confident topic, ${errors} errors). ${remaining} candidates still untouched (raise --budget or run again).`);
  console.log(`State file: ${statePath}`);
  if (!apply) console.log('This was a DRY RUN: nothing was written to mdshare_doc_topics. Re-run with --apply to write.');
}

export { main, parseArgs };
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
