// Pure ESM: spec -> scene builders for every template. A scene is plain JSON with everything
// already decided (positions, step order, frame timings, wrapped caption lines); the React side
// only draws it. Keeping this out of the browser makes it unit-testable and hashable.
import { parseMermaidFlow } from './mermaid-flow.js';
import { layoutGraph } from './layout.js';
import { wrapText, textWidth } from './text.js';
import { formatValue } from './format.js';
import { LANDSCAPE, titleZone, captionZone } from './view.js';

export const VIDEO = { width: 1280, height: 720, fps: 30, maxSeconds: 30, maxFrames: 900 };
export const LIMITS = { flowNodes: 24, compareItems: 6, timelineEvents: 8, archNodes: 12, archFlows: 16, metaphorCaptions: 6 };
export const TEMPLATES = ['flow', 'compare', 'timeline', 'architecture', 'metaphor'];

export class SpecError extends Error { constructor(msg) { super(msg); this.code = 'SPEC'; } }
const need = (cond, msg) => { if (!cond) throw new SpecError(msg); };
const str = (v, max, what) => { need(typeof v === 'string' && v.trim(), `${what} must be a non-empty string`); return v.trim().slice(0, max); };
const optStr = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : '');
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function captionLines(text, v = LANDSCAPE) {
  const { capSize: size, capW: maxWidth, capLines: maxLines } = v;
  const lines = wrapText(text, size, maxWidth);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = kept[maxLines - 1].replace(/[\s,.;:，。；：、]*$/, '') + '…';
  return kept;
}
function titleLines(text, v = LANDSCAPE) { return text ? wrapText(text, v.titleSize, v.titleW).slice(0, v.titleLines) : []; }
const maxLinesOf = (lists) => Math.max(1, ...lists.map((l) => l.length));
// Portrait graphs: top-down only, real-pixel fonts, the width decides the scale and the height follows.
function portraitGraph(nodes, edges, v, top) {
  const opts = { orients: ['TD'], direction: 'TD', font: 16, minFont: 12, maxScale: 1.15, gapLayer: 46, gapNode: 14, fitHeight: true };
  let area = { x: v.pad, y: top, w: v.width - 2 * v.pad, h: 0 };
  let lay = layoutGraph(nodes, edges, area, opts);
  if (lay.edges.some((e) => e.back)) { area = { ...area, w: area.w - 52 }; lay = layoutGraph(nodes, edges, area, opts); } // room for the loop-back curve
  return lay;
}

function finish(scene) {
  need(scene.durationInFrames <= VIDEO.maxFrames, `video would be ${(scene.durationInFrames / VIDEO.fps).toFixed(1)} s; the limit is ${VIDEO.maxSeconds} s. Use fewer steps.`);
  return { fps: VIDEO.fps, width: VIDEO.width, height: VIDEO.height, ...scene };
}

