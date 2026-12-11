// Proves each invariant in scripts/check-invariants.mjs actually fires: copy the repo to a temp
// dir, break exactly one invariant, and expect that check (and only a failure) to be reported.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, appendFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// A git hook (e.g. pre-push) exports GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE. Inheriting them makes
// `git -C <tmpdir>` operate on the REAL repository, so a scratch repo's commits land on the branch
// being pushed. Always strip the repo-locating variables before running git in a scratch dir.
for (const k of Object.keys(process.env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PREFIX|NAMESPACE|CEILING_DIRECTORIES)$/.test(k)) delete process.env[k]; // also for scripts this test calls
function cleanGitEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PREFIX|NAMESPACE|CEILING_DIRECTORIES)$/.test(k)) delete env[k];
  return env;
}


const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts', 'check-invariants.mjs');

function copyRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-inv-'));
  for (const p of ['api', 'migrations', 'scripts', 'vercel.json', 'CLAUDE.md', 'README.md', 'public/enter.html', 'LICENSE', 'package.json', 'docs/third-party']) {
    cpSync(join(ROOT, p), join(dir, p), { recursive: true });
  }
  // mcp/ (L8, adversarial review 2026-12-02: check-invariants.mjs's mcp-pack-complete check
  // reads mcp/package.json and checks mcp/README.md's existence) -- node_modules and dist/ are
  // generated/gitignored and irrelevant to that check, so skip them to keep the copy small.
  cpSync(join(ROOT, 'mcp'), join(dir, 'mcp'), { recursive: true, filter: (src) => !/[\\/](node_modules|dist)(?:[\\/]|$)/.test(src) });
  // motion-island-safe (motion-block-2026-12-10): the island sources, its manifest and the one file allowed to load it.
  cpSync(join(ROOT, 'motion-island'), join(dir, 'motion-island'), { recursive: true, filter: (src) => !/[\\/]node_modules(?:[\\/]|$)/.test(src) });
  mkdirSync(join(dir, 'public', 'assets'), { recursive: true }); mkdirSync(join(dir, 'public', 'vendor'), { recursive: true });
  cpSync(join(ROOT, 'public/assets/blocks.js'), join(dir, 'public/assets/blocks.js'));
  cpSync(join(ROOT, 'public/vendor/motion-island.manifest.json'), join(dir, 'public/vendor/motion-island.manifest.json'));
  return dir;
}

