// tests/motion-geometry.test.mjs: the in-page `:::motion` scenes are DESIGNED, not squeezed (motion-polish-2026-12-11).
// Pure geometry over the scenes the island draws, at every width from 280 to 1280 px and a seeded random corpus of graphs:
//   - no edge passes through a box it does not start or end at; no label sits on a box or on another label
//   - every text line fits inside its box (diamonds: inscribed); nothing is off the canvas; no overlapping boxes
//   - nothing is shortened: no ellipsis anywhere, and every label's words survive the wrapping (joined lines == the source)
import test from 'node:test';
import assert from 'node:assert/strict';

const { buildMotionScene } = await import('../mcp/video/src/lib/motion-spec.js');
const { textWidth } = await import('../mcp/video/src/lib/text.js');
const { buildScene } = await import('../mcp/video/src/lib/scene.js');

const WIDTHS = [280, 320, 360, 390, 430, 480, 577, 640, 720, 900, 1200, 1280];
const squash = (s) => String(s).replace(/\s+/g, '');
const inside = (p, r, m = 0) => p[0] > r.x + m && p[0] < r.x + r.w - m && p[1] > r.y + m && p[1] < r.y + r.h - m;
const overlap = (a, b, m = 0) => a.x < b.x + b.w + m && b.x < a.x + a.w + m && a.y < b.y + b.h + m && b.y < a.y + a.h + m;
const noEllipsis = (scene) => assert.ok(!/…|\.\.\./.test(JSON.stringify(scene).replace(/\.\.\.\s*"/g, '')), 'no ellipsis anywhere in a page scene');

function checkGraph(scene, labelsOf, where) {
  const { nodes, edges, fontSize, lineH } = scene.layout;
  const W = scene.width; const H = scene.height;
  for (const n of nodes) {
    assert.ok(n.x >= 0 && n.y >= 0 && n.x + n.w <= W + 0.5 && n.y + n.h <= H + 0.5, `${where}: node ${n.id} inside the canvas`);
    assert.equal(squash(n.lines.join('')), squash(labelsOf.get(n.id)), `${where}: node ${n.id} keeps every word`);
    const tw = Math.max(...n.lines.map((l) => textWidth(l, fontSize))); const th = n.lines.length * lineH;
    if (n.shape === 'diamond') assert.ok(tw / n.w + th / n.h <= 1.001, `${where}: ${n.id} text fits the diamond`);
    else assert.ok(tw <= n.w - 4 && th <= n.h - 2, `${where}: ${n.id} text fits its box (${Math.round(tw)}x${Math.round(th)} in ${n.w}x${n.h})`);
  }
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) assert.ok(!overlap(nodes[i], nodes[j], 4), `${where}: ${nodes[i].id} and ${nodes[j].id} do not touch`);
  const pills = [];
  for (const e of edges) {
    const pts = e.pts; assert.ok(pts && pts.length > 8, `${where}: edge has samples`);
    for (let k = 0; k < pts.length; k++) {
      const [x, y] = pts[k];
      assert.ok(x >= -1 && y >= -1 && x <= W + 1 && y <= H + 1, `${where}: edge ${e.from}>${e.to} inside the canvas`);
      for (const n of nodes) {
        const own = n.id === e.from || n.id === e.to;
        if (own && (k <= 2 || k >= pts.length - 3)) continue; // leaving / entering its own box
        assert.ok(!inside([x, y], n, 2), `${where}: edge ${e.from}>${e.to} runs through box ${n.id} (sample ${k} at ${x},${y})`);
      }
    }
    if (e.pill) pills.push({ ...e.pill, tag: `${e.from}>${e.to}` });
  }
  for (const p of pills) {
    assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= W + 0.5 && p.y + p.h <= H + 0.5, `${where}: label ${p.tag} inside the canvas`);
    for (const n of nodes) assert.ok(!overlap(p, n, 1), `${where}: label ${p.tag} sits on box ${n.id}`);
  }
  for (let i = 0; i < pills.length; i++) for (let j = i + 1; j < pills.length; j++) assert.ok(!overlap(pills[i], pills[j], 2), `${where}: labels ${pills[i].tag} and ${pills[j].tag} overlap`);
}

const FLOW_ZH = '%% title: 缓存怎样跳过重新计算\nflowchart LR\n  A[用户请求] --> B{命中缓存?}\n  B -->|是| C[直接返回]\n  B -->|否| D[调用模型] --> E[(写入缓存)] --> C';
const FLOW_EN = 'flowchart LR\n  A[Request] --> B{Cache hit?}\n  B -->|yes| C[Return cached answer]\n  B -->|no| D[Call the model] --> C';
const FLOW_LONG = '%% title: 一个很长很长的标题用来检查换行\nflowchart TD\n  A[用户在手机上提交了一份很长很长的订单请求，里面包含许多商品] --> B{库存是否足够，并且价格是否仍然有效？}\n  B -->|是的，全部都有货| C[生成发货单]\n  B -->|否，部分缺货需要人工确认后再继续处理| D[通知客服]\n  C --> E[Pack and ship the order to the customer address]\n  D --> E\n  E --> F[完成]';
const FLOW_LOOP = 'flowchart TD\n  A[Draft] --> B[Review]\n  B -->|changes| A\n  B -->|ok| C[Publish]\n  A --> C';
const ARCH = { title: 'A request, end to end', nodes: [{ id: 'u', label: 'Browser' }, { id: 'api', label: 'API 网关' }, { id: 'cache', label: 'Cache' }, { id: 'llm', label: 'Model' }, { id: 'db', label: 'Database', kind: 'db' }], flows: [{ from: 'u', to: 'api', label: 'POST /ask' }, { from: 'api', to: 'cache', label: 'lookup' }, { from: 'cache', to: 'api', label: 'miss', reply: true }, { from: 'api', to: 'llm', label: 'prompt' }, { from: 'llm', to: 'api', label: 'answer', reply: true }, { from: 'api', to: 'db', label: 'log' }, { from: 'u', to: 'db', label: 'audit' }, { from: 'api', to: 'u', label: '200', reply: true }] };

test('flow: no crossings, no label on a box, text fits, nothing shortened (demo data, Chinese + English, loops, long labels) at every width', () => {
  let built = 0;
  for (const body of [FLOW_ZH, FLOW_EN, FLOW_LONG, FLOW_LOOP]) for (const w of WIDTHS) {
    let scene; try { scene = buildMotionScene('flow', body, w).scene; } catch (e) { assert.equal(e.code, 'TOO_LARGE', `only the documented "too large" refusal is allowed (${e.message})`); continue; }
    built++;
    const labels = new Map(scene.layout.nodes.map((n) => [n.id, n.label]));
    checkGraph(scene, labels, `flow@${w}`); noEllipsis(scene);
    assert.ok(scene.layout.fontSize >= 13.5, `flow@${w}: node font ${scene.layout.fontSize}`);
  }
  assert.ok(built >= 36, `most widths build (${built}/${4 * WIDTHS.length})`);
  for (const w of [390, 577, 900]) assert.doesNotThrow(() => buildMotionScene('flow', FLOW_ZH, w), `the demo flow builds at ${w}`);
});

test('flow: wide containers read left to right, narrow ones top-down, and the choice is by fit not by breakpoint', () => {
  assert.equal(buildMotionScene('flow', FLOW_ZH, 900).scene.layout.orient, 'LR');
  assert.equal(buildMotionScene('flow', FLOW_ZH, 390).scene.layout.orient, 'TD');
  assert.ok(buildMotionScene('flow', FLOW_ZH, 900).scene.height < buildMotionScene('flow', FLOW_ZH, 390).scene.height, 'the wide composition is a landscape frame, the phone one a column');
});

test('architecture: boxes clear, lines never through a third box, nothing off canvas (every width)', () => {
  for (const w of WIDTHS) {
    let scene; try { scene = buildMotionScene('architecture', JSON.stringify(ARCH), w).scene; } catch (e) { assert.equal(e.code, 'TOO_LARGE'); continue; }
    const { nodes, fontSize, lineH } = scene.layout; const labels = new Map(nodes.map((n) => [n.id, n.label]));
    checkGraph({ ...scene, layout: { nodes, edges: [], fontSize, lineH } }, labels, `arch@${w}`);
    for (const l of scene.lines) for (let k = 0; k < l.pts.length; k++) {
      for (const n of nodes) { if ((n.id === l.from || n.id === l.to) && (k <= 2 || k >= l.pts.length - 3)) continue; assert.ok(!inside(l.pts[k], n, 2), `arch@${w}: line ${l.from}>${l.to} runs through ${n.id}`); }
    }
    noEllipsis(scene);
  }
});

test('timeline: cards stay inside the canvas, never overlap, and every title keeps all its words (8 events, long Chinese + English titles)', () => {
  const events = [['2026年11月3日', '发现账单飙升并且开始调查原因，怀疑是重复计算'], ['Nov 10', 'Add prompt caching for the shared prefix of every request in production'], ['Nov 12', 'Short'], ['Nov 14', '命中率达到 78%'], ['Nov 18', 'Another medium length event title'], ['Nov 20', '上线灰度'], ['Nov 25', '全量'], ['Dec 2', '成本降到 $0.06，比之前便宜了百分之八十一']];
  for (const n of [2, 3, 4, 8]) for (const w of WIDTHS) {
    const body = `title: 时间线\nevents:\n${events.slice(0, n).map(([a, b]) => `  - {when: "${a}", title: "${b}", detail: "${b}。"}`).join('\n')}`;
    const { scene } = buildMotionScene('timeline', body, w);
    const rects = scene.events.map((e) => ({ x: e.cardX, y: e.cardY, w: e.cardW, h: e.cardH, id: e.title }));
    scene.events.forEach((e, i) => {
      const r = rects[i];
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= scene.width + 0.5 && r.y + r.h <= scene.height + 0.5, `timeline${n}@${w}: card ${i} inside the canvas`);
      assert.equal(squash(e.pageLines.join('')), squash(e.title), `timeline${n}@${w}: card ${i} keeps every word`);
      assert.ok(Math.max(...e.pageLines.map((l) => textWidth(l, scene.p.titleSize, 600))) <= e.cardW - 2 * scene.p.padX + 1, `timeline${n}@${w}: card ${i} title fits`);
      assert.equal(squash(e.detailLines.join('')), squash(`${e.title}。`), `timeline${n}@${w}: card ${i} keeps its whole detail`);
      assert.ok(Math.max(0, ...e.detailLines.map((l) => textWidth(l, scene.p.dateSize, 500))) <= e.cardW - 2 * scene.p.padX + scene.p.dateSize, `timeline${n}@${w}: card ${i} detail fits`);
    });
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) assert.ok(!overlap(rects[i], rects[j], 4), `timeline${n}@${w}: cards ${i}/${j} do not overlap`);
    noEllipsis(scene);
  }
});

