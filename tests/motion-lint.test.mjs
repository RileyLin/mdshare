// tests/motion-lint.test.mjs: the publish receipt's structural `:::motion` rules (api/_lib/lint.js, import-free) and
// that every directive list in the repo knows the block.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lintMarkdown, DIRECTIVES } from '../api/_lib/lint.js';

const rules = (md) => lintMarkdown(md).warnings.map((w) => w.rule);

test('motion is a known block in lint.js and render.js (same list)', () => {
  assert.ok(DIRECTIVES.includes('motion'));
  const render = readFileSync(new URL('../public/assets/render.js', import.meta.url), 'utf8');
  assert.match(render, /'video', 'motion'\];/);
  assert.ok(!rules('# T\n\n:::motion flow caption="x"\nflowchart LR\n A --> B\n:::\n').includes('unknown-block'));
});

test('well-formed blocks are silent: caption=, trailing --- caption, from=mermaid with an empty body', () => {
  const ok = [
    '# T\n\n:::motion flow caption="The point."\nflowchart LR\n A --> B\n:::\n',
    '# T\n\n:::motion compare\nitems:\n  - {label: A, value: 1}\n  - {label: B, value: 2}\n---\nThe point.\n:::\n',
    '# T\n\n:::motion flow from=mermaid caption="The point."\n:::\n',
  ];
  for (const md of ok) assert.deepEqual(rules(md).filter((r) => r.startsWith('motion-')), [], md);
});

test('fires: motion-template (unknown or missing template), motion-empty (no data), motion-caption (info, no caption)', () => {
  assert.ok(rules('# T\n\n:::motion spin caption="x"\na: 1\n:::\n').includes('motion-template'));
  assert.ok(rules('# T\n\n:::motion\na: 1\n:::\n').includes('motion-template'));
  assert.ok(rules('# T\n\n:::motion timeline caption="x"\n:::\n').includes('motion-empty'));
  const cap = lintMarkdown('# T\n\n:::motion flow\nflowchart LR\n A --> B\n:::\n').warnings.find((w) => w.rule === 'motion-caption');
  assert.ok(cap && cap.severity === 'info');
});
