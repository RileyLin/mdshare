// tests/cli-local-render.test.mjs — unit tests for mcp/bin/local-render.mjs (local-mode-2026-12-09,
// Step 1 only: local export, no serve/encryption). Exercises the pure helpers directly (no
// process.exit, no network — this file never touches fetch) plus a real end-to-end `cmdRender`
// against temp files. Per ship-with-checks (mutation-proof pitfall): temp dirs are created with
// mkdtempSync(join(os.tmpdir(), ...)), never a hardcoded /home/node path, so this still passes
// on a CI runner with no such directory.
//
// mcp/dist/ is gitignored and only exists after `cd mcp && npm run build` -- CI's root `verify`
// job runs plain `npm ci`/`npm test` at the repo root and has never touched mcp/'s own toolchain
// (CLAUDE.md: "CI never touched mcp/"), so mcp/dist/local-assets/ does not exist there yet when
// this file's tests run. The `before()` hook runs the (zero-npm-dependency, pure node:fs/path)
// builder script itself before importing local-render.mjs, so this file is hermetic regardless of
// whether some earlier step already built it -- the exact gap that made these 4 tests pass locally
// (dist/ already built from manual testing) and fail in CI (a fresh checkout, nothing built) on
// the first push.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const MCP_DIR = new URL('../mcp/', import.meta.url);

let parseArgs, applyFrontmatterOverrides, inlineLocalMedia, needsMermaid, needsHighlight,
  hasQuestionCards, looksZh, overMediaBudget, fmtBytes, cmdRender, cmdLint, runLocalCli;

before(async () => {
  execFileSync(process.execPath, [new URL('scripts/build-local-assets.mjs', MCP_DIR).pathname], { stdio: 'inherit' });
  const mod = await import('../mcp/bin/local-render.mjs');
  ({
    parseArgs, applyFrontmatterOverrides, inlineLocalMedia, needsMermaid, needsHighlight,
    hasQuestionCards, looksZh, overMediaBudget, fmtBytes, cmdRender, cmdLint, runLocalCli,
  } = mod);
});

function tmp() {
  const d = mkdtempSync(join(tmpdir(), 'mdshare-local-render-'));
  return d;
}

test('parseArgs: -o is a shorthand for --o (the documented [-o doc.html] flag)', () => {
  const { positional, flags } = parseArgs(['doc.md', '-o', 'out.html', '--skin', 'warm']);
  assert.deepEqual(positional, ['doc.md']);
  assert.equal(flags.o, 'out.html');
  assert.equal(flags.skin, 'warm');
});

test('needsMermaid/needsHighlight/hasQuestionCards/looksZh', () => {
  assert.equal(needsMermaid('# T\n\n```mermaid\nflowchart TD\n```\n'), true);
  assert.equal(needsMermaid('# T\n\n```js\nconsole.log(1)\n```\n'), false);
  assert.equal(needsHighlight('# T\n\n```js\nconsole.log(1)\n```\n'), true);
  assert.equal(needsHighlight('# T\n\n```mermaid\nflowchart TD\n```\n'), false, 'a mermaid-only doc needs no highlight.js');
  assert.equal(needsHighlight('# T\n\nplain text, no fences\n'), false);
  assert.equal(hasQuestionCards(':::question\nPick one\n- [ ] A\n:::\n'), true);
  assert.equal(hasQuestionCards(':::question-multi\nPick any\n:::\n'), true);
  assert.equal(hasQuestionCards('# T\n\nno cards here\n'), false);
  assert.equal(looksZh('# 一个很长的中文标题测试文档内容超过三十个字符用来触发检测逻辑并多加几个字确保超过三十'), true);
  assert.equal(looksZh('# A short English title'), false);
});

test('overMediaBudget / fmtBytes', () => {
  assert.equal(overMediaBudget(10 * 1024 * 1024), false);
  assert.equal(overMediaBudget(21 * 1024 * 1024), true);
  assert.equal(fmtBytes(500), '500 B');
  assert.equal(fmtBytes(2048), '2.0 KB');
  assert.equal(fmtBytes(5 * 1024 * 1024), '5.00 MB');
});