test('compare: labels wrap in their slot (or become rows on a phone), notes never collide, every word survives', () => {
  const items = [['第一个很长很长的标签 First long label', 12, '备注：这是一个很长的备注文字'], ['Second', 30], ['第三', 7], ['Fourth label that is quite long indeed', 22], ['第五', 3], ['Sixth', 18]];
  for (const n of [2, 3, 4, 6]) for (const w of WIDTHS) {
    const body = `title: 比较 Compare\nitems:\n${items.slice(0, n).map(([l, v, note]) => `  - {label: "${l}", value: ${v}${note ? `, note: "${note}"` : ''}}`).join('\n')}\ncaption: 说明文字`;
    const { scene } = buildMotionScene('compare', body, w);
    scene.items.forEach((it, i) => assert.equal(squash(it.labelLines.join('')), squash(items[i][0]), `compare${n}@${w}: label ${i} keeps every word`));
    if (scene.p.mode === 'cols') for (const it of scene.items) for (const l of it.labelLines) assert.ok(textWidth(l, scene.p.labelSize, 600) <= scene.p.slot - 6, `compare${n}@${w}: "${l}" fits its slot`);
    assert.ok(scene.height <= 1400); noEllipsis(scene);
  }
  assert.equal(buildMotionScene('compare', 'items:\n  - {label: A, value: 1}\n  - {label: B, value: 2}\n  - {label: C, value: 3}\n  - {label: D, value: 4}\n  - {label: E, value: 5}', 390).scene.p.mode, 'rows', 'five bars on a phone become rows');
});

