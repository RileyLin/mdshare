#!/usr/bin/env node
// scripts/seed-rules.mjs — one-shot import of Riley's confirmed rulebook (rulebook/RULEBOOK.md,
// 13 rules approved via question cards on 2026-12-03) into mdshare_rules (migration 027), as
// `status: 'active'` rows with no `source_question_key` (they were approved through the OLD,
// pre-table mechanism — a question card on a plain document, not this feature's own proposal
// flow; applyRuleAnswers() in api/_lib/rules.js never touches a row with no
// source_question_key, so a seeded row can never be re-decided by a stray later answer).
//
// DRY-RUN BY DEFAULT (prints what would be written, writes nothing): the task's own instruction.
// `--apply` actually writes, through tenant.js's scriptPrincipal() (the same narrow,
// SUPABASE_SERVICE_KEY-gated door scripts/backfill-topics.mjs already uses — a script runs as a
// trusted operator, never as a request). NEVER run this against production; the parent task
// applies it for real, against whichever database SUPABASE_URL/SUPABASE_SERVICE_KEY in this
// process's environment point at — that is the operator's own responsibility, same as every
// other script here, not something this file can safely detect for itself.
//
// Usage:
//   node scripts/seed-rules.mjs                         # dry run against the default rulebook path
//   node scripts/seed-rules.mjs --file <path>            # dry run against a different file
//   node scripts/seed-rules.mjs --apply --owner 1        # actually write, for user <owner>
import { readFileSync } from 'node:fs';

// The workspace-level source of truth (outside this git repo — the rulebook is a cross-project
// planning artifact, not application content). Overridable with --file for a test or a future
// rulebook at a different path.
export const DEFAULT_RULEBOOK_PATH = '/home/node/.openclaw/workspace/projects/mdshare/rulebook/RULEBOOK.md';

// ---------- Parsing ----------
// Each rule is one numbered list item: "<n>. <text, possibly containing its own parens>
// (q-<hex>, fb_<id>[, fb_<id>...][; origin ...])". The trailing group is matched by its literal
// `(q-` prefix specifically (not "the last parens on the line"), so a rule whose own text
// contains an earlier, unrelated parenthetical (rule 7: "(grace not gratitude, ...)") still
// parses correctly — only a group that actually starts with `q-` can ever be mistaken for the
// citation.
const RULE_LINE_RE = /^(\d+)\.\s+([\s\S]*?)\s*\((q-[0-9a-f-]+),\s*((?:fb_[\w-]+(?:,\s*)?)+)(?:;\s*[^)]*)?\)\s*$/;

// Which markdown section (by its exact heading text in RULEBOOK.md) each numbered item falls
// under decides `sync` ONLY — exactly the task's own instruction ("process rules sync=false;
// writing and communication rules sync=true"). `category` within the synced section is this
// script's own per-rule judgment call (the rulebook heading groups "Writing & communication"
// together; the table needs one of the four enum values per row) — see RULE_META below.
const SECTION_RE = /^## (.+)$/;

/** Parse RULEBOOK.md's text into { number, text, qid, fbIds }[], one per numbered rule, tagged
 * with which top-level section it was found under. Never throws: a line that doesn't match the
 * numbered-rule shape is simply not a rule (section headers, blank lines, the file's own intro
 * prose above the first "## " heading). */
export function parseRulebook(markdown) {
  const lines = String(markdown || '').split(/\r?\n/);
  const out = [];
  let section = null;
  for (const raw of lines) {
    const sm = SECTION_RE.exec(raw.trim());
    if (sm) { section = sm[1].trim(); continue; }
    const m = RULE_LINE_RE.exec(raw.trim());
    if (!m) continue;
    const fbIds = m[4].split(',').map((s) => s.trim()).filter(Boolean);
    out.push({ number: Number(m[1]), text: m[2].trim(), qid: m[3], fbIds, section });
  }
  return out;
}

// Per-rule category + scope — a judgment call, same posture as api/_lib/rules.js's own
// categoryForLabel()/LABEL_CATEGORY map: documented here, in one place, rather than guessed from
// free text at import time. `sync` is NEVER listed here directly — it is always
// syncForCategory(category), so a transcription mistake here can at worst pick the wrong
// CATEGORY, never contradict Riley's own writing/communication-syncs, process-doesn't rule.
// Keyed by the rule's own number in RULEBOOK.md (2026-12-03 version, 13 rules); a future
// rulebook revision with a different rule count/order needs this table updated alongside it —
// `node scripts/seed-rules.mjs` (dry run) immediately shows any rule number this table doesn't
// cover, rather than silently guessing.
export const RULE_META = {
  1: { category: 'communication', scope: 'global' }, // send the link, not the full text in chat
  2: { category: 'communication', scope: 'doc_type:conversation-prep' }, // open questions, not assertions
  3: { category: 'writing', scope: 'global' }, // one concrete example with numbers first
  4: { category: 'writing', scope: 'global' }, // analogy -> where it breaks -> trade-offs
  5: { category: 'writing', scope: 'global' }, // full name + plain explanation on first acronym use
  6: { category: 'communication', scope: 'doc_type:job-search' }, // reply in Chinese by default
  7: { category: 'communication', scope: 'global' }, // confident-peer tone drafting Slack/email
  8: { category: 'writing', scope: 'global' }, // reads like a real person wrote it
  9: { category: 'communication', scope: 'global' }, // one clear pick, not a comparison table
  10: { category: 'process', scope: 'global' }, // look up contacts live, never from memory
  11: { category: 'process', scope: 'global' }, // competitors: mechanics teardown first
  12: { category: 'process', scope: 'global' }, // verify live before saying "fixed"
  13: { category: 'process', scope: 'global' }, // calibrate risk to real life
};

