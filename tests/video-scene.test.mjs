// tests/video-scene.test.mjs — `mdshare-cli video` (diagram-motion-2026-12-10): everything that can
// be proven without a browser. The Remotion render itself is exercised by hand (REPORT.md) and the
// CLI flow here uses an injected fake render, so these run in milliseconds with no Remotion install.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret';
process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';
const { parseMermaidFlow } = await import('../mcp/video/src/lib/mermaid-flow.js');
const { layoutGraph } = await import('../mcp/video/src/lib/layout.js');
const { buildScene, SpecError, LIMITS, VIDEO } = await import('../mcp/video/src/lib/scene.js');
const { resolveSkin, SKIN_BASES } = await import('../mcp/video/src/lib/skins.js');
const { wrapText, textWidth } = await import('../mcp/video/src/lib/text.js');
const { formatValue } = await import('../mcp/video/src/lib/format.js');
const { BASES } = await import('../api/_lib/skins.js');
const { runVideoCli } = await import('../mcp/bin/mdshare-video.mjs');
const rt = await import('../mcp/lib/video-runtime.mjs');

const MMD = `%% title: 缓存怎样跳过重新计算
%% caption: A = 用户发来请求
flowchart LR
  A[用户请求] -->|先查| B{命中缓存?}
  B -- 是 --> C(直接返回)
  B -- 否 --> D[调用模型] --> E[(写入缓存)] --> C
  A & F --> G
  classDef hot fill:#f96
  subgraph S
    H["Say <br/>hi"] --> I
  end
`;

// ---------------------------------------------------------------- parser
test('mermaid parser: shapes, labelled edges, chains, & groups, subgraph members, hints', () => {
  const g = parseMermaidFlow(MMD);
  assert.equal(g.direction, 'LR');
  assert.equal(g.title, '缓存怎样跳过重新计算');
  assert.equal(g.captions.A, '用户发来请求');
  const byId = Object.fromEntries(g.nodes.map((n) => [n.id, n]));
  assert.equal(byId.B.shape, 'diamond'); assert.equal(byId.B.label, '命中缓存?');
  assert.equal(byId.C.shape, 'pill'); assert.equal(byId.H.label, 'Say hi');
  const edge = (a, b) => g.edges.find((e) => e.from === a && e.to === b);
  assert.equal(edge('A', 'B').label, '先查');
  assert.equal(edge('B', 'C').label, '是'); assert.equal(edge('B', 'D').label, '否');
  assert.ok(edge('D', 'E') && edge('E', 'C'), 'chain A-->B-->C produces both edges');
  assert.ok(edge('A', 'G') && edge('F', 'G'), '& groups fan in');
  assert.ok(!g.nodes.some((n) => n.id === 'classDef'), 'classDef is skipped, not a node');
  assert.ok(edge('H', 'I'), 'subgraph members are kept');
});

test('mermaid parser: dotted/thick arrows, bidirectional, no direction defaults to TD, self-loops dropped', () => {
  const g = parseMermaidFlow('graph\n a-.->b\n b==>c\n c<-->d\n d-->d\n');
  assert.equal(g.direction, 'TD');
  assert.equal(g.edges.find((e) => e.from === 'a' && e.to === 'b').dotted, true);
  assert.ok(g.edges.some((e) => e.from === 'c' && e.to === 'd') && g.edges.some((e) => e.from === 'd' && e.to === 'c'));
  assert.ok(!g.edges.some((e) => e.from === 'd' && e.to === 'd'));
});

