// Pure ESM: the in-page (real pixel) graph layout for `flow` and `architecture`. Same layering as layout.js,
// but: node boxes are measured with the live font (text.js), padding is generous, orientation is chosen by
// fit (LR when it stays readable at this width, else top-down), and every edge that skips a layer or loops
// back is routed through a gutter reserved BESIDE the drawing as a rounded polyline, with its label on the
// gutter: no edge passes through a box, no label sits on a box. Output is plain JSON (paths + samples).
import { layerNodes, orderLayers } from './layout.js';
import { wrapText, widest, textWidth } from './text.js';

export const PILL_FONT = 12.5;
// A label pill: one line when it fits, otherwise wrapped (never cut). { w, h, lines }
export function pillOf(label, font = PILL_FONT, role = 'body', maxW = 1e9) {
  const lines = wrapText(label, font, Math.max(40, maxW - 18), 500, role);
  return { w: Math.ceil(widest(lines, font, 500, role)) + 18, h: lines.length === 1 ? 22 : Math.round(lines.length * font * 1.3 + 10), lines };
}
const round1 = (v) => Math.round(v * 10) / 10;
const NSAMPLE = 40;

function sizeNode(n, f, maxLine, areaW) {
  const lh = f * 1.32; const padX = f * 1.0; const padY = f * 0.72;
  const box = (shape, lines) => {
    const tw = Math.ceil(widest(lines, f)); const th = lines.length * lh;
    let w = Math.max(f * 4.4, tw + 2 * padX); let h = Math.max(f * 2.7, th + 2 * padY);
    if (shape === 'diamond') { h = th + 2 * f * 1.15; w = tw / Math.max(0.3, 1 - th / h) + f * 1.2; }
    else if (shape === 'circle') { w = Math.max(w * 1.25, h * 1.25, tw * 1.35 + padX); h = Math.max(h * 1.2, th + 2 * padY * 1.6); }
    else if (shape === 'hex') w += f * 1.6;
    else if (shape === 'pill') w += f * 0.8;
    return { lines, w: Math.ceil(w), h: Math.ceil(h), lh, shape };
  };
  if (n.shape === 'diamond') {
    // a diamond wastes width: keep its text short-lined, and when the label is long draw the decision as a hexagon instead
    for (const k of [10, 8, 6.5, 5.5]) { const b = box('diamond', wrapText(n.label, f, Math.min(maxLine, f * k))); if (b.w <= areaW * 0.8 && b.lines.length <= 3) return b; }
    return box('hex', wrapText(n.label, f, maxLine));
  }
  return box(n.shape, wrapText(n.label, f, maxLine));
}

