// A deliberately small YAML subset for the :::motion block body (agents write it by hand; no YAML
// dependency, no anchors/tags/merge keys, nothing that can execute). Supported:
//   key: value        scalars: numbers, true/false/null, 'single' and "double" quoted, plain text
//   key:              followed by an indented map or "- " list
//   - item / - k: v   lists of scalars or of maps (further keys of the map indented under the first)
//   key: |  / key: >  block text (kept verbatim / folded), used for `mermaid: |`
//   [a, b] / {a: 1}   one-line flow lists and maps of scalars
//   # comment         full-line comments
// A body that starts with `{` or `[` is parsed as JSON instead. Everything else is a YAMLError with a
// line number. The result is plain data (objects, arrays, strings, numbers, booleans, null).
export class YAMLError extends Error { constructor(msg, line) { super(line ? `line ${line}: ${msg}` : msg); this.code = 'SPEC'; } }

const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 6; const MAX_LINES = 400;

function scalar(raw, line) {
  const s = raw.trim();
  if (s === '' || s === '~' || s === 'null') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s[0] === '"') { try { return JSON.parse(s); } catch { throw new YAMLError(`bad double-quoted string ${s.slice(0, 30)}`, line); } }
  if (s[0] === "'") { if (s.length < 2 || s[s.length - 1] !== "'") throw new YAMLError(`unterminated single-quoted string ${s.slice(0, 30)}`, line); return s.slice(1, -1).replace(/''/g, "'"); }
  if (s[0] === '[' || s[0] === '{') return flow(s, line);
  return s;
}

function splitFlow(inner) {
  const parts = []; let cur = ''; let q = ''; let depth = 0;
  for (const ch of inner) {
    if (q) { cur += ch; if (ch === q) q = ''; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === '[' || ch === '{') depth++;
    if (ch === ']' || ch === '}') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}
function flow(s, line) {
  const open = s[0]; const close = open === '[' ? ']' : '}';
  if (s[s.length - 1] !== close) throw new YAMLError(`unterminated ${open === '[' ? 'list' : 'map'} ${s.slice(0, 30)}`, line);
  const parts = splitFlow(s.slice(1, -1));
  if (open === '[') return parts.map((p) => scalar(p, line));
  const out = {};
  for (const p of parts) {
    const m = /^\s*("[^"]*"|'[^']*'|[^:]+?)\s*:\s*(.*)$/.exec(p);
    if (!m) throw new YAMLError(`bad map entry ${p.trim().slice(0, 30)}`, line);
    const k = String(scalar(m[1], line)); if (BAD_KEYS.has(k)) throw new YAMLError(`key "${k}" is not allowed`, line);
    out[k] = scalar(m[2], line);
  }
  return out;
}

export function parseYamlLite(text) {
  const src = String(text).replace(/\r\n?/g, '\n');
  if (/\t/.test(src.replace(/^[^\S\n]*\n/gm, '').split('\n').map((l) => /^\s*/.exec(l)[0]).join(''))) throw new YAMLError('tabs are not allowed for indentation; use spaces');
  const rawLines = src.split('\n');
  if (rawLines.length > MAX_LINES) throw new YAMLError(`the data is too long (${rawLines.length} lines; the limit is ${MAX_LINES})`);
  const lines = rawLines.map((raw, i) => ({ n: i + 1, raw, indent: /^ */.exec(raw)[0].length, text: raw.trim() }));
  let pos = 0;
  const skipBlank = () => { while (pos < lines.length && (lines[pos].text === '' || lines[pos].text[0] === '#')) pos++; };

  function blockScalar(parentIndent, style) {
    const out = []; let indent = -1;
    while (pos < lines.length) {
      const l = lines[pos];
      if (l.text !== '' && l.indent <= parentIndent) break;
      if (l.text !== '' && indent < 0) indent = l.indent;
      out.push(l.text === '' ? '' : l.raw.slice(Math.min(indent < 0 ? 0 : indent, l.indent)));
      pos++;
    }
    while (out.length && out[out.length - 1] === '') out.pop();
    return style === '|' ? out.join('\n') : out.join(' ').replace(/ {2,}/g, ' ');
  }

  function value(valueText, indent, line, depth) {
    // the text after "key:" (or "- "), plus what is nested under it
    const t = valueText.trim();
    if (t === '|' || t === '>' || t === '|-' || t === '>-') return blockScalar(indent, t[0]);
    if (t === '' || t[0] === '#') {
      skipBlank();
      if (pos < lines.length && lines[pos].indent > indent) return node(lines[pos].indent, depth + 1);
      if (pos < lines.length && lines[pos].indent === indent && lines[pos].text.startsWith('- ')) return node(indent, depth + 1); // list at the key's own indent
      return null;
    }
    return scalar(t, line);
  }

  function node(indent, depth) {
    if (depth > MAX_DEPTH) throw new YAMLError('nested too deeply', lines[pos]?.n);
    skipBlank();
    if (pos >= lines.length) return null;
    const first = lines[pos];
    if (first.text === '-' || first.text.startsWith('- ')) return list(first.indent, depth);
    return map(first.indent, depth);
  }

  function list(indent, depth) {
    const out = [];
    for (;;) {
      skipBlank();
      if (pos >= lines.length) break;
      const l = lines[pos];
      if (l.indent < indent) break;
      if (l.indent > indent) throw new YAMLError('unexpected indentation', l.n);
      if (!(l.text === '-' || l.text.startsWith('- '))) break;
      const rest = l.text === '-' ? '' : l.text.slice(2);
      const itemIndent = l.indent + 2 + (/^ */.exec(l.text.slice(2))[0].length);
      const keyM = /^([^\s:#'"\[{][^:]*?|"[^"]*"|'[^']*')\s*:(\s|$)/.exec(rest.trimStart());
      if (keyM && !/^[\[{]/.test(rest.trimStart())) {
        // "- key: value": the item is a map whose further keys sit at itemIndent
        lines[pos] = { ...l, indent: itemIndent, text: rest.trim(), raw: ' '.repeat(itemIndent) + rest.trim() };
        out.push(map(itemIndent, depth + 1));
      } else {
        pos++;
        out.push(value(rest, l.indent, l.n, depth));
      }
    }
    return out;
  }

  function map(indent, depth) {
    const out = {};
    for (;;) {
      skipBlank();
      if (pos >= lines.length) break;
      const l = lines[pos];
      if (l.indent < indent) break;
      if (l.indent > indent) throw new YAMLError('unexpected indentation', l.n);
      if (l.text === '-' || l.text.startsWith('- ')) { if (Object.keys(out).length) break; return list(indent, depth); }
      const m = /^("[^"]*"|'[^']*'|[^:#][^:]*?)\s*:(?:\s+(.*)|\s*)$/.exec(l.text);
      if (!m) throw new YAMLError(`expected "key: value", got "${l.text.slice(0, 40)}"`, l.n);
      const key = String(scalar(m[1], l.n));
      if (BAD_KEYS.has(key)) throw new YAMLError(`key "${key}" is not allowed`, l.n);
      if (Object.prototype.hasOwnProperty.call(out, key)) throw new YAMLError(`duplicate key "${key}"`, l.n);
      pos++;
      out[key] = value(m[2] || '', indent, l.n, depth);
    }
    return out;
  }

  skipBlank();
  if (pos >= lines.length) return {};
  const result = node(lines[pos].indent, 1);
  skipBlank();
  if (pos < lines.length) throw new YAMLError(`unexpected "${lines[pos].text.slice(0, 40)}"`, lines[pos].n);
  return result;
}