// ---------------------------------------------------------------- flow
export function buildFlowScene(spec, v = LANDSCAPE) {
  let nodes; let edges; let direction = spec.direction || 'auto'; let title = optStr(spec.title, 120); let mCaptions = {};
  if (typeof spec.mermaid === 'string') {
    const g = parseMermaidFlow(spec.mermaid);
    nodes = g.nodes; edges = g.edges; mCaptions = g.captions;
    if (!spec.direction) direction = g.direction;
    if (!title && g.title) title = g.title;
  } else {
    need(Array.isArray(spec.nodes) && spec.nodes.length, 'flow needs "mermaid" (a flowchart string) or "nodes" + "edges"');
    nodes = spec.nodes.map((n, i) => ({ id: str(String(n.id ?? ''), 40, `nodes[${i}].id`), label: str(String(n.label ?? n.id), 120, `nodes[${i}].label`), shape: n.shape || 'rect', caption: optStr(n.caption, 200) }));
    edges = (Array.isArray(spec.edges) ? spec.edges : []).map((e, i) => ({ from: str(String(e.from ?? ''), 40, `edges[${i}].from`), to: str(String(e.to ?? ''), 40, `edges[${i}].to`), label: optStr(e.label, 60), dotted: !!e.dotted }));
  }
  need(nodes.length >= 2, 'a flow needs at least 2 nodes');
  need(nodes.length <= LIMITS.flowNodes, `a flow video supports up to ${LIMITS.flowNodes} nodes (this one has ${nodes.length}). Split it into two videos.`);
  const known = new Set(nodes.map((n) => n.id));
  for (const e of edges) need(known.has(e.from) && known.has(e.to), `edge ${e.from} -> ${e.to} refers to an unknown node`);
  need(edges.length >= 1, 'a flow needs at least one edge');
  const captions = { ...mCaptions, ...(spec.captions && typeof spec.captions === 'object' ? spec.captions : {}) };
  const hasTitle = !!title;
  const tl = titleLines(title, v);
  const layout = v.portrait ? portraitGraph(nodes, edges, v, titleZone(v, tl)) : layoutGraph(nodes, edges, { x: 56, y: hasTitle ? 128 : 70, w: 1168, h: hasTitle ? 400 : 460 }, { direction });
  const order = layout.nodes.map((n) => n.id);
  const stepOf = new Map(order.map((id, i) => [id, i]));
  const N = order.length;
  const intro = 36; const outro = 78;
  const stepF = clamp(Math.floor((VIDEO.maxFrames - 40 - intro - outro) / N), 27, 66);
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const steps = order.map((id, i) => {
    const inc = layout.edges.map((e, k) => ({ e, k })).filter(({ e }) => e.to === id && !e.back && stepOf.get(e.from) < i);
    const backs = layout.edges.map((e, k) => ({ e, k })).filter(({ e }) => e.back && Math.max(stepOf.get(e.from), stepOf.get(e.to)) === i);
    const lab = inc.find(({ e }) => e.label)?.e.label;
    const n = nodeById.get(id);
    const text = optStr(captions[id], 200) || n.caption || (lab ? `${lab}: ${n.label}` : n.label);
    return { node: id, edges: inc.map((x) => x.k), backEdges: backs.map((x) => x.k), start: intro + i * stepF, travel: inc.length ? Math.round(stepF * 0.45) : 0, caption: captionLines(text, v) };
  });
  const total = intro + N * stepF + outro;
  const outroText = optStr(spec.outro, 200);
  const outroCaption = outroText ? captionLines(outroText, v) : [];
  const portrait = v.portrait ? { width: v.width, height: Math.round(titleZone(v, tl) + layout.contentH + 16 + captionZone(v, maxLinesOf([...steps.map((s) => s.caption), outroCaption]))), view: v } : {};
  return finish({
    template: 'flow', title, titleLines: tl, layout, steps, intro, stepFrames: stepF, outroFrom: intro + N * stepF,
    outroCaption, durationInFrames: total, posterFrame: total - 12, ...portrait,
  });
}