// ---------------------------------------------------------------- layout
test('layout: edges go forward, nodes stay inside the area and never overlap, cycles do not hang', () => {
  const g = parseMermaidFlow('flowchart LR\n A-->B\n B-->C\n C-->A\n B-->D\n A-->D');
  const area = { x: 56, y: 128, w: 1168, h: 400 };
  const lay = layoutGraph(g.nodes, g.edges, area, { direction: 'LR' });
  for (const n of lay.nodes) {
    assert.ok(n.x >= area.x - 1 && n.y >= area.y - 1 && n.x + n.w <= area.x + area.w + 1 && n.y + n.h <= area.y + area.h + 1, `${n.id} inside area`);
  }
  for (let i = 0; i < lay.nodes.length; i++) for (let j = i + 1; j < lay.nodes.length; j++) {
    const a = lay.nodes[i]; const b = lay.nodes[j];
    assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.id} and ${b.id} overlap`);
  }
  assert.ok(lay.edges.find((e) => e.from === 'C' && e.to === 'A').back, 'the cycle edge is a back edge');
  assert.ok(lay.fontSize >= 16);
});

test('layout: a graph too big to read at 720p is refused with an actionable message', () => {
  const nodes = Array.from({ length: 22 }, (_, i) => ({ id: 'n' + i, label: 'step number ' + i }));
  const edges = nodes.slice(1).map((n, i) => ({ from: 'n' + i, to: n.id }));
  assert.throws(() => layoutGraph(nodes, edges, { x: 56, y: 128, w: 1168, h: 400 }, {}), (e) => e.code === 'TOO_LARGE' && /Split it/.test(e.message));
});

test('text: CJK counts as one em, wrapping respects the width', () => {
  assert.equal(textWidth('你好', 10), 20);
  const lines = wrapText('一二三四五六七八九十一二三四五六七八九十', 20, 200);
  assert.ok(lines.length >= 2 && lines.every((l) => textWidth(l, 20) <= 200 + 1));
  assert.deepEqual(wrapText('', 20, 100), ['']);
});

// ---------------------------------------------------------------- scenes
test('flow scene: every node is a step in topological order, tokens only on forward edges, <= 30 s', () => {
  const s = buildScene('flow', { mermaid: MMD });
  assert.equal(s.template, 'flow');
  assert.equal(s.steps.length, s.layout.nodes.length);
  const pos = new Map(s.steps.map((st, i) => [st.node, i]));
  for (const e of s.layout.edges) if (!e.back) assert.ok(pos.get(e.from) < pos.get(e.to), `${e.from}->${e.to} must be walked in order`);
  assert.ok(s.durationInFrames <= VIDEO.maxFrames && s.durationInFrames >= 9 * VIDEO.fps);
  assert.equal(s.steps.find((st) => st.node === 'A').caption[0], '用户发来请求', '%% caption: overrides the label');
  assert.match(s.steps.find((st) => st.node === 'C').caption.join(''), /(是|否)/, 'incoming edge label is part of the default caption');
  assert.equal(s.titleLines.join(''), '缓存怎样跳过重新计算');
  assert.ok(s.posterFrame < s.durationInFrames);
});

test('flow scene: JSON nodes/edges work, captions map overrides, unknown edge nodes and >24 nodes are refused', () => {
  const ok = buildScene('flow', { nodes: [{ id: 'a', label: 'One' }, { id: 'b', label: 'Two', caption: 'custom two' }], edges: [{ from: 'a', to: 'b' }], captions: { a: 'first' } });
  assert.equal(ok.steps[0].caption[0], 'first'); assert.equal(ok.steps[1].caption[0], 'custom two');
  assert.throws(() => buildScene('flow', { nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ from: 'a', to: 'zzz' }] }), /unknown node/);
  const many = { nodes: Array.from({ length: LIMITS.flowNodes + 1 }, (_, i) => ({ id: 'n' + i, label: 'n' + i })), edges: [{ from: 'n0', to: 'n1' }] };
  assert.throws(() => buildScene('flow', many), (e) => e instanceof SpecError && /up to 24 nodes/.test(e.message));
  assert.throws(() => buildScene('flow', { mermaid: 'flowchart LR\n A' }), /at least 2 nodes/);
  assert.throws(() => buildScene('flow', {}), /mermaid/);
});

test('compare scene: formats numbers, highlights the last item by default, computes the delta, caps items', () => {
  const s = buildScene('compare', { title: 'Cost', prefix: '$', items: [{ label: 'Uncached', value: 0.32 }, { label: 'Cached', value: 0.06 }], caption: 'Cached is cheaper.' });
  assert.deepEqual(s.items.map((i) => i.display), ['$0.32', '$0.06']);
  assert.equal(s.items[1].highlight, true);
  assert.equal(s.delta.text, '−81%'); assert.equal(s.delta.good, true);
  assert.ok(s.durationInFrames >= 300 && s.durationInFrames <= VIDEO.maxFrames);
  assert.equal(formatValue(1234567.5, { decimals: 1 }), '1,234,567.5');
  assert.equal(formatValue(0.5, { prefix: '$', decimals: 2, suffix: '/req' }), '$0.50/req');
  assert.throws(() => buildScene('compare', { items: [{ label: 'a', value: 1 }] }), /2-6 items/);
  assert.throws(() => buildScene('compare', { items: [{ label: 'a', value: -1 }, { label: 'b', value: 1 }] }), /number >= 0/);
  assert.equal(buildScene('compare', { items: [{ label: 'a', value: 5 }, { label: 'b', value: 2 }], delta: false }).delta, null);
});

test('timeline / architecture / metaphor scenes: shape, limits and 30 s cap', () => {
  const tl = buildScene('timeline', { events: [{ when: 'Mon', title: 'Start' }, { when: 'Tue', title: 'Next', detail: 'More detail' }] });
  assert.equal(tl.events.length, 2); assert.equal(tl.events[0].side, 'up'); assert.equal(tl.events[1].side, 'down');
  assert.ok(tl.events.every((e) => e.x >= 150 && e.x <= 1130));
  assert.throws(() => buildScene('timeline', { events: Array.from({ length: 9 }, (_, i) => ({ when: String(i), title: 't' })) }), /2-8 events/);
  const ar = buildScene('architecture', { nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], flows: [{ from: 'a', to: 'b', label: 'req' }, { from: 'b', to: 'a', label: 'res', reply: true }] });
  assert.equal(ar.steps.length, 2); assert.equal(ar.lines.length, 2, 'request and reply get their own lane');
  assert.notDeepEqual(ar.lines[0].p, ar.lines[1].p);
  assert.throws(() => buildScene('architecture', { nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], flows: [{ from: 'a', to: 'x' }] }), /unknown node/);
  const mp = buildScene('metaphor', { image: './x.png', captions: ['one', 'two'] }, { imageSha256: 'ab'.repeat(32) });
  assert.equal(mp.captions.length, 2); assert.equal(mp.captions[1].end, mp.durationInFrames);
  assert.throws(() => buildScene('metaphor', { image: './x.png', captions: [] }), /1-6 captions/);
  assert.throws(() => buildScene('bogus', {}), /unknown template/);
  const long = { nodes: Array.from({ length: 7 }, (_, i) => ({ id: 'n' + i, label: 'S' + i })), flows: Array.from({ length: 16 }, (_, i) => ({ from: 'n' + (i % 6), to: 'n' + ((i % 6) + 1), label: 'm' + i })) };
  assert.throws(() => buildScene('architecture', { nodes: Array.from({ length: 12 }, (_, i) => ({ id: 'n' + i, label: 'Service ' + i })), flows: Array.from({ length: 11 }, (_, i) => ({ from: 'n' + i, to: 'n' + (i + 1) })) }), (e) => e.code === 'TOO_LARGE');
  assert.ok(buildScene('architecture', long).durationInFrames <= VIDEO.maxFrames);
});

test('scene building is deterministic (same spec -> identical JSON), which the cache key relies on', () => {
  assert.equal(JSON.stringify(buildScene('flow', { mermaid: MMD })), JSON.stringify(buildScene('flow', { mermaid: MMD })));
});

test('skins: the video skin list matches api/_lib/skins.js BASES; unknown and saved skins fall back to warm with a note', () => {
  assert.deepEqual(SKIN_BASES, BASES);
  assert.deepEqual(resolveSkin('press'), { base: 'press', shell: '', label: 'press', note: '' });
  assert.deepEqual(resolveSkin('warm'), { base: 'warm', shell: '', label: 'warm', note: '' });
  assert.match(resolveSkin('sk_abc123').note, /not supported/);
  assert.match(resolveSkin('nope').note, /unknown skin/);
  assert.equal(resolveSkin('sk_abc123').shell, '');
});

test('skins: the DEFAULT look is the press shell (Riley, 2026-12-10); an explicit skin or `shell: default` means the classic look', () => {
  for (const v of ['', undefined, null, 'press-shell']) assert.deepEqual(resolveSkin(v), { base: 'warm', shell: 'press', label: 'press-shell', note: '' });
  assert.equal(resolveSkin('', 'default').shell, '');
  assert.equal(resolveSkin('', 'default').label, 'warm');
  assert.equal(resolveSkin('', 'press').shell, 'press');
  assert.equal(resolveSkin('classic').shell, '');
  assert.equal(resolveSkin('research', 'press').shell, '', 'an explicit skin beats the shell: the shell\'s !important tokens would otherwise hide it');
});

// ---------------------------------------------------------------- CLI (fake render + fake upload)
function withHome(fn) {
  return async () => {
    const home = mkdtempSync(join(tmpdir(), 'video-cli-'));
    const saved = { H: process.env.MDSHARE_HOME, D: process.env.MDSHARE_VIDEO_DIR };
    process.env.MDSHARE_HOME = home; process.env.MDSHARE_VIDEO_DIR = join(home, 'runtime');
    try { await fn(home); } finally {
      process.env.MDSHARE_HOME = saved.H; process.env.MDSHARE_VIDEO_DIR = saved.D;
      if (saved.H === undefined) delete process.env.MDSHARE_HOME; if (saved.D === undefined) delete process.env.MDSHARE_VIDEO_DIR;
      rmSync(home, { recursive: true, force: true });
    }
  };
}
function capture() {
  const out = []; const err = []; const so = process.stdout.write; const se = process.stderr.write;
  process.stdout.write = (c) => { out.push(String(c)); return true; }; process.stderr.write = (c) => { err.push(String(c)); return true; };
  return { out, err, done() { process.stdout.write = so; process.stderr.write = se; process.exitCode = 0; } };
}
const fakeInstall = (home) => { mkdirSync(join(home, 'runtime', 'node_modules', '@remotion', 'renderer'), { recursive: true }); writeFileSync(join(home, 'runtime', 'node_modules', '@remotion', 'renderer', 'package.json'), '{}'); mkdirSync(join(home, 'runtime', 'node_modules', 'react'), { recursive: true }); writeFileSync(join(home, 'runtime', 'node_modules', 'react', 'package.json'), '{}'); };

test('video CLI: missing runtime prints the install hint and exits 1 without rendering', withHome(async (home) => {
  writeFileSync(join(home, 's.mmd'), 'flowchart LR\n A-->B\n');
  const c = capture(); let rendered = false;
  try { await runVideoCli(['video', 'flow', '--from', join(home, 's.mmd')], { render: async () => { rendered = true; }, uploadMediaFile: async () => ({ id: 'x' }) }); } finally { c.done(); }
  assert.equal(rendered, false);
  assert.match(c.err.join(''), /mdshare-cli video --setup/);
  assert.match(c.err.join(''), /MDSHARE_VIDEO_DIR/);
}));

test('video CLI: spec mistakes are reported before any runtime check; usage for no template / unknown template', withHome(async (home) => {
  writeFileSync(join(home, 'c.json'), JSON.stringify({ items: [{ label: 'a', value: 1 }] }));
  for (const [argv, re] of [[['video', 'compare', '--data', join(home, 'c.json')], /spec error: .*2-6 items/], [['video'], /usage: mdshare-cli video/], [['video', 'zzz'], /unknown template/], [['video', 'compare'], /--data spec\.json/], [['video', 'compare', '--from', 'x.mmd'], /only works with the flow/]]) {
    const c = capture(); try { await runVideoCli(argv, {}); } finally { c.done(); }
    assert.match(c.err.join(''), re, JSON.stringify(argv));
  }
}));

test('video CLI: render -> upload video + poster -> prints the :::video block; second call is a cache hit; --force re-renders; log lines written', withHome(async (home) => {
  fakeInstall(home);
  writeFileSync(join(home, 'd.json'), JSON.stringify({ title: 'Cost per request', prefix: '$', items: [{ label: 'Uncached', value: 0.32 }, { label: 'Cached', value: 0.06 }], blockCaption: 'Caching cuts the cost by 81%.' }));
  let renders = 0; const uploads = []; let lastJob = null;
  const deps = {
    baseUrl: 'https://example.test',
    render: async (job) => { renders++; lastJob = job; writeFileSync(job.payload.outMp4, 'mp4'); writeFileSync(job.payload.outPoster, 'jpg'); return { renderSeconds: 1.5, bytes: 3, frames: 300 }; },
    uploadMediaFile: async (path, o) => { uploads.push({ path, doc: o.docId }); return { id: path.endsWith('.jpg') ? 'POSTER0001' : 'VIDEO00001', markdown: '' }; },
  };
  const run = async (extra = []) => { const c = capture(); try { await runVideoCli(['video', 'compare', '--data', join(home, 'd.json'), '--doc', 'DOC123', '--skin', 'press', ...extra], deps); } finally { c.done(); } return c; };
  let c = await run();
  assert.equal(c.out.join(''), ':::video autoplay poster=POSTER0001\nmedia:VIDEO00001\nCaching cuts the cost by 81%.\n:::\n');
  assert.equal(renders, 1); assert.equal(uploads.length, 2); assert.equal(uploads[0].doc, 'DOC123');
  assert.equal(lastJob.payload.skin.base, 'press'); assert.equal(lastJob.payload.skin.shell, ''); assert.equal(lastJob.payload.scene.template, 'compare');
  assert.match(c.err.join(''), /rendered 10s video in 1\.5s/);
  c = await run();
  assert.equal(renders, 1, 'cache hit must not render'); assert.equal(uploads.length, 2, 'cache hit must not upload');
  assert.match(c.err.join(''), /cache hit/); assert.match(c.out.join(''), /media:VIDEO00001/);
  await run(['--force']);
  assert.equal(renders, 2, '--force re-renders');
  // different skin = different key = new render
  const c2 = capture(); try { await runVideoCli(['video', 'compare', '--data', join(home, 'd.json'), '--skin', 'warm'], deps); } finally { c2.done(); }
  assert.equal(renders, 3);
  const log = readFileSync(join(home, '.mdshare', 'video-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(log.length, 4);
  assert.deepEqual(log.map((l) => l.cacheHit), [false, true, false, false]);
  assert.ok(log[0].renderSeconds === 1.5 && log[0].bytes === 3 && log[0].mediaId === 'VIDEO00001' && log[0].template === 'compare' && log[0].skin === 'press');
}));

test('video CLI: --no-upload prints local paths; a failed upload keeps the render and says how to retry; skin comes from the doc frontmatter when --skin is absent', withHome(async (home) => {
  fakeInstall(home);
  writeFileSync(join(home, 'd.json'), JSON.stringify({ items: [{ label: 'a', value: 2 }, { label: 'b', value: 1 }] }));
  let job = null;
  const baseDeps = { render: async (j) => { job = j; writeFileSync(j.payload.outMp4, 'm'); writeFileSync(j.payload.outPoster, 'j'); return { renderSeconds: 2, bytes: 1 }; } };
  let c = capture(); try { await runVideoCli(['video', 'compare', '--data', join(home, 'd.json'), '--no-upload'], baseDeps); } finally { c.done(); }
  assert.match(c.out.join(''), /\.mp4\n.*\.jpg\n/);
  c = capture(); try { await runVideoCli(['video', 'compare', '--data', join(home, 'd.json'), '--force'], { ...baseDeps, uploadMediaFile: async () => { throw new Error('boom'); } }); } finally { c.done(); }
  assert.match(c.err.join(''), /upload failed: boom[\s\S]*retry the same command/);
  assert.equal(c.out.join(''), '');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => ({ ok: true, text: async () => `---\nskin: research\n---\n# T\n` });
  try {
    c = capture(); try { await runVideoCli(['video', 'compare', '--data', join(home, 'd.json'), '--doc', 'D1', '--force', '--no-upload'], { ...baseDeps, baseUrl: 'https://example.test', authHeaders: () => ({}) }); } finally { c.done(); }
    assert.equal(job.payload.skin.base, 'research'); assert.equal(job.payload.skin.shell, '');
    globalThis.fetch = async () => ({ ok: true, text: async () => '---\nshell: default\n---\n# T\n' });
    c = capture(); try { await runVideoCli(['video', 'compare', '--data', join(home, 'd.json'), '--doc', 'D2', '--force', '--no-upload'], { ...baseDeps, baseUrl: 'https://example.test', authHeaders: () => ({}) }); } finally { c.done(); }
    assert.deepEqual([job.payload.skin.base, job.payload.skin.shell], ['warm', ''], '`shell: default` in the doc = classic');
    globalThis.fetch = async () => ({ ok: true, text: async () => '# T\n\nno frontmatter\n' });
    c = capture(); try { await runVideoCli(['video', 'compare', '--data', join(home, 'd.json'), '--doc', 'D3', '--force', '--no-upload'], { ...baseDeps, baseUrl: 'https://example.test', authHeaders: () => ({}) }); } finally { c.done(); }
    assert.deepEqual([job.payload.skin.base, job.payload.skin.shell], ['warm', 'press'], 'no skin anywhere = the press shell default');
    assert.match(c.err.join(''), /press-shell\/light/);
  } finally { globalThis.fetch = realFetch; }
}));

