// tests/doc-endings-lint.test.mjs — dynamic document endings (2026-12-06), item 7: the
// publish-checks bug where `api/_lib/lint.js` reported ':::question is not a block mdshare
// knows (... will show as plain text)' even though question cards render as real cards (and
// `:::verdict` is silently and intentionally stripped, never shown as text either). Proves the
// fix fires correctly AND that the pre-fix code would have failed these same assertions
// (ship-with-checks rule 4: a mutation that restores the old behaviour must make this test fail).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { lintMarkdown } from '../api/_lib/lint.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LINT_PATH = join(ROOT, 'api', '_lib', 'lint.js');
const LINT_SRC = readFileSync(LINT_PATH, 'utf8');

const rules = (md) => lintMarkdown(md).warnings.map((w) => w.rule);

test(':::question is recognised -- no "unknown-block" warning', () => {
  const md = '# T\n\n:::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::\n';
  assert.ok(!rules(md).includes('unknown-block'), `:::question must not be reported as unknown (got ${JSON.stringify(rules(md))})`);
});

test(':::question-multi / :::question-text are also recognised', () => {
  assert.ok(!rules('# T\n\n:::question-multi\nPick any?\n\n- [ ] A\n:::\n').includes('unknown-block'));
  assert.ok(!rules('# T\n\n:::question-text\nAsk?\n:::\n').includes('unknown-block'));
});

test('an UNCLOSED :::question still warns -- it opens/closes like any other directive', () => {
  assert.ok(rules('# T\n\n:::question\nShip it?\n\n- [ ] Yes\n').includes('unclosed-block'));
});

test(':::verdict (the bare marker, no body, no closing fence) is recognised with NO warning at all', () => {
  const md = '# T\n\n![x](media:abc1234567)\n\nSome text.\n\n:::verdict\n\nMore text.\n';
  const r = lintMarkdown(md).warnings;
  assert.deepEqual(r, [], `a bare :::verdict marker must produce zero warnings (got ${JSON.stringify(r)})`);
});

test(':::verdict never triggers an "unclosed-block" warning (it never opens anything to close)', () => {
  const md = '# T\n\n:::verdict\n\n:::note Heads up\ntext\n:::\n';
  assert.ok(!rules(md).includes('unclosed-block'), `:::verdict must never be tracked as an open block (got ${JSON.stringify(rules(md))})`);
});

test('an unrelated unknown block (e.g. :::sidebar) still warns -- the fix is scoped to question/verdict only', () => {
  assert.ok(rules('# T\n\n:::sidebar\nx\n:::\n').includes('unknown-block'));
});

