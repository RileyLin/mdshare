import test from 'node:test';
import assert from 'node:assert/strict';

// A git hook (e.g. pre-push) exports GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE. Inheriting them makes
// `git -C <tmpdir>` operate on the REAL repository, so a scratch repo's commits land on the branch
// being pushed. Always strip the repo-locating variables before running git in a scratch dir.
for (const k of Object.keys(process.env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PREFIX|NAMESPACE|CEILING_DIRECTORIES)$/.test(k)) delete process.env[k]; // also for scripts this test calls
function cleanGitEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PREFIX|NAMESPACE|CEILING_DIRECTORIES)$/.test(k)) delete env[k];
  return env;
}

const { classify } = await import('../scripts/risk-tier.mjs');
const f = (path, added = 1, deleted = 0) => ({ path, added, deleted });

test('UI, renderer, docs and added tests ship automatically', () => {
  const r = classify([f('public/assets/render.js', 20, 5), f('public/assets/mdshare.css', 3, 3), f('api/render.js', 4, 2), f('CLAUDE.md', 1, 1), f('e2e/run.mjs', 30, 0), f('tests/new.test.mjs', 40, 0), f('e2e/proof/x.png', 0, 9)]);
  assert.equal(r.tier, 'auto');
  assert.deepEqual(r.reasons, []);
});

test('privacy, auth, routes, deps, schema and the pipeline need the owner', () => {
  for (const p of ['api/auth.js', 'api/_lib/access.js', 'api/_lib/agent-tokens.js', 'api/pin.js', 'api/archify-render.js', 'vercel.json', 'package.json', 'package-lock.json', 'migrations/009_x.sql', '.github/workflows/ci.yml', 'scripts/risk-tier.mjs', 'scripts/check-invariants.mjs', 'eslint.config.js', 'api/health.js']) {
    const r = classify([f(p)]);
    assert.equal(r.tier, 'owner', p);
    assert.match(r.reasons[0], new RegExp(`^${p.replace(/[.]/g, '\\.')}: `));
  }
});

test('path tricks, new server files and deletions need the owner (adversarial review findings)', () => {
  for (const p of ['./api/auth.js', 'api/../api/auth.js', 'api//auth.js', '././scripts/risk-tier.mjs']) assert.equal(classify([f(p)]).tier, 'owner', p);
  assert.equal(classify([{ path: 'api/_lib/new-helper.js', added: 10, deleted: 0, status: 'A' }]).tier, 'owner');
  assert.equal(classify([{ path: 'api/render.js', added: 3, deleted: 1, status: 'M' }]).tier, 'auto');
  assert.equal(classify([{ path: 'e2e/old-feature.mjs', added: 0, deleted: 0, status: 'D' }]).tier, 'owner');
});

