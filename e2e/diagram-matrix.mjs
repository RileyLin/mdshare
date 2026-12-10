#!/usr/bin/env node
// e2e/diagram-matrix.mjs — screenshot matrix for Mermaid diagrams: every skin x 6 diagram types x
// light/dark x phone/desktop, one PNG per diagram, plus a JSON facts file (fonts, fills, contrast).
//
//   node e2e/diagram-matrix.mjs --out <dir> [--root <app checkout>] [--skins warm,press|all|none]
//        [--themes light,dark] [--widths 390,1280] [--types flowchart,sequence,pie,xychart,timeline,mindmap]
//        [--default]   # also capture the default look: a document with NO skin at all
//        [--shell]     # also capture the press SHELL (html[data-shell=press], no skin in the document)
//
// --root lets the same script photograph an OLD checkout (for a before/after proof that the default
// look did not change) with the new capture code. Contexts use reducedMotion: 'reduce' so every
// diagram is captured in its settled state (no draw-on in flight).
import { ensureNoProxyEnv } from './_proxy-guard.mjs';
await ensureNoProxyEnv();
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startFakeSupabase } from './fake-supabase.mjs';
import { startServer } from './server.mjs';

const E2E_DIR = path.resolve(new URL('.', import.meta.url).pathname);
const BASES = ['warm', 'studio', 'editorial', 'terminal', 'notion', 'digest', 'origin', 'linear', 'raft', 'research', 'press'];
export const DIAGRAMS = {
  flowchart: '```mermaid\nflowchart LR\n  A[Request] --> B{Cached?}\n  B -->|yes| C[Serve from cache]\n  B -->|no| D[Compute]\n  D --> E[(Store)]\n  E --> C\n  C --> F([Response])\n```',
  sequence: '```mermaid\nsequenceDiagram\n  participant U as Reader\n  participant S as Server\n  participant D as Database\n  U->>S: GET /v/abc\n  S->>D: select paste\n  D-->>S: row\n  S-->>U: rendered page\n  Note over U,S: private by default\n```',
  pie: '```mermaid\npie showData title Where the time goes\n  "Rendering" : 42\n  "Network" : 31\n  "Parsing" : 18\n  "Other" : 9\n```',
  xychart: '```mermaid\nxychart-beta\n  title "Monthly reads"\n  x-axis [jan, feb, mar, apr, may, jun]\n  y-axis "Reads" 0 --> 500\n  bar [120, 190, 260, 310, 420, 480]\n  line [120, 190, 260, 310, 420, 480]\n```',
  timeline: '```mermaid\ntimeline\n  title Release history\n  2024 : Prototype\n  2025 : Skins : Blocks\n  2026 : Press shell : Diagram motion\n```',
  mindmap: '```mermaid\nmindmap\n  root((mdshare))\n    Write\n      Markdown\n      Directives\n    Style\n      Skins\n      Motion\n    Share\n      Link\n      Receipts\n```',
};

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { const k = argv[i].slice(2), n = argv[i + 1]; if (n !== undefined && !n.startsWith('--')) { out[k] = n; i++; } else out[k] = true; }
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const root = path.resolve(String(args.root || path.join(E2E_DIR, '..')));
const outDir = path.resolve(String(args.out || '/tmp/diagram-matrix'));
fs.mkdirSync(outDir, { recursive: true });
const skins = args.skins === 'none' ? [] : !args.skins || args.skins === 'all' ? BASES : String(args.skins).split(',');
const themes = String(args.themes || 'light,dark').split(',');
const widths = String(args.widths || '390,1280').split(',').map(Number);
const types = String(args.types || Object.keys(DIAGRAMS).join(',')).split(',');
const variants = skins.map((s) => ({ name: s, skin: s })).concat(args.default || args.skins === 'none' ? [{ name: 'default', skin: null }] : []).concat(args.shell ? [{ name: 'press-shell', skin: null, shell: true }] : []);