// ---------- Mutation proof: the EXACT pre-fix behaviour must fail this test's own assertions ----------
// api/_lib/lint.js has zero imports of its own, so a mutated copy can be written alone (no need
// to copy the rest of the repo, unlike a mutation of e.g. api/doc.js elsewhere in this suite) --
// same mkdtempSync(tmpdir())+dynamic-import-with-cache-busting-query pattern those tests use
// (ship-with-checks rule 4: never a hardcoded /home/node path in a committed test).
async function loadLintFromSrc(src) {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-lint-mut-'));
  const file = join(dir, 'lint.mjs');
  writeFileSync(file, src);
  try {
    return await import(`${file}?c=${Date.now()}-${Math.random()}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('mutation proof: reverting to the pre-fix question-recognition line makes :::question warn "unknown-block" again', async () => {
  const OLD = "      } else if (DIRECTIVES.includes(dm[1]) || QUESTION_WORDS.includes(dm[1])) {";
  const REVERTED = "      } else if (DIRECTIVES.includes(dm[1])) {";
  assert.equal(LINT_SRC.split(OLD).length - 1, 1, 'the exact question-recognition line must exist exactly once for this mutation to target it');
  const mutated = LINT_SRC.replace(OLD, REVERTED);
  assert.notEqual(mutated, LINT_SRC);
  const L = await loadLintFromSrc(mutated);
  const warns = L.lintMarkdown('# T\n\n:::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::\n').warnings.map((w) => w.rule);
  assert.ok(warns.includes('unknown-block'), 'without the fix, :::question is reported as an unknown block -- reproducing the exact bug this feature fixes');
});

test('mutation proof: removing the dedicated VERDICT_WORD branch makes :::verdict warn "unknown-block" (the pre-fix bug for the marker too)', async () => {
  const OLD = "      if (dm[1] === VERDICT_WORD) {\n        // F8: a bare `:::verdict` line (render.js's extractVerdictMarker(): no body, no closing\n        // fence to track) is known, recognised, nothing to warn about. Anything else that still\n        // starts with the word `verdict` (`:::verdict please`, `:::verdict:`) is NOT the marker\n        // render.js actually recognises -- it renders as literal text with no verdict bar, so\n        // warn the same way an unknown block would, instead of silently saying nothing.\n        if (!VERDICT_MARKER_FULL_RE.test(raw)) add('verdict-marker', 'warn', n, 'This line starts with \":::verdict\" but is not exactly that on its own line; the renderer only recognises a bare \":::verdict\" marker (nothing after it), so this will show as plain text with no verdict bar.');\n      } else if (DIRECTIVES.includes(dm[1]) || QUESTION_WORDS.includes(dm[1])) {";
  const REVERTED = "      if (DIRECTIVES.includes(dm[1]) || QUESTION_WORDS.includes(dm[1])) {";
  assert.equal(LINT_SRC.split(OLD).length - 1, 1, 'the exact verdict-recognition block must exist exactly once for this mutation to target it');
  const mutated = LINT_SRC.replace(OLD, REVERTED);
  assert.notEqual(mutated, LINT_SRC);
  const L = await loadLintFromSrc(mutated);
  const warns = L.lintMarkdown('# T\n\n:::verdict\n\nMore text.\n').warnings.map((w) => w.rule);
  assert.ok(warns.includes('unknown-block'), 'without the dedicated branch, :::verdict is reported as an unknown block too');
});

// ---------- F8 (adversarial review, 2026-12-06): a VERDICT_WORD line that is not EXACTLY the
// bare marker must warn, not be silently treated as known-with-nothing-to-say. ----------

test('F8: ":::verdict please" and ":::verdict:" are NOT the real marker -- lint warns, the renderer shows them as plain text with no bar', () => {
  for (const line of [':::verdict please', ':::verdict:']) {
    const md = `# T\n\n${line}\n\nMore text.\n`;
    const r = lintMarkdown(md).warnings;
    assert.ok(r.some((w) => w.rule === 'verdict-marker'), `expected a verdict-marker warning for ${JSON.stringify(line)} (got ${JSON.stringify(r)})`);
    assert.ok(!r.some((w) => w.rule === 'unknown-block'), `${JSON.stringify(line)} should not ALSO be reported as an unrelated unknown block`);
  }
});

test('F8: a bare ":::verdict" line still gets zero warnings (control)', () => {
  const r = lintMarkdown('# T\n\n![x](media:abc1234567)\n\n:::verdict\n\nMore text.\n').warnings;
  assert.deepEqual(r, []);
});

test('F8 mutation proof: without the VERDICT_MARKER_FULL_RE check, ":::verdict please" is wrongly treated as the known bare marker (no warning at all)', async () => {
  const OLD = "if (!VERDICT_MARKER_FULL_RE.test(raw)) add('verdict-marker', 'warn', n, 'This line starts with \":::verdict\" but is not exactly that on its own line; the renderer only recognises a bare \":::verdict\" marker (nothing after it), so this will show as plain text with no verdict bar.');";
  assert.equal(LINT_SRC.split(OLD).length - 1, 1, 'the exact F8 check line must exist exactly once to mutate');
  const mutated = LINT_SRC.replace(OLD, '// MUTATED: F8 check removed');
  assert.notEqual(mutated, LINT_SRC);
  const L = await loadLintFromSrc(mutated);
  const warns = L.lintMarkdown('# T\n\n![x](media:abc1234567)\n\n:::verdict please\n\nMore text.\n').warnings;
  assert.deepEqual(warns, [], 'mutation proof: WITHOUT the check, ":::verdict please" wrongly gets zero warnings (the exact F8 bug)');
});