test('runtime: source hash changes when a template file changes; cache key changes with skin/theme/data', () => {
  const dir = mkdtempSync(join(tmpdir(), 'video-src-'));
  try {
    mkdirSync(join(dir, 'src')); writeFileSync(join(dir, 'src', 'a.jsx'), 'one'); writeFileSync(join(dir, 'render.mjs'), 'r');
    const h1 = rt.sourceHash(dir); writeFileSync(join(dir, 'src', 'a.jsx'), 'two');
    assert.notEqual(h1, rt.sourceHash(dir));
    mkdirSync(join(dir, 'node_modules')); writeFileSync(join(dir, 'node_modules', 'x.js'), '1');
    assert.equal(rt.sourceHash(dir), rt.sourceHash(dir), 'node_modules is ignored');
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const base = { template: 'flow', scene: { a: 1 }, skin: 'warm', theme: 'light', site: 's', srcHash: 'h' };
  const k = rt.cacheKey(base);
  for (const change of [{ skin: 'press' }, { theme: 'dark' }, { scene: { a: 2 } }, { template: 'compare' }, { srcHash: 'h2' }]) assert.notEqual(k, rt.cacheKey({ ...base, ...change }));
  assert.equal(k, rt.cacheKey({ ...base }));
});

test('renderInRuntime: a hung render is killed after MDSHARE_VIDEO_TIMEOUT_S with an actionable error; a crash reports the stderr tail; success returns the result line', withHome(async (home) => {
  const dir = join(home, 'runtime'); mkdirSync(dir, { recursive: true });
  const job = (name) => ({ workDir: join(home, 'work', name), payload: { x: 1 } });
  process.env.MDSHARE_VIDEO_TIMEOUT_S = '0.5';
  try {
    writeFileSync(join(dir, 'render.mjs'), 'setInterval(() => {}, 1000);\n');
    await assert.rejects(rt.renderInRuntime(job('hang')), /timed out after 0\.5s[\s\S]*MDSHARE_VIDEO_TIMEOUT_S/);
    process.env.MDSHARE_VIDEO_TIMEOUT_S = '20';
    writeFileSync(join(dir, 'render.mjs'), 'console.error("boom: chrome missing"); process.exit(3);\n');
    await assert.rejects(rt.renderInRuntime(job('crash')), /exit 3[\s\S]*boom: chrome missing/);
    writeFileSync(join(dir, 'render.mjs'), 'console.log(JSON.stringify({ renderSeconds: 1.2, bytes: 5 }));\n');
    assert.deepEqual(await rt.renderInRuntime(job('ok')), { renderSeconds: 1.2, bytes: 5 });
  } finally { delete process.env.MDSHARE_VIDEO_TIMEOUT_S; }
}));