const sb = await startFakeSupabase({});
const srv = await startServer({ root, supabaseUrl: sb.url });
const launch = () => chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined, headless: true, args: ['--no-sandbox'] });
let browser = await launch();
const login = await fetch(`${srv.url}/api/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'e2e-test-password' }) });
const sc = login.headers.get('set-cookie') || '';
const cookie = { name: sc.slice(0, sc.indexOf('=')), value: sc.slice(sc.indexOf('=') + 1, sc.indexOf(';')), url: srv.url };
const facts = [];
const errors = [];
try {
  for (const v of variants) {
    const body = (v.skin ? `---\nskin: ${v.skin}\n---\n` : '') + `# Diagram check\n\nA short lead paragraph.\n\n` + types.map((t) => `## ${t}\n\n${DIAGRAMS[t]}\n`).join('\n');
    const created = await (await fetch(`${srv.url}/api/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `10.7.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}` }, body: JSON.stringify({ markdown: body }) })).json();
    if (!created.id) { errors.push(`create failed for ${v.name}: ${JSON.stringify(created).slice(0, 200)}`); continue; }
    for (const theme of themes) for (const width of widths) for (let attempt = 0; attempt < 3; attempt++) {
      if (types.every((t) => fs.existsSync(path.join(outDir, `${v.name}__${theme}__${width}__${t}.png`)) && args.resume)) break;
      const mark = facts.length;
      try {
      const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: 'reduce', colorScheme: theme, ignoreHTTPSErrors: true });
      await ctx.addInitScript((o) => { try { localStorage.setItem('mdshare-theme', o.t); localStorage.setItem('mds_shell', o.shell ? 'press' : 'classic'); } catch (e) { /* none */ } }, { t: theme, shell: !!v.shell });
      await ctx.route(/^https:\/\//, (r) => (/^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(r.request().url()) ? r.fulfill({ status: 200, body: '' }) : r.abort()));
      await ctx.addCookies([cookie]);
      const page = await ctx.newPage();
      const jsErrors = [];
      page.on('pageerror', (e) => jsErrors.push(`pageerror: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) jsErrors.push(`console: ${m.text()}`); });
      await page.goto(`${srv.url}/v/${created.id}?as=reader`, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForFunction((n) => document.querySelectorAll('#content .mermaid.mermaid-drawn, #content .mermaid.mermaid-failed').length >= n, types.length, { timeout: 25000 }).catch(() => {});
      await page.waitForTimeout(400);
      const nodes = await page.$$('#content .mermaid');
      for (let i = 0; i < nodes.length && i < types.length; i++) {
        await nodes[i].scrollIntoViewIfNeeded();
        await page.waitForTimeout(120);
        const file = path.join(outDir, `${v.name}__${theme}__${width}__${types[i]}.png`);
        await nodes[i].screenshot({ path: file });
        // The drawn markup with mermaid's per-run ids and the (random) timestamps normalised: lets two
        // checkouts be compared exactly, which pixels alone cannot do (flowchart antialiasing differs run to run).
        const markup = await nodes[i].evaluate((n) => { const svg = n.querySelector('svg'); return svg ? svg.outerHTML.replace(/mermaid-\d+/g, 'mermaid-N') : ''; });
        fs.writeFileSync(file.replace(/\.png$/, '.svg.txt'), markup);
        const f = await nodes[i].evaluate((n) => {
          const svg = n.querySelector('svg');
          const cs = svg ? getComputedStyle(svg) : null;
          const txt = svg ? svg.querySelector('text, foreignObject span, foreignObject p, .nodeLabel') : null;
          return {
            drawn: n.classList.contains('mermaid-drawn'), failed: n.classList.contains('mermaid-failed'),
            recipe: n.getAttribute('data-recipe') || '', look: n.getAttribute('data-look') || '',
            font: txt ? getComputedStyle(txt).fontFamily.slice(0, 60) : (cs ? cs.fontFamily.slice(0, 60) : ''),
            bg: getComputedStyle(n).backgroundColor, w: Math.round(n.getBoundingClientRect().width),
            overflowX: document.documentElement.scrollWidth - innerWidth,
          };
        });
        facts.push({ variant: v.name, theme, width, type: types[i], file: path.basename(file), jsErrors: i === 0 ? jsErrors.slice() : [], ...f });
      }
      await ctx.close();
      break;
      } catch (e) {
        facts.length = mark; errors.push(`${v.name} ${theme} ${width} attempt ${attempt}: ${String(e.message).slice(0, 120)}`);
        try { await browser.close(); } catch (e2) { /* already gone */ }
        browser = await launch();
      }
    }
  }
} finally {
  await browser.close(); await srv.close(); await sb.close();
}
fs.writeFileSync(path.join(outDir, 'facts.json'), JSON.stringify({ errors, facts }, null, 1));
const bad = facts.filter((f) => !f.drawn || f.failed || f.jsErrors.length);
console.log(JSON.stringify({ out: outDir, shots: facts.length, notDrawn: bad.length, errors }, null, 1));
if (bad.length) console.log(JSON.stringify(bad.slice(0, 10), null, 1));
process.exitCode = bad.length || errors.length ? 1 : 0;
