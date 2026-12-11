// Publish-time STRICT check of every :::motion block (motion-block-2026-12-10). The reader's browser parses
// and lays out the data with mcp/video/src/lib/motion-spec.js; this runs the very same code on the server
// so an agent hears about bad data in the publish receipt (`checks`), not from a reader's fallback box.
// Warnings only (a document with a bad block still publishes: the reader sees the caption plus the data).
// The builders live in mcp/video/src/lib (shared with the reader's browser). They are imported lazily, and only
// for a document that actually has a :::motion block, so no other publish ever loads them.

const TEMPLATES = ['flow', 'compare', 'timeline', 'architecture', 'metaphor'];
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

// Same split render.js does: `caption=` in the opening line, or the text after a lone `---` line.
export function splitMotionBlock(arg, body) {
  const capM = /(?:^|\s)caption=(?:"([^"]*)"|'([^']*)'|(.*))$/.exec(arg || '');
  const head = (capM ? arg.slice(0, capM.index) : arg || '').trim().split(/\s+/).filter(Boolean);
  let data = String(body).replace(/^---[ \t]*\n/, '');
  const parts = data.split(/\n---[ \t]*(?:\n|$)/);
  let caption = capM ? String(capM[1] ?? capM[2] ?? capM[3] ?? '').trim() : '';
  if (parts.length > 1 && parts[parts.length - 1].trim()) { if (!caption) caption = parts[parts.length - 1].trim(); data = parts.slice(0, -1).join('\n---\n'); }
  return { template: TEMPLATES.includes(head[0]) ? head[0] : '', from: /^from=mermaid(?::[1-9][0-9]?)?$/.test(head[1] || ''), caption, data: data.trim() };
}

// -> [{ rule, severity: 'warn', line, message }]
export async function motionChecks(markdown) {
  const { buildMotionScene, MOTION_MAX_BODY } = await import('../../mcp/video/src/lib/motion-spec.js');
  const out = [];
  const lines = String(markdown || '').split('\n');
  let fence = null; let open = null;
  for (let i = 0; i < lines.length && out.length < 10; i++) {
    const raw = lines[i];
    const f = FENCE.exec(raw);
    if (open === null && f) { if (fence) { if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = null; } else fence = f[1]; continue; }
    if (fence) continue;
    const m = /^:::motion(?:[ \t]+([^\n]*))?$/.exec(raw);
    if (open === null && m) { open = { line: i + 1, arg: (m[1] || '').trim(), body: [] }; continue; }
    if (open !== null) {
      if (/^:::\s*$/.test(raw)) {
        const b = splitMotionBlock(open.arg, open.body.join('\n'));
        if (b.template && !b.from) {
          for (const [label, width] of [['desktop', 1280], ['phone', 390]]) {
            try { buildMotionScene(b.template, b.data, width); } catch (e) {
              const msg = String((e && e.message) || e).slice(0, 200);
              out.push({ rule: 'motion-data', severity: 'warn', line: open.line, message: `:::motion ${b.template} (${label} layout): ${msg}` });
              if (label === 'desktop') break; // the same data error on both layouts is one warning
            }
          }
        } else if (b.data.length > MOTION_MAX_BODY) out.push({ rule: 'motion-data', severity: 'warn', line: open.line, message: `:::motion data is too long (${b.data.length} characters; the limit is ${MOTION_MAX_BODY}).` });
        open = null; continue;
      }
      open.body.push(raw);
      if (/^:::[a-z]/.test(raw)) open = null; // an unclosed block: lint.js reports it
    }
  }
  return out;
}

// Merge into a lintMarkdown() result in place (keeps `ok`/`warnings` shape).
export async function addMotionChecks(checks, markdown) {
  if (!checks || !Array.isArray(checks.warnings) || !/^:::motion\b/m.test(String(markdown || ''))) return checks;
  let found;
  try { found = await motionChecks(markdown); } catch (e) {
    // The check itself must never block a publish; say so in the receipt instead of failing silently.
    found = [{ rule: 'motion-check-skipped', severity: 'info', line: 0, message: `The :::motion data check could not run (${String((e && e.code) || (e && e.message) || e).slice(0, 80)}); the reader's browser still validates the block.` }];
  }
  for (const w of found) if (checks.warnings.length < 50) checks.warnings.push(w);
  checks.ok = !checks.warnings.some((w) => w.severity === 'warn');
  return checks;
}
