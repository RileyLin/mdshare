// Pure ESM: spec -> scene builders for every template. A scene is plain JSON with everything
// already decided (positions, step order, frame timings, wrapped caption lines); the React side
// only draws it. Keeping this out of the browser makes it unit-testable and hashable.
import { parseMermaidFlow } from './mermaid-flow.js';
import { layoutGraph } from './layout.js';
import { layoutPageGraph, roundedPath, resample, pillOf } from './layout-page.js';
import { wrapText, textWidth, widest } from './text.js';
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
  if (v.page || lines.length <= maxLines) return lines; // the page view never shortens text
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = kept[maxLines - 1].replace(/[\s,.;:，。；：、]*$/, '') + '…';
  return kept;
}
function titleLines(text, v = LANDSCAPE) { return text ? (v.page ? wrapText(text, v.titleSize, v.titleW, 600, 'head') : wrapText(text, v.titleSize, v.titleW).slice(0, v.titleLines)) : []; }
const maxLinesOf = (lists) => Math.max(1, ...lists.map((l) => l.length));
function finish(scene) {
  need(scene.durationInFrames <= VIDEO.maxFrames, `video would be ${(scene.durationInFrames / VIDEO.fps).toFixed(1)} s; the limit is ${VIDEO.maxSeconds} s. Use fewer steps.`);
  return { fps: VIDEO.fps, width: VIDEO.width, height: VIDEO.height, ...scene };
}

// ================================================================ page view (the in-page player, real pixels)
// One system for every template: title (head, 600) + mono counter, hairline shapes, generous padding, the
// scene sized for the container's real width. Text is never shortened: it wraps as far as it needs to.
const MONO_W = 0.6; // mono glyph width in em (the date line of a timeline card)
const bottomOf = (v, rows) => (rows ? captionZone(v, rows) : v.pad);
const minWideH = (v) => (v.wide ? Math.round(v.width * 0.46) : 208);

function flowPage({ nodes, edges, captions, title, tl, direction, outro }, v) {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const explicit = (id) => optStr(captions[id], 300) || nodeById.get(id).caption || ''; // auto captions ('yes: Return...') only restate the diagram: not drawn in the page
  const capLines = new Map(nodes.map((n) => [n.id, explicit(n.id) ? captionLines(explicit(n.id), v) : []]));
  const outroCaption = outro ? captionLines(outro, v) : [];
  const rows = Math.max(0, outroCaption.length, ...[...capLines.values()].map((l) => l.length));
  const top = titleZone(v, tl); const bottom = bottomOf(v, rows);
  const layout = layoutPageGraph(nodes, edges, v, { top, bottom, minH: minWideH(v), direction });
  const order = layout.nodes.map((n) => n.id); const stepOf = new Map(order.map((id, i) => [id, i])); const N = order.length;
  const intro = 36; const outro_ = 78;
  const stepF = clamp(Math.floor((VIDEO.maxFrames - 40 - intro - outro_) / N), 27, 66);
  const steps = order.map((id, i) => {
    const inc = layout.edges.map((e, k) => ({ e, k })).filter(({ e }) => e.to === id && !e.back && stepOf.get(e.from) < i);
    const backs = layout.edges.map((e, k) => ({ e, k })).filter(({ e }) => e.back && Math.max(stepOf.get(e.from), stepOf.get(e.to)) === i);
    const lab = inc.find(({ e }) => e.label)?.e.label; const n = nodeById.get(id);
    return { node: id, edges: inc.map((x) => x.k), backEdges: backs.map((x) => x.k), start: intro + i * stepF, travel: inc.length ? Math.round(stepF * 0.45) : 0, caption: capLines.get(id), sr: explicit(id) || (lab ? `${lab}: ${n.label}` : n.label) };
  });
  const total = intro + N * stepF + outro_;
  return finish({ template: 'flow', title, titleLines: tl, layout, steps, intro, stepFrames: stepF, outroFrom: intro + N * stepF, outroCaption, durationInFrames: total, posterFrame: total - 12, width: v.width, height: Math.max(minWideH(v), layout.contentBottom + bottom), view: v });
}