test('applyFrontmatterOverrides: no existing frontmatter, adds a new block', () => {
  const out = applyFrontmatterOverrides('# Title\n\nbody\n', { skin: 'warm', motion: null });
  assert.match(out, /^---\nskin: warm\n---\n# Title/);
});

test('applyFrontmatterOverrides: merges into existing valid frontmatter, overriding skin', () => {
  const src = '---\nskin: studio\ntoc: true\n---\n# Title\n\nbody\n';
  const out = applyFrontmatterOverrides(src, { skin: 'terminal', motion: 'calm' });
  assert.match(out, /^---\n[\s\S]*toc: true[\s\S]*---\n# Title/);
  assert.match(out, /skin: terminal/);
  assert.doesNotMatch(out, /skin: studio/);
  assert.match(out, /motion: calm/);
});

test('applyFrontmatterOverrides: an invalid --skin value fails loudly, not silently', () => {
  assert.throws(() => applyFrontmatterOverrides('# T\n', { skin: 'not-a-real-skin', motion: null }), /--skin must be one of/);
});

test('applyFrontmatterOverrides: an invalid --motion value fails loudly', () => {
  assert.throws(() => applyFrontmatterOverrides('# T\n', { skin: null, motion: 'turbo' }), /--motion must be one of/);
});

test('applyFrontmatterOverrides: a leading --- that is NOT valid frontmatter is left as prose, new block prepended', () => {
  const src = '---\nThis is just a horizontal-rule-looking paragraph, not key: value lines.\n---\n# Title\n';
  const out = applyFrontmatterOverrides(src, { skin: 'warm', motion: null });
  // The original text must still be present verbatim, untouched.
  assert.ok(out.includes('This is just a horizontal-rule-looking paragraph'));
  assert.match(out, /^---\nskin: warm\n---\n/);
});

test('inlineLocalMedia: a local image is inlined as a data: URI', () => {
  const dir = tmp();
  try {
    const png = Buffer.from('89504e470d0a1a0a', 'hex'); // minimal PNG-signature-only bytes, fine for this test
    writeFileSync(join(dir, 'pic.png'), png);
    const md = '# T\n\n![alt text](pic.png)\n';
    const { markdown, mediaBytes, mediaCount, copiedFiles } = inlineLocalMedia(md, { baseDir: dir, noInline: false, outDir: dir, outBaseName: 'out' });
    assert.equal(mediaCount, 1);
    assert.equal(mediaBytes, png.length);
    assert.equal(copiedFiles.length, 0);
    assert.match(markdown, /!\[alt text\]\(data:image\/png;base64,/);
    assert.doesNotMatch(markdown, /pic\.png/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('inlineLocalMedia: --no-inline-media copies the file beside the output instead', () => {
  const dir = tmp();
  try {
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    writeFileSync(join(dir, 'pic.png'), png);
    const md = '# T\n\n![alt](pic.png)\n';
    const { markdown, copiedFiles } = inlineLocalMedia(md, { baseDir: dir, noInline: true, outDir: dir, outBaseName: 'out' });
    assert.equal(copiedFiles.length, 1);
    assert.doesNotMatch(markdown, /data:image/);
    assert.match(markdown, /out\.media\//);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('inlineLocalMedia: a remote/already-attached reference is left untouched', () => {
  const dir = tmp();
  try {
    const md = '# T\n\n![a](https://example.com/x.png)\n![b](media:abc123)\n![c](data:image/png;base64,QQ==)\n';
    const { markdown, mediaCount } = inlineLocalMedia(md, { baseDir: dir, noInline: false, outDir: dir, outBaseName: 'out' });
    assert.equal(mediaCount, 0);
    assert.equal(markdown, md);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('inlineLocalMedia: a missing local file is left untouched, not an error', () => {
  const dir = tmp();
  try {
    const md = '# T\n\n![a](does-not-exist.png)\n';
    const { markdown, mediaCount } = inlineLocalMedia(md, { baseDir: dir, noInline: false, outDir: dir, outBaseName: 'out' });
    assert.equal(mediaCount, 0);
    assert.equal(markdown, md);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('inlineLocalMedia: a :::video block with a local path is rewritten to a real <video data:> element, never a media:<id> (which would be a dead offline request)', () => {
  const dir = tmp();
  try {
    const mp4 = Buffer.from('0000001c6674797069736f6d', 'hex'); // minimal fake bytes, extension is what matters here
    writeFileSync(join(dir, 'clip.mp4'), mp4);
    const md = '# T\n\n:::video\nclip.mp4\nA short caption.\n:::\n\nafter\n';
    const { markdown, mediaCount } = inlineLocalMedia(md, { baseDir: dir, noInline: false, outDir: dir, outBaseName: 'out' });
    assert.equal(mediaCount, 1);
    assert.doesNotMatch(markdown, /:::video/);
    assert.doesNotMatch(markdown, /data-media=/, 'must never carry data-media -- blocks.js would turn that into a /api/media/<id> fetch offline');
    assert.match(markdown, /<video controls preload="metadata" src="data:video\/mp4;base64,/);
    assert.match(markdown, /A short caption\./);
    assert.match(markdown, /class="md-dir" data-dir="video"/);
    assert.match(markdown, /after/, 'content after the block must survive');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('inlineLocalMedia: a :::video block already using media:<id> (a doc pulled from the hosted DB) is left untouched', () => {
  const dir = tmp();
  try {
    const md = '# T\n\n:::video\nmedia:abc123\ncaption\n:::\n';
    const { markdown, mediaCount } = inlineLocalMedia(md, { baseDir: dir, noInline: false, outDir: dir, outBaseName: 'out' });
    assert.equal(mediaCount, 0);
    assert.equal(markdown, md);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('cmdRender end-to-end: writes one self-contained HTML file with the expected structure', async () => {
  const dir = tmp();
  try {
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    writeFileSync(join(dir, 'shot.png'), png);
    const mdPath = join(dir, 'doc.md');
    writeFileSync(mdPath, '# Hello world\n\nSome prose.\n\n![a screenshot](shot.png)\n\n:::stats\n42 | the answer\n:::\n');
    const outPath = join(dir, 'doc.html');
    await cmdRender([mdPath], { o: outPath });
    assert.ok(existsSync(outPath));
    const html = readFileSync(outPath, 'utf8');
    assert.match(html, /<!DOCTYPE html>/);
    assert.match(html, /<title>Hello world<\/title>/);
    assert.match(html, /id="mdshare-data"/);
    assert.match(html, /data:image\/png;base64,/, 'the local image must be inlined');
    assert.doesNotMatch(html, /shot\.png/, 'the original relative path must not survive into the output');
    assert.doesNotMatch(html, /vendor-mermaid|mermaid\.js \(vendored/, 'mermaid must not be included when the document has no mermaid block');
    assert.ok(Buffer.byteLength(html, 'utf8') < 2 * 1024 * 1024, 'a plain text+image doc with no mermaid/highlight must stay well under 2MB (the ~900KB CSS baseline comes from inlining every self-hosted skin font under the 60KB budget, so every skin still works live, offline)');
    assert.doesNotMatch(html, /url\(['"]?https?:\/\/(fonts\.googleapis|fonts\.gstatic)\.com/i, 'no actual network font/CDN url() reference (comments mentioning where a self-hosted font came from are fine)');
    assert.doesNotMatch(html, /<link[^>]*(fonts\.googleapis|fonts\.gstatic|cdnjs|unpkg|jsdelivr)/i, 'no <link> tag pointing at a third-party CDN');
    assert.doesNotMatch(html, /aa-restyle-link/, 'the server-only Restyle link must not be shipped');
    assert.doesNotMatch(html, /id="(btn-share|btn-edit|btn-delete|status-pill)"/, 'sharing/edit/delete chrome must not be shipped as actual elements (CSS rules for these ids existing, unused, in the shared stylesheet is fine)');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('cmdRender: a document using mermaid includes mermaid.js; one without does not', async () => {
  const dir = tmp();
  try {
    const mdPath = join(dir, 'doc.md');
    writeFileSync(mdPath, '# T\n\n```mermaid\nflowchart TD\nA-->B\n```\n');
    const outPath = join(dir, 'doc.html');
    await cmdRender([mdPath], { o: outPath });
    const html = readFileSync(outPath, 'utf8');
    assert.match(html, /vendor-mermaid|mermaid\.js \(vendored/, 'mermaid.js must actually be inlined for a document that uses a ```mermaid block');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('cmdRender: --skin and --motion flags land in the exported frontmatter render.js itself reads', async () => {
  const dir = tmp();
  try {
    const mdPath = join(dir, 'doc.md');
    writeFileSync(mdPath, '# T\n\nbody\n');
    const outPath = join(dir, 'doc.html');
    await cmdRender([mdPath], { o: outPath, skin: 'terminal', motion: 'off' });
    const html = readFileSync(outPath, 'utf8');
    assert.match(html, /skin: terminal/);
    assert.match(html, /motion: off/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('cmdLint prints the same {ok, warnings, stats} shape api/_lib/lint.js produces', async () => {
  const dir = tmp();
  try {
    const mdPath = join(dir, 'doc.md');
    writeFileSync(mdPath, '# T\n\n| a | b |\n|---|---|\n| 1 |\n'); // ragged row -> a warning
    const chunks = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (s) => { chunks.push(s); return true; };
    try { await cmdLint([mdPath], { json: true }); } finally { process.stdout.write = origWrite; }
    const parsed = JSON.parse(chunks.join(''));
    assert.equal(typeof parsed.ok, 'boolean');
    assert.ok(Array.isArray(parsed.warnings));
    assert.ok(parsed.stats && typeof parsed.stats.chars === 'number');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('runLocalCli: an unknown command prints usage and returns a non-zero code', async () => {
  const code = await runLocalCli(['not-a-real-command']);
  assert.equal(code, 1);
});

test('runLocalCli: render with no file argument fails loudly, not with a stack trace dump', async () => {
  const code = await runLocalCli(['render']);
  assert.equal(code, 1);
});
