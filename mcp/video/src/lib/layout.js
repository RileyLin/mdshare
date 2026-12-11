// Pure ESM layered graph layout for the `flow` and `architecture` templates. Not a general
// Sugiyama implementation: longest-path layering (cycles broken by reversing DFS back edges),
// barycentre ordering, fit-to-area scaling, cubic-bezier edge routes. Everything is plain JSON
// so the scene can be hashed (cache key) and shipped to the browser as props.
import { wrapText, textWidth } from './text.js';

export const BASE_FONT = 28;
const MIN_FONT = 18; // below this a 720p clip is not readable on a phone

// font = the node text size before fitting; k scales every box metric from the 28 px baseline, so
// the default (font 28, k 1) gives exactly the numbers the 720p video always had.
function sizeNode(label, font = BASE_FONT) {
  const k = font / BASE_FONT;
  const maxLine = 250 * k;
  const lines = wrapText(label, font, maxLine).slice(0, 3);
  const widest = Math.max(...lines.map((l) => textWidth(l, font)));
  return { lines, w: Math.max(130 * k, Math.min(300 * k, Math.ceil(widest + 48 * k))), h: Math.max(64 * k, lines.length * 35 * k + 26 * k) };
}

// Returns { layer: Map(id->n), back: Set(edgeIndex) }
export function layerNodes(ids, edges) {
  const out = new Map(ids.map((id) => [id, []]));
  edges.forEach((e, i) => { if (out.has(e.from) && out.has(e.to)) out.get(e.from).push({ to: e.to, i }); });
  const state = new Map(); const back = new Set();
  const dfs = (u) => {
    state.set(u, 1);
    for (const { to, i } of out.get(u)) {
      const s = state.get(to);
      if (s === 1) back.add(i);
      else if (!s) dfs(to);
    }
    state.set(u, 2);
  };
  const indeg = new Map(ids.map((id) => [id, 0]));
  edges.forEach((e) => { if (indeg.has(e.to)) indeg.set(e.to, indeg.get(e.to) + 1); });
  for (const id of ids) if (indeg.get(id) === 0 && !state.get(id)) dfs(id);
  for (const id of ids) if (!state.get(id)) dfs(id);
  const layer = new Map(ids.map((id) => [id, 0]));
  // longest path on the DAG (back edges excluded); iterate to fixpoint (n is tiny)
  for (let pass = 0; pass < ids.length + 1; pass++) {
    let changed = false;
    edges.forEach((e, i) => {
      if (back.has(i) || !layer.has(e.from) || !layer.has(e.to)) return;
      if (layer.get(e.to) < layer.get(e.from) + 1) { layer.set(e.to, layer.get(e.from) + 1); changed = true; }
    });
    if (!changed) break;
  }
  return { layer, back };
}

export function orderLayers(ids, edges, back, layer) {
  const maxL = Math.max(0, ...layer.values());
  const cols = Array.from({ length: maxL + 1 }, () => []);
  ids.forEach((id) => cols[layer.get(id)].push(id));
  const pos = new Map(); const reindex = () => cols.forEach((c) => c.forEach((id, k) => pos.set(id, k)));
  reindex();
  const nbr = (id, dir) => edges.filter((e, i) => !back.has(i) && (dir < 0 ? e.to === id : e.from === id)).map((e) => (dir < 0 ? e.from : e.to));
  for (let it = 0; it < 4; it++) {
    for (let l = 1; l <= maxL; l++) bary(cols[l], -1);
    for (let l = maxL - 1; l >= 0; l--) bary(cols[l], 1);
  }
  function bary(col, dir) {
    const score = new Map(col.map((id, k) => { const ns = nbr(id, dir); return [id, ns.length ? ns.reduce((a, n) => a + pos.get(n), 0) / ns.length : k]; }));
    col.sort((a, b) => score.get(a) - score.get(b) || pos.get(a) - pos.get(b));
    reindex();
  }
  return cols;
}

function placeUnscaled(cols, sizes, orient, gapLayer, gapNode) {
  const placed = new Map();
  let cursor = 0; let crossMax = 0;
  const spans = cols.map((col) => col.reduce((a, id) => a + (orient === 'LR' ? sizes.get(id).h : sizes.get(id).w), 0) + gapNode * (col.length - 1));
  crossMax = Math.max(...spans);
  cols.forEach((col, li) => {
    const layerSize = Math.max(...col.map((id) => (orient === 'LR' ? sizes.get(id).w : sizes.get(id).h)));
    let cross = (crossMax - spans[li]) / 2;
    col.forEach((id) => {
      const s = sizes.get(id);
      if (orient === 'LR') { placed.set(id, { x: cursor + (layerSize - s.w) / 2, y: cross, w: s.w, h: s.h }); cross += s.h + gapNode; }
      else { placed.set(id, { x: cross, y: cursor + (layerSize - s.h) / 2, w: s.w, h: s.h }); cross += s.w + gapNode; }
    });
    cursor += layerSize + gapLayer;
  });
  const total = cursor - gapLayer;
  return { placed, width: orient === 'LR' ? total : crossMax, height: orient === 'LR' ? crossMax : total };
}