function comparePage({ items, delta, tl, caption }, v) {
  const n = items.length; const W = v.width;
  const numSize = v.wide ? 32 : 26; const labelSize = v.wide ? 15 : 14; const noteSize = 12.5; const lh = labelSize * 1.3;
  const deltaW = delta ? Math.ceil(textWidth(delta.text, v.wide ? 22 : 19, 700, 'head')) + 34 : 0; const deltaH = v.wide ? 40 : 34;
  const sideDelta = !!delta && v.wide;
  const areaW = W - 2 * v.pad - (sideDelta ? deltaW + 28 : 0);
  const slot = Math.min(v.wide ? 230 : 190, areaW / n);
  const top = titleZone(v, tl); const bottom = bottomOf(v, caption.length);
  if (slot < 96) {
    // many bars on a narrow screen: one row per item (label above, bar below, value at the bar's end), nothing squeezed
    const valSize = 18; const barH = 14; const rowGap = 16; const inner = W - 2 * v.pad;
    const valW = Math.max(...items.map((it) => textWidth(it.display, valSize, 700, 'head'))) + 10;
    let y = top + 2;
    const rows = items.map((it) => {
      it.labelLines = wrapText(it.label, labelSize, inner, 600); it.noteLines = it.note ? wrapText(it.note, noteSize, inner) : [];
      const labelY = y + labelSize; const noteY = labelY + (it.labelLines.length - 1) * lh + noteSize * 1.5; const barY = (it.noteLines.length ? noteY + (it.noteLines.length - 1) * noteSize * 1.4 : labelY + (it.labelLines.length - 1) * lh) + 8;
      const r = { labelY, noteY, barY }; y = barY + barH + rowGap; return r;
    });
    return { width: W, height: Math.round(y - rowGap + bottom), view: v, p: { mode: 'rows', rows, labelSize, noteSize, lh, barH, barX: v.pad, barMaxW: inner - valW, valSize, delta: null } };
  }
  items.forEach((it) => { it.labelLines = wrapText(it.label, labelSize, slot - 14, 600); it.noteLines = it.note ? wrapText(it.note, noteSize, slot - 10) : []; });
  // a bilingual label that has to wrap in one bar must wrap the same way in all of them: native line over the Latin line
  if (items.some((it) => it.labelLines.length > 1) && items.some((it) => it.labelLines.length === 1)) {
    items.forEach((it) => { const m = /^(.*?[\u2e80-\u9fff\uff00-\uffef])\s+([A-Za-z0-9].*)$/.exec(it.label); if (m && it.labelLines.length === 1) it.labelLines = [m[1], m[2]]; });
  }
  const barW = Math.round(clamp(slot * 0.46, 34, v.wide ? 120 : 86));
  const deltaRow = delta && !sideDelta ? deltaH + 14 : 0;
  const rowsLabel = Math.max(...items.map((it) => it.labelLines.length * lh + (it.noteLines.length ? it.noteLines.length * noteSize * 1.4 + 2 : 0)));
  let maxH = v.wide ? 200 : 150;
  const chartTop = top + deltaRow + numSize + 10;
  const height0 = chartTop + maxH + 14 + rowsLabel + bottom;
  const minH = minWideH(v);
  if (height0 < minH) maxH += Math.min(80, minH - height0);
  const base = chartTop + maxH;
  const x0 = v.pad + (areaW - slot * n) / 2;
  return { width: W, height: Math.round(base + 14 + rowsLabel + bottom), view: v, p: { mode: 'cols', base, maxH, slot, barW, x0, numSize, labelSize, noteSize, lh, delta: delta ? { w: deltaW, h: deltaH, size: v.wide ? 22 : 19, cx: sideDelta ? x0 + slot * n + 28 + deltaW / 2 : W / 2, cy: sideDelta ? base - maxH * 0.55 : top + deltaH / 2 } : null } };
}