// ---------------------------------------------------------------- compare
export function buildCompareScene(spec, v = LANDSCAPE) {
  need(Array.isArray(spec.items), 'compare needs "items": [{label, value}, ...]');
  need(spec.items.length >= 2 && spec.items.length <= LIMITS.compareItems, `compare needs 2-${LIMITS.compareItems} items`);
  const fmt = { prefix: optStr(spec.prefix, 4), suffix: optStr(spec.suffix, 8), decimals: Number.isInteger(spec.decimals) ? clamp(spec.decimals, 0, 4) : undefined };
  const items = spec.items.map((it, i) => {
    need(Number.isFinite(Number(it.value)) && Number(it.value) >= 0, `items[${i}].value must be a number >= 0`);
    return { label: str(String(it.label ?? ''), 60, `items[${i}].label`), value: Number(it.value), note: optStr(it.note, 80), highlight: it.highlight === true };
  });
  if (fmt.decimals === undefined) fmt.decimals = items.every((it) => Number.isInteger(it.value)) ? 0 : 2;
  if (!items.some((it) => it.highlight)) items[items.length - 1].highlight = true;
  const max = Math.max(...items.map((i) => i.value), 1e-9);
  const intro = 24; const per = 30; const grow = 54;
  items.forEach((it, i) => { it.start = intro + i * per; it.grow = grow; it.display = formatValue(it.value, fmt); it.labelLines = wrapText(it.label, v.portrait ? 15 : 26, v.portrait ? Math.min(170, (v.width - 2 * v.pad) / items.length) - 8 : 760 / items.length).slice(0, 2); });
  let delta = null;
  if (items.length === 2 && spec.delta !== false && items[0].value > 0) {
    const pct = ((items[1].value - items[0].value) / items[0].value) * 100;
    if (Math.abs(pct) >= 1) delta = { text: `${pct > 0 ? '+' : '−'}${Math.abs(Math.round(pct))}%`, good: spec.better === 'higher' ? pct > 0 : pct < 0, start: intro + 2 * per + grow };
  }
  const lastEnd = intro + (items.length - 1) * per + grow + (delta ? 30 : 0);
  const total = Math.max(300, lastEnd + 120);
  const title = optStr(spec.title, 120);
  const tl = titleLines(title, v);
  const caption = spec.caption ? captionLines(optStr(spec.caption, 200), v) : [];
  let portrait = {};
  if (v.portrait) {
    const n = items.length; const slot = Math.min(170, (v.width - 2 * v.pad) / n); const barW = Math.min(96, Math.round(slot * 0.6));
    const deltaY = titleZone(v, tl) + 30; const numSize = 26; const maxH = 190;
    const base = titleZone(v, tl) + (delta ? 64 : 0) + numSize + 14 + maxH;
    const labelRows = maxLinesOf(items.map((i) => i.labelLines)) + (items.some((i) => i.note) ? 1 : 0);
    const height = Math.round(base + 14 + labelRows * 19 + 14 + (caption.length ? captionZone(v, caption.length) : 6));
    portrait = { width: v.width, height, view: v, p: { base, maxH, slot, barW, x0: (v.width - slot * n) / 2, deltaY, numSize, labelSize: 15, noteSize: 13 } };
  }
  return finish({ template: 'compare', title, titleLines: tl, items, max, fmt, delta, caption, source: optStr(spec.source, 120), captionFrom: intro, durationInFrames: total, posterFrame: total - 12, ...portrait });
}

// ---------------------------------------------------------------- timeline
export function buildTimelineScene(spec, v = LANDSCAPE) {
  need(Array.isArray(spec.events), 'timeline needs "events": [{when, title, detail?}, ...]');
  need(spec.events.length >= 2 && spec.events.length <= LIMITS.timelineEvents, `timeline needs 2-${LIMITS.timelineEvents} events`);
  const n = spec.events.length;
  const x0 = 190; const x1 = 1090; const gap = n > 1 ? (x1 - x0) / (n - 1) : 0;
  const cardW = Math.round(clamp(gap * 1.9, 190, 300));
  const intro = 36; const stepF = clamp(Math.floor((VIDEO.maxFrames - 40 - intro - 84) / n), 45, 72);
  const events = spec.events.map((e, i) => {
    const title = str(String(e.title ?? ''), 80, `events[${i}].title`);
    const pCardW = v.width - 50 - v.pad;
    return { when: optStr(String(e.when ?? ''), 24), title, titleLines: v.portrait ? wrapText(title, 15, pCardW - 24).slice(0, 3) : wrapText(title, 26, cardW - 28).slice(0, 2), x: Math.round(x0 + gap * i), side: i % 2 === 0 ? 'up' : 'down', start: intro + i * stepF, caption: captionLines(optStr(e.detail, 200) || title, v) };
  });
  const total = intro + n * stepF + 84;
  const t = optStr(spec.title, 120);
  const tl = titleLines(t, v);
  let portrait = {};
  if (v.portrait) {
    // A vertical timeline: a rail on the left, one card per event, stacked. Real-pixel text.
    let y = titleZone(v, tl) + 4;
    events.forEach((e) => { const h = 12 + 17 + e.titleLines.length * 20 + 12; e.py = y; e.ph = h; y += h + 10; });
    portrait = { width: v.width, height: Math.round(y + 6 + captionZone(v, maxLinesOf(events.map((e) => e.caption)))), view: v, p: { railX: 24, cardX: 50, cardW: v.width - 50 - v.pad, top: events[0].py, bottom: events[events.length - 1].py + events[events.length - 1].ph / 2 } };
  }
  return finish({ template: 'timeline', title: t, titleLines: tl, events, cardW, baselineY: 340, intro, stepFrames: stepF, durationInFrames: total, posterFrame: total - 12, ...portrait });
}