const RULE_TEXT_MAX = 2000;

/** Turn parsed rulebook rows into the exact rows this script would insert into mdshare_rules —
 * pure (no import of api/_lib/rules.js at module scope, so a dry run needs no
 * MDSHARE_HMAC_SECRET/SUPABASE_SERVICE_KEY at all -- tenant.js/session.js throw at IMPORT time
 * without one; a static top-level import of rules.js would force that even for `--file` alone).
 * `ruleCategories`/`syncForCategory`/`isValidRuleScope` are api/_lib/rules.js's OWN exports,
 * passed in by the caller (main(), below, via a dynamic import) rather than duplicated here --
 * "SAME ENGINE, NO DUPLICATES": this script's only opinion is RULE_META's per-rule category/
 * scope; which categories sync, and what a valid scope string looks like, come from the one
 * place that also enforces them when a rule is later read by an agent. Tests pass the real
 * functions in directly (they already import rules.js themselves). Rows with no RULE_META entry
 * are reported separately (`skipped`) instead of guessed at. */
export function buildSeedRows(parsed, { ownerId = 1, ruleCategories, syncForCategory, isValidRuleScope } = {}) {
  const rows = [];
  const skipped = [];
  for (const r of parsed) {
    const meta = RULE_META[r.number];
    if (!meta || !ruleCategories.includes(meta.category) || !isValidRuleScope(meta.scope)) {
      skipped.push({ number: r.number, reason: 'no valid RULE_META entry for this rule number' });
      continue;
    }
    rows.push({
      id: `rule_seed_${r.qid.replace(/^q-/, '')}`,
      owner_id: ownerId,
      text: r.text.slice(0, RULE_TEXT_MAX),
      category: meta.category,
      scope: meta.scope,
      sync_to_agents: syncForCategory(meta.category),
      status: 'active',
      source_feedback_ids: r.fbIds,
      source_question_key: null, // approved through the pre-table mechanism, not a proposal card
      approved_at: '2026-12-03T12:24:00.000Z', // the task's own record of when Riley confirmed it
    });
  }
  return { rows, skipped };
}

// ---------- CLI ----------
function parseArgs(argv) {
  const out = { apply: false, file: DEFAULT_RULEBOOK_PATH, owner: 1 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--apply') out.apply = true;
    else if (argv[i] === '--file') out.file = argv[++i];
    else if (argv[i] === '--owner') out.owner = Number(argv[++i]);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let markdown;
  try {
    markdown = readFileSync(args.file, 'utf8');
  } catch (e) {
    console.error(`seed-rules: could not read ${args.file}: ${e.message}`);
    process.exitCode = 1;
    return;
  }
  const parsed = parseRulebook(markdown);
  // A dummy fallback is enough for a DRY run (parse + validate only); --apply needs a real
  // SUPABASE_SERVICE_KEY anyway (tenant.js's own request() throws without it), same posture
  // scripts/check-invariants.mjs's contract-generated-in-sync check already uses for a
  // subprocess that never touches a database.
  process.env.MDSHARE_HMAC_SECRET ||= process.env.SUPABASE_SERVICE_KEY || 'seed-rules-dry-run-dummy-secret';
  const rulesLib = await import('../api/_lib/rules.js');
  const { rows, skipped } = buildSeedRows(parsed, { ownerId: args.owner, ruleCategories: rulesLib.RULE_CATEGORIES, syncForCategory: rulesLib.syncForCategory, isValidRuleScope: rulesLib.isValidRuleScope });
  console.log(`seed-rules: parsed ${parsed.length} rule(s) from ${args.file}`);
  for (const row of rows) console.log(`  [${row.category}${row.sync_to_agents ? '/sync' : ''}] ${row.scope.padEnd(28)} ${row.text.slice(0, 70)}${row.text.length > 70 ? '…' : ''}`);
  for (const s of skipped) console.log(`  SKIPPED rule #${s.number}: ${s.reason}`);
  if (rows.length !== 13) console.log(`seed-rules: WARNING -- expected 13 rules (RULEBOOK.md v1), got ${rows.length}. Review before --apply.`);

  if (!args.apply) {
    console.log('\nDry run only -- nothing written. Re-run with --apply --owner <id> to write (never against production; the parent applies it for real).');
    return;
  }
  // Lazy imports: tenant.js throws at import time without MDSHARE_HMAC_SECRET/
  // SUPABASE_SERVICE_KEY set (session.js's module-load check) -- importing it only once --apply
  // is actually requested keeps a dry run runnable with no environment configured at all.
  const { scriptPrincipal, selectOwned, insertOwned } = await import('../api/_lib/tenant.js');
  const me = scriptPrincipal(args.owner);
  let written = 0;
  let skippedExisting = 0;
  for (const row of rows) {
    const existing = await selectOwned('mdshare_rules', me, `id=eq.${encodeURIComponent(row.id)}&select=id`);
    if (existing.length) { skippedExisting += 1; continue; } // idempotent re-run
    await insertOwned('mdshare_rules', me, row);
    written += 1;
  }
  console.log(`seed-rules: wrote ${written} rule(s), skipped ${skippedExisting} already-seeded row(s).`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e); process.exitCode = 1; });
}
