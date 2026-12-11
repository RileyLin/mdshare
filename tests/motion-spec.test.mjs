// tests/motion-spec.test.mjs: the `:::motion` data pipeline (motion-block-2026-12-10): the YAML subset, the
// strict spec parser, the page-view scene builders (real pixels at every width) and the publish-time check.
import test from 'node:test';
import assert from 'node:assert/strict';

const { parseYamlLite, YAMLError } = await import('../mcp/video/src/lib/yaml-lite.js');
const { parseMotionSpec, buildMotionScene, transcript, looksLikeFlowchart, MOTION_MAX_BODY } = await import('../mcp/video/src/lib/motion-spec.js');
const { viewFor, WIDE_FROM, LANDSCAPE } = await import('../mcp/video/src/lib/view.js');
const { buildScene, VIDEO } = await import('../mcp/video/src/lib/scene.js');
const { motionChecks, addMotionChecks, splitMotionBlock } = await import('../api/_lib/motion-check.js');

// ---------------------------------------------------------------- yaml-lite
test('yaml-lite: maps, nested lists of maps, flow lists/maps, quoted strings, numbers, booleans, comments', () => {
  const y = parseYamlLite(`# a comment
title: "Cost: per request"
prefix: '$'
decimals: 2
better: lower
delta: false
items:
  - label: Uncached
    value: 0.32
  - {label: Cached, value: 0.06, highlight: true}
tags: [a, "b, c", 3]
empty:
`);
  assert.deepEqual(y, { title: 'Cost: per request', prefix: '$', decimals: 2, better: 'lower', delta: false, items: [{ label: 'Uncached', value: 0.32 }, { label: 'Cached', value: 0.06, highlight: true }], tags: ['a', 'b, c', 3], empty: null });
});

test('yaml-lite: block scalars keep a Mermaid source verbatim; a list at the key\'s own indent works', () => {
  const y = parseYamlLite('mermaid: |\n  flowchart LR\n    A --> B\ntitle: T\nnodes:\n- id: a\n  label: A\n- id: b\n  label: B\n');
  assert.equal(y.mermaid, 'flowchart LR\n  A --> B');
  assert.equal(y.title, 'T');
  assert.deepEqual(y.nodes, [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]);
});

test('yaml-lite: rejects what it cannot read with a line number, never guesses', () => {
  const bad = ['a: 1\na: 2', 'a:\n\t- x', 'a: [1, 2', 'a: "x', '__proto__: 1', 'a: 1\n  b: 2', 'just text', '- a\nb: 1', 'a:\n  b:\n    c:\n      d:\n        e:\n          f:\n            g: 1\n'];
  for (const t of bad) assert.throws(() => parseYamlLite(t), (e) => e instanceof YAMLError && e.code === 'SPEC', JSON.stringify(t));
  assert.throws(() => parseYamlLite('a: 1\nb: [\n'), /line 2/);
  assert.throws(() => parseYamlLite('x\n'.repeat(500)), /too long/);
});

test('yaml-lite: a __proto__/constructor key never reaches an object (no prototype pollution)', () => {
  assert.throws(() => parseYamlLite('{"a": 1}\n'.replace('{"a": 1}', 'a: {__proto__: {x: 1}}')), YAMLError);
  assert.throws(() => parseYamlLite('constructor: x'), YAMLError);
  assert.equal({}.polluted, undefined);
});

// ---------------------------------------------------------------- spec parsing
const FLOW = 'flowchart LR\n  A[Request] --> B{Cache hit?}\n  B -->|yes| C[Return]\n  B -->|no| D[Call the model] --> C';
const SAMPLES = {
  flow: FLOW,
  compare: 'title: Cost\nprefix: "$"\nitems:\n  - {label: Uncached, value: 0.32}\n  - {label: Cached, value: 0.06}\ncaption: Cheaper',
  timeline: 'title: Releases\nevents:\n  - {when: Oct 3, title: Beta opens, detail: Beta opens to ten teams}\n  - {when: Nov 1, title: Skins land}\n  - {when: Dec 9, title: Press shell}',
  architecture: 'title: Request path\nnodes:\n  - {id: app, label: App}\n  - {id: api, label: API}\n  - {id: db, label: Database, kind: db}\nflows:\n  - {from: app, to: api, label: GET}\n  - {from: api, to: db, label: query}\n  - {from: db, to: api, label: rows, reply: true}',
  metaphor: 'image: media:abc1234567\ncaptions:\n  - Everything is on the bed.\n  - You keep what you will use.',
};