// ---------------------------------------------------------------- architecture
function clipToRect(c, other, r) {
  // point where the segment from c (inside r) toward `other` leaves rect r
  const dx = other[0] - c[0]; const dy = other[1] - c[1];
  const sx = dx === 0 ? Infinity : (r.w / 2 + 2) / Math.abs(dx); const sy = dy === 0 ? Infinity : (r.h / 2 + 2) / Math.abs(dy);
  const s = Math.min(sx, sy);
  return [c[0] + dx * s, c[1] + dy * s];
}
export function buildArchitectureScene(spec, v = LANDSCAPE) {
  need(Array.isArray(spec.nodes) && spec.nodes.length >= 2 && spec.nodes.length <= LIMITS.archNodes, `architecture needs 2-${LIMITS.archNodes} nodes`);
  need(Array.isArray(spec.flows) && spec.flows.length >= 1 && spec.flows.length <= LIMITS.archFlows, `architecture needs 1-${LIMITS.archFlows} flows: [{from, to, label?}]`);
  const nodes = spec.nodes.map((n, i) => ({ id: str(String(n.id ?? ''), 40, `nodes[${i}].id`), label: str(String(n.label ?? n.id), 60, `nodes[${i}].label`), shape: n.kind === 'db' ? 'pill' : 'rect' }));
  const known = new Set(nodes.map((n) => n.id));
  const flows = spec.flows.map((f, i) => ({ from: str(String(f.from ?? ''), 40, `flows[${i}].from`), to: str(String(f.to ?? ''), 40, `flows[${i}].to`), label: optStr(f.label, 80), caption: optStr(f.caption, 200), reply: f.reply === true }));
  for (const f of flows) need(known.has(f.from) && known.has(f.to) && f.from !== f.to, `flow ${f.from} -> ${f.to} refers to an unknown node (or loops to itself)`);
  const seen = new Set(); const layEdges = [];
  for (const f of flows) { const k = [f.from, f.to].sort().join('|'); if (!seen.has(k) && !f.reply) { seen.add(k); layEdges.push({ from: f.from, to: f.to }); } }
  for (const f of flows) { const k = [f.from, f.to].sort().join('|'); if (!seen.has(k)) { seen.add(k); layEdges.push({ from: f.from, to: f.to }); } }
  const t = optStr(spec.title, 120);
  const tl = titleLines(t, v);
  const layout = v.portrait ? portraitGraph(nodes, layEdges, v, titleZone(v, tl)) : layoutGraph(nodes, layEdges, { x: 56, y: t ? 128 : 70, w: 1168, h: t ? 390 : 450 }, { direction: spec.direction || 'LR', maxScale: 1.45 });
  const rect = new Map(layout.nodes.map((n) => [n.id, n]));
  const pairs = new Set(flows.map((f) => `${f.from}>${f.to}`));
  const lines = []; const lineIdx = new Map();
  const lineFor = (a, b) => {
    const key = `${a}>${b}`; if (lineIdx.has(key)) return lineIdx.get(key);
    const ra = rect.get(a); const rb = rect.get(b);
    const ca = [ra.x + ra.w / 2, ra.y + ra.h / 2]; const cb = [rb.x + rb.w / 2, rb.y + rb.h / 2];
    const len = Math.hypot(cb[0] - ca[0], cb[1] - ca[1]) || 1; const nx = -(cb[1] - ca[1]) / len; const ny = (cb[0] - ca[0]) / len;
    const off = pairs.has(`${b}>${a}`) ? 11 : 0;
    const pa = [ca[0] + nx * off, ca[1] + ny * off]; const pb = [cb[0] + nx * off, cb[1] + ny * off];
    const s = clipToRect(pa, pb, ra); const e = clipToRect(pb, pa, rb);
    lines.push({ from: a, to: b, p: [s[0], s[1], e[0], e[1]].map((v) => Math.round(v * 10) / 10), reply: false });
    lineIdx.set(key, lines.length - 1); return lines.length - 1;
  };
  const intro = 36; const N = flows.length; const stepF = clamp(Math.floor((VIDEO.maxFrames - 40 - intro - 84) / N), 36, 72);
  const steps = flows.map((f, i) => {
    const li = lineFor(f.from, f.to); if (f.reply) lines[li].reply = true;
    return { line: li, from: f.from, to: f.to, label: f.label, reply: f.reply, start: intro + i * stepF, caption: captionLines(f.caption || `${rect.get(f.from).label} → ${rect.get(f.to).label}${f.label ? `: ${f.label}` : ''}`, v) };
  });
  const total = intro + N * stepF + 84;
  const portrait = v.portrait ? { width: v.width, height: Math.round(titleZone(v, tl) + layout.contentH + 20 + captionZone(v, maxLinesOf(steps.map((s) => s.caption)))), view: v } : {};
  return finish({ template: 'architecture', title: t, titleLines: tl, layout: { nodes: layout.nodes, fontSize: layout.fontSize }, lines, steps, intro, stepFrames: stepF, durationInFrames: total, posterFrame: total - 12, ...portrait });
}