function timelinePage({ events, tl }, v) {
  const n = events.length; const W = v.width; const tf = v.font; const df = 12.5; const padX = 14;
  // an event's detail is part of its card (always readable, in the finished frame too); nothing is narrated at the bottom
  events.forEach((e) => { e.caption = []; });
  const top = titleZone(v, tl); const bottom = bottomOf(v, 0);
  const withDetail = (e, innerW) => { e.detailLines = e.detail ? wrapText(e.detail, df, innerW, 500) : []; if (e.detailLines.length) e.cardH += Math.round(4 + e.detailLines.length * df * 1.35); };
  const avail = W - 2 * v.pad;
  const cwFit = Math.floor((2 * avail / Math.max(1, n - 1) - 14) / (1 + 2 / Math.max(1, n - 1)));
  const cw = Math.min(228, cwFit);
  const horizontal = v.wide || cw >= 150;
  if (horizontal && n > 1 && cw >= 124) {
    const gap = (avail - cw) / (n - 1); const conn = 26;
    events.forEach((e, i) => {
      e.pageLines = wrapText(e.title, tf, cw - 2 * padX, 600);
      e.cardW = cw; e.cardH = Math.round(12 + 16 + 6 + e.pageLines.length * tf * 1.3 + 12); withDetail(e, cw - 2 * padX);
      e.x = Math.round(v.pad + cw / 2 + gap * i); e.side = i % 2 === 0 ? 'up' : 'down'; e.last = i === n - 1; e.cardX = Math.round(e.x - cw / 2);
    });
    const upH = Math.max(0, ...events.filter((e) => e.side === 'up').map((e) => e.cardH)); const dnH = Math.max(0, ...events.filter((e) => e.side === 'down').map((e) => e.cardH));
    let baseline = top + 8 + (upH ? upH + conn : 14); let H = baseline + (dnH ? conn + dnH : 14) + bottom;
    const minH = minWideH(v); if (H < minH) { const extra = (minH - H) / 2; baseline += extra; H = minH; }
    events.forEach((e) => { e.cardY = Math.round(e.side === 'up' ? baseline - conn - e.cardH : baseline + conn); });
    return { width: W, height: Math.round(H), view: v, mode: 'h', events, p: { baseline: Math.round(baseline), conn, x0: v.pad, x1: W - v.pad, dateSize: df, titleSize: tf, padX } };
  }
  // vertical rail: one card per event, stacked
  const railX = v.pad + 6; const cardX = v.pad + 30; const cardW = W - v.pad - cardX; let y = top + 2;
  events.forEach((e, i) => {
    e.pageLines = wrapText(e.title, tf, cardW - 2 * padX, 600);
    e.cardW = cardW; e.cardX = cardX; e.cardH = Math.round(10 + 16 + 4 + e.pageLines.length * tf * 1.3 + 10); withDetail(e, cardW - 2 * padX); e.cardY = Math.round(y); e.last = i === n - 1;
    y += e.cardH + 12;
  });
  const first = events[0]; const lastE = events[n - 1];
  return { width: W, height: Math.round(y - 12 + bottom), view: v, mode: 'v', events, p: { railX, top: first.cardY + first.cardH / 2, bottom: lastE.cardY + lastE.cardH / 2, dateSize: df, titleSize: tf, padX } };
}