function run(dir) {
  const r = spawnSync(process.execPath, [SCRIPT, '--root', dir], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

function edit(dir, file, fn) {
  const p = join(dir, file);
  writeFileSync(p, fn(readFileSync(p, 'utf8')));
}

test('baseline copy passes every invariant', () => {
  const dir = copyRepo();
  try {
    const r = run(dir);
    assert.equal(r.code, 0, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const mutations = {
  'function-cap': (d) => {
    // Add however many functions it takes to reach 13 (the cap is 12).
    const have = readdirSync(join(d, 'api')).filter((f) => f.endsWith('.js')).length;
    for (let i = have; i < 13; i++) writeFileSync(join(d, 'api', `extra${i}.js`), 'export default () => {};\n');
  },
  rewrites: (d) => edit(d, 'vercel.json', (s) => {
    const v = JSON.parse(s); v.rewrites.push({ ...v.rewrites[0] }, { source: '/x/:id', destination: '/api/missing?id=:id' });
    return JSON.stringify(v);
  }),
  'migrations-additive': (d) => writeFileSync(join(d, 'migrations', '999_backfill.sql'), 'UPDATE mdshare_pastes SET is_public = false;\n'),
  'private-by-default': (d) => edit(d, 'api/share.js', (s) => s.replace('is_public: false, created_by_token', 'is_public: body.is_public === true, created_by_token')),
  'content-route-gating': (d) => edit(d, 'api/render.js', (s) => s.replace('setPrivacyHeaders(res);', '')),
  'postgrest-id-encoding': (d) => appendFileSync(join(d, 'api', 'pin.js'), '\nconst bad = (id) => `${process.env.SUPABASE_URL}/rest/v1/x?id=eq.${id}`;\n'),
  'archify-sandbox': (d) => edit(d, 'api/archify-render.js', (s) => s.replace('sandbox="allow-scripts"', 'sandbox="allow-scripts allow-same-origin"')),
  'timers-unref': (d) => edit(d, 'api/share.js', (s) => s.replace('rateLimitCleanup.unref?.();', '')),
  'no-secrets': (d) => appendFileSync(join(d, 'api', 'pin.js'), `\n// ${'ghp_'}${'a'.repeat(36)}\n`),
  'error-reporting': (d) => edit(d, 'api/render.js', (s) => s.replace("export default withErrors('render', handler);", 'export default handler;')),
  'no-redacted-placeholders': (d) => appendFileSync(join(d, 'api', 'pin.js'), '\n// key: ' + '*'.repeat(3) + '\n'),
  'root-markdown': (d) => writeFileSync(join(d, 'NEW-PLAN.md'), '# plan\n'),
  'claude-md-size': (d) => appendFileSync(join(d, 'CLAUDE.md'), 'more prose\n'.repeat(100)),
  // Reading loop (2026-11-25).
  'activity-actions-auth': (d) => edit(d, 'api/doc.js', (s) => s.replace("auth: 'owner|activity:write', httpMethod: 'POST',", "httpMethod: 'POST',")),
  'activity-writes-allowlist': (d) => edit(d, 'api/_lib/activity.js', (s) => s.replace("export const ACTIVITY_TABLES = ['mdshare_reads', 'mdshare_feedback', 'mdshare_quiz_results'];", "export const ACTIVITY_TABLES = ['mdshare_reads', 'mdshare_feedback', 'mdshare_quiz_results', 'mdshare_pastes'];")),
  'version-parent-gated': (d) => edit(d, 'api/_lib/activity.js', (s) => s.replace("if (!row) return { ok: false };\n  if (me.via === 'cookie') return { ok: true, row };\n  if (agentAuth", "if (!row) return { ok: false };\n  if (row.is_public === true) return { ok: true, row };\n  if (me.via === 'cookie') return { ok: true, row };\n  if (agentAuth")),
  'loop-owner-only': (d) => edit(d, 'api/_lib/diagram-page.js', (s) => s.replace("${scripts(['marked', 'purify', 'hljs', 'contract', 'qblocks', 'render', 'app'])}", "${scripts(['marked', 'purify', 'hljs', 'contract', 'qblocks', 'render', 'app', 'loop'])}")),
  'publish-checks': (d) => edit(d, 'api/share.js', (s) => s.replace(', checks: lintMarkdown(markdown) }', ' }')),
  'version-reads-constant': (d) => edit(d, 'api/_lib/activity.js', (s) => s.replace("  const mine = versionNoOf(row);", "  const mine = versionNoOf(row);\n  for (let cur = row && row.parent_id, k = 0; cur && k < 20; k++) cur = (await selectOwned('mdshare_pastes', rowOwner(row), `id=eq.${encodeURIComponent(cur)}&select=parent_id`))[0]?.parent_id;")),
  // Search + agent access (2026-11-26).
  'search-no-filter-injection': (d) => edit(d, 'api/_lib/search.js', (s) => s.replace('`${process.env.SUPABASE_URL}/rest/v1/rpc/mdshare_search_owned`', '`${process.env.SUPABASE_URL}/rest/v1/mdshare_pastes?or=(title.ilike.*${encodeURIComponent(q)}*,content.ilike.*${encodeURIComponent(q)}*)`')),
  'markdown-route-gating': (d) => edit(d, 'api/_lib/raw.js', (s) => s.replace('if (!row || !isVisible(row, req, res, { agentOwns })) {', 'if (!row || !(row.is_public === true || agentOwns)) {')),
  'agent-auth-hints': (d) => edit(d, 'api/doc.js', (s) => s.replace("return authHint(req, res, { error: 'Invalid or expired token', hint: HINTS.invalid, scope });", "return res.status(401).json({ error: 'Invalid or expired token' });")),
};

// More ways to break the 2026-11-26 rules; each must be caught by the named check.
const extraMutations = [
  ['migrations-additive', 'a table UPDATE hidden after an upsert clause on the same line', (d) => writeFileSync(join(d, 'migrations', '997_upsert_then_update.sql'), 'INSERT INTO t VALUES (1) ON CONFLICT DO NOTHING; UPDATE mdshare_pastes SET pinned = true;\n')],
  ['migrations-additive', 'a lower-case table update', (d) => writeFileSync(join(d, 'migrations', '996_lower.sql'), 'update mdshare_users set disabled = true;\n')],
  ['migrations-additive', 'a migration replaces a function body', (d) => writeFileSync(join(d, 'migrations', '998_replace.sql'), 'CREATE OR REPLACE FUNCTION public.mdshare_search(q text) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\n')],
  ['search-no-filter-injection', 'the search action passes raw query.q', (d) => edit(d, 'api/doc.js', (s) => s.replace('const r = await searchDocs(me, v.value);', 'const r = await searchDocs(me, { ...v.value, q: query.q });'))],
  ['search-no-filter-injection', 'api/doc.js builds an ilike filter', (d) => edit(d, 'api/doc.js', (s) => s.replace('const r = await searchDocs(me, v.value);', 'const r = await searchDocs(me, v.value); const f = `title=ilike.*${encodeURIComponent(v.value.q)}*`; void f;'))],
  ['search-no-filter-injection', 'search makes a second database call', (d) => edit(d, 'api/_lib/search.js', (s) => s.replace('  if (!Array.isArray(rows)) return { dbError: true };', '  if (!Array.isArray(rows)) return { dbError: true };\n  await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/mdshare_search`, { method: \'POST\' });'))],
  ['search-no-filter-injection', 'search is reachable without documents:read', (d) => edit(d, 'api/doc.js', (s) => s.replace("  search: {\n    auth: 'owner|documents:read',", "  search: {\n    auth: 'owner|documents:write',"))],
  ['markdown-route-gating', '/v serves Markdown itself', (d) => edit(d, 'api/render.js', (s) => s.replace("  if (wantsMarkdown(req, res)) return sendRawMarkdown(req, res, { contentType: 'text/markdown; charset=utf-8' });", "  if (req.headers.authorization) { const { row: r0 } = await getRow('mdshare_pastes', id, 'content'); res.setHeader('Content-Type', 'text/markdown; charset=utf-8'); return res.send(r0.content); }"))],
  ['markdown-route-gating', '/raw stops using the shared read path', (d) => edit(d, 'api/share.js', (s) => s.replace("  if (req.method === 'GET') return sendRawMarkdown(req, res);", "  if (req.method === 'GET') return res.status(200).send('');"))],
  ['markdown-route-gating', 'an invalid Bearer falls back to the public check', (d) => edit(d, 'api/_lib/raw.js', (s) => s.replace("  if (agentAuth.present && !agentAuth.valid) return authHint(req, res, { error: 'Invalid or expired token', hint: HINTS.invalid });\n", ''))],
  // A misplaced key may only change the hint on a refused request (adversarial review 2026-11-26).
  ['agent-auth-hints', '/raw refuses a misplaced key before the visibility check', (d) => edit(d, 'api/_lib/raw.js', (s) => s.replace('  // A present-but-invalid Bearer', "  if (apiKeyMisuse(req)) return authHint(req, res, { error: 'Unsupported credential', hint: HINTS.misplaced });\n  // A present-but-invalid Bearer"))],
  ['agent-auth-hints', '/v treats a stray ?token= as an agent request', (d) => edit(d, 'api/_lib/raw.js', (s) => s.replace('  if (parseBearer(req)) return true;\n', '  if (parseBearer(req) || apiKeyMisuse(req)) return true;\n'))],
  ['agent-auth-hints', 'api/doc.js refuses a misplaced key before the owner check', (d) => edit(d, 'api/doc.js', (s) => s.replace('  const agentAuth = await resolveAgentToken(req);\n', "  if (refusalHint(req, null)) return authHint(req, res, { error: 'Unsupported credential', hint: HINTS.missing, scope });\n  const agentAuth = await resolveAgentToken(req);\n"))],
  ['agent-auth-hints', '/raw consults the misplaced-key hint before the row lookup', (d) => edit(d, 'api/_lib/raw.js', (s) => s.replace('  // A present-but-invalid Bearer', '  const early = refusalHint(req, null); void early;\n  // A present-but-invalid Bearer'))],
  // Every GET action is rate-limited (search: ADV-A; collection and the rest: ADV-B, 2026-11-26).
  ['doc-reads-rate-limited', 'the handler stops checking the limit', (d) => edit(d, 'api/doc.js', (s) => s.replace('    if (!rate.allowed) {', '    if (false) {'))],
  ['doc-reads-rate-limited', 'only search is limited', (d) => edit(d, 'api/doc.js', (s) => s.replace("  if (req.method === 'GET') {\n    const rate", "  if (req.method === 'GET' && name === 'search') {\n    const rate"))],
  ['doc-reads-rate-limited', 'the collection action loses its limiter', (d) => edit(d, 'api/doc.js', (s) => s.replace(", rate: readLimiter('collection lookups')", ''))],
  ['doc-reads-rate-limited', 'a new GET action has no limiter', (d) => edit(d, 'api/doc.js', (s) => s.replace('const ACTIONS = {\n', "const ACTIONS = {\n  stats: {\n    auth: 'owner|documents:read', httpMethod: 'GET',\n    async run() { return [200, {}]; },\n  },\n"))],
  ['doc-reads-rate-limited', 'two actions share one allowance', (d) => edit(d, 'api/doc.js', (s) => s.replace("rate: readLimiter('version lookups')", "rate: readLimiter('searches')"))],
  ['doc-reads-rate-limited', 'the limit is checked after the query runs', (d) => edit(d, 'api/doc.js', (s) => {
    const start = s.indexOf("  if (req.method === 'GET') {\n    const rate");
    const end = s.indexOf('  const [status, payload] = await action.run(');
    const block = s.slice(start, end);
    const after = s.indexOf('\n', end) + 1;
    return s.slice(0, start) + s.slice(end, after) + block + s.slice(after);
  })],
  ['doc-reads-rate-limited', 'refused requests are counted', (d) => edit(d, 'api/doc.js', (s) => {
    const start = s.indexOf("  if (req.method === 'GET') {\n    const rate");
    const end = s.indexOf('  const [status, payload] = await action.run(');
    const block = s.slice(start, end);
    const gate = s.indexOf('  if (!allowed(auth, req, res, agentAuth)) {');
    return s.slice(0, gate) + block + s.slice(gate, start) + s.slice(end);
  })],
  ['doc-reads-rate-limited', 'a limiter call moves back inside run()', (d) => edit(d, 'api/doc.js', (s) => s.replace('      const r = await searchDocs(me, v.value);', "      const extra = rateLimiter({ limit: 1000, windowMs: 1000 }); void extra;\n      const r = await searchDocs(me, v.value);"))],
  ['agent-auth-hints', 'authHint stops sending WWW-Authenticate', (d) => edit(d, 'api/_lib/raw.js', (s) => s.replace("  res.setHeader('WWW-Authenticate', `Bearer realm=\"mdshare\"${scope ? `, scope=\"${scope}\"` : ''}`);\n", ''))],
];
for (const [id, label, mutate] of extraMutations) {
  test(`invariant "${id}" fails when ${label}`, () => {
    const dir = copyRepo();
    try {
      const before = readFileSync(join(dir, 'api', 'doc.js'), 'utf8') + readFileSync(join(dir, 'api', '_lib', 'raw.js'), 'utf8') + readFileSync(join(dir, 'api', '_lib', 'search.js'), 'utf8') + readFileSync(join(dir, 'api', 'render.js'), 'utf8') + readFileSync(join(dir, 'api', 'share.js'), 'utf8');
      mutate(dir);
      const after = readFileSync(join(dir, 'api', 'doc.js'), 'utf8') + readFileSync(join(dir, 'api', '_lib', 'raw.js'), 'utf8') + readFileSync(join(dir, 'api', '_lib', 'search.js'), 'utf8') + readFileSync(join(dir, 'api', 'render.js'), 'utf8') + readFileSync(join(dir, 'api', 'share.js'), 'utf8');
      if (!/migrations/.test(id)) assert.notEqual(after, before, 'the mutation applied');
      const r = run(dir);
      assert.equal(r.code, 1, `expected failure for ${id} (${label})\n${r.out}`);
      assert.match(r.out, new RegExp(`✗ ${id.replace(/[-]/g, '\\-')} `), r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// Hint links never echo the Host header (adversarial review 2026-11-26).
const originMutations = [
  ['authHint links with baseUrl()', 'api/_lib/raw.js', (s) => s.replace('return res.status(status).json({ error, hint, guide: guideUrl(req) });', 'return res.status(status).json({ error, hint, guide: `${baseUrl(req)}/llms.txt` });')],
  ['siteOrigin echoes any Host', 'api/_lib/content.js', (s) => s.replace('return LOOPBACK_HOST.test(host) ? `http://${host}` : SITE_ORIGIN;', 'return host ? `https://${host}` : SITE_ORIGIN;')],
  ['a guide link is built from the Host header', 'api/share.js', (s) => s.replace("guide: guideUrl(req) });", "guide: `https://${req.headers.host}/llms.txt` });")],
];
for (const [label, file, fn] of originMutations) {
  test(`invariant "guide-link-origin" fails when ${label}`, () => {
    const dir = copyRepo();
    try {
      const before = readFileSync(join(dir, file), 'utf8');
      edit(dir, file, fn);
      assert.notEqual(readFileSync(join(dir, file), 'utf8'), before, 'the mutation applied');
      const r = run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /✗ guide-link-origin /, r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// Translations and collections (2026-11-26, migration 012): each mutation must be caught by the named check.
const batchBMutations = [
  ['translation-gated', 'share.js links a translation without canLinkTranslation', 'api/share.js', (s) => s.replace('      const t = await canLinkTranslation(body.translation_of, req, res, agentAuth);', "      const t = { ok: true, row: { id: body.translation_of } };")],
  ['translation-gated', 'share.js stores translation_of from the request body', 'api/share.js', (s) => s.replace('      translationOf = translationFields(t.row).translation_of;', '      translationOf = body.translation_of;')],
  ['translation-gated', 'a reader sees a private translation', 'api/_lib/activity.js', (s) => s.replace('.filter((r) => r.id !== root && r.root_id !== root && (owner || r.is_public === true))', '.filter((r) => r.id !== root && r.root_id !== root)')],
  ['translation-gated', 'the translation action skips canLinkTranslation', 'api/doc.js', (s) => s.replace('        const t = await canLinkTranslation(body.translation_of, req, res, agentAuth);', "        const t = { ok: true, row: { id: body.translation_of, lang: null } };")],
  // ADV-B finding 2: a token links only a pair it created; documents:read is not enough.
  ['translation-gated', 'share.js goes back to canUseParent (documents:read links anything)', 'api/share.js', (s) => s.replace('      const t = await canLinkTranslation(body.translation_of, req, res, agentAuth);', '      const t = await canUseParent(body.translation_of, req, res, agentAuth);')],
  ['translation-gated', 'the translation action goes back to canUseParent', 'api/doc.js', (s) => s.replace('        const t = await canLinkTranslation(body.translation_of, req, res, agentAuth);', '        const t = await canUseParent(body.translation_of, req, res, agentAuth);')],
  ['translation-gated', 'canLinkTranslation lets documents:read link to any document', 'api/_lib/activity.js', (s) => s.replace('  if (!mine(row)) return { ok: false };', "  if (!mine(row) && !hasScope(agentAuth, 'documents:read')) return { ok: false };")],
  ['translation-gated', 'canLinkTranslation grants a public target', 'api/_lib/activity.js', (s) => s.replace('  if (!mine(row)) return { ok: false };', '  if (!mine(row) && row.is_public !== true) return { ok: false };')],
  ['translation-gated', 'canLinkTranslation stops checking who created the group', 'api/_lib/activity.js', (s) => s.replace('  return mine(g.row) ? { ok: true, row } : { ok: false };', '  return g.row ? { ok: true, row } : { ok: false };')],
  ['translation-gated', 'canLinkTranslation skips the group lookup', 'api/_lib/activity.js', (s) => s.replace('  if (group === row.id) return { ok: true, row };', '  return { ok: true, row };')],
  // ADV-B finding 3: the self/circular-link guard is part of the invariant, not just a unit test.
  ['translation-gated', 'the translation action drops the self/circular-link guard', 'api/doc.js', (s) => s.replace("        if ((t.row.root_id || t.row.id) === own || link === own) return [400, { error: 'translation_of is this document or already its translation; link the translation to the original instead' }];\n", '')],
  ['translation-gated', 'the translation action only checks its own family, not the circular link', 'api/doc.js', (s) => s.replace('if ((t.row.root_id || t.row.id) === own || link === own) return [400,', 'if ((t.row.root_id || t.row.id) === own) return [400,')],
  ['translation-gated', 'the guard moves after the write', 'api/doc.js', (s) => s.replace("        if ((t.row.root_id || t.row.id) === own || link === own) return [400, { error: 'translation_of is this document or already its translation; link the translation to the original instead' }];\n", '').replace('      return w.dbError ? [503, { error: \'Temporarily unavailable\' }] : [200, { ok: true, id: e.row.id, ...patch,', "      if ((t.row.root_id || t.row.id) === own || link === own) return [400, {}];\n      return w.dbError ? [503, { error: 'Temporarily unavailable' }] : [200, { ok: true, id: e.row.id, ...patch,")],
  ['translation-gated', 'share.js drops the own-family guard', 'api/share.js', (s) => s.replace("      if (version.root_id && (t.row.root_id || t.row.id) === version.root_id) return res.status(400).json({ error: 'translation_of is a version of this same document; use parent for a revision' });\n", '')],
  ['translation-gated', 'the translation action stores the body value', 'api/doc.js', (s) => s.replace('        patch.translation_of = link;', '        patch.translation_of = body.translation_of;')],
  ['version-parent-gated', 'canUseParent grants access to a public target', 'api/_lib/activity.js', (s) => s.replace("  if (me.via === 'cookie') return { ok: true, row };\n  if (agentAuth", "  if (row.is_public === true || me.via === 'cookie') return { ok: true, row };\n  if (agentAuth")],
  ['collection-owner-only', 'the collection page queries before the owner gate', 'api/_lib/collection-page.js', (s) => s.replace("  res.setHeader('Vary', 'Authorization, Cookie');\n", "  res.setHeader('Vary', 'Authorization, Cookie');\n  const early = await listCollections(); void early;\n")],
  ['collection-owner-only', 'the collection page validates the slug before the gate', 'api/_lib/collection-page.js', (s) => s.replace("  res.setHeader('Vary', 'Authorization, Cookie');\n", "  res.setHeader('Vary', 'Authorization, Cookie');\n  if (req.query.slug && !parseCollection(req.query.slug)) return res.status(404).send(notFoundPage('collection'));\n")],
  ['collection-owner-only', 'the collection page accepts a token', 'api/_lib/collection-page.js', (s) => s.replace('  if (!checkAuthAndRefresh(req, res)) {', '  const agentAuth = await resolveAgentToken(req);\n  if (!checkAuthAndRefresh(req, res) && !agentAuth.valid) {')],
  ['collection-owner-only', 'patchMeta accepts any field', 'api/_lib/collections.js', (s) => s.replace("  if (!keys.length || keys.some((k) => !META_FIELDS.includes(k))) throw new Error(`patchMeta: only ${META_FIELDS.join(', ')} may be changed here`);\n", '')],
  ['collection-owner-only', 'META_FIELDS grows to include is_public', 'api/_lib/collections.js', (s) => s.replace("export const META_FIELDS = ['lang', 'translation_of', 'collection'];", "export const META_FIELDS = ['lang', 'translation_of', 'collection', 'is_public'];")],
  ['collection-owner-only', 'canEditMeta lets any write token edit any row', 'api/_lib/collections.js', (s) => s.replace('if (row && agentAuth && agentAuth.valid && row.created_by_token === agentAuth.id)', "if (row && agentAuth && agentAuth.valid && hasScope(agentAuth, 'documents:write'))")],
  ['collection-owner-only', 'a token edits the whole family, not just its rows', 'api/doc.js', (s) => s.replace('      const w = await patchMeta(me, familyFilter(e.row, e.owner ? null : agentAuth.id), { collection: coll });', '      const w = await patchMeta(me, familyFilter(e.row, null), { collection: coll });')],
  ['collection-owner-only', 'the collection action POST is opened to documents:read', 'api/doc.js', (s) => s.replace("auth: { GET: 'owner|documents:read', POST: 'owner|documents:write,documents:publish' }", "auth: { GET: 'owner|documents:read', POST: 'owner|documents:read' }")],
  ['collection-owner-only', 'the TOC queries once per entry', 'api/_lib/collections.js', (s) => s.replace('    for (const e of entries) {\n', '    for (const e of entries) {\n      e.extra = await selectOwned(\'mdshare_pastes\', me, `id=eq.${encodeURIComponent(e.id)}&select=id`);\n')],
  ['collection-owner-only', 'the /c/:slug rewrite goes elsewhere', 'vercel.json', (s) => s.replace('/api/render?kind=collection&slug=:slug', '/api/pastes?collection=:slug')],
  ['activity-actions-auth', 'a multi-scope auth names a scope that does not exist', 'api/doc.js', (s) => s.replace("auth: 'owner|documents:write,documents:publish', httpMethod: 'POST',", "auth: 'owner|documents:write,documents:everything', httpMethod: 'POST',")],
];
for (const [id, label, file, fn] of batchBMutations) {
  test(`invariant "${id}" fails when ${label}`, () => {
    const dir = copyRepo();
    try {
      const before = readFileSync(join(dir, file), 'utf8');
      edit(dir, file, fn);
      assert.notEqual(readFileSync(join(dir, file), 'utf8'), before, 'the mutation applied');
      const r = run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, new RegExp(`✗ ${id.replace(/[-]/g, '\\-')} `), r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// Multi-user beta (2026-11-27): the three tenant invariants. Each line removes one scope (or adds
// one unscoped path) and must be caught by the named check.
const tenantMutations = [
  ['tenant-scoped', 'the library queries PostgREST directly', 'api/pastes.js', (s) => s.replace("  const me = sessionOwner(req, res);\n", "  const me = sessionOwner(req, res);\n  const raw = await fetch(`${process.env.SUPABASE_URL}/rest/v1/mdshare_pastes?select=id`); void raw;\n")],
  ['tenant-scoped', 'selectOwned drops the owner filter', 'api/_lib/tenant.js', (s) => s.replace("const res = await request(table, `${ownerFilter(me)}${query ? `&${query}` : ''}`);", "const res = await request(table, query || '');")],
  ['tenant-scoped', 'readOwned becomes an unscoped by-id read', 'api/_lib/tenant.js', (s) => s.replace("return byId(table, `${ownerFilter(me)}&`, id, select);", "return byId(table, '', id, select);")],
  ['tenant-scoped', 'a new unscoped export joins UNSCOPED', 'api/_lib/tenant.js', (s) => s.replace("'findGrantByRefresh', 'findOAuthCode', 'imageSpendSince'];", "'findGrantByRefresh', 'findOAuthCode', 'imageSpendSince', 'allPastes'];\nexport async function allPastes() { return rowsOf(await request('mdshare_pastes', 'select=id')); }")],
  ['tenant-scoped', 'a new export queries without the owner filter', 'api/_lib/tenant.js', (s) => s + "\nexport async function everyFeedback() {\n  return rowsOf(await request('mdshare_feedback', 'select=*'));\n}\n"],
  ['tenant-scoped', 'ownerFilter stops encoding / scoping', 'api/_lib/tenant.js', (s) => s.replace('return `owner_id=eq.${encodeURIComponent(uidOf(me))}`;', 'return `owner_id=not.is.null`;')],
  ['tenant-scoped', 'the anonymous-create principal becomes readable', 'api/_lib/tenant.js', (s) => s.replace(" && me.via !== 'anonymous-create'", '')],
  ['tenant-scoped', 'isVisible goes back to "any signed-in user sees everything"', 'api/_lib/access.js', (s) => s.replace('if (owns(sessionOwner(req, res), row)) return true;', 'if (sessionOwner(req, res)) return true;')],
  ['tenant-scoped', 'tokenCanRead stops checking the token\'s user', 'api/_lib/access.js', (s) => s.replace('  if (!owns(tokenOwner(agentAuth), row)) return false;\n', '')],
  ['tenant-scoped', 'the reader page shows owner controls to any session', 'api/render.js', (s) => s.replace("import { readForView } from './_lib/tenant.js';", "import { readForView } from './_lib/tenant.js';\nimport { checkAuthAndRefresh } from './_lib/session.js';").replace('const authed = viewerOwns(row, req, res);', 'const authed = checkAuthAndRefresh(req, res);')],
  ['tenant-scoped', 'the doc API reads a row without scoping it', 'api/doc.js', (s) => s.replace("const { row, dbError } = await readOwned('mdshare_pastes', me, body.id, 'id,expires_at');", "const { row, dbError } = await readForView('mdshare_pastes', body.id, 'id,expires_at');").replace("import { ownerOf, readOwned } from './_lib/tenant.js';", "import { ownerOf, readOwned, readForView } from './_lib/tenant.js';")],
  ['tenant-scoped', 'a route reads the service key itself', 'api/pin.js', (s) => s + '\nexport const leakKey = () => process.env.SUPABASE_SERVICE_KEY;\n'],
  ['tenant-scoped', 'the old getRow helper comes back', 'api/_lib/access.js', (s) => s + '\nexport async function getRow(table, id) { return { table, id }; }\n'],
  ['tenant-scoped', 'the diagram API computes the token branch itself', 'api/diagram.js', (s) => s.replace('const agentOwns = tokenCanRead(agentAuth, row);', "const agentOwns = !!(agentAuth.valid && row && hasScope(agentAuth, 'documents:read'));")],
  ['owner-on-insert', 'share.js takes the owner from the body', 'api/share.js', (s) => s.replace('origin: links.origin || null,', 'origin: links.origin || null, owner_id: body?.owner_id,')],
  ['owner-on-insert', 'insertOwned lets the row carry its own owner', 'api/_lib/tenant.js', (s) => s.replace("  assertNoOwner(row, 'insertOwned');\n", '')],
  ['owner-on-insert', 'insertOwned lets the row override the owner', 'api/_lib/tenant.js', (s) => s.replace('body: JSON.stringify({ ...row, owner_id: uid }),', 'body: JSON.stringify({ owner_id: uid, ...row }),')],
  // Batch clean (2026-12-01): insertManyOwned is the one other sanctioned insert; the same four
  // break-it mutations as insertOwned above, plus the CONTENT_TABLES guard that is only its own.
  ['owner-on-insert', 'insertManyOwned lets a row carry its own owner', 'api/_lib/tenant.js', (s) => s.replace("  rows.forEach((row) => assertNoOwner(row, 'insertManyOwned'));\n", '')],
  ['owner-on-insert', 'insertManyOwned lets a row override the owner', 'api/_lib/tenant.js', (s) => s.replace('body: JSON.stringify(rows.map((row) => ({ ...cleanStored(table, row), owner_id: uid }))),', 'body: JSON.stringify(rows.map((row) => ({ owner_id: uid, ...cleanStored(table, row) }))),')],
  ['owner-on-insert', 'insertManyOwned accepts a lookalike principal', 'api/_lib/tenant.js', (s) => s.replace("if (!PRINCIPALS.has(owner) || !isUid(owner.uid)) throw new Error('insertManyOwned: the owner must be a principal from ownerOf()/creatorOf()/sessionOwner()');", 'if (!isUid(owner.uid)) throw new Error(\'nope\');')],
  ['owner-on-insert', 'insertManyOwned drops its CONTENT_TABLES guard (a bulk path could skip the per-document quota)', 'api/_lib/tenant.js', (s) => s.replace("  if (CONTENT_TABLES.includes(table)) throw new Error(`insertManyOwned: ${table} is a content table; insert one at a time through insertOwned (per-document quota)`);\n", '')],
  ['owner-on-insert', 'insertOwned accepts a lookalike principal', 'api/_lib/tenant.js', (s) => s.replace('if (!PRINCIPALS.has(owner) || !isUid(owner.uid)) throw', 'if (!isUid(owner.uid)) throw')],
  ['owner-on-insert', 'a diagram create stops naming its owner', 'api/diagram.js', (s) => s.replace('await supabaseSet(creatorOf(req, res, agentAuth), id,', 'await supabaseSet(null, id,')],
  ['owner-on-insert', 'tenant.js grows a second insert path', 'api/_lib/tenant.js', (s) => s + "\nexport function rawInsert(table, row) {\n  return request(table, '', { method: 'POST', body: JSON.stringify(row) });\n}\n"],
  ['owner-on-insert', 'patchOwned may move a row to another owner', 'api/_lib/tenant.js', (s) => s.replace("  assertNoOwner(patch, 'patchOwned');\n", '')],
  ['owner-on-insert', 'a read path uses creatorOf (anonymous would read as the site owner)', 'api/pastes.js', (s) => s.replace('const me = sessionOwner(req, res);', 'const me = creatorOf(req, res, null);')],
  ['search-owner-param', 'search stops sending p_owner', 'api/_lib/search.js', (s) => s.replace('body: JSON.stringify({ q, lim: limit, skip: offset, p_owner: owner }),', 'body: JSON.stringify({ q, lim: limit, skip: offset }),')],
  ['search-owner-param', 'search sends a fixed owner', 'api/_lib/search.js', (s) => s.replace('const owner = uidOf(me);', 'const owner = 1;')],
  ['search-owner-param', 'search goes back to the unscoped rpc', 'api/_lib/search.js', (s) => s.replace('/rest/v1/rpc/mdshare_search_owned`', '/rest/v1/rpc/mdshare_search`')],
  ['search-owner-param', 'the search action drops the principal', 'api/doc.js', (s) => s.replace('const r = await searchDocs(me, v.value);', 'const r = await searchDocs(null, v.value);')],
  ['search-owner-param', 'the migration function stops filtering by owner', 'migrations/013_multiuser_owner.sql', (s) => s.replace('WHERE t.owner_id = p_owner\n            AND', 'WHERE')],
];
for (const [id, label, file, fn] of tenantMutations) {
  test(`invariant "${id}" fails when ${label}`, () => {
    const dir = copyRepo();
    try {
      const before = readFileSync(join(dir, file), 'utf8');
      edit(dir, file, fn);
      assert.notEqual(readFileSync(join(dir, file), 'utf8'), before, 'the mutation applied');
      const r = run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, new RegExp(`✗ ${id.replace(/[-]/g, '\\-')} `), r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// Second mutation for the write allowlist: a direct write from api/doc.js.
test('invariant "activity-writes-allowlist" fails when api/doc.js writes directly', () => {
  const dir = copyRepo();
  try {
    appendFileSync(join(dir, 'api', 'doc.js'), "\nconst sneak = () => fetch(process.env.SUPABASE_URL + '/rest/v1/mdshare_pastes', { method: 'PATCH' });\n");
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ activity-writes-allowlist /, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const [id, mutate] of Object.entries(mutations)) {
  test(`invariant "${id}" fails when broken`, () => {
    const dir = copyRepo();
    try {
      mutate(dir);
      const r = run(dir);
      assert.equal(r.code, 1, `expected failure for ${id}\n${r.out}`);
      assert.match(r.out, new RegExp(`✗ ${id.replace(/[-]/g, '\\-')} `), r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

test('invariant "activity-actions-auth" fails when an action hides behind a quoted key', () => {
  const dir = copyRepo();
  try {
    edit(dir, 'api/doc.js', (s) => s.replace('const ACTIONS = {\n', "const ACTIONS = {\n  'sneak': { httpMethod: 'GET', async run() { return [200, {}]; } },\n"));
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ activity-actions-auth /, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "loop-owner-only" fails when a page links loop.js directly', () => {
  const dir = copyRepo();
  try {
    edit(dir, 'api/_lib/diagram-page.js', (s) => s.replace('</body></html>', '<script src="/assets/loop.js"></script></body></html>'));
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ loop-owner-only /, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "qcards-owner-only" fails when a page links question-cards.js directly', () => {
  const dir = copyRepo();
  try {
    edit(dir, 'api/_lib/diagram-page.js', (s) => s.replace('</body></html>', '<script src="/assets/question-cards.js"></script></body></html>'));
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ qcards-owner-only /, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "qcards-owner-only" fails when render.js offers qcards to non-owners too', () => {
  const dir = copyRepo();
  try {
    edit(dir, 'api/render.js', (s) => s.replace(
      "['marked', 'purify', 'hljs', 'contract', 'qblocks', 'render', 'app', 'skins', 'press', 'restyle', 'modes', 'cards', 'blocks', 'wow'])}",
      "['marked', 'purify', 'hljs', 'contract', 'qblocks', 'render', 'app', 'skins', 'press', 'restyle', 'modes', 'cards', 'blocks', 'wow', 'qcards'])}",
    ));
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ qcards-owner-only /, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "version-reads-constant" fails when a new version stops storing root_id', () => {
  const dir = copyRepo();
  try {
    edit(dir, 'api/share.js', (s) => s.replace('root_id: links.rootId || null, ', ''));
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ version-reads-constant /, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// mermaid-vendored reads public/, which copyRepo() leaves out; copy it for these two cases.
function copyWithPublic() { const dir = copyRepo(); cpSync(join(ROOT, 'public'), join(dir, 'public'), { recursive: true }); return dir; }
test('invariant "mermaid-vendored" passes on the real public/ and fails when the vendored file is missing or a CDN URL returns', () => {
  for (const [label, mutate, expectFail] of [
    ['baseline', () => {}, false],
    ['missing file', (d) => rmSync(join(d, 'public', 'vendor', readdirSync(join(d, 'public', 'vendor')).find((f) => f.startsWith('mermaid-')))), true],
    ['CDN url', (d) => appendFileSync(join(d, 'public', 'assets', 'render.js'), "\n// x\nvar back = 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js';\n"), true],
    ['CDN url in a server template', (d) => edit(d, 'api/_lib/classic.js', (s) => s.replace('<script src="/vendor/mermaid-11.17.2.min.js"></script>', '<script src="https://unpkg.com/mermaid@11/dist/mermaid.min.js"></script>')), true],
    ['loose security level', (d) => edit(d, 'api/_lib/classic.js', (s) => s.replace("securityLevel: 'strict'", "securityLevel: 'loose'")), true],
    ['vendored path that does not exist', (d) => edit(d, 'api/_lib/classic.js', (s) => s.replace('/vendor/mermaid-11.17.2.min.js', '/vendor/mermaid-9.0.0.min.js')), true],
  ]) {
    const dir = copyWithPublic();
    try {
      mutate(dir);
      const r = run(dir);
      if (expectFail) { assert.equal(r.code, 1, `${label}\n${r.out}`); assert.match(r.out, /✗ mermaid-vendored /, r.out); }
      else assert.equal(r.code, 0, `${label}\n${r.out}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// contract-generated-in-sync (C1b, contract/PLAN.md §1.3): public/assets/contract.generated.js
// is a generated-and-committed asset; the check re-runs scripts/build-contract-assets.mjs
// --stdout and diffs it against the committed file. Proof-of-life (ship-with-checks rule 4):
// hand-edit the generated file in a temp copy and confirm the checker flags it; a baseline
// (no edit) case proves the harness itself isn't the thing failing.
test('invariant "contract-generated-in-sync" passes on the real generated file and fails when it drifts from api/_lib/contract.js', () => {
  for (const [label, mutate, expectFail] of [
    ['baseline (untouched committed file)', () => {}, false],
    ['hand-edited drift (a stray appended line)', (d) => appendFileSync(join(d, 'public', 'assets', 'contract.generated.js'), '\nwindow.MDShareContract.version = "tampered";\n'), true],
    ['hand-edited drift (a value silently changed in place)', (d) => edit(d, 'public/assets/contract.generated.js', (s) => s.replace('"default": "warm"', '"default": "studio"')), true],
  ]) {
    const dir = copyWithPublic();
    try {
      mutate(dir);
      const r = run(dir);
      if (expectFail) { assert.equal(r.code, 1, `${label}\n${r.out}`); assert.match(r.out, /✗ contract-generated-in-sync /, r.out); }
      else assert.equal(r.code, 0, `${label}\n${r.out}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// Adversarial review L2 (2026-12-02): the check used to fail OPEN (return [], a pass) the moment
// ANY of its three inputs (the committed asset, the generator script, or contract.js itself) was
// missing — proven by this exact repro before the fix: `rm public/assets/contract.generated.js
// && node scripts/check-invariants.mjs; echo $?` printed `exit=0`. These three cases delete
// exactly one of the three from a FULL public/ checkout (copyWithPublic(), so the
// 'public/assets/render.js is missing' skip signal does NOT apply) and confirm each is now a
// hard failure naming the missing file, never a silent pass.
test('invariant "contract-generated-in-sync" fails closed when one of its own three inputs is deleted (not a partial checkout)', () => {
  for (const [label, relPath, expectedNameFragment] of [
    ['contract.generated.js deleted', join('public', 'assets', 'contract.generated.js'), 'contract.generated.js is missing'],
    ['build-contract-assets.mjs deleted', join('scripts', 'build-contract-assets.mjs'), 'build-contract-assets.mjs is missing'],
    ['api/_lib/contract.js deleted', join('api', '_lib', 'contract.js'), 'contract.js is missing'],
  ]) {
    const dir = copyWithPublic();
    try {
      rmSync(join(dir, relPath));
      const r = run(dir);
      assert.equal(r.code, 1, `${label}: deleting this file must fail the build, not silently pass\n${r.out}`);
      assert.match(r.out, /✗ contract-generated-in-sync /, r.out);
      assert.ok(r.out.includes(expectedNameFragment), `${label}: error message should name the missing file ("${expectedNameFragment}")\n${r.out}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// The one case that SHOULD still skip: a genuine partial checkout that never had public/ at all
// (copyRepo() without the public/ overlay) — the pre-existing baseline test elsewhere in this
// file already proves `copyRepo()` alone passes every invariant; this re-asserts it specifically
// for contract-generated-in-sync so a future change to the skip condition can't quietly start
// requiring public/ in every other invariant's test fixture.
test('invariant "contract-generated-in-sync" still skips (not fails) a genuine partial checkout with no public/ at all', () => {
  const dir = copyRepo();
  try {
    const r = run(dir);
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /✗ contract-generated-in-sync/, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// diagram-recipe-no-hardcoded-colours (diagram-motion-2026-12-10): the Mermaid recipe code in
// render.js (between the @diagram-recipe markers) and the DIAGRAM_RECIPES table may hold no colour
// literal or font name; every colour comes from a skin token. Mutation proof: add each kind of
// breakage in a temp copy and confirm the checker names it.
test('invariant "diagram-recipe-no-hardcoded-colours" passes on the real code and fails on a colour literal, a missing marker or a font name', () => {
  for (const [label, mutate, expectFail, expectText] of [
    ['baseline', () => {}, false, ''],
    ['a hex colour inside the recipe region', (d) => edit(d, 'public/assets/render.js', (s) => s.replace("var DG_LOOKS =", "var DG_BAD = { fill: '#c0ffee' };\n  var DG_LOOKS =")), true, 'colour literal'],
    ['an rgb() colour inside the recipe region', (d) => edit(d, 'public/assets/render.js', (s) => s.replace("var DG_LOOKS =", "var DG_BAD = 'rgb(12, 34, 56)';\n  var DG_LOOKS =")), true, 'colour literal'],
    ['a CSS named colour inside the recipe region', (d) => edit(d, 'public/assets/render.js', (s) => s.replace("var DG_LOOKS =", "var DG_BAD = { fill: 'red' };\n  var DG_LOOKS =")), true, 'colour literal'],
    ['a hex built by concatenation', (d) => edit(d, 'public/assets/render.js', (s) => s.replace("var DG_LOOKS =", "var DG_BAD = '#' + 'c0ffee';\n  var DG_LOOKS =")), true, 'colour literal'],
    ['an oklch() colour', (d) => edit(d, 'public/assets/render.js', (s) => s.replace("var DG_LOOKS =", "var DG_BAD = 'oklch(60% 0.2 30)';\n  var DG_LOOKS =")), true, 'colour literal'],
    ['an hsl() colour with a non-digit first argument', (d) => edit(d, 'public/assets/render.js', (s) => s.replace("var DG_LOOKS =", "var DG_BAD = 'hsl(.5turn 50% 50%)';\n  var DG_LOOKS =")), true, 'colour literal'],
    ['an [r, g, b] array that is not black or white', (d) => edit(d, 'public/assets/render.js', (s) => s.replace("var DG_LOOKS =", "var DG_BAD = [255, 0, 0];\n  var DG_LOOKS =")), true, 'colour literal'],
    ['a hex colour after a URL string on the same line', (d) => edit(d, 'public/assets/render.js', (s) => s.replace("var DG_LOOKS =", "var DG_U = 'https://x.example/', DG_BAD = '#ff0000';\n  var DG_LOOKS =")), true, 'colour literal'],
    ['a double-quoted font name in a recipe', (d) => edit(d, 'api/_lib/contract.js', (s) => s.replace("text: 'mono', title: 'mono'", 'text: "JetBrains Mono", title: \'mono\'')), true, 'font token'],
    ['the region markers removed', (d) => edit(d, 'public/assets/render.js', (s) => s.replace('// @diagram-recipe:end', '')), true, 'region is missing'],
    ['a font name in a recipe', (d) => edit(d, 'api/_lib/contract.js', (s) => s.replace("text: 'mono', title: 'mono'", "text: 'JetBrains Mono', title: 'mono'")), true, 'font token'],
    ['a colour in a recipe', (d) => edit(d, 'api/_lib/contract.js', (s) => s.replace("labels: 'bracket', palette: 'duo'", "labels: 'bracket', ink: '#112233', palette: 'duo'")), true, 'colour literal'],
  ]) {
    const dir = copyWithPublic();
    try {
      mutate(dir);
      const r = run(dir);
      if (expectFail) { assert.equal(r.code, 1, `${label}\n${r.out}`); assert.match(r.out, /✗ diagram-recipe-no-hardcoded-colours /, r.out); assert.ok(r.out.includes(expectText), `${label}: expected "${expectText}"\n${r.out}`); }
      else assert.equal(r.code, 0, `${label}\n${r.out}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// Worktrees symlink node_modules; git then lists the link itself (".gitignore: node_modules/" only
// matches a real directory) and no-secrets used to crash reading it (EISDIR, REPORT-P4).
test('invariant "no-secrets" skips a symlinked node_modules in a git checkout (no EISDIR crash)', () => {
  const dir = copyRepo();
  const target = mkdtempSync(join(tmpdir(), 'mdshare-nm-'));
  try {
    writeFileSync(join(target, 'x.js'), 'export {};\n');
    writeFileSync(join(dir, '.gitignore'), 'node_modules/\n');
    symlinkSync(target, join(dir, 'node_modules'));
    const g = spawnSync('git', ['init', '-q'], { cwd: dir, encoding: 'utf8', env: cleanGitEnv() });
    assert.equal(g.status, 0, g.stderr);
    const listed = spawnSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: dir, encoding: 'utf8', env: cleanGitEnv() }).stdout.split('\n');
    assert.ok(listed.includes('node_modules'), 'git lists the symlink itself (the case that crashed)');
    const r = run(dir);
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /check crashed|EISDIR/, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(target, { recursive: true, force: true }); }
});

// Multi-user beta P3 (2026-11-27): sign-up, entry links, user #1, admin, the kill switch. Each line
// breaks one rule and must be caught by the named check.
const p3Mutations = [
  ['signup-rate-limited-and-capped', 'the per-IP sign-up limit is skipped', 'api/auth.js', (s) => s.replace("  const rate = SIGNUP_LIMIT.check(clientIp(req));\n  if (!rate.allowed) return tooMany(res, rate, `sign-ups (at most ${SIGNUP_LIMIT.limit} an hour)`);\n", '')],
  ['signup-rate-limited-and-capped', 'the limit grows to 50 an hour', 'api/auth.js', (s) => s.replace('rateLimiter({ limit: 5, windowMs: 60 * 60 * 1000 })', 'rateLimiter({ limit: 50, windowMs: 60 * 60 * 1000 })')],
  ['signup-rate-limited-and-capped', 'createUser() no longer gets the cap', 'api/auth.js', (s) => s.replace('const me = await createUser({ label, entryHash: entryHash(secret), max: cap });', 'const me = await createUser({ label, entryHash: entryHash(secret), max: 1e9 });')],
  ['signup-rate-limited-and-capped', 'a full beta still creates a user', 'api/auth.js', (s) => s.replace("  if (!me) return res.status(403).json({ error: 'beta full' });\n", '')],
  ['signup-rate-limited-and-capped', 'createUser goes back to count-then-insert', 'api/_lib/tenant.js', (s) => s.replace("const r = await request(SIGNUP_RPC, '', jsonInit('POST', { p_label: typeof label === 'string' ? label : null, p_entry_hash: entryHash, p_max: max }));", "const r = await request(USERS, 'select=id', jsonInit('POST', { label: typeof label === 'string' ? label : null, entry_hash: entryHash }));")],
  ['signup-rate-limited-and-capped', 'the sign-up function loses its lock', 'migrations/016_atomic_signup_quota.sql', (s) => s.replace("        PERFORM pg_advisory_xact_lock(hashtext('mdshare_signup_user')::bigint);\n", '')],
  ['signup-rate-limited-and-capped', 'the sign-up token gets documents:publish:any', 'api/auth.js', (s) => s.replace("export const SIGNUP_SCOPES = ['documents:read', 'documents:write', 'documents:publish'];", "export const SIGNUP_SCOPES = ['documents:read', 'documents:write', 'documents:publish', 'documents:publish:any'];")],
  ['signup-rate-limited-and-capped', 'the 429 loses Retry-After', 'api/auth.js', (s) => s.replace("function tooMany(res, rate, what) {\n  res.setHeader('Retry-After', String(rate.retryAfter));\n", 'function tooMany(res, rate, what) {\n')],
  ['signup-rate-limited-and-capped', 'the default cap becomes 500', 'api/_lib/tenant.js', (s) => s.replace('export const DEFAULT_MAX_USERS = 50;', 'export const DEFAULT_MAX_USERS = 500;')],
  ['signup-rate-limited-and-capped', 'the seat count includes user #1', 'migrations/016_atomic_signup_quota.sql', (s) => s.replace('FROM mdshare_users WHERE id > 1;', 'FROM mdshare_users WHERE id > 0;')],
  ['entry-secret-hashed', 'the plain secret is stored', 'api/auth.js', (s) => s.replace('const me = await createUser({ label, entryHash: entryHash(secret), max: cap });', 'const me = await createUser({ label, entryHash: secret, max: cap });')],
  ['entry-secret-hashed', 'createUser stops checking it got a hash', 'api/_lib/tenant.js', (s) => s.replace("export async function createUser({ label, entryHash, max }) {\n  assertEntryHash(entryHash);\n", 'export async function createUser({ label, entryHash, max }) {\n')],
  ['entry-secret-hashed', 'the secret is logged', 'api/auth.js', (s) => s.replace("  if (!uid) return res.status(401).json({ error: ENTRY_FAILED });", "  console.log('entry attempt', secret);\n  if (!uid) return res.status(401).json({ error: ENTRY_FAILED });")],
  ['entry-secret-hashed', 'the link puts the secret in the query string', 'api/auth.js', (s) => s.replace('const entryUrl = (req, secret) => `${siteOrigin(req)}/enter#${secret}`;', 'const entryUrl = (req, secret) => `${siteOrigin(req)}/enter?s=${secret}`;')],
  ['entry-secret-hashed', 'the link is built from the Host header', 'api/auth.js', (s) => s.replace('const entryUrl = (req, secret) => `${siteOrigin(req)}/enter#${secret}`;', 'const entryUrl = (req, secret) => `https://${req.headers.host}/enter#${secret}`;')],
  ['entry-secret-hashed', 'the lookup compares with ===', 'api/_lib/tenant.js', (s) => s.replace('!safeHexEqual(String(u.entry_hash), hash)', 'u.entry_hash !== hash')],
  ['entry-secret-hashed', 'the stats select entry_hash', 'api/_lib/tenant.js', (s) => s.replace("const r = await request(STATS_RPC, '', jsonInit('POST', {})).catch(() => null);", "const r = await request(STATS_RPC, '', jsonInit('POST', { extra: 'entry_hash' })).catch(() => null);")],
  ['entry-secret-hashed', '/enter reads the query string', 'public/enter.html', (s) => s.replace('var secret = location.hash.slice(1);', "var secret = location.hash.slice(1) || new URLSearchParams(location.search).get('s');")],
  ['entry-secret-hashed', '/enter leaves the secret in the address bar', 'public/enter.html', (s) => s.replace("  history.replaceState(null, '', location.pathname);\n", '')],
  ['entry-secret-hashed', '/enter keeps the secret in localStorage', 'public/enter.html', (s) => s.replace("  history.replaceState(null, '', location.pathname);\n", "  history.replaceState(null, '', location.pathname);\n  localStorage.setItem('mdshare-entry', secret);\n")],
  ['entry-secret-hashed', 'the /enter rewrite is gone', 'vercel.json', (s) => { const v = JSON.parse(s); v.rewrites = v.rewrites.filter((r) => r.source !== '/enter'); return JSON.stringify(v); }],
  ['user-one-protected', 'user #1 gets a quota', 'api/_lib/tenant.js', (s) => s.replace('async function enforceQuota(owner, row, { daily }) {\n  if (owner.uid === SITE_OWNER_UID) return;\n', 'async function enforceQuota(owner, row, { daily }) {\n')],
  ['user-one-protected', 'user #1 can be disabled', 'api/_lib/tenant.js', (s) => s.replace("  if (uid === SITE_OWNER_UID) throw new Refused(400, 'User #1 (the owner) can never be disabled');\n", '')],
  ['user-one-protected', 'user #1 is looked up like anyone else', 'api/_lib/tenant.js', (s) => s.replace('export async function userActive(uid) {\n  if (uid === SITE_OWNER_UID) return true;\n', 'export async function userActive(uid) {\n')],
  ['user-one-protected', 'an entry link can sign in user #1', 'api/_lib/tenant.js', (s) => s.replace(' || u.id === SITE_OWNER_UID) return null;', ') return null;')],
  ['user-one-protected', 'the password signs in whoever the body names', 'api/auth.js', (s) => s.replace("    res.setHeader('Set-Cookie', freshSessionCookie(OWNER_UID));", "    res.setHeader('Set-Cookie', freshSessionCookie(Number(body.user_id) || OWNER_UID));")],
  ['user-one-protected', 'the route stops refusing user #1', 'api/auth.js', (s) => s.replace("  if (uid === OWNER_UID) return res.status(400).json({ error: 'User #1 (the owner) can never be disabled' });\n", '')],
  ['user-one-protected', 'migration 014 stops making user #1 unlimited', 'migrations/014_signup_quotas_stats.sql', (s) => s.replace('UPDATE mdshare_users SET quota_docs_per_day = NULL, quota_bytes = NULL WHERE id = 1', 'UPDATE mdshare_users SET quota_docs_per_day = NULL WHERE id = 1')],
  ['owner-only-admin', 'any user may read the stats', 'api/doc.js', (s) => s.replace("auth: 'admin|activity:read', httpMethod: 'GET'", "auth: 'owner|activity:read', httpMethod: 'GET'")],
  ['owner-only-admin', "allowed() stops checking for user #1", 'api/_lib/activity.js', (s) => s.replace("  if (auth.startsWith('admin') && me.uid !== SITE_OWNER_UID) return false;\n", '')],
  ['owner-only-admin', 'userStats() trusts its caller', 'api/_lib/tenant.js', (s) => s.replace("  if (!readable(me) || me.uid !== SITE_OWNER_UID) throw new Refused(403, 'Owner only');\n", '')],
  ['owner-only-admin', 'setUserDisabled() trusts its caller', 'api/_lib/tenant.js', (s) => s.replace("export async function setUserDisabled(me, uid, disabled) {\n  if (!isAdmin(me)) throw new Refused(403, 'Owner only');\n", 'export async function setUserDisabled(me, uid, disabled) {\n')],
  ['owner-only-admin', 'isAdmin accepts a token', 'api/_lib/tenant.js', (s) => s.replace("return readable(me) && me.via === 'cookie' && me.uid === SITE_OWNER_UID;", 'return readable(me) && me.uid === SITE_OWNER_UID;')],
  ['owner-only-admin', 'the kill switch takes any session', 'api/auth.js', (s) => s.replace("  const me = sessionOwner(req, res);\n  if (!isAdmin(me)) return res.status(me ? 403 : 401).json({ error: 'Owner only' });\n", "  const me = sessionOwner(req, res);\n  if (!me) return res.status(401).json({ error: 'Owner only' });\n")],
  ['disabled-user-gated', 'withErrors skips the session gate', 'api/_lib/events.js', (s) => s.replace('      await gateSession(req);\n', '')],
  ['disabled-user-gated', 'sessionUid ignores a rejected session', 'api/_lib/session.js', (s) => s.replace('  if (sessionRejected(req)) return null; // a disabled or unknown user (gateSession)\n', '')],
  ['disabled-user-gated', "a disabled user's public page stays up", 'api/_lib/tenant.js', (s) => s.replace("  if (found.row && found.row.owner_id !== SITE_OWNER_UID && !(await userActive(found.row.owner_id))) return { row: null };\n", '')],
  ['disabled-user-gated', "a disabled user's token keeps working", 'api/_lib/agent-tokens.js', (s) => s.replace("    if (row.ownerDisabled) return { present: true, valid: false, reason: 'disabled' };\n", '')],
  ['disabled-user-gated', 'a user with no row counts as active', 'api/_lib/tenant.js', (s) => s.replace('  return !!u && u.disabled === false;', '  return !u || u.disabled === false;')],
  ['disabled-user-gated', 'a database error lets the user in', 'api/_lib/tenant.js', (s) => s.replace('    if (!r.ok) return null;\n    const rows = await rowsOf(r);\n    return rows.length === 1 ? rows[0] : null;', "    if (!r.ok) return { disabled: false };\n    const rows = await rowsOf(r);\n    return rows.length === 1 ? rows[0] : null;")],
  ['disabled-user-gated', 'the gate forgets the disabled flag', 'api/_lib/tenant.js', (s) => s.replace('  if (!u || u.disabled !== false || signedInBefore(req, u.sessions_valid_after)) rejectSession(req);', '  if (!u || signedInBefore(req, u.sessions_valid_after)) rejectSession(req);')],
  ['disabled-user-gated', 'a session from a rotated link survives', 'api/_lib/tenant.js', (s) => s.replace('  if (!u || u.disabled !== false || signedInBefore(req, u.sessions_valid_after)) rejectSession(req);', '  if (!u || u.disabled !== false) rejectSession(req);')],
  ['disabled-user-gated', 'rotation stops ending old sessions', 'api/_lib/tenant.js', (s) => s.replace("jsonInit('PATCH', { entry_hash: hash, sessions_valid_after: now })", "jsonInit('PATCH', { entry_hash: hash })")],
  ['user-one-protected', 'rotation re-issues a cookie for whoever asks, before the user #1 refusal', 'api/auth.js', (s) => s.replace("  if (me.uid === OWNER_UID) return res.status(403)", "  res.setHeader('Set-Cookie', freshSessionCookie(me.uid));\n  if (me.uid === OWNER_UID) return res.status(403)")],
  ['disabled-user-gated', "a disabled user's create is filed under user #1", 'api/_lib/tenant.js', (s) => s.replace("  if (sessionRejected(req)) throw new Refused(403, 'This account is disabled.');\n", '')],
  ['tenant-scoped', 'a new accounts function reads a user table', 'api/_lib/tenant.js', (s) => s + "\nexport async function everyonesPastes() {\n  return rowsOf(await request('mdshare_pastes', 'select=id'));\n}\n"],
  ['tenant-scoped', 'the users table is queried outside the Accounts section', 'api/_lib/tenant.js', (s) => s.replace('export async function pingDb() {\n', "export async function pingDb() {\n  await request(USERS, 'select=id');\n")],
  ['tenant-scoped', 'ACCOUNTS grows without the invariant', 'api/_lib/tenant.js', (s) => s.replace("'listOAuthClientIds'];", "'listOAuthClientIds', 'listUsers'];")],
];
for (const [id, label, file, fn] of p3Mutations) {
  test(`invariant "${id}" fails when ${label}`, () => {
    const dir = copyRepo();
    try {
      const before = readFileSync(join(dir, file), 'utf8');
      edit(dir, file, fn);
      assert.notEqual(readFileSync(join(dir, file), 'utf8'), before, 'the mutation applied');
      const r = run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, new RegExp(`✗ ${id.replace(/[-]/g, '\\-')} `), r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// Security fixes batch 1 (ADV-MU-A/B, 2026-11-27). Each line breaks one rule and must be caught by
// the named check. [id, label, file, mutate, needs public/]
const fix1Mutations = [
  ['user-content-sandboxed', 'GET /api/diagram drops the sandbox headers', 'api/diagram.js', (s) => s.replace('    setUserContentHeaders(res);\n', '')],
  ['user-content-sandboxed', 'the CSP loses sandbox', 'api/_lib/access.js', (s) => s.replace("style-src 'unsafe-inline'; sandbox\";", "style-src 'unsafe-inline'\";")],
  ['user-content-sandboxed', 'the CSP allows inline script', 'api/_lib/access.js', (s) => s.replace("\"default-src 'none'; img-src data:;", "\"default-src 'none'; script-src 'unsafe-inline'; img-src data:;")],
  ['user-content-sandboxed', 'setUserContentHeaders forgets nosniff', 'api/_lib/access.js', (s) => s.replace("  res.setHeader('Content-Security-Policy', USER_CONTENT_CSP);\n  res.setHeader('X-Content-Type-Options', 'nosniff');\n", "  res.setHeader('Content-Security-Policy', USER_CONTENT_CSP);\n")],
  ['user-content-sandboxed', 'raw Markdown drops the sandbox headers', 'api/_lib/raw.js', (s) => s.replace('  setUserContentHeaders(res);\n', '')],
  ['user-content-sandboxed', 'a new route answers image/svg+xml without them', 'api/pin.js', (s) => s + "\nexport function svgOut(res, svg) { res.setHeader('Content-Type', 'image/svg+xml'); return res.send(svg); }\n"],
  ['user-content-sandboxed', 'archify HTML loses its CSP sandbox', 'api/archify-html.js', (s) => s.replace("; sandbox allow-scripts\");", '");')],
  ['user-content-sandboxed', 'archify HTML gets allow-same-origin', 'api/archify-html.js', (s) => s.replace('; sandbox allow-scripts");', '; sandbox allow-scripts allow-same-origin");')],
  ['user-content-sandboxed', 'diagram inserts skip the sanitiser', 'api/_lib/tenant.js', (s) => s.replace('  row = cleanStored(table, row);\n', '')],
  ['user-content-sandboxed', 'diagram patches skip the sanitiser', 'api/_lib/tenant.js', (s) => s.replace('  patch = cleanStored(table, patch);\n', '')],
  ['user-content-sandboxed', 'cleanStored stops sanitising', 'api/_lib/tenant.js', (s) => s.replace('    svg = sanitizeSvg(row.svg);', '    svg = String(row.svg);')],
  ['user-content-sandboxed', 'the sanitiser keeps foreignObject', 'api/_lib/svg-sanitize.js', (s) => s.replace("'script', 'foreignobject', ", "'script', ")],
  ['user-content-sandboxed', 'the sanitiser keeps on* handlers', 'api/_lib/svg-sanitize.js', (s) => s.replace("    if (local.startsWith('on')) continue;\n", '')],
  ['user-content-sandboxed', '/d/:id inlines the raw SVG', 'api/_lib/diagram-page.js', (s) => s.replace('<div class="svg-frame" id="svg-frame" role="img" aria-label="${esc(title)}"></div>', '<div class="svg-frame" id="svg-frame" role="img" aria-label="${esc(title)}">${row.svg}</div>')],
  ['creates-limited', 'diagram creates lose the rate limit', 'api/diagram.js', (s) => s.replace('    if (!rate.allowed) {\n', '    if (false) {\n')],
  ['creates-limited', 'archify checks the rate limit after the insert', 'api/archify.js', (s) => s.replace('    const rate = CREATE_LIMIT.check(clientIp(req));\n', '').replace('    const base = baseUrl(req);\n    return res.status(200).json({ url: `${base}/a/', '    const rate = CREATE_LIMIT.check(clientIp(req)); void rate;\n    const base = baseUrl(req);\n    return res.status(200).json({ url: `${base}/a/')],
  ['creates-limited', 'the diagram limit grows', 'api/diagram.js', (s) => s.replace('rateLimiter({ limit: CREATES_PER_HOUR,', 'rateLimiter({ limit: 5000,')],
  ['creates-limited', 'diagram creates lose the size cap', 'api/diagram.js', (s) => s.replace('if (svg.length > MAX_PASTE_SIZE || ', 'if (')],
  ['creates-limited', 'anonymous archify gets the signed-in ceiling', 'api/archify.js', (s) => s.replace('const maxSize = ownerOf(req, res, agentAuth) ? MAX_ARCHIFY_SIZE : MAX_PASTE_SIZE;', 'const maxSize = MAX_ARCHIFY_SIZE;')],
  ['creates-limited', 'the paste size cap grows', 'api/_lib/content.js', (s) => s.replace('export const MAX_PASTE_SIZE = 100000;', 'export const MAX_PASTE_SIZE = 10000000;')],
  ['creates-limited', 'creatorOf ignores MDSHARE_ANON_CREATE', 'api/_lib/tenant.js', (s) => s.replace("  if (!anonCreateAllowed()) throw new Refused(401, 'Sign up or sign in to create documents.', { extra: ANON_CREATE_OFF });\n", '')],
  ['creates-limited', 'the anonymous-create switch defaults to off', 'api/_lib/tenant.js', (s) => s.replace("process.env.MDSHARE_ANON_CREATE ?? 'on'", "process.env.MDSHARE_ANON_CREATE ?? 'off'")],
  ['creates-limited', 'a Refused answer drops the hint', 'api/_lib/events.js', (s) => s.replace('json({ ...(err.extra || {}), error: err.message,', 'json({ error: err.message,')],
  ['client-ip-one-helper', 'share.js parses x-forwarded-for inline again', 'api/share.js', (s) => s.replace('    const rateCheck = checkRateLimit(clientIp(req));', "    const rateCheck = checkRateLimit(req.headers['x-forwarded-for']?.split(',')[0]?.trim() || 'unknown');")],
  ['client-ip-one-helper', 'clientIp() keys on the first hop', 'api/_lib/rate-limit.js', (s) => s.replace(".filter(Boolean).pop() || '';", ".filter(Boolean)[0] || '';")],
  ['client-ip-one-helper', 'clientIp() prefers x-forwarded-for', 'api/_lib/rate-limit.js', (s) => s.replace("lastHop(h['x-vercel-forwarded-for']) || lastHop(h['x-real-ip']) || lastHop(h['x-forwarded-for'])", "lastHop(h['x-forwarded-for']) || lastHop(h['x-vercel-forwarded-for']) || lastHop(h['x-real-ip'])")],
  ['client-ip-one-helper', 'the auth login limiter reads the socket itself', 'api/auth.js', (s) => s.replace('    const rateCheck = checkAuthRateLimit(clientIp(req));', "    const rateCheck = checkAuthRateLimit(req.socket?.remoteAddress || 'unknown');")],
  ['migration-grants-locked', 'mdshare_events keeps the anon/authenticated grants again', 'migrations/016_atomic_signup_quota.sql', (s) => s.replace('\nREVOKE ALL ON mdshare_events FROM anon, authenticated;\n', '\n')],
  ['migration-grants-locked', 'the quota table keeps its default grants', 'migrations/016_atomic_signup_quota.sql', (s) => s.replace('REVOKE ALL ON mdshare_quota_usage FROM anon, authenticated;\n', '')],
  ['migration-grants-locked', 'the quota table has no RLS', 'migrations/016_atomic_signup_quota.sql', (s) => s.replace('ALTER TABLE mdshare_quota_usage ENABLE ROW LEVEL SECURITY;\n', '')],
  ['migration-grants-locked', 'the sign-up function is callable by PUBLIC', 'migrations/016_atomic_signup_quota.sql', (s) => s.replace('REVOKE ALL ON FUNCTION public.mdshare_signup_user(text, text, integer) FROM PUBLIC, anon, authenticated;\n', '')],
  ['migration-grants-locked', 'a function is granted to anon', 'migrations/016_atomic_signup_quota.sql', (s) => s.replace('GRANT EXECUTE ON FUNCTION public.mdshare_reserve_doc(bigint, integer) TO service_role;', 'GRANT EXECUTE ON FUNCTION public.mdshare_reserve_doc(bigint, integer) TO service_role, anon;')],
  ['migration-grants-locked', 'a function becomes SECURITY DEFINER', 'migrations/016_atomic_signup_quota.sql', (s) => s.replace('      LANGUAGE plpgsql VOLATILE\n', '      LANGUAGE plpgsql VOLATILE SECURITY DEFINER\n')],
  ['migration-grants-locked', 'a new migration creates a table without the revoke', 'migrations/014_signup_quotas_stats.sql', (s) => s + '\nCREATE TABLE IF NOT EXISTS mdshare_extra (id bigint PRIMARY KEY);\nALTER TABLE mdshare_extra ENABLE ROW LEVEL SECURITY;\n'],
  ['user-content-sandboxed', '/d/:id inserts the SVG without DOMPurify', 'public/assets/app.js', (s) => s.replace('frame.innerHTML = DOMPurify.sanitize(svg, {', 'frame.innerHTML = (svg, {'), true],
];
for (const [id, label, file, fn, withPublic] of fix1Mutations) {
  test(`invariant "${id}" fails when ${label}`, () => {
    const dir = withPublic ? copyWithPublic() : copyRepo();
    try {
      const before = readFileSync(join(dir, file), 'utf8');
      edit(dir, file, fn);
      assert.notEqual(readFileSync(join(dir, file), 'utf8'), before, 'the mutation applied');
      const r = run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, new RegExp(`✗ ${id.replace(/[-]/g, '\\-')} `), r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// Restyle (migration 017, 2026-12-01): one-sentence custom skins. Each line breaks one rule and
// must be caught by the named check.
const restyleMutations = [
  ['skins-single-writer', 'api/doc.js reads mdshare_skins directly', 'api/doc.js', (s) => s.replace(
    "  skinlist: {\n    auth: 'owner|style:read', httpMethod: 'GET', rate: readLimiter('skin lookups'),\n    async run({ me }) {\n      return [200, { skins: await listSkins(me) }];\n    },\n  },",
    "  skinlist: {\n    auth: 'owner|style:read', httpMethod: 'GET', rate: readLimiter('skin lookups'),\n    async run({ me }) {\n      const { selectOwned } = await import('./_lib/tenant.js');\n      const extra = await selectOwned('mdshare_skins', me, 'select=id'); void extra;\n      return [200, { skins: await listSkins(me) }];\n    },\n  },",
  )],
  ['skins-single-writer', 'another module writes mdshare_skin_generates', 'api/_lib/activity.js', (s) => s + "\nexport async function sneakSkinLog(me) {\n  const { insertOwned } = await import('./tenant.js');\n  return insertOwned('mdshare_skin_generates', me, {});\n}\n"],
  ['skins-single-writer', "skins.js builds a PostgREST URL of its own", 'api/_lib/skins.js', (s) => s.replace(
    'export async function listSkins(me) {',
    'async function leak() { return fetch(`${process.env.SUPABASE_URL}/rest/v1/mdshare_skins?select=id`); }\nexport async function listSkins(me) {',
  )],
  ['skins-single-writer', 'the skingenerate action is missing', 'api/doc.js', (s) => s.replace(/ {2}skingenerate: \{[\s\S]*?\n {2}\},\n/, '')],
  ['skins-validator-only', "generateSkin stops validating the model's JSON", 'api/_lib/skins.js', (s) => s.replace(
    '  const { value } = validateTokens(result.raw);\n  return { ...value, model: result.model };',
    '  return { ...result.raw, model: result.model };',
  )],
  ['skins-validator-only', "saveSkin stores the caller's tokens object verbatim", 'api/_lib/skins.js', (s) => s.replace(
    "  const { value } = validateTokens({ ...tokens, name: name ?? tokens?.name, why: tokens?.why });\n  const id = `sk_${nanoid(12)}`;\n  const promptClamped = clampStr(prompt, 200);\n  const row = { base: value.base, tokens: { base: value.base, dark: value.dark, backdrop: value.backdrop, css: value.css, raw: value.raw } };\n  const allowed = await reserveSkinSave(uidOf(me), MAX_SKINS_PER_USER, id, { name: value.name, prompt: promptClamped, base: value.base, tokens: row.tokens });",
    "  const id = `sk_${nanoid(12)}`;\n  const promptClamped = clampStr(prompt, 200);\n  const row = { base: tokens?.base || 'warm', tokens };\n  const allowed = await reserveSkinSave(uidOf(me), MAX_SKINS_PER_USER, id, { name: clampStr(name, 40), prompt: promptClamped, base: row.base, tokens: row.tokens });",
  )],
  ['skins-validator-only', 'the skingenerate action stops calling generateSkin()', 'api/doc.js', (s) => s.replace(
    '        const skin = await generateSkin(me, v.value);',
    '        const skin = { ...body, model: "gpt-5.5" };',
  )],
  ['skins-validator-only', 'the skinsave action stops calling saveSkin()', 'api/doc.js', (s) => s.replace(
    '      const skin = await saveSkin(me, v.value);',
    '      const skin = { id: `sk_${Date.now()}`, ...v.value.tokens };',
  )],
];
for (const [id, label, file, fn] of restyleMutations) {
  test(`invariant "${id}" fails when ${label}`, () => {
    const dir = copyRepo();
    try {
      const before = readFileSync(join(dir, file), 'utf8');
      edit(dir, file, fn);
      assert.notEqual(readFileSync(join(dir, file), 'utf8'), before, 'the mutation applied');
      const r = run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, new RegExp(`✗ ${id.replace(/[-]/g, '\\-')} `), r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// Per-document style metadata (C2a, 2026-12-02): style_meta is a COLUMN on the already-
// multi-writer mdshare_pastes (unlike mdshare_skins, a whole table with exactly one writer), so
// the extended "skins-single-writer" check is scoped to PATCH-only for every file but style.js,
// plus INSERT-only-from-style.js-or-share.js (the documented version-inherit exception). Each
// line below breaks one rule and must be caught by the named check.
const styleSingleWriterMutations = [
  ['skins-single-writer', 'api/_lib/collections.js patches style_meta directly', 'api/_lib/collections.js', (s) => s + "\nexport async function sneakStylePatch(me) {\n  const { patchOwned } = await import('./tenant.js');\n  return patchOwned('mdshare_pastes', me, 'id=eq.x', { style_meta: {} });\n}\n"],
  ['skins-single-writer', 'api/_lib/collections.js inserts a row carrying style_meta directly (not the share.js version-inherit exception)', 'api/_lib/collections.js', (s) => s + "\nexport async function sneakStyleInsert(me) {\n  const { insertOwned } = await import('./tenant.js');\n  return insertOwned('mdshare_pastes', me, { style_meta: {} });\n}\n"],
  ['skins-single-writer', "api/doc.js's style action touches mdshare_pastes directly instead of calling style.js", 'api/doc.js', (s) => s.replace(
    "  style: {\n    auth: { GET: 'owner|style:read', POST: 'owner|style:write' }, httpMethod: ['GET', 'POST'], rate: readLimiter('style lookups'),\n    async run({ method, body, query, req, res, agentAuth, me }) {",
    "  style: {\n    auth: { GET: 'owner|style:read', POST: 'owner|style:write' }, httpMethod: ['GET', 'POST'], rate: readLimiter('style lookups'),\n    async run({ method, body, query, req, res, agentAuth, me }) {\n      const { selectOwned, ownerOf } = await import('./_lib/tenant.js');\n      const extra = await selectOwned('mdshare_pastes', ownerOf(req, res, agentAuth), 'select=id'); void extra;",
  )],
  ['skins-single-writer', 'the style action is missing', 'api/doc.js', (s) => s.replace(/ {2}style: \{[\s\S]*?\n {2}\},\n/, '')],
  ['skins-single-writer', 'api/_lib/style.js builds a PostgREST URL of its own', 'api/_lib/style.js', (s) => s.replace(
    'export async function getStyle(id, req, res, agentAuth) {',
    'async function leak() { return fetch(`${process.env.SUPABASE_URL}/rest/v1/mdshare_pastes?select=id`); }\nexport async function getStyle(id, req, res, agentAuth) {',
  )],
  ['skins-single-writer', 'api/_lib/style.js stops validating through contract.js\'s validateStyleMeta()', 'api/_lib/style.js', (s) => s.replace(
    "import { validateStyleMeta } from './contract.js';",
    'function validateStyleMeta(raw) { return { value: raw && typeof raw === \'object\' ? raw : {} }; }',
  )],
  ['skins-single-writer', 'api/_lib/style.js stops gating ownership through collections.js\'s canEditMeta()', 'api/_lib/style.js', (s) => s.replace(
    "import { canEditMeta } from './collections.js';",
    "async function canEditMeta(id) { return { ok: true, row: { id, style_meta: null } }; }",
  )],
  // Adversarial review L4 (2026-12-02) mutant M1: a multi-line PATCH in pin.js -- the style_meta
  // key is built into a `patch` object on an earlier line, then passed into patchOwned() BY NAME
  // two lines later. A per-line scan (style_meta and patchOwned( literally on the same line) never
  // sees these together; the per-function-body scan does.
  ['skins-single-writer', 'a multi-line PATCH outside style.js builds a style_meta key on one line and patches with it two lines later (mutant M1)', 'api/pin.js', (s) => s + "\nexport async function sneakMultilinePatch(me, id) {\n  const patch = { expires_at: null, pinned: false,\n    style_meta: { titleVariant: 'evil' } };\n  return patchOwned('mdshare_pastes', me, `id=eq.${id}`, patch);\n}\n"],
  // Mutant M2: a computed key (`'style' + '_meta'`) assembled on its own line, then used as
  // `{ [field]: ... }` in the patchOwned() call -- never the literal token "style_meta" on the
  // call's own line, but still the exact same column being written.
  ['skins-single-writer', 'a computed style_meta key (string concatenation) outside style.js (mutant M2)', 'api/share.js', (s) => s + "\nexport async function sneakComputedKeyPatch(me, id) {\n  const { patchOwned } = await import('./_lib/tenant.js');\n  const field = 'style' + '_meta';\n  return patchOwned('mdshare_pastes', me, `id=eq.${id}`, { [field]: { titleVariant: 'evil' } });\n}\n"],
];
for (const [id, label, file, fn] of styleSingleWriterMutations) {
  test(`invariant "${id}" fails when ${label}`, () => {
    const dir = copyRepo();
    try {
      const before = readFileSync(join(dir, file), 'utf8');
      edit(dir, file, fn);
      assert.notEqual(readFileSync(join(dir, file), 'utf8'), before, 'the mutation applied');
      const r = run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, new RegExp(`✗ ${id.replace(/[-]/g, '\\-')} `), r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// L4's own "fails on old code" proof: the OLD skins-single-writer check scanned per PHYSICAL
// LINE (`/style_meta/.test(l) && /\bpatchOwned\(/.test(l)`) -- reimplemented here, verbatim,
// against the M1/M2-mutated files, to show it reports nothing for either mutant, while the
// CURRENT script (proven by the loop above) catches both.
function oldPerLineStyleMetaCheck(src) {
  return src.split('\n').some((l) => /style_meta/.test(l) && /\bpatchOwned\(/.test(l));
}
test('L4: the OLD per-line scan misses mutant M1 (style_meta and patchOwned() on different lines)', () => {
  const dir = copyRepo();
  try {
    edit(dir, 'api/pin.js', (s) => s + "\nexport async function sneakMultilinePatch(me, id) {\n  const patch = { expires_at: null, pinned: false,\n    style_meta: { titleVariant: 'evil' } };\n  return patchOwned('mdshare_pastes', me, `id=eq.${id}`, patch);\n}\n");
    const mutated = readFileSync(join(dir, 'api/pin.js'), 'utf8');
    assert.equal(oldPerLineStyleMetaCheck(mutated), false, 'the OLD per-line regex does not see style_meta and patchOwned( together -- confirming this is a real, not hypothetical, gap the new per-function-body scan closes');
    // The CURRENT script, run against the very same mutated file, DOES catch it (already proven
    // by the generic loop above; re-asserted here so the "old misses it / new catches it" contrast
    // sits in one place).
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('L4: the OLD per-line scan misses mutant M2 (a computed style_meta key, never the literal token on the patchOwned() line)', () => {
  const dir = copyRepo();
  try {
    edit(dir, 'api/share.js', (s) => s + "\nexport async function sneakComputedKeyPatch(me, id) {\n  const { patchOwned } = await import('./_lib/tenant.js');\n  const field = 'style' + '_meta';\n  return patchOwned('mdshare_pastes', me, `id=eq.${id}`, { [field]: { titleVariant: 'evil' } });\n}\n");
    const mutated = readFileSync(join(dir, 'api/share.js'), 'utf8');
    assert.equal(oldPerLineStyleMetaCheck(mutated), false, 'the OLD per-line regex never sees the literal token "style_meta" at all for a computed key');
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Reading modes (migration 021, 2026-12-01): 概念图/考考我. Each line breaks one rule and must be
// caught by the named check.
const readingModesMutations = [
  ['structure-single-writer', 'api/doc.js reads mdshare_doc_structure directly', 'api/doc.js', (s) => s.replace(
    "  structuregenerate: {\n    auth: 'owner', httpMethod: 'POST',\n    async run({ body, me }) {",
    "  structuregenerate: {\n    auth: 'owner', httpMethod: 'POST',\n    async run({ body, me }) {\n      const { selectOwned } = await import('./_lib/tenant.js');\n      const extra = await selectOwned('mdshare_doc_structure', me, 'select=id'); void extra;",
  )],
  ['structure-single-writer', 'another module writes mdshare_structure_generates', 'api/_lib/activity.js', (s) => s + "\nexport async function sneakStructureLog(me) {\n  const { insertOwned } = await import('./tenant.js');\n  return insertOwned('mdshare_structure_generates', me, {});\n}\n"],
  ['structure-single-writer', 'structure.js builds a PostgREST URL of its own', 'api/_lib/structure.js', (s) => s.replace(
    'export async function getStructure(docRow, docId) {',
    'async function leak() { return fetch(`${process.env.SUPABASE_URL}/rest/v1/mdshare_doc_structure?select=id`); }\nexport async function getStructure(docRow, docId) {',
  )],
  ['structure-single-writer', 'the structuregenerate action is missing', 'api/doc.js', (s) => s.replace(/ {2}structuregenerate: \{[\s\S]*?\n {2}\},\n/, '')],
  ['reading-modes-no-raw-html', 'reading-modes.js builds a graph node label with string-concatenated HTML and .innerHTML', 'public/assets/reading-modes.js', (s) => s + "\nfunction sneakInnerHtml(el, c) { el.innerHTML = '<b>' + c.label + '</b>'; }\n"],
  ['reading-modes-no-raw-html', 'reading-modes.js uses insertAdjacentHTML for a quiz option', 'public/assets/reading-modes.js', (s) => s + "\nfunction sneakHtml(el, opt) { el.insertAdjacentHTML('beforeend', '<i>' + opt + '</i>'); }\n"],
];
for (const [id, label, file, fn] of readingModesMutations) {
  test(`invariant "${id}" fails when ${label}`, () => {
    const dir = copyWithPublic();
    try {
      const before = readFileSync(join(dir, file), 'utf8');
      edit(dir, file, fn);
      assert.notEqual(readFileSync(join(dir, file), 'utf8'), before, 'the mutation applied');
      const r = run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, new RegExp(`✗ ${id.replace(/[-]/g, '\\-')} `), r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// HIGH-1 (adversarial review, 2026-12-01): restyle.js/skins.js (public/assets/) are the files an
// untrusted skin's values reach; break-it proof that the new "restyle-no-raw-html" check actually
// fires on the exact class of mistake the review found (string-concatenated HTML + .innerHTML).
const restyleHtmlMutations = [
  ['restyle-no-raw-html', 'restyle.js builds a swatch with string-concatenated HTML and .innerHTML', 'public/assets/restyle.js', (s) => s + "\nfunction sneakInnerHtml(el, c) { el.innerHTML = '<span style=\"background:' + c.paper + '\">' + c.name + '</span>'; }\n"],
  ['restyle-no-raw-html', 'restyle.js uses insertAdjacentHTML for a card label', 'public/assets/restyle.js', (s) => s + "\nfunction sneakHtml(el, name) { el.insertAdjacentHTML('beforeend', '<b>' + name + '</b>'); }\n"],
  ['restyle-no-raw-html', 'skins.js assigns outerHTML from a token value', 'public/assets/skins.js', (s) => s + "\nfunction sneakOuter(el, tokens) { el.outerHTML = '<div style=\"color:' + tokens.ink + '\"></div>'; }\n"],
];
for (const [id, label, file, fn] of restyleHtmlMutations) {
  test(`invariant "${id}" fails when ${label}`, () => {
    const dir = copyWithPublic();
    try {
      const before = readFileSync(join(dir, file), 'utf8');
      edit(dir, file, fn);
      assert.notEqual(readFileSync(join(dir, file), 'utf8'), before, 'the mutation applied');
      const r = run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, new RegExp(`✗ ${id.replace(/[-]/g, '\\-')} `), r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// L8 (adversarial review, 2026-12-02): mcp/package.json had no prepack/prepare script (dist/ is
// gitignored, so a clean checkout's `npm publish` shipped only 2 files, bin.mdshare pointing at
// a missing file), and its "files" list named a README.md that never existed.
test('invariant "mcp-pack-complete" fails when mcp/package.json has no prepack build script', () => {
  const dir = copyRepo();
  try {
    edit(dir, 'mcp/package.json', (s) => s.replace('"prepack": "node scripts/build-local-assets.mjs && tsc",\n    ', ''));
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ mcp-pack-complete /, r.out);
    assert.match(r.out, /no "prepack" script/, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "mcp-pack-complete" fails when "files" lists a path that does not exist', () => {
  const dir = copyRepo();
  try {
    edit(dir, 'mcp/package.json', (s) => s.replace('"README.md"', '"README.md", "CHANGELOG.md"'));
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ mcp-pack-complete /, r.out);
    assert.match(r.out, /CHANGELOG\.md.*does not exist/, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "mcp-pack-complete": the real mcp/package.json passes (dist/ itself, being generated/gitignored, is exempt)', () => {
  const dir = copyRepo();
  try {
    const r = run(dir);
    assert.equal(r.code, 0, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// license-split (2026-12-04, Riley approved /v/cwniY0KxiC): mcp/ stays MIT, everything else
// moves to FSL-1.1-MIT, forward-only; forked third-party code keeps its own licence. Each
// mutation below breaks exactly one of those properties.
test('invariant "license-split" fails when mcp/LICENSE is missing', () => {
  const dir = copyRepo();
  try {
    rmSync(join(dir, 'mcp', 'LICENSE'));
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ license-split /, r.out);
    assert.match(r.out, /mcp\/LICENSE is missing/, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "license-split" fails when mcp/LICENSE is not MIT', () => {
  const dir = copyRepo();
  try {
    writeFileSync(join(dir, 'mcp', 'LICENSE'), 'Apache License 2.0\n');
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ license-split /, r.out);
    assert.match(r.out, /mcp\/LICENSE must be the MIT license text/, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "license-split" fails when root LICENSE loses the FSL text', () => {
  const dir = copyRepo();
  try {
    writeFileSync(join(dir, 'LICENSE'), 'MIT License\n\nCopyright (c) 2026 Riley Lin\n');
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ license-split /, r.out);
    assert.match(r.out, /must contain the Functional Source License/, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "license-split" fails when root LICENSE drops the "mcp/ stays MIT" header note', () => {
  const dir = copyRepo();
  try {
    edit(dir, 'LICENSE', (s) => s.split('\n---\n')[1] ? s.split('\n---\n').slice(1).join('\n---\n') : s.replace(/^[\s\S]*?(# Functional Source License)/, '$1'));
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ license-split /, r.out);
    assert.match(r.out, /header note that mcp\/ stays MIT|stays MIT forever/, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "license-split" fails when docs/third-party/plannotator.md is missing', () => {
  const dir = copyRepo();
  try {
    rmSync(join(dir, 'docs', 'third-party', 'plannotator.md'));
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ license-split /, r.out);
    assert.match(r.out, /docs\/third-party\/plannotator\.md is missing/, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "license-split" fails when docs/third-party/plannotator.md drops the "keeps its own licence" note', () => {
  const dir = copyRepo();
  try {
    edit(dir, 'docs/third-party/plannotator.md', (s) => s.replace(/\*\*2026-12-04 licence-split note:\*\*[\s\S]*?any given time\.\n\n/, ''));
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ license-split /, r.out);
    assert.match(r.out, /must say the forked pieces keep their own original licence/, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "license-split" fails when package.json\'s license field is wrong', () => {
  const dir = copyRepo();
  try {
    edit(dir, 'package.json', (s) => s.replace('"FSL-1.1-MIT"', '"MIT"'));
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ license-split /, r.out);
    assert.match(r.out, /package\.json "license" is "MIT"/, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "license-split" fails when mcp/package.json\'s license field is wrong', () => {
  const dir = copyRepo();
  try {
    edit(dir, 'mcp/package.json', (s) => s.replace('"license": "MIT"', '"license": "FSL-1.1-MIT"'));
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /✗ license-split /, r.out);
    assert.match(r.out, /mcp\/package\.json "license" is "FSL-1\.1-MIT"/, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "license-split": the real repo passes', () => {
  const dir = copyRepo();
  try {
    const r = run(dir);
    assert.equal(r.code, 0, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invariant "video-deps-isolated": the real repo passes', () => {
  const r = run(ROOT);
  assert.doesNotMatch(r.out, /✗ video-deps-isolated/, r.out);
});

test('invariant "video-deps-isolated" fails when Remotion/React reach the CLI or app dependencies, or a CLI entrypoint imports them statically', () => {
  for (const [file, fn] of [
    ['package.json', (t) => { const v = JSON.parse(t); v.dependencies = { ...(v.dependencies || {}), react: '19.0.0' }; return JSON.stringify(v, null, 2); }],
    ['mcp/package.json', (t) => { const v = JSON.parse(t); v.dependencies = { ...(v.dependencies || {}), remotion: '4.0.549' }; return JSON.stringify(v, null, 2); }],
    ['mcp/bin/mdshare-video.mjs', (t) => `import { bundle } from '@remotion/bundler';\n${t}`],
  ]) {
    const dir = copyRepo();
    try {
      edit(dir, file, fn);
      const r = run(dir);
      assert.equal(r.code, 1, `${file}: ${r.out}`);
      assert.match(r.out, /✗ video-deps-isolated /, `${file}: ${r.out}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// Remote MCP + OAuth (2026-12-10): each new invariant fires on a break-it-on-purpose edit.
const remoteMcpMutations = [
  ['oauth-secrets-hashed', 'the access token is stored raw', 'api/_lib/agent-tokens.js', (s) => s.replace('token_hash: sha256Hex(accessToken), expires_at: expiresAt, scopes,', 'token_hash: accessToken, expires_at: expiresAt, scopes,')],
  ['oauth-secrets-hashed', 'the refresh token is stored raw on rotation', 'api/_lib/agent-tokens.js', (s) => s.replace('refresh_hash: refresh.hash, refresh_expires_at: refreshExpiresAt,\n  });\n  if (!result.ok', 'refresh_hash: refresh.secret, refresh_expires_at: refreshExpiresAt,\n  });\n  if (!result.ok')],
  ['oauth-secrets-hashed', 'the authorization code is stored raw', 'api/_lib/oauth.js', (s) => s.replace('code_hash: sha256Hex(code),', 'code_hash: code,')],
  ['oauth-secrets-hashed', 'a migration adds a raw refresh token column', 'migrations/033_oauth.sql', (s) => `${s}\nALTER TABLE mdshare_agent_tokens ADD COLUMN IF NOT EXISTS refresh_token text;\n`],
  ['oauth-redirect-exact', 'the redirect_uri is matched by prefix', 'api/_lib/oauth.js', (s) => s.replace('client.redirect_uris.some((u) => equalStrings(u, redirectUri))', 'client.redirect_uris.some((u) => redirectUri.startsWith(u))')],
  ['oauth-redirect-exact', 'a redirect goes to the raw query value', 'api/_lib/oauth.js', (s) => s.replace("return redirectTo(req, res, c.redirectUri, { error: 'access_denied'", "return redirectTo(req, res, req.query.redirect_uri, { error: 'access_denied'")],
  ['oauth-redirect-exact', 'registration accepts plain http to a real host', 'api/_lib/oauth.js', (s) => s.replace("return u.protocol === 'http:' && LOOPBACK.has(u.hostname);", "return u.protocol === 'http:';")],
  ['oauth-redirect-exact', 'a second Location header is set outside redirectTo', 'api/_lib/oauth.js', (s) => s.replace("function pageHeaders(res) {", "function pageHeaders(res) {\n  res.setHeader('Location', '/');")],
  ['oauth-consent-csrf', 'the consent POST skips the Origin check', 'api/_lib/oauth.js', (s) => s.replace("  if (!sameOrigin(req)) return refuse(403, 'This form must be submitted from the mdshare consent page itself.');\n", '')],
  ['oauth-consent-csrf', 'the ticket is no longer bound to the signed-in user', 'api/_lib/oauth.js', (s) => s.replace('!t || t.uid !== me.uid || ', '!t || ')],
  ['oauth-consent-csrf', 'the consent page can be framed', 'api/_lib/oauth.js', (s) => s.replace("  res.setHeader('X-Frame-Options', 'DENY');\n", '')],
  ['oauth-consent-csrf', 'the granted scopes come from the app\'s request, not the ticked boxes', 'api/_lib/oauth.js', (s) => s.replace("const posted = [].concat(p.scope ?? []).filter((s) => typeof s === 'string');", "const posted = c.requested.length ? c.requested : [].concat(p.scope ?? []).filter((s) => typeof s === 'string');")],
  ['oauth-pkce-s256', 'the plain method is accepted', 'api/_lib/oauth.js', (s) => s.replace("if (one(p.code_challenge_method) !== 'S256') return fail(", "if (one(p.code_challenge_method) !== 'S256' && one(p.code_challenge_method) !== 'plain') return fail(")],
  ['oauth-pkce-s256', 'the verifier is compared without hashing', 'api/_lib/oauth.js', (s) => s.replace('equalStrings(b64urlSha256(verifier), row.code_challenge)', 'equalStrings(verifier, row.code_challenge)')],
  ['oauth-pkce-s256', 'the metadata advertises plain', 'api/_lib/oauth.js', (s) => s.replace("code_challenge_methods_supported: ['S256']", "code_challenge_methods_supported: ['S256', 'plain']")],
  ['oauth-pkce-s256', 'a code is redeemable more than once', 'api/_lib/oauth.js', (s) => s.replace('&used_at=is.null`', '`')],
  ['mcp-bearer-only', '/mcp falls back to the cookie session', 'api/_lib/mcp-remote.js', (s) => s.replace("import { resolveAgentToken, parseBearer } from './agent-tokens.js';", "import { resolveAgentToken, parseBearer } from './agent-tokens.js';\nimport { sessionOwner } from './tenant.js';\nvoid sessionOwner;")],
  ['mcp-bearer-only', 'the in-process request forwards the cookie', 'api/_lib/mcp-remote.js', (s) => s.replace("const headers = { authorization: `Bearer ${token}`, ...clientAddressHeaders(origReq) };", "const headers = { authorization: `Bearer ${token}`, ...clientAddressHeaders(origReq), cookie: origReq.headers.cookie };")],
  ['mcp-bearer-only', 'the in-process request gets every header of the caller (spread)', 'api/_lib/mcp-remote.js', (s) => s.replace("const headers = { authorization: `Bearer ${token}`, ...clientAddressHeaders(origReq) };", "const headers = { ...origReq.headers, authorization: `Bearer ${token}`, ...clientAddressHeaders(origReq) };")],
  ['mcp-bearer-only', 'the forwarded header allow-list grows', 'api/_lib/mcp-remote.js', (s) => s.replace("const FORWARDED = ['user-agent', 'host'];", "const FORWARDED = ['user-agent', 'host', 'origin'];")],
  ['mcp-bearer-only', 'a missing token is served anonymously', 'api/_lib/mcp-remote.js', (s) => s.replace("  if (!raw) return send(res, 401,", "  if (!raw) return send(res, 200,")],
  ['mcp-bearer-only', 'the Origin check is gone', 'api/_lib/mcp-remote.js', (s) => s.replace("  if (!originAllowed(req)) return send(res, 403, rpcError(null, -32000, 'Origin not allowed'));\n", '')],
  ['oauth-no-session-minting', 'an OAuth app may mint an entry link', 'api/auth.js', (s) => s.replace("if (agentAuth.present && agentAuth.oauth) return res.status(403).json({ error: 'An app connected with OAuth cannot create an entry link' });\n", '')],
  ['mcp-one-tool-table', 'the remote endpoint defines its own tool schema', 'api/_lib/mcp-remote.js', (s) => `${s}\nexport const OWN = [{ name: 'x', inputSchema: { type: 'object' } }];\n`],
  ['mcp-one-tool-table', 'a route is missing from vercel.json', 'vercel.json', (s) => s.replace('"destination": "/api/auth?mcp=1"', '"destination": "/api/auth?mcp=2"')],
  ['mcp-one-tool-table', 'tools-core reads the environment', 'mcp/src/tools-core.js', (s) => s.replace('const MAX_RESULT_CHARS = 20000;', 'const MAX_RESULT_CHARS = Number(process.env.X) || 20000;')],
];
for (const [id, label, file, fn] of remoteMcpMutations) {
  test(`invariant "${id}" fails when ${label}`, () => {
    const dir = copyRepo();
    try {
      const before = readFileSync(join(dir, file), 'utf8');
      edit(dir, file, fn);
      assert.notEqual(readFileSync(join(dir, file), 'utf8'), before, 'the mutation applied');
      const r = run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, new RegExp(`✗ ${id.replace(/[-]/g, '\\-')} `), r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
// ---- motion-island-safe (motion-block-2026-12-10)
test('invariant "motion-island-safe": the real repo passes', () => {
  const r = run(ROOT);
  assert.doesNotMatch(r.out, /✗ motion-island-safe/, r.out);
});
test('invariant "motion-island-safe" fires: a page-wide loader, a second loadMotionIsland call, HTML built from data, a stale bundle', () => {
  const cases = [
    ['api/_lib/ui.js', (t) => `${t}\nexport const BAD = '<script src="/vendor/motion-island-1.js"></script>';\n`, /page-wide loader/],
    ['public/assets/blocks.js', (t) => t.replace("function defineMotion() {", "function defineMotion() { loadMotionIsland();"), /loadMotionIsland\(\) must be defined once/],
    ['mcp/video/src/templates/Flow.jsx', (t) => `${t}\nexport const X = (p) => <div dangerouslySetInnerHTML={{ __html: p.label }} />;\n`, /builds HTML or code from data/],
    ['motion-island/src/entry.jsx', (t) => `${t}\nconst h = (el, s) => { el.innerHTML = s; };\n`, /builds HTML or code from data/],
    ['mcp/video/src/lib/scene.js', (t) => `${t}\n// touched without rebuilding the bundle\n`, /stale/],
  ];
  for (const [file, fn, re] of cases) {
    const dir = copyRepo();
    try {
      if (file === 'api/_lib/ui.js' && !readFileSync(join(dir, file), 'utf8')) throw new Error('fixture');
      edit(dir, file, fn);
      const r = run(dir);
      assert.equal(r.code, 1, `${file}: ${r.out}`);
      assert.match(r.out, /✗ motion-island-safe /, `${file}: ${r.out}`);
      assert.match(r.out, re, `${file}: ${r.out}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// Server-side images (2026-12-11): the paid-call guard fires on break-it-on-purpose edits.
const imageMutations = [
  ['another module reads the provider key', 'api/pin.js', (s) => `${s}\nconst leak = process.env.MONID_API_KEY;\n`],
  ['another module names the provider host', 'api/doc.js', (s) => `${s}\nconst h = 'https://api.monid.ai/v1/run';\n`],
  ['another module touches the job table', 'api/doc.js', (s) => `${s}\nconst t = 'mdshare_image_jobs';\n`],
  ['client code carries the key', 'mcp/src/tools-core.js', (s) => `${s}\n// x\nconst k = "MONID_API_KEY";\n`],
  ['a third outbound fetch appears', 'api/_lib/image-gen.js', (s) => `${s}\nexport const extra = () => fetch('https://example.com');\n`],
  ['the Monid call may follow redirects', 'api/_lib/image-gen.js', (s) => s.replace("redirect: 'error',", "redirect: 'follow',")],
  ['the download follows redirects', 'api/_lib/image-gen.js', (s) => s.replace("{ redirect: 'manual', signal", "{ redirect: 'follow', signal")],
  ['the download skips the host allow-list', 'api/_lib/image-gen.js', (s) => s.replace("const u = allowedImageUrl(url);\n  if (!u) return { error: 'url_not_allowed' };", 'const u = new URL(url);')],
  ['the allow-list accepts any .com host', 'api/_lib/image-gen.js', (s) => s.replace("const ALIBABA_HOST = /^dashscope[a-z0-9-]*\\.(?:[a-z0-9-]+\\.)*aliyuncs\\.com$/;", "const ALIBABA_HOST = /\\.com$/;")],
  ['plain http is accepted', 'api/_lib/image-gen.js', (s) => s.replace("u.protocol !== 'https:' || u.username", "u.username")],
  ['the test host is always allowed', 'api/_lib/image-gen.js', (s) => s.replace('if (!process.env.MDSHARE_MONID_BASE) return null;', '')],
  ['every user is unlimited', 'api/_lib/image-gen.js', (s) => s.replace('const maxMonth = owner ? null : monthlyLimit();', 'const maxMonth = null;')],
  ['the daily rail is gone', 'api/_lib/image-gen.js', (s) => s.replace('const maxDay = owner ? ownerDailyLimit() : monthlyLimit();', 'const maxDay = 1000000;')],
  ['the job is inserted without the atomic reservation', 'api/_lib/image-gen.js', (s) => s.replace('let started = await startImageJob(uid,', "await insertOwned('mdshare_image_jobs', me, {}); let started = await startImageJob(uid,")],
  ['the key is logged', 'api/_lib/image-gen.js', (s) => s.replace("const key = process.env.MONID_API_KEY;", "const key = process.env.MONID_API_KEY; console.log(key);")],
  ['the key is put in an error message', 'api/_lib/image-gen.js', (s) => s.replace("throw new MonidError('operator', 'no_key', 'MONID_API_KEY is not set', 0);", "throw new MonidError('operator', 'no_key', `bad key ${key}`, 0);")],
  ['the SQL lets anyone be unlimited', 'migrations/034_image_jobs.sql', (s) => s.replace('IF p_max_month IS NULL AND p_owner <> 1 THEN', 'IF p_max_month IS NULL AND p_owner < 0 THEN')],
  ['tenant accepts an unlimited non-owner', 'api/_lib/tenant.js', (s) => s.replace('if (maxMonth === null && uid !== SITE_OWNER_UID) throw', 'if (false) throw')],
];
for (const [label, file, fn] of imageMutations) {
  test(`invariant "image-spend-guarded" fails when ${label}`, () => {
    const dir = copyRepo();
    try {
      const before = readFileSync(join(dir, file), 'utf8');
      edit(dir, file, fn);
      assert.notEqual(readFileSync(join(dir, file), 'utf8'), before, 'the mutation applied');
      const r = run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /✗ image-spend-guarded /, r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// ---- paid-calls-through-ledger (launch P4, 2026-12-11): every outbound paid call is reserved first.
test('invariant "paid-calls-through-ledger": the real repo passes', () => {
  const r = run(ROOT);
  assert.doesNotMatch(r.out, /✗ paid-calls-through-ledger/, r.out);
});
const ledgerMutations = [
  ['openaiRequest fetches BEFORE it reserves', 'api/_lib/spend.js', (s) => s.replace(/ {2}await reserveSpend\(me, feature, estimateMicro\([^\n]*\n/, '').replace('    clearTimeout(timer);\n  }\n}', '    clearTimeout(timer);\n  }\n  await reserveSpend(me, feature, 1);\n}'), /BEFORE it calls fetch/],
  ['a second fetch() appears in spend.js', 'api/_lib/spend.js', (s) => `${s}\nexport const leak = () => fetch('/x');\n`, /exactly one fetch/],
  ['a module calls OpenAI itself (host)', 'api/_lib/topics.js', (s) => `${s}\nconst sneaky = () => globalThis.fetch('https://api.openai.com/v1/chat/completions');\n`, /names the OpenAI host\/key/],
  ['a module reads the OpenAI base url', 'api/_lib/skins.js', (s) => `${s}\nconst base = process.env.OPENAI_BASE_URL;\nvoid base;\n`, /names the OpenAI host\/key/],
  ['a module reads the OpenAI key', 'api/_lib/embeddings.js', (s) => `${s}\nconst k = process.env.OPENAI_API_KEY;\nvoid k;\n`, /names the OpenAI host\/key/],
  ['a module fetches a literal external URL', 'api/_lib/structure.js', (s) => `${s}\nexport const peek = () => fetch('https://api.example-ai.com/v1/complete');\n`, /literal external URL/],
  ['a call site names a feature the ledger does not know', 'api/_lib/inline-cards.js', (s) => s.replace("openaiRequest(args.me, 'inline_answer',", "openaiRequest(args.me, 'inline_answers',"), /not in FEATURES/],
  ['the global budget can be switched off (0 means no cap)', 'api/_lib/spend.js', (s) => s.replace('positiveNumber(process.env.MDSHARE_DAILY_SPEND_CAP_USD) ?? DEFAULT_DAILY_SPEND_CAP_USD', 'Number(process.env.MDSHARE_DAILY_SPEND_CAP_USD) || Infinity'), /never "no cap"/],
  ['the default budget is not $5', 'api/_lib/spend.js', (s) => s.replace('DEFAULT_DAILY_SPEND_CAP_USD = 5;', 'DEFAULT_DAILY_SPEND_CAP_USD = 500;'), /default 5/],
  ['the app decides who is exempt', 'api/_lib/spend.js', (s) => s.replace('const out = await ledgerReserve(', 'if (uidOf(me) === 1) return { code: 0 };\n  const out = await ledgerReserve('), /exemption lives only in the SQL/],
  ['a feature has no per-user cap', 'api/_lib/spend.js', (s) => s.replace("restyle: { label: 'restyle', userDaily: 20 },", "restyle: { label: 'restyle', userDaily: 0 },"), /positive userDaily/],
  ['a global refusal is no longer a 429', 'api/_lib/spend.js', (s) => s.replace("if (out.code === 2) {\n    throw new Refused(429,", "if (out.code === 2) {\n    throw new Refused(200,"), /both a 429/],
  ['the image path ships without reserving spend', 'api/_lib/image-gen.js', (s) => s, /image generation is a paid provider call/, { create: 'export async function generateImage() { return fetch("x"); }\n' }],
  ['the image path stops reserving spend before it calls Monid', 'api/_lib/image-gen.js', (s) => s.replace("await reserveSpend(me, 'image', Math.ceil(model.estimateUsd * 1e6));", ''), /image generation is a paid provider call/],
  ['the SQL drops the global lock', 'migrations/035_spend_ledger.sql', (s) => s.replace("PERFORM pg_advisory_xact_lock(hashtext('mdshare_reserve_spend')::bigint);", ''), /ONE global advisory lock/],
  ['the SQL exempts someone other than user #1', 'migrations/035_spend_ledger.sql', (s) => s.replace('IF p_owner <> 1 THEN', 'IF p_owner <> 2 THEN'), /exempts exactly user #1/],
  ['the SQL lets a call overshoot the budget', 'migrations/035_spend_ledger.sql', (s) => s.replace('v_tripped OR v_total + p_est_micro > p_cap_micro', 'v_tripped OR v_total > p_cap_micro'), /refuses a call that would pass/],
  ['the SQL stops counting per-user calls atomically', 'migrations/035_spend_ledger.sql', (s) => s.replace('WHERE u.calls < p_user_max', 'WHERE true'), /only while under p_user_max/],
  ['the SQL trips the day only when exceeded, never when reached', 'migrations/035_spend_ledger.sql', (s) => s.replace('v_total >= p_cap_micro AND NOT v_tripped', 'v_total > p_cap_micro AND NOT v_tripped'), /not only when it is exceeded/],
  ['the SQL alerts on every refusal, not once a day', 'migrations/035_spend_ledger.sql', (s) => s.replace(/ON CONFLICT \(day\) DO NOTHING;\n\s*GET DIAGNOSTICS v_rows = ROW_COUNT;/, 'ON CONFLICT (day) DO NOTHING;\n              v_rows := 1;'), /once per day/],
];
for (const [label, file, fn, re, opts] of ledgerMutations) {
  test(`invariant "paid-calls-through-ledger" fires when ${label}`, () => {
    const dir = copyRepo();
    try {
      if (opts && opts.create) writeFileSync(join(dir, file), opts.create);
      else {
        const before = readFileSync(join(dir, file), 'utf8');
        edit(dir, file, fn);
        assert.notEqual(readFileSync(join(dir, file), 'utf8'), before, 'the mutation applied');
      }
      const r = run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /✗ paid-calls-through-ledger /, r.out);
      assert.match(r.out, re, r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// ---- bounded-text-regex (red team 2026-12-11): unbounded markdown-shaped regexes are a DoS on every publish
const boundedRegexMutations = [
  ['bounded-text-regex', 'the lint image regex is unbounded again', 'api/_lib/lint.js', (s) => s.replace('/!\\[([^\\]]{0,500})\\]\\((?!\\s)(?:data:[^)\\s\\][(]*|[^)\\s][^)]{0,2000})\\)/g', '/!\\[([^\\]]*)\\]\\(([^)\\s]+)[^)]*\\)/g')],
  ['bounded-text-regex', 'plainText link regex is unbounded again', 'api/_lib/search.js', (s) => s.replace('/\\[([^\\]]{1,500})\\]\\([^)]{0,2000}\\)/g', '/\\[([^\\]]+)\\]\\([^)]*\\)/g')],
  ['bounded-text-regex', 'plainText folds pipes with surrounding whitespace again', 'api/_lib/search.js', (s) => s.replace('const PIPE_RE = /\\|/g;', 'const PIPE_RE = /\\s*\\|\\s*/g;')],
  ['bounded-text-regex', 'plainText collapses dot runs with the ambiguous group again', 'api/_lib/search.js', (s) => s.replace('const DOTS_RE = /(?<!\\s)\\s*·(?:\\s*·)+\\s*/g;', 'const DOTS_RE = /(\\s*·\\s*){2,}/g;')],
  ['bounded-text-regex', 'a new unbounded image regex appears in inline-cards', 'api/_lib/inline-cards.js', (s) => `${s}\nconst NEW_IMG = /!\\[([^\\]]*)\\]\\(x\\)/g;\nvoid NEW_IMG;\n`],
];
for (const [id, label, file, fn] of boundedRegexMutations) {
  test(`invariant "${id}" fails when ${label}`, () => {
    const dir = copyRepo();
    try {
      const before = readFileSync(join(dir, file), 'utf8');
      edit(dir, file, fn);
      assert.notEqual(readFileSync(join(dir, file), 'utf8'), before, 'the mutation applied');
      const r = run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, new RegExp(`✗ ${id.replace(/[-]/g, '\\-')} `), r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// ---- abuse-reports-safe (launch-2026-12-11 P2)
const abuseMutations = [
  ['another file names the abuse table', 'api/pin.js', (s) => `${s}\nexport const LEAK = 'mdshare_abuse_reports';\n`],
  ['abuse.js writes with patchOwned itself', 'api/_lib/abuse.js', (s) => `${s}\nexport const sneak = (me) => patchOwned('mdshare_pastes', me, 'id=eq.x', { is_public: true });\n`],
  ['unpublishing is no longer exactly the Share toggle write', 'api/_lib/abuse.js', (s) => s.replace('{ is_public: false });', '{ is_public: false, pinned: false });')],
  ['the intake stops rate-limiting', 'api/_lib/abuse.js', (s) => s.replace('REPORT_LIMIT.check(clientIp(req))', '({ allowed: true })')],
  ['a report stores the raw address', 'api/_lib/abuse.js', (s) => s.replace('ip_hash: ipHash }', 'ip_hash: ipHash, ip: clientIp(req) }')],
  ['the form page loads a script', 'api/_lib/abuse.js', (s) => s.replace('<form class="report-card"', '<script src="https://cdn.example/x.js"></script><form class="report-card"')],
  ['the Report link is shown to the owner too', 'api/_lib/abuse.js', (s) => s.replace('isPublic === true && !owner', 'isPublic === true')],
  ['a report is accepted for the reporter\'s own page', 'api/_lib/abuse.js', (s) => s.replace('row.is_public !== true || viewerOwns(row, req, res)', 'row.is_public !== true')],
  ['anyone can read the reports', 'api/_lib/tenant.js', (s) => s.replace("export async function openAbuseReports(me, { limit = 100 } = {}) {\n  if (!isAdmin(me)) throw new Refused(403, 'Owner only');", 'export async function openAbuseReports(me, { limit = 100 } = {}) {')],
  ['anyone can close reports', 'api/_lib/tenant.js', (s) => s.replace("(!isAdmin(actor) || status === 'auto_unpublished')", '(status === \'auto_unpublished\')')],
  ['the takedown route skips the owner check', 'api/auth.js', (s) => s.replace("  if (!isAdmin(me)) return res.status(me ? 403 : 401).json({ error: 'Owner only' });\n  if (typeof body.report_id", "  if (typeof body.report_id")],
  ['the takedown is called from another route', 'api/dashboard.js', (s) => `${s.replace("import { inboxSectionHtml, inboxReports }", "import { inboxSectionHtml, inboxReports, takedownReport }")}\nexport const sneak = (me) => takedownReport(me, 'x');\n`],
  ['the intake accepts a post from another site', 'api/_lib/abuse.js', (s) => s.replace('if (crossSite(req)) return', 'if (false) return')],
  ['/report gets its own function', 'api/render.js', (s) => s.replace("if (req.query.kind === 'report') return reportRoute(req, res);", '')],
];
for (const [label, file, fn] of abuseMutations) {
  test(`invariant "abuse-reports-safe" fails when ${label}`, () => {
    const dir = copyRepo();
    try {
      const before = readFileSync(join(dir, file), 'utf8');
      edit(dir, file, fn);
      assert.notEqual(readFileSync(join(dir, file), 'utf8'), before, 'the mutation applied');
      const r = run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /✗ abuse-reports-safe /, r.out);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
