// Pure ESM, no dependencies: a small parser for the subset of Mermaid `graph` / `flowchart`
// syntax agents actually write. Used by `mdshare-cli video flow --from diagram.mmd`.
// Handles: header + direction, node shapes ([] () {} (()) ([]) [[]] [()] >] {{}} [//]),
// quoted labels, edges (--> --- -.-> ==> --x --o <-->, `-->|label|`, `-- label -->`),
// chains (A --> B --> C), `A & B --> C`, subgraph/end (ignored, members kept), and
// `%% caption: ID = text` / `%% title: text` comments (video-only hints; plain comments ignored).
// Unsupported statements (classDef, style, click, linkStyle...) are skipped, never an error.

const SKIP_RE = /^(classDef|class|style|linkStyle|click|direction|accTitle|accDescr)\b/;

export function cleanLabel(raw) {
  let s = String(raw ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1);
  s = s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#35;/g, '#');
  s = s.replace(/`/g, '').replace(/\s+/g, ' ').trim();
  return s;
}

// Shape openers/closers, longest first so `((` wins over `(`.
const SHAPES = [
  ['(((', ')))', 'circle'], ['((', '))', 'circle'], ['([', '])', 'pill'], ['[[', ']]', 'rect'], ['[(', ')]', 'rect'],
  ['{{', '}}', 'hex'], ['[/', '/]', 'rect'], ['[\\', '\\]', 'rect'], ['[/', '\\]', 'rect'], ['[\\', '/]', 'rect'],
  ['>', ']', 'rect'], ['[', ']', 'rect'], ['(', ')', 'pill'], ['{', '}', 'diamond'],
];

// Reads `id` + optional shape at position i; returns { id, label, shape, end } or null.
function readNode(s, i) {
  while (s[i] === ' ') i++;
  // ids may contain single inner hyphens (my-node) but never a trailing '-' that starts an edge (a-->b, a-.->b)
  const m = /^[A-Za-z0-9_\u00C0-\uFFFF]+(?:-(?![-.>=])[A-Za-z0-9_\u00C0-\uFFFF]+)*/.exec(s.slice(i));
  if (!m) return null;
  const id = m[0];
  let j = i + id.length;
  let label = null; let shape = 'rect';
  const rest = s.slice(j);
  for (const [open, close, shp] of SHAPES) {
    if (!rest.startsWith(open)) continue;
    // find the matching closer, honouring quotes
    let k = open.length; let inQ = null; let found = -1;
    for (; k < rest.length; k++) {
      const c = rest[k];
      if (inQ) { if (c === inQ) inQ = null; continue; }
      if (c === '"') { inQ = c; continue; }
      if (rest.startsWith(close, k)) { found = k; break; }
    }
    if (found < 0) continue;
    label = cleanLabel(rest.slice(open.length, found));
    shape = shp; j += found + close.length;
    break;
  }
  return { id, label, shape, end: j };
}

// Reads an edge operator + optional label at position i; returns { label, end, dotted, thick, arrow } or null.
function readEdge(s, i) {
  const rest = s.slice(i);
  const lead = /^\s*/.exec(rest)[0].length;
  const r = rest.slice(lead);
  // form B: `-- text -->`, `== text ==>`, `-. text .->`
  let m = /^(--|==|-\.)\s+([^-=.|][^]*?)\s+(-->|---|--x|--o|==>|===|\.->|\.-)(?=\s|$|[A-Za-z0-9_\u00C0-\uFFFF&])/.exec(r);
  if (m) return { label: cleanLabel(m[2]), end: i + lead + m[0].length, dotted: m[1] === '-.', thick: m[1] === '==', arrow: !/(---|===|\.-)$/.test(m[3]) };
  m = /^(<?)(-{2,}|={2,}|-\.+-?)([>xo]?)/.exec(r);
  if (!m) return null;
  let end = i + lead + m[0].length;
  let label = '';
  const after = s.slice(end);
  const pm = /^\s*\|([^|]*)\|/.exec(after);
  if (pm) { label = cleanLabel(pm[1]); end += pm[0].length; }
  const op = m[2];
  return { label, end, dotted: op.startsWith('-.'), thick: op.startsWith('='), arrow: m[3] === '>' || m[3] === 'x' || m[3] === 'o' || m[1] === '<', bidir: m[1] === '<' && m[3] === '>' };
}

export function parseMermaidFlow(source) {
  const nodes = new Map(); const edges = []; const hints = { captions: {}, title: null };
  let direction = 'TD';
  const lines = String(source ?? '').replace(/\r/g, '').split('\n');
  let sawHeader = false;
  const ensure = (n) => {
    const cur = nodes.get(n.id);
    if (!cur) nodes.set(n.id, { id: n.id, label: n.label ?? n.id, shape: n.shape || 'rect' });
    else if (n.label != null) { cur.label = n.label; cur.shape = n.shape || cur.shape; }
    return n.id;
  };
  for (let line of lines) {
    const cm = /^\s*%%\s*(caption|title)\s*:\s*(.*)$/i.exec(line);
    if (cm) {
      if (cm[1].toLowerCase() === 'title') hints.title = cleanLabel(cm[2]);
      else { const eq = cm[2].indexOf('='); if (eq > 0) hints.captions[cm[2].slice(0, eq).trim()] = cleanLabel(cm[2].slice(eq + 1)); }
      continue;
    }
    line = line.replace(/%%.*$/, '').trim();
    if (!line) continue;
    if (!sawHeader) {
      const hm = /^(?:graph|flowchart)(?:\s+(TD|TB|BT|LR|RL))?\s*;?$/i.exec(line);
      if (hm) { sawHeader = true; if (hm[1]) direction = hm[1].toUpperCase() === 'TB' ? 'TD' : hm[1].toUpperCase(); continue; }
      if (/^---$/.test(line) || /^[a-z]+:/i.test(line)) continue; // frontmatter
    }
    if (/^(subgraph|end)\b/.test(line) || SKIP_RE.test(line)) continue;
    for (const stmt of line.split(/;(?![^\[(]*[\])])/)) {
      const s = stmt.trim(); if (!s) continue;
      let i = 0; let prev = null; let pendingEdge = null;
      while (i < s.length) {
        const group = [];
        for (;;) {
          const n = readNode(s, i); if (!n) { i = s.length; break; }
          group.push(n); i = n.end;
          const am = /^\s*&\s*/.exec(s.slice(i));
          if (am) { i += am[0].length; continue; }
          break;
        }
        if (!group.length) break;
        const ids = group.map(ensure);
        if (prev && pendingEdge) {
          for (const a of prev) for (const b of ids) edges.push({ from: a, to: b, label: pendingEdge.label, dotted: pendingEdge.dotted, thick: pendingEdge.thick });
          if (pendingEdge.bidir) for (const a of prev) for (const b of ids) edges.push({ from: b, to: a, label: '', dotted: pendingEdge.dotted, thick: pendingEdge.thick });
        }
        prev = ids;
        const e = readEdge(s, i);
        if (!e) break;
        pendingEdge = e; i = e.end;
      }
    }
  }
  return { direction, nodes: [...nodes.values()], edges: edges.filter((e) => e.from !== e.to), title: hints.title, captions: hints.captions };
}