function archPage({ nodes, flows, layEdges, t, tl, direction }, v) {
  const rows = Math.max(0, ...flows.map((f) => (f.caption ? captionLines(f.caption, v).length : 0)));
  const top = titleZone(v, tl); const bottom = bottomOf(v, rows);
  const layout = layoutPageGraph(nodes, layEdges.map((e) => ({ ...e, label: '' })), v, { top, bottom, minH: minWideH(v), direction, gapHint: Math.max(0, ...flows.map((f) => (f.label ? pillOf(f.label, 12).w : 0))) + 44 });
  const rect = new Map(layout.nodes.map((n) => [n.id, n]));
  const pairs = new Set(flows.map((f) => `${f.from}>${f.to}`));
  const lines = []; const lineIdx = new Map();
  const lineFor = (a, b) => {
    const key = `${a}>${b}`; if (lineIdx.has(key)) return lineIdx.get(key);
    const ra = rect.get(a); const rb = rect.get(b);
    const le = layout.edges.find((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
    let d; let pts;
    if (le && le.poly && le.long) {
      const poly = le.from === a ? le.poly : [...le.poly].reverse();
      const rp = roundedPath(poly, 10); d = rp.d; pts = rp.samples;
    } else {
      const ca = [ra.x + ra.w / 2, ra.y + ra.h / 2]; const cb = [rb.x + rb.w / 2, rb.y + rb.h / 2];
      const len = Math.hypot(cb[0] - ca[0], cb[1] - ca[1]) || 1; const nx = -(cb[1] - ca[1]) / len; const ny = (cb[0] - ca[0]) / len;
      const off = pairs.has(`${b}>${a}`) ? 6 : 0;
      const pa = [ca[0] + nx * off, ca[1] + ny * off]; const pb = [cb[0] + nx * off, cb[1] + ny * off];
      const s = clipToRect(pa, pb, ra); const e = clipToRect(pb, pa, rb);
      const rd = (x) => Math.round(x * 10) / 10;
      d = `M ${rd(s[0])} ${rd(s[1])} L ${rd(e[0])} ${rd(e[1])}`; pts = resample([[s[0], s[1]], [e[0], e[1]]], 40);
    }
    const end = pts[pts.length - 1]; const p0 = pts[pts.length - 3] || pts[0];
    lines.push({ from: a, to: b, d, pts, end, angle: Math.round((Math.atan2(end[1] - p0[1], end[0] - p0[0]) * 1800) / Math.PI) / 10, reply: false });
    lineIdx.set(key, lines.length - 1); return lines.length - 1;
  };
  const intro = 36; const N = flows.length; const stepF = clamp(Math.floor((VIDEO.maxFrames - 40 - intro - 84) / N), 36, 72);
  const steps = flows.map((f, i) => {
    const li = lineFor(f.from, f.to); if (f.reply) lines[li].reply = true;
    return { line: li, from: f.from, to: f.to, label: f.label, pill: f.label ? pillOf(f.label, 12, 'mono') : null, reply: f.reply, start: intro + i * stepF, caption: f.caption ? captionLines(f.caption, v) : [], sr: f.caption || `${rect.get(f.from).label} → ${rect.get(f.to).label}${f.label ? `: ${f.label}` : ''}` };
  });
  const total = intro + N * stepF + 84;
  return finish({ template: 'architecture', title: t, titleLines: tl, layout: { nodes: layout.nodes, fontSize: layout.fontSize, lineH: layout.lineH }, lines, steps, intro, stepFrames: stepF, durationInFrames: total, posterFrame: total - 12, width: v.width, height: Math.max(minWideH(v), layout.contentBottom + bottom), view: v });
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
  if (v.page) return flowPage({ nodes, edges, captions, title, tl, direction, outro: optStr(spec.outro, 400) }, v);
  const layout = layoutGraph(nodes, edges, { x: 56, y: hasTitle ? 128 : 70, w: 1168, h: hasTitle ? 400 : 460 }, { direction });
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
  return finish({
    template: 'flow', title, titleLines: tl, layout, steps, intro, stepFrames: stepF, outroFrom: intro + N * stepF,
    outroCaption, durationInFrames: total, posterFrame: total - 12,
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
  items.forEach((it, i) => { it.start = intro + i * per; it.grow = grow; it.display = formatValue(it.value, fmt); it.labelLines = wrapText(it.label, 26, 760 / items.length).slice(0, 2); });
  let delta = null;
  if (items.length === 2 && spec.delta !== false && items[0].value > 0) {
    const pct = ((items[1].value - items[0].value) / items[0].value) * 100;
    if (Math.abs(pct) >= 1) delta = { text: `${pct > 0 ? '+' : '−'}${Math.abs(Math.round(pct))}%`, good: spec.better === 'higher' ? pct > 0 : pct < 0, start: intro + 2 * per + grow };
  }
  const lastEnd = intro + (items.length - 1) * per + grow + (delta ? 30 : 0);
  const total = Math.max(300, lastEnd + 120);
  const title = optStr(spec.title, 120);
  const fullW = v.page ? v.width - 2 * v.pad : 0;
  const tl = titleLines(title, v.page ? { ...v, titleW: fullW } : v);
  const caption = spec.caption ? captionLines(optStr(spec.caption, 200), v) : [];
  if (v.page) return finish({ ...comparePage({ items, max, fmt, delta, title, tl, caption }, v), titleW: fullW, template: 'compare', title, titleLines: tl, items, max, fmt, delta, caption, source: optStr(spec.source, 120), captionFrom: intro, durationInFrames: total, posterFrame: total - 12 });
  return finish({ template: 'compare', title, titleLines: tl, items, max, fmt, delta, caption, source: optStr(spec.source, 120), captionFrom: intro, durationInFrames: total, posterFrame: total - 12 });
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
    const detail = optStr(e.detail, 200);
    return { when: optStr(String(e.when ?? ''), 24), title, titleLines: wrapText(title, 26, cardW - 28).slice(0, 2), x: Math.round(x0 + gap * i), side: i % 2 === 0 ? 'up' : 'down', start: intro + i * stepF, caption: captionLines(detail || title, v), detail };
  });
  const total = intro + n * stepF + 84;
  const t = optStr(spec.title, 120);
  const tl = titleLines(t, v);
  if (v.page) return finish({ ...timelinePage({ events, tl }, v), template: 'timeline', title: t, titleLines: tl, intro, stepFrames: stepF, durationInFrames: total, posterFrame: total - 12 });
  return finish({ template: 'timeline', title: t, titleLines: tl, events, cardW, baselineY: 340, intro, stepFrames: stepF, durationInFrames: total, posterFrame: total - 12 });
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
  if (v.page) return archPage({ nodes, flows, layEdges, t, tl, direction: spec.direction || 'LR' }, v);
  const layout = layoutGraph(nodes, layEdges, { x: 56, y: t ? 128 : 70, w: 1168, h: t ? 390 : 450 }, { direction: spec.direction || 'LR', maxScale: 1.45 });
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
  return finish({ template: 'architecture', title: t, titleLines: tl, layout: { nodes: layout.nodes, fontSize: layout.fontSize }, lines, steps, intro, stepFrames: stepF, durationInFrames: total, posterFrame: total - 12 });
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
  const cv = v.page ? { ...v, capSize: v.capSize + 2, capW: v.width - 2 * v.pad } : v; // the page draws metaphor captions 2 px larger, on the picture
  const page = v.page ? { width: v.width, height: Math.round(v.wide ? v.width * 0.5625 : v.width * 0.86), view: v } : {};
  return finish({
    ...page, ...(v.page ? { titleW: v.width - 2 * v.pad } : {}), template: 'metaphor', title: t, titleLines: titleLines(t, v.page ? { ...v, titleW: v.width - 2 * v.pad } : v), imageSha256: ctx.imageSha256 || '', imageSize: ctx.imageSize || null,
    kenBurns: v.page ? { scaleFrom: 1.02, scaleTo: 1.07, panX: dir * 8, panY: (seed % 3 - 1) * 4 } : { scaleFrom: 1.02, scaleTo: 1.16, panX: dir * 22, panY: (seed % 3 - 1) * 10 }, // the page keeps the whole picture in frame
    captions: caps.map((c, i) => ({ lines: captionLines(c, cv), start: intro + i * per, end: i === caps.length - 1 ? total : intro + (i + 1) * per })),
    durationInFrames: total, posterFrame: v.page ? Math.max(intro + 40, total - 28) : Math.min(total - 1, intro + 40), // the page's finished frame shows the last beat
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