// polyline -> SVG path with rounded corners, plus uniform samples along it
export function roundedPath(pts, r = 10) {
  let d = `M ${round1(pts[0][0])} ${round1(pts[0][1])}`;
  const dense = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i]; const q = pts[i - 1]; const nx = pts[i + 1];
    if (!nx) { d += ` L ${round1(p[0])} ${round1(p[1])}`; dense.push(p); break; }
    const l1 = Math.hypot(p[0] - q[0], p[1] - q[1]); const l2 = Math.hypot(nx[0] - p[0], nx[1] - p[1]);
    const rr = Math.min(r, l1 / 2, l2 / 2);
    const a = [p[0] + ((q[0] - p[0]) / l1) * rr, p[1] + ((q[1] - p[1]) / l1) * rr];
    const b = [p[0] + ((nx[0] - p[0]) / l2) * rr, p[1] + ((nx[1] - p[1]) / l2) * rr];
    d += ` L ${round1(a[0])} ${round1(a[1])} Q ${round1(p[0])} ${round1(p[1])} ${round1(b[0])} ${round1(b[1])}`;
    dense.push(a);
    for (let k = 1; k < 6; k++) { const t = k / 6; const u = 1 - t; dense.push([u * u * a[0] + 2 * u * t * p[0] + t * t * b[0], u * u * a[1] + 2 * u * t * p[1] + t * t * b[1]]); }
    dense.push(b);
  }
  return { d, samples: resample(dense, NSAMPLE) };
}
export function resample(dense, n) {
  const cum = [0]; for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const total = cum[cum.length - 1] || 1; const out = []; let j = 1;
  for (let k = 0; k <= n; k++) {
    const target = (total * k) / n;
    while (j < dense.length - 1 && cum[j] < target) j++;
    const seg = cum[j] - cum[j - 1] || 1; const t = Math.max(0, Math.min(1, (target - cum[j - 1]) / seg));
    out.push([round1(dense[j - 1][0] + (dense[j][0] - dense[j - 1][0]) * t), round1(dense[j - 1][1] + (dense[j][1] - dense[j - 1][1]) * t)]);
  }
  return out;
}
// Adjacent layers: straight when the two boxes line up, otherwise an elbow whose bend sits in the free channel between the layers
// (a box in the next layer can never be in the way), drawn with rounded corners.
function elbowAdjacent(a, b, orient, chan) {
  if (orient === 'LR') {
    const ay = a.y + a.h / 2; const by = b.y + b.h / 2; const x0 = a.x + a.w; const x3 = b.x;
    if (Math.abs(ay - by) < 1.5) return [[x0, ay], [x3, ay]];
    return [[x0, ay], [chan, ay], [chan, by], [x3, by]];
  }
  const ax = a.x + a.w / 2; const bx = b.x + b.w / 2; const y0 = a.y + a.h; const y3 = b.y;
  if (Math.abs(ax - bx) < 1.5) return [[ax, y0], [ax, y3]];
  return [[ax, y0], [ax, chan], [bx, chan], [bx, y3]];
}
const angleOf = (samples) => { const a = samples[samples.length - 3] || samples[0]; const b = samples[samples.length - 1]; return round1((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI); };

// One attempt at font size f in orientation `orient`. Returns the unplaced geometry or null when it cannot fit `areaW`.
function attempt(nodes, edges, v, orient, f, cols, back, layer, areaW, hint = 0) {
  const lr = orient === 'LR';
  const hasLabels = edges.some((e) => e.label);
  const pills = edges.map((e) => (e.label ? pillOf(e.label, Math.min(PILL_FONT, f * 0.85 + 0.5), 'body', Math.min(areaW * 0.5, 190)) : null));
  const maxPillW = Math.max(0, ...pills.filter(Boolean).map((p) => p.w)); const maxPillH = Math.max(0, ...pills.filter(Boolean).map((p) => p.h));
  const sizes = new Map(nodes.map((n) => [n.id, sizeNode(n, f, lr ? Math.min(f * 9, 168) : Math.min(f * 15, areaW - 2 * f * 1.2 - 70), areaW)]));
  const gapNode = Math.round(f * 1.3);
  const gapLayer = Math.round(lr ? Math.max(f * 2.8, hasLabels ? maxPillW + 34 : 0, hint) : Math.max(f * 2.6, hasLabels ? maxPillH + 36 : 0, hint ? 62 : 0));
  // long edges (skip a layer, or loop back) take a gutter on alternating sides
  const long = []; edges.forEach((e, i) => { if (back.has(i) || Math.abs(layer.get(e.to) - layer.get(e.from)) > 1) long.push(i); });
  const sideOf = new Map(); const slotCount = { a: 0, b: 0 }; const slotOff = new Map();
  const idxIn = (id) => { const c = cols.find((col) => col.includes(id)); return { i: c.indexOf(id), n: c.length }; };
  long.forEach((i, k) => {
    // a = right / bottom, b = left / top. The side with fewer boxes beside the two ends wins (the first segment must not cross a neighbour); ties alternate.
    const ea = idxIn(edges[i].from); const eb = idxIn(edges[i].to);
    const blockA = (ea.n - 1 - ea.i) + (eb.n - 1 - eb.i); const blockB = ea.i + eb.i;
    const side = blockA < blockB ? 'a' : blockB < blockA ? 'b' : (k % 2 === 0 ? 'a' : 'b'); sideOf.set(i, side);
    const half = pills[i] ? (lr ? pills[i].h / 2 : pills[i].w / 2) : 0;
    const prev = slotCount[side]; slotCount[side]++;
    const base = prev === 0 ? 0 : slotOff.get(`${side}${prev - 1}`).end;
    const off = base + Math.max(20, half + 12);
    slotOff.set(`${side}${prev}`, { off, end: off + half + 8 }); slotOff.set(i, off);
  });
  const reserve = { a: slotCount.a ? slotOff.get(`a${slotCount.a - 1}`).end : 0, b: slotCount.b ? slotOff.get(`b${slotCount.b - 1}`).end : 0 };
  // unscaled placement
  const layerSize = cols.map((col) => Math.max(...col.map((id) => (lr ? sizes.get(id).w : sizes.get(id).h))));
  const span = cols.map((col) => col.reduce((a, id) => a + (lr ? sizes.get(id).h : sizes.get(id).w), 0) + gapNode * (col.length - 1));
  const cross = Math.max(...span);
  const along = layerSize.reduce((a, b) => a + b, 0) + gapLayer * (cols.length - 1);
  const width = lr ? along : cross + reserve.a + reserve.b;
  const height = lr ? cross + reserve.a + reserve.b : along;
  if (width > areaW + 0.5) return null;
  return { orient, f, sizes, pills, gapNode, gapLayer, sideOf, slotOff, reserve, layerSize, span, cross, along, width, height, long };
}

// nodes: [{id,label,shape}], edges: [{from,to,label,dotted}]; v: pageView; opts: { top, minH, bottom, direction }
export function layoutPageGraph(nodes, edges, v, opts = {}) {
  const ids = nodes.map((n) => n.id);
  const { layer, back } = layerNodes(ids, edges);
  const cols = orderLayers(ids, edges, back, layer);
  const areaW = v.width - 2 * v.pad;
  const declared = opts.direction === 'LR' || opts.direction === 'RL' ? 'LR' : 'TD';
  const order = v.wide ? ['LR', 'TD'] : [declared, declared === 'LR' ? 'TD' : 'LR'];
  const floor = Math.floor(v.font - 1); // the smallest font a preferred orientation may shrink to; below it we try the other orientation
  let pick = null;
  for (const orient of order) {
    for (let f = v.font; f >= (orient === order[0] ? floor : v.minFont) - 1e-9; f -= 0.5) {
      const a = attempt(nodes, edges, v, orient, f, cols, back, layer, areaW, opts.gapHint || 0);
      if (a) { const placed = place(nodes, edges, v, a, cols, back, layer, opts); if (placed.ok) { pick = placed; break; } }
    }
    if (pick) break;
  }
  if (!pick) for (let f = floor - 0.5; f >= v.minFont - 1e-9 && !pick; f -= 0.5) for (const orient of order) { const a = attempt(nodes, edges, v, orient, f, cols, back, layer, areaW, opts.gapHint || 0); if (a) { const placed = place(nodes, edges, v, a, cols, back, layer, opts); if (placed.ok) { pick = placed; break; } } }
  if (!pick) {
    const e = new Error(`this graph has too many/wide nodes to stay readable at ${v.width}px (${nodes.length} nodes). Split it into two blocks or shorten the labels.`);
    e.code = 'TOO_LARGE'; throw e;
  }
  delete pick.ok;
  return pick;
}

function place(nodes, edges, v, P, cols, back, layer, opts) {
  const lr = P.orient === 'LR'; const { sizes, gapLayer, gapNode } = P;
  const top = opts.top ?? v.pad; const bottom = opts.bottom ?? v.pad;
  const availH = Math.max(0, (opts.minH || 0) - top - bottom);
  // extra width in LR: widen the layer gaps (up to 1.5x) so a wide frame is not a cramped row
  let gl = gapLayer;
  if (lr && cols.length > 1) { const free = v.width - 2 * v.pad - P.width; if (free > 0) gl = Math.min(Math.round(gapLayer * 1.5), gapLayer + Math.floor(free / (cols.length - 1))); }
  const along = P.layerSize.reduce((a, b) => a + b, 0) + gl * (cols.length - 1);
  const totW = lr ? along : P.cross + P.reserve.a + P.reserve.b;
  const totH = lr ? P.cross + P.reserve.a + P.reserve.b : along;
  const ox = v.pad + (v.width - 2 * v.pad - totW) / 2; const oy = top + Math.max(0, (availH - totH) / 2);
  const crossOff = lr ? P.reserve.b : P.reserve.b; // top / left gutter first
  const out = new Map(); let cursor = 0;
  cols.forEach((col, li) => {
    const ls = P.layerSize[li]; let c = (P.cross - P.span[li]) / 2;
    col.forEach((id) => {
      const s = sizes.get(id); const n = nodes.find((q) => q.id === id);
      const x = lr ? ox + cursor + (ls - s.w) / 2 : ox + crossOff + c; const y = lr ? oy + crossOff + c : oy + cursor + (ls - s.h) / 2;
      out.set(id, { id, label: n.label, shape: s.shape || n.shape || 'rect', lines: s.lines, x: Math.round(x), y: Math.round(y), w: s.w, h: s.h, layer: layer.get(id) });
      c += (lr ? s.h : s.w) + gapNode;
    });
    cursor += ls + gl;
  });
  const nodeList = [...out.values()];
  const rects = (lo, hi) => nodeList.filter((n) => n.layer >= lo && n.layer <= hi);
  const R = Math.min(v.r, 10);
  const eOut = edges.map((e, i) => {
    const a = out.get(e.from); const b = out.get(e.to); const pill = P.pills[i];
    const isLong = P.long.includes(i);
    let d; let samples; let poly = null; let segA = null; const pt2 = (al, cr) => (lr ? [al, cr] : [cr, al]);
    if (!isLong) {
      const la = layer.get(e.from); const lb = layer.get(e.to); const fwd = lb > la;
      const hiOf = (id) => Math.max(...nodeList.filter((n) => n.layer === layer.get(id)).map((n) => (lr ? n.x + n.w : n.y + n.h)));
      const loOf = (id) => Math.min(...nodeList.filter((n) => n.layer === layer.get(id)).map((n) => (lr ? n.x : n.y)));
      const chan = fwd ? (hiOf(e.from) + loOf(e.to)) / 2 : (loOf(e.from) + hiOf(e.to)) / 2;
      const pts0 = elbowAdjacent(a, b, P.orient, chan); const rp0 = roundedPath(pts0, R); d = rp0.d; samples = rp0.samples; poly = pts0.map((p) => [round1(p[0]), round1(p[1])]);
    } else {
      const la = layer.get(e.from); const lb = layer.get(e.to);
      const lo = Math.min(la, lb); const hi = Math.max(la, lb);
      const span = rects(lo, hi); const off = P.slotOff.get(i); const side = P.sideOf.get(i);
      // work in (along = layer axis, cross = within-layer axis) so TD and LR share one router
      const A = (n) => (lr ? [n.x, n.x + n.w] : [n.y, n.y + n.h]); const C = (n) => (lr ? [n.y, n.y + n.h] : [n.x, n.x + n.w]);
      const pt = (al, cr) => (lr ? [al, cr] : [cr, al]);
      const sameLayer = (id) => nodeList.filter((n) => n.layer === layer.get(id));
      const gx = side === 'a' ? Math.max(...span.map((n) => C(n)[1])) + off : Math.min(...span.map((n) => C(n)[0])) - off;
      const midC = (n) => (C(n)[0] + C(n)[1]) / 2; const midA = (n) => (A(n)[0] + A(n)[1]) / 2;
      const beyond = (n) => sameLayer(n.id).some((m) => m.id !== n.id && (side === 'a' ? midC(m) > midC(n) : midC(m) < midC(n)));
      let pts;
      if (!beyond(a) && !beyond(b)) {
        // the side ports are free: out of a's side, along the gutter, into b's side
        const ca = side === 'a' ? C(a)[1] : C(a)[0]; const cb = side === 'a' ? C(b)[1] : C(b)[0];
        pts = [pt(midA(a), ca), pt(midA(a), gx), pt(midA(b), gx), pt(midA(b), cb)]; segA = [midA(a), midA(b), gx];
      } else {
        // a neighbour stands beside a or b: leave through the channel between layers, run the gutter, come back through the channel
        const down = lb > la; const half = (lr ? P.gapLayer : P.gapLayer) / 2;
        const layerEdge = (id, far) => { const s = sameLayer(id); return far ? Math.max(...s.map((n) => A(n)[1])) : Math.min(...s.map((n) => A(n)[0])); };
        const yA = down ? layerEdge(e.from, true) + half : layerEdge(e.from, false) - half;
        const yB = down ? layerEdge(e.to, false) - half : layerEdge(e.to, true) + half;
        const exitA = down ? A(a)[1] : A(a)[0]; const enterB = down ? A(b)[0] : A(b)[1];
        pts = [pt(exitA, midC(a)), pt(yA, midC(a)), pt(yA, gx), pt(yB, gx), pt(yB, midC(b)), pt(enterB, midC(b))]; segA = [yA, yB, gx];
      }
      const rp = roundedPath(pts, R); d = rp.d; samples = rp.samples; poly = pts.map((p) => [round1(p[0]), round1(p[1])]);
    }
    const end = samples[samples.length - 1];
    // candidate label centres: the middle of the edge, then either side of it
    let cands;
    if (!pill) cands = null;
    else if (isLong && segA) cands = [0.5, 0.38, 0.62, 0.26, 0.74, 0.14, 0.86].map((f) => pt2(segA[0] + (segA[1] - segA[0]) * f, segA[2]));
    else cands = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82].map((t) => samples[Math.round(t * (samples.length - 1))]);
    return {
      from: e.from, to: e.to, label: e.label || '', dotted: !!e.dotted, back: back.has(i), long: isLong, d, pts: samples, ...(poly ? { poly } : {}), end, angle: angleOf(samples),
      pill: null, _cands: cands, _pill: pill,
    };
  });
  // Place every label where it touches no box and no other label: the middle of its edge first, then positions either side of it.
  const placed = []; const W = v.width; let labelsOk = true;
  for (const e of eOut) {
    if (!e._pill) { delete e._cands; delete e._pill; continue; }
    const p = e._pill; let chosen = null;
    for (const c of e._cands) {
      const r = { x: c[0] - p.w / 2, y: c[1] - p.h / 2, w: p.w, h: p.h };
      if (r.x < 2 || r.x + r.w > W - 2 || r.y < 2) continue;
      if (nodeList.some((n) => hit(r, n, 3)) || placed.some((q) => hit(r, q, 4))) continue;
      chosen = r; break;
    }
    if (!chosen) { labelsOk = false; const c = e._cands[0]; chosen = { x: c[0] - p.w / 2, y: c[1] - p.h / 2, w: p.w, h: p.h }; }
    placed.push(chosen);
    e.pill = { x: round1(chosen.x), y: round1(chosen.y), w: p.w, h: p.h, lines: p.lines, size: p.size };
    delete e._cands; delete e._pill;
  }
  const contentBottom = oy + totH;
  return { ok: labelsOk, orient: P.orient, fontSize: P.f, lineH: round1(P.f * 1.32), nodes: nodeList.map((n) => ({ ...n })), edges: eOut, contentTop: oy, contentH: Math.ceil(totH), contentBottom: Math.ceil(contentBottom) };
}
const hit = (a, b, m = 0) => a.x < b.x + b.w + m && b.x < a.x + a.w + m && a.y < b.y + b.h + m && b.y < a.y + a.h + m;
