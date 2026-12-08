// tests/blocks-lint.test.mjs — blocks P1 (2026-12-08): publish-checks coverage for the 3
// showcase blocks (:::scrolly/:::stat/:::before-after) — recognised as known blocks (not
// "unknown-block"), and the shape warnings that catch a malformed one before the reader does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { lintMarkdown, DIRECTIVES } from '../api/_lib/lint.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LINT_SRC = readFileSync(join(ROOT, 'api', '_lib', 'lint.js'), 'utf8');
const rules = (md) => lintMarkdown(md).warnings.map((w) => w.rule);
const warnings = (md) => lintMarkdown(md).warnings;

// Same mkdtempSync(tmpdir())+dynamic-import-with-cache-busting-query pattern
// tests/doc-endings-lint.test.mjs already uses to load a mutated copy of lint.js (no shared
// imports to break, so a standalone temp file is enough).
async function loadLintFromSrc(src) {
  const dir = mkdtempSync(join(tmpdir(), 'mdshare-blocks-lint-mut-'));
  const file = join(dir, 'lint.mjs');
  writeFileSync(file, src);
  try {
    return await import(`${file}?c=${Date.now()}-${Math.random()}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('DIRECTIVES includes the 3 showcase blocks (checked byte-for-byte against render.js by tests/lint.test.mjs already)', () => {
  assert.ok(DIRECTIVES.includes('scrolly'));
  assert.ok(DIRECTIVES.includes('stat'));
  assert.ok(DIRECTIVES.includes('before-after'));
});

test(':::scrolly / :::stat / :::before-after are recognised -- no "unknown-block" warning', () => {
  assert.ok(!rules('# T\n\n:::scrolly\n### Step one\ntext\n### Step two\ntext\n:::\n').includes('unknown-block'));
  assert.ok(!rules('# T\n\n:::stat\n76s | label\n:::\n').includes('unknown-block'));
  assert.ok(!rules('# T\n\n:::before-after\n### Before\na\n### After\nb\n:::\n').includes('unknown-block'));
});

test('an UNCLOSED :::before-after still warns -- it opens/closes like any other directive', () => {
  assert.ok(rules('# T\n\n:::before-after\n### Before\na\n').includes('unclosed-block'));
});

// ---------- :::stat shape ----------

test('fires: stat-empty -- a :::stat block with no value|label lines', () => {
  const w = warnings('# T\n\n:::stat\n\n:::\n');
  assert.ok(w.some((x) => x.rule === 'stat-empty' && x.severity === 'warn'), JSON.stringify(w));
});

test('fires: stat-shape -- a :::stat line with no "|"', () => {
  const w = warnings('# T\n\n:::stat\njust a number\n:::\n');
  assert.ok(w.some((x) => x.rule === 'stat-shape' && x.severity === 'info'), JSON.stringify(w));
});

test('must-not-fire: a well-formed :::stat (value | label | delta: ... {tone} | source: ...) has no shape warning', () => {
  const w = warnings('# T\n\n:::stat\n76s | end-to-end | delta: from 336s {down} | source: usage log\n2,400 | lines of code\n:::\n');
  assert.ok(!w.some((x) => x.rule === 'stat-empty' || x.rule === 'stat-shape'), JSON.stringify(w));
});

// ---------- :::scrolly shape ----------

test('fires: scrolly-steps -- fewer than 2 ### headings', () => {
  const w = warnings('# T\n\n:::scrolly\n### Only one\ntext\n:::\n');
  assert.ok(w.some((x) => x.rule === 'scrolly-steps' && x.severity === 'info'), JSON.stringify(w));
});

test('must-not-fire: a :::scrolly with 2+ steps has no scrolly-steps warning', () => {
  const w = warnings('# T\n\n:::scrolly\n![lead](a.png)\n### Step one\ntext\n### Step two\ntext\n:::\n');
  assert.ok(!w.some((x) => x.rule === 'scrolly-steps'), JSON.stringify(w));
});

// ---------- :::before-after shape ----------

test('fires: before-after-sections -- not exactly 2 ### headings', () => {
  assert.ok(warnings('# T\n\n:::before-after\n### Only one\ntext\n:::\n').some((x) => x.rule === 'before-after-sections' && x.severity === 'warn'));
  assert.ok(warnings('# T\n\n:::before-after\n### A\nx\n### B\ny\n### C\nz\n:::\n').some((x) => x.rule === 'before-after-sections'));
});

test('must-not-fire: a :::before-after with exactly 2 sections has no shape warning', () => {
  const w = warnings('# T\n\n:::before-after\n### Before\n```js\nold();\n```\n### After\n```js\nnew();\n```\n:::\n');
  assert.ok(!w.some((x) => x.rule === 'before-after-sections'), JSON.stringify(w));
});

test('a before-after whose panes are fenced code blocks still counts headings correctly (fence lines accumulate into the body too)', () => {
  const w = warnings('# T\n\n:::before-after\n### Before\n```python\nfor i in range(n):\n    pass\n```\n### After\n```python\nvectorized()\n```\n:::\n');
  assert.ok(!w.some((x) => x.rule === 'before-after-sections'), JSON.stringify(w));
});

// ---------- hyphenated directive name parsing (the bug this feature had to fix) ----------

test('mutation proof: reverting the hyphen-aware directive regex makes a well-formed :::before-after warn "unknown-block" again', async () => {
  const OLD = "  const dm = /^:::([a-z][a-z-]*)\\b/.exec(raw);";
  const REVERTED = '  const dm = /^:::([a-z]+)\\b/.exec(raw);';
  assert.equal(LINT_SRC.split(OLD).length - 1, 1, 'the exact directive-name regex line must exist exactly once to mutate');
  const mutated = LINT_SRC.replace(OLD, REVERTED);
  assert.notEqual(mutated, LINT_SRC);
  const dir = await loadLintFromSrc(mutated);
  const warns = dir.lintMarkdown('# T\n\n:::before-after\n### Before\na\n### After\nb\n:::\n').warnings.map((w) => w.rule);
  assert.ok(warns.includes('unknown-block'), 'without the hyphen-aware regex, "before-after" is truncated to "before" and reported unknown -- reproducing the exact bug this fix targets');
});

test('mutation proof: removing checkBlockShape\'s call on close makes a malformed :::stat silently pass with no shape warning', async () => {
  const OLD = "      if (directive && BLOCK_SHAPE_NAMES.includes(directive.name)) checkBlockShape(directive, add);\n      directive = null; continue;";
  const REVERTED = '      directive = null; continue;';
  assert.equal(LINT_SRC.split(OLD).length - 1, 1, 'the exact close-time shape-check call must exist exactly once to mutate');
  const mutated = LINT_SRC.replace(OLD, REVERTED);
  assert.notEqual(mutated, LINT_SRC);
  const dir = await loadLintFromSrc(mutated);
  const warns = dir.lintMarkdown('# T\n\n:::stat\n\n:::\n').warnings.map((w) => w.rule);
  assert.ok(!warns.includes('stat-empty'), 'without the close-time call, an empty :::stat silently passes -- reproducing the bug this mutation targets');
});