test('a sensitive file renamed to an innocent path is still owner tier (git diff --no-renames)', async () => {
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { changedFiles } = await import('../scripts/risk-tier.mjs');
  const d = mkdtempSync(join(tmpdir(), 'tier-'));
  const git = (...a) => execFileSync('git', ['-C', d, ...a], { encoding: 'utf8', env: { ...cleanGitEnv(), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  git('init', '-q', '-b', 'main');
  mkdirSync(join(d, 'api'));
  writeFileSync(join(d, 'api', 'auth.js'), 'export const x = 1;\n'.repeat(20));
  git('add', '.'); git('commit', '-q', '-m', 'base');
  mkdirSync(join(d, 'lib')); git('mv', 'api/auth.js', 'lib/helper.js'); git('commit', '-q', '-m', 'rename');
  const cwd = process.cwd(); process.chdir(d);
  try {
    const files = changedFiles('HEAD~1', 'HEAD');
    assert.deepEqual(files.map((x) => `${x.status} ${x.path}`).sort(), ['A lib/helper.js', 'D api/auth.js']);
    assert.equal(classify(files).tier, 'owner');
  } finally { process.chdir(cwd); }
});

test('removing or rewriting test lines needs the owner, even in a UI change', () => {
  const r = classify([f('public/assets/app.js', 10, 2), f('e2e/run.mjs', 3, 1)]);
  assert.equal(r.tier, 'owner');
  assert.deepEqual(r.reasons, ['e2e/run.mjs: removes or rewrites 1 line(s) of tests']);
  assert.equal(classify([f('tests/visibility.test.mjs', 0, 5)]).tier, 'owner');
});

// C2c (contract/PLAN.md §5/§8): mcp/ is now a write-capable, auth-bearing agent surface (the
// style:write tools can restyle a document) -- any change under mcp/src/ needs the owner, the
// same way a new api/ server file or agent-tokens.js does.
//
// L9 (adversarial review, 2026-12-02): the original rule covered only mcp/src/ -- the PUBLISHED
// package surface (mcp/package.json: dependencies, a postinstall that would run on every user's
// machine, bin, files; mcp/package-lock.json: published dependency pins; mcp/bin/mdshare-cli.mjs:
// password login, writes the token file, publish/resolve with the token) stayed `auto`, and a
// test even PINNED mcp/bin/mdshare-cli.mjs as `auto` -- the exact gap the review found and the
// exact line this test used to assert. Widened to cover all three; mcp/README.md and the
// gitignored/generated mcp/dist/ stay `auto` on purpose (no new capability either carries).
test('mcp/src/, mcp/bin/, and the published manifest/lockfile are all sensitive -- a write-capable agent surface, not just read-only sharing', () => {
  for (const p of ['mcp/src/tools.ts', 'mcp/src/index.ts', 'mcp/src/new-helper.ts', 'mcp/bin/mdshare-cli.mjs', 'mcp/package.json', 'mcp/package-lock.json', 'mcp/tsconfig.json']) {
    const r = classify([f(p)]);
    assert.equal(r.tier, 'owner', p);
    assert.match(r.reasons[0], /mcp server/);
  }
  // Outside that set (the gitignored/generated dist/, README) is unaffected -- neither carries a
  // new capability.
  assert.equal(classify([f('mcp/README.md')]).tier, 'auto');
  assert.equal(classify([f('mcp/dist/index.js')]).tier, 'auto');
});

test('mcp/src/ mutation proof: without the SENSITIVE entry, the same files are wrongly auto tier', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  // os.tmpdir(), not a hardcoded home path: CI runners have no /home/node. The file is one small
  // module and is removed in finally{}.
  const d = mkdtempSync(join(tmpdir(), 'tier-mcp-mutant-'));
  try {
    const src = readFileSync(new URL('../scripts/risk-tier.mjs', import.meta.url), 'utf8');
    const mutated = src.replace("  [/^mcp\\/(src\\/|bin\\/|package(-lock)?\\.json$|tsconfig\\.json$)/, 'mcp server: write-capable agent surface (style:write tools can restyle a document; the published manifest/lockfile/bin ship to every install; tsconfig controls what dist/ contains)'],\n", '');
    assert.notEqual(mutated, src, 'mutation did not remove the mcp/src/ SENSITIVE entry -- update this test to match the real source line');
    const mutantPath = `${d}/risk-tier-mutant.mjs`;
    writeFileSync(mutantPath, mutated);
    const { classify: mutantClassify } = await import(mutantPath);
    assert.equal(mutantClassify([f('mcp/src/tools.ts')]).tier, 'auto', 'mutant (no mcp/ rule) should wrongly call this auto -- proving the real rule is what catches it');
    assert.equal(mutantClassify([f('mcp/bin/mdshare-cli.mjs')]).tier, 'auto', 'mutant (no mcp/ rule) should wrongly call the published CLI auto too (L9)');
    assert.equal(mutantClassify([f('mcp/package.json')]).tier, 'auto', 'mutant (no mcp/ rule) should wrongly call the published manifest auto too (L9)');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