test('random graphs: 120 seeded flows (skip edges, loops, diamonds, CJK) keep every guarantee at 4 widths', () => {
  let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const words = ['Start', '用户请求', 'Validate input', '检查', 'Cache hit?', '调用模型', 'Write cache', 'Return', 'Notify', 'Retry later', '完成', 'Archive'];
  let built = 0;
  for (let g = 0; g < 120; g++) {
    const n = 3 + Math.floor(rnd() * 6); const ids = Array.from({ length: n }, (_, i) => `N${i}`);
    const lines = ['flowchart TD'];
    ids.forEach((id, i) => { const lab = words[Math.floor(rnd() * words.length)] + (rnd() < 0.3 ? ' ' + words[Math.floor(rnd() * words.length)] : ''); lines.push(`  ${id}${i % 3 === 1 ? `{${lab}}` : `[${lab}]`}`); });
    for (let i = 1; i < n; i++) lines.push(`  N${Math.floor(rnd() * i)} -->${rnd() < 0.5 ? `|${rnd() < 0.5 ? '是' : 'yes'}|` : ''} N${i}`);
    if (rnd() < 0.5 && n > 3) lines.push(`  N${n - 1} --> N${Math.floor(rnd() * (n - 2))}`);
    for (const w of [360, 577, 760, 1100]) {
      let scene; try { scene = buildMotionScene('flow', lines.join('\n'), w).scene; } catch (e) { assert.ok(e.code === 'TOO_LARGE' || e.code === 'SPEC', e.message); continue; }
      built++; checkGraph(scene, new Map(scene.layout.nodes.map((q) => [q.id, q.label])), `random#${g}@${w}\n${lines.join('\n')}\n`);
    }
  }
  assert.ok(built > 300, `most random graphs build (${built}/480)`);
});

test('the MP4 path is untouched: buildScene with no view is the 1280x720 landscape scene', () => {
  const s = buildScene('flow', { mermaid: FLOW_EN });
  assert.equal(s.width, 1280); assert.equal(s.height, 720); assert.ok(!s.view || !s.view.page);
  assert.ok(s.steps.every((st) => st.caption.length > 0), 'the video keeps its narrated captions');
});

test('captions: an auto-built "yes: Return..." caption is never drawn in the page; an author caption is', () => {
  const s = buildMotionScene('flow', FLOW_EN, 390).scene;
  assert.ok(s.steps.every((st) => st.caption.length === 0), 'no auto captions');
  const c = buildMotionScene('flow', 'flowchart LR\n  A[One] --> B[Two]\n%% caption: B = Now we are at two', 390).scene;
  assert.deepEqual(c.steps.map((st) => st.caption.join('')), ['', 'Now we are at two']);
});