test('parseMotionSpec: a Mermaid body is the flow, JSON works, YAML works, the same data in either form gives the same scene', () => {
  assert.ok(looksLikeFlowchart('%% title: x\nflowchart TD\n A-->B'));
  assert.ok(!looksLikeFlowchart('title: x'));
  assert.deepEqual(parseMotionSpec('flow', FLOW), { mermaid: FLOW });
  const asJson = JSON.stringify(parseMotionSpec('compare', SAMPLES.compare));
  const fromJson = parseMotionSpec('compare', asJson);
  assert.equal(JSON.stringify(fromJson), asJson);
  assert.equal(JSON.stringify(buildMotionScene('compare', asJson, 1280).scene), JSON.stringify(buildMotionScene('compare', SAMPLES.compare, 1280).scene));
});

test('parseMotionSpec: every bad input is a SPEC error with a readable message (no stack, no crash)', () => {
  const cases = [
    ['nope', 'a: 1', /unknown template/],
    ['flow', '', /needs data/],
    ['flow', 'x'.repeat(MOTION_MAX_BODY + 1), /too long/],
    ['compare', FLOW, /only works with ":::motion flow"/],
    ['compare', '{"items": ', /not valid JSON/],
    ['compare', '- a\n- b', /map of keys/],
    ['compare', 'items: nope', /items/],
    ['metaphor', 'image: ./local.png\ncaptions: [x]', /media:<id>/],
    ['metaphor', 'image: "https://evil.example/x.png"\ncaptions: [x]', /media:<id>/],
    ['timeline', 'events:\n  - {title: only one}', /2-8 events/],
    ['architecture', 'nodes: [{id: a}, {id: b}]\nflows: [{from: a, to: zzz}]', /unknown node/],
    ['flow', 'flowchart LR\n A --> B\n'.repeat(1) + Array.from({ length: 30 }, (_, i) => `  N${i} --> N${i + 1}`).join('\n'), /up to 24 nodes/],
  ];
  for (const [t, body, re] of cases) {
    let err; try { buildMotionScene(t, body, 390); } catch (e) { err = e; }
    assert.ok(err && err.code === 'SPEC', `${t}: expected a SPEC error, got ${err && err.stack}`);
    assert.match(err.message, re, `${t}: ${err.message}`);
  }
});

test('labels are data, never markup: <script>/<img onerror> stay inert strings in the scene', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const { scene } = buildMotionScene('architecture', `nodes:\n  - {id: a, label: "${evil}"}\n  - {id: b, label: B}\nflows:\n  - {from: a, to: b, label: "<script>x</script>"}`, 390);
  assert.equal(scene.layout.nodes[0].label, evil);
  assert.ok(JSON.stringify(scene).includes('<script>x</script>'), 'kept as text; React draws text nodes, never innerHTML (invariant motion-island-safe)');
});

// ---------------------------------------------------------------- responsive scenes
test('page view: the player builds each scene for the container\'s real width; `mdshare-cli video` (no view) still gets the 1280x720 video', () => {
  for (const [t, body] of Object.entries(SAMPLES)) {
    const a = buildMotionScene(t, body, 1200).scene;
    assert.equal(a.width, 1200); assert.ok(a.view.page && a.view.wide, `${t}: real-pixel wide view`);
    const spec = parseMotionSpec(t, body);
    const b = buildScene(t, spec, { imageSha256: a.imageSha256 || '' });
    assert.equal(b.width, VIDEO.width); assert.equal(b.height, VIDEO.height); assert.ok(!b.view, `${t}: the CLI scene has no page view`);
  }
});

test('page view: any container width gets a real-pixel layout (width = container, readable fonts, nothing off canvas)', () => {
  for (const w of [320, 360, 390, 430, 600, WIDE_FROM - 1, WIDE_FROM, 900, 1280]) {
    for (const [t, body] of Object.entries(SAMPLES)) {
      const { scene } = buildMotionScene(t, body, w);
      assert.equal(scene.width, w, `${t}@${w}: composition width is the container width, so the Player scales it 1:1`);
      assert.ok(scene.height >= 140 && scene.height <= 1400, `${t}@${w}: height ${scene.height}`);
      assert.ok(scene.view.page, `${t}@${w}`);
      if (scene.layout) {
        assert.ok(scene.layout.fontSize >= 13.5, `${t}@${w}: node font ${scene.layout.fontSize}px`);
        for (const n of scene.layout.nodes) assert.ok(n.x >= 0 && n.x + n.w <= w + 0.5 && n.y + n.h <= scene.height, `${t}@${w}: node ${n.id} inside the canvas`);
      }
      assert.ok(scene.view.capSize >= 14 && scene.view.titleSize >= 19, 'caption/title are real pixels, not a 40 px frame scaled down');
    }
  }
});