// ---------------------------------------------------------------- metaphor (Ken Burns)
export function buildMetaphorScene(spec, ctx = {}, v = LANDSCAPE) {
  need(typeof spec.image === 'string' && spec.image.trim(), 'metaphor needs "image": a local image path or media:<id>');
  const caps = (Array.isArray(spec.captions) ? spec.captions : (spec.caption ? [spec.caption] : [])).map((c, i) => str(String(c), 200, `captions[${i}]`));
  need(caps.length >= 1 && caps.length <= LIMITS.metaphorCaptions, `metaphor needs 1-${LIMITS.metaphorCaptions} captions`);
  const per = 120; const intro = 24;
  const total = Math.max(300, intro + caps.length * per + 30);
  const seed = parseInt((ctx.imageSha256 || '0').slice(0, 2) || '0', 16);
  const dir = seed % 2 ? 1 : -1;
  const t = optStr(spec.title, 120);
  const portrait = v.portrait ? { width: v.width, height: Math.round(v.width * 0.9), view: v } : {};
  return finish({
    ...portrait, template: 'metaphor', title: t, titleLines: titleLines(t, v), imageSha256: ctx.imageSha256 || '', imageSize: ctx.imageSize || null,
    kenBurns: { scaleFrom: 1.02, scaleTo: 1.16, panX: dir * 22, panY: (seed % 3 - 1) * 10 },
    captions: caps.map((c, i) => ({ lines: captionLines(c, v), start: intro + i * per, end: i === caps.length - 1 ? total : intro + (i + 1) * per })),
    durationInFrames: total, posterFrame: Math.min(total - 1, intro + 40),
  });
}

// ctx.view: the canvas (lib/view.js). Default = the 1280x720 video; the in-page player passes
// viewFor(containerWidth) so a narrow container gets a real-pixel portrait layout.
export function buildScene(template, spec, ctx = {}) {
  const v = ctx.view || LANDSCAPE;
  need(TEMPLATES.includes(template), `unknown template "${template}"; use one of: ${TEMPLATES.join(', ')}`);
  need(spec && typeof spec === 'object' && !Array.isArray(spec), 'the spec must be a JSON object');
  switch (template) {
    case 'flow': return buildFlowScene(spec, v);
    case 'compare': return buildCompareScene(spec, v);
    case 'timeline': return buildTimelineScene(spec, v);
    case 'architecture': return buildArchitectureScene(spec, v);
    default: return buildMetaphorScene(spec, ctx, v);
  }
}