export function route(a, b, orient, isBack, bow = 0, drop = 70) {
  const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 }; const bc = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  if (isBack) {
    if (orient === 'LR') return [ac.x, a.y + a.h, ac.x, a.y + a.h + drop, bc.x, b.y + b.h + drop, bc.x, b.y + b.h];
    return [a.x + a.w, ac.y, a.x + a.w + drop, ac.y, b.x + b.w + drop, bc.y, b.x + b.w, bc.y];
  }
  if (orient === 'LR') {
    const x0 = a.x + a.w; const x3 = b.x; const dx = Math.max(30, (x3 - x0) / 2);
    return [x0, ac.y, x0 + dx, ac.y + bow, x3 - dx, bc.y + bow, x3, bc.y];
  }
  const y0 = a.y + a.h; const y3 = b.y; const dy = Math.max(30, (y3 - y0) / 2);
  return [ac.x, y0, ac.x + bow, y0 + dy, bc.x + bow, y3 - dy, bc.x, y3];
}

export function bezierPoint(b, t) {
  const u = 1 - t;
  return [
    u * u * u * b[0] + 3 * u * u * t * b[2] + 3 * u * t * t * b[4] + t * t * t * b[6],
    u * u * u * b[1] + 3 * u * u * t * b[3] + 3 * u * t * t * b[5] + t * t * t * b[7],
  ];
}

// nodes: [{id,label,shape}], edges: [{from,to,label}], area {x,y,w,h}; opts {direction:'LR'|'TD'|'auto'}
// Responsive options (the in-page player, narrow containers): font (node text size at scale 1),
// minFont, gapLayer, gapNode, orients (e.g. ['TD'] = top-down only), fitHeight (ignore area.h: the
// width decides the scale and `contentH` reports the height used). Defaults = the 720p video.
export function layoutGraph(nodes, edges, area, opts = {}) {
  const font = opts.font || BASE_FONT; const k = font / BASE_FONT; const minFont = opts.minFont || MIN_FONT;
  const ids = nodes.map((n) => n.id);
  const { layer, back } = layerNodes(ids, edges);
  const cols = orderLayers(ids, edges, back, layer);
  const sizes = new Map(nodes.map((n) => { const s = sizeNode(n.label, font); if (n.shape === 'diamond') { s.w = Math.round(s.w * 1.3); s.h = Math.round(s.h * 1.35); } return [n.id, s]; }));
  const declared = opts.direction === 'LR' || opts.direction === 'RL' ? 'LR' : 'TD';
  const tries = (opts.orients || ['LR', 'TD']).map((orient) => {
    const r = placeUnscaled(cols, sizes, orient, opts.gapLayer || 110, opts.gapNode || 34);
    const scale = Math.min(area.w / r.width, opts.fitHeight ? Infinity : area.h / r.height, opts.maxScale || 1.2);
    return { orient, r, scale };
  });
  tries.sort((a, b) => (b.scale - a.scale) || (a.orient === declared ? -1 : 1));
  let pick = tries[0];
  if (opts.direction && opts.direction !== 'auto') {
    const forced = tries.find((t) => t.orient === declared);
    if (forced && forced.scale >= pick.scale * 0.85) pick = forced; // keep the author's direction unless it costs much legibility
  }
  const { orient, r, scale } = pick;
  if (font * scale < minFont) {
    const e = new Error(`this graph has too many/wide nodes to stay readable (${nodes.length} nodes would need a ${Math.round(font * scale)}px font). Split it into two videos or shorten the labels.`);
    e.code = 'TOO_LARGE'; throw e;
  }
  const ox = area.x + (area.w - r.width * scale) / 2; const oy = opts.fitHeight ? area.y : area.y + (area.h - r.height * scale) / 2;
  const out = new Map();
  for (const n of nodes) {
    const p = r.placed.get(n.id); const s = sizes.get(n.id);
    out.set(n.id, { id: n.id, label: n.label, shape: n.shape || 'rect', lines: s.lines, x: Math.round(ox + p.x * scale), y: Math.round(oy + p.y * scale), w: Math.round(p.w * scale), h: Math.round(p.h * scale), layer: layer.get(n.id) });
  }
  let bowSide = -1;
  const eOut = edges.map((e, i) => {
    const a = out.get(e.from); const b = out.get(e.to);
    let bow = 0;
    if (!back.has(i) && b.layer - a.layer > 1) {
      // a long edge would run straight behind the nodes in between: bow it around them
      const lo = orient === 'LR' ? Math.min(a.y + a.h / 2, b.y + b.h / 2) - 6 : Math.min(a.x + a.w / 2, b.x + b.w / 2) - 6;
      const hi = orient === 'LR' ? Math.max(a.y + a.h / 2, b.y + b.h / 2) + 6 : Math.max(a.x + a.w / 2, b.x + b.w / 2) + 6;
      const blockers = [...out.values()].filter((n) => n.layer > a.layer && n.layer < b.layer && (orient === 'LR' ? n.y < hi && n.y + n.h > lo : n.x < hi && n.x + n.w > lo));
      if (blockers.length) {
        const reach = Math.max(...blockers.map((n) => (orient === 'LR' ? n.h : n.w) / 2)) + 26 * k;
        bow = (reach / 0.75) * bowSide; bowSide = -bowSide;
      }
    }
    const bez = route(a, b, orient, back.has(i), bow, Math.round(70 * k)).map((v) => Math.round(v * 10) / 10);
    const mid = bezierPoint(bez, 0.5);
    return { from: e.from, to: e.to, label: e.label || '', dotted: !!e.dotted, back: back.has(i), bez, mid: [Math.round(mid[0]), Math.round(mid[1])] };
  });
  const order = cols.flat();
  return { orient, scale: Math.round(scale * 1000) / 1000, fontSize: Math.round(font * scale), contentH: Math.round(r.height * scale), nodes: order.map((id) => out.get(id)), edges: eOut };
}