test('page view: a container below 280 px is clamped, and the wide breakpoint is the one documented', () => {
  assert.equal(viewFor(100).width, 280);
  assert.equal(viewFor(WIDE_FROM).wide, true);
  assert.equal(viewFor(WIDE_FROM - 1).wide, false);
  assert.equal(viewFor(1280).width, 1280); assert.ok(viewFor(1280).page);
  assert.ok(LANDSCAPE.width === 1280 && !LANDSCAPE.page, 'the video view is frozen');
});

const WIDE_GRAPH = 'flowchart TD\n' + Array.from({ length: 6 }, (_, i) => `  S[Start] --> X${i}[Node ${i} label] --> Y${i}[Next ${i} label] --> Z${i}[Last ${i} label]`).join('\n');
test('page view: a graph too wide to read on a phone is refused with the layout message (the island shows the fallback)', () => {
  assert.doesNotThrow(() => buildMotionScene('flow', WIDE_GRAPH, 1280));
  assert.throws(() => buildMotionScene('flow', WIDE_GRAPH, 320), (e) => e.code === 'TOO_LARGE' && /readable/.test(e.message));
});

test('Chinese data builds on both layouts (text measured as CJK, no empty lines)', () => {
  const body = 'flowchart LR\n  A[用户请求] --> B{命中缓存？}\n  B -->|是| C[直接返回结果]\n  B -->|否| D[调用模型] --> C';
  for (const w of [390, 1280]) {
    const { scene } = buildMotionScene('flow', body, w);
    assert.ok(scene.steps.every((s) => s.caption.every((l) => l.length > 0)));
    assert.ok(transcript(scene).length >= 4);
  }
});

test('transcript: every template yields screen-reader text', () => {
  for (const [t, body] of Object.entries(SAMPLES)) assert.ok(transcript(buildMotionScene(t, body, 390).scene).length >= 2, t);
});

// ---------------------------------------------------------------- publish-time check
test('motionChecks: good blocks are silent, bad data warns on the right line, fenced examples are ignored', async () => {
  const md = ['# T', '', ':::motion compare caption="ok"', SAMPLES.compare, ':::', '', ':::motion compare caption="bad"', 'items: nope', ':::', '', '```markdown', ':::motion compare', 'items: nope', ':::', '```', ''].join('\n');
  const w = await motionChecks(md);
  assert.equal(w.length, 1, JSON.stringify(w));
  assert.equal(w[0].rule, 'motion-data'); assert.equal(w[0].severity, 'warn');
  assert.equal(w[0].line, md.split('\n').findIndex((l) => l === ':::motion compare caption="bad"') + 1, 'the warning points at the bad block\'s opening line');
  assert.match(w[0].message, /items/);
});

test('motionChecks: the phone layout is checked too (a graph that only fails at 390 px still warns)', async () => {
  const w = await motionChecks(`:::motion flow caption="x"\n${WIDE_GRAPH}\n:::\n`);
  assert.equal(w.length, 1); assert.match(w[0].message, /phone layout/);
});

test('addMotionChecks merges into a lintMarkdown result and flips ok; a document without :::motion is not touched (and loads nothing)', async () => {
  const checks = { ok: true, warnings: [], stats: {} };
  await addMotionChecks(checks, ':::motion compare\nitems: nope\n:::\n');
  assert.equal(checks.ok, false); assert.equal(checks.warnings[0].rule, 'motion-data');
  const clean = { ok: true, warnings: [], stats: {} };
  assert.equal(await addMotionChecks(clean, '# no motion here\n'), clean);
  assert.deepEqual(clean.warnings, []);
});

test('splitMotionBlock: caption= (quoted/unquoted) or the text after a final --- line; template and from=mermaid read from the opening line', () => {
  assert.deepEqual(splitMotionBlock('flow caption="Hi there"', 'a: 1'), { template: 'flow', from: false, caption: 'Hi there', data: 'a: 1' });
  assert.equal(splitMotionBlock('compare caption=Cheaper now', 'a: 1').caption, 'Cheaper now');
  const t = splitMotionBlock('timeline', 'events: []\n---\nThe **point**.');
  assert.equal(t.caption, 'The **point**.'); assert.equal(t.data, 'events: []');
  assert.equal(splitMotionBlock('flow from=mermaid:2', '').from, true);
  assert.equal(splitMotionBlock('wat', 'x').template, '');
});
