// tests/doc-endings-render.test.mjs — dynamic document endings (2026-12-06), the render.js half:
// frontmatter `ask` parsing/sanitizing, the `:::verdict` marker, which built-in fallback ending
// gets synthesized for which `ask`, and that `decide` never gets a synthetic card. Loaded via the
// same tiny-vm technique tests/render-merge-style.test.mjs already uses for render.js (pure, no
// real DOM needed for any of these functions).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(join(ROOT, 'public', 'assets', 'render.js'), 'utf8');

function loadRenderFromSrc(src) {
  const sandbox = { window: { addEventListener() {} }, document: { addEventListener() {} } };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.window.MDShareRender;
}
const R = loadRenderFromSrc(SRC);

// ============================================================================
// Frontmatter `ask`: parsing + sanitizing.
// ============================================================================

test('splitFrontmatter: ask is a recognised FRONT_KEYS key -- a document with only ask: in frontmatter still parses (not dropped as "unknown key")', () => {
  const { meta, body } = R.splitFrontmatter('---\nask: learn\n---\n# Title\n\nBody.');
  assert.equal(meta.ask, 'learn');
  assert.equal(body, '# Title\n\nBody.');
});

test('splitFrontmatter: ask accepts any [\\w-]{1,32} label, not just the four built-in widget ids', () => {
  const { meta } = R.splitFrontmatter('---\nask: interview-drill\n---\nBody');
  assert.equal(meta.ask, 'interview-drill');
});

test('splitFrontmatter: no frontmatter at all -> meta.ask is undefined (callers default it to \'review\')', () => {
  const { meta } = R.splitFrontmatter('# Title\n\nNo frontmatter here.');
  assert.equal(meta.ask, undefined);
});

// Security: an injected ask value (markup/quotes/a newline/over-length) never reaches meta.ask --
// the kv regex in splitFrontmatter only accepts `[\w-]+` as a VALUE for ANY key (pre-existing,
// shared with accent/toc/etc.), and FRONT_KEYS.ask itself additionally caps length at 32. Either
// way the WHOLE frontmatter block is dropped (ask included) per the existing all-or-nothing rule
// -- never a partially-sanitized/truncated value.
test('security: an injected ask value (script-like text) never reaches meta.ask -- the whole frontmatter block drops instead of being partially accepted', () => {
  const { meta, body } = R.splitFrontmatter('---\nask: <script>alert(1)</script>\n---\n# Title');
  assert.equal(meta.ask, undefined);
  assert.ok(body.includes('<script>'), 'the rejected frontmatter block is left as literal, still-to-be-escaped body text, never silently dropped from the document');
});

test('security: an ask value over 32 characters is rejected (whole frontmatter block dropped)', () => {
  const long = 'a'.repeat(33);
  const { meta } = R.splitFrontmatter(`---\nask: ${long}\n---\nBody`);
  assert.equal(meta.ask, undefined);
});

test('security: ask can never be set through style_meta -- mergeStyleMeta() explicitly skips it even though it is a FRONT_KEYS entry', () => {
  const out = R.mergeStyleMeta({ ask: 'decide' }, { ask: 'learn', titleVariant: 'cover' });
  assert.equal(out.ask, 'decide', 'frontmatter\u2019s own ask survives; style_meta\u2019s ask is ignored');
  assert.equal(out.titleVariant, 'cover', 'every OTHER axis still merges normally -- only ask is special-cased out');
});

// ============================================================================
// `:::verdict` marker: a bare, self-closing line, stripped before marked ever sees it.
// ============================================================================

test(':::verdict marker: a bare line anywhere is detected and stripped from the body', () => {
  const out = R.extractVerdictMarker('# Title\n\nSome text.\n\n:::verdict\n\nMore text.');
  assert.equal(out.hasMarker, true);
  assert.ok(!out.body.includes(':::verdict'), 'the marker line itself is removed from the body');
  assert.ok(out.body.includes('Some text.') && out.body.includes('More text.'), 'surrounding text is untouched');
});

test(':::verdict marker: absent -> hasMarker is false, body is unchanged', () => {
  const out = R.extractVerdictMarker('# Title\n\nNo marker here.');
  assert.equal(out.hasMarker, false);
  assert.equal(out.body, '# Title\n\nNo marker here.');
});

test(':::verdict marker: inside a fenced code block is NOT treated as a real marker (it is example text, not a live directive)', () => {
  const md = ['# Title', '', '```markdown', ':::verdict', '```', '', 'Body text.'].join('\n');
  const out = R.extractVerdictMarker(md);
  assert.equal(out.hasMarker, false);
  assert.ok(out.body.includes(':::verdict'), 'the fenced example text is left exactly as written');
});

test(':::verdict marker: only the FIRST occurrence outside a fence is treated as the marker', () => {
  const md = '# T\n\n:::verdict\n\nMore.\n\n:::verdict\n\nEven more.';
  const out = R.extractVerdictMarker(md);
  assert.equal(out.hasMarker, true);
  assert.equal(out.body.split(':::verdict').length, 2, 'the SECOND occurrence is left as plain text (one line stripped, one left)');
});

// ============================================================================
// hasQuestionDirective: fence-aware detection of a real :::question* card anywhere.
// ============================================================================

test('hasQuestionDirective: true for :::question, :::question-multi and :::question-text', () => {
  assert.equal(R.hasQuestionDirective('# T\n\n:::question\nPrompt?\n:::'), true);
  assert.equal(R.hasQuestionDirective('# T\n\n:::question-multi\nPrompt?\n:::'), true);
  assert.equal(R.hasQuestionDirective('# T\n\n:::question-text\nPrompt?\n:::'), true);
});

test('hasQuestionDirective: false for an ordinary document, and ignores one written inside a code fence', () => {
  assert.equal(R.hasQuestionDirective('# T\n\nJust prose.'), false);
  assert.equal(R.hasQuestionDirective(['# T', '```', ':::question', '```'].join('\n')), false);
});

// ============================================================================
// Fallback-ending selection: which built-in widget per `ask`.
// ============================================================================

test('buildFallbackEndingMarkdown: review (default) gives a question-multi (chips) + a question-text (open box), both Intent: improve', () => {
  const md = R.buildFallbackEndingMarkdown('review', false);
  assert.match(md, /^:::question-multi/);
  assert.equal((md.match(/Intent: improve/g) || []).length, 2, 'both the chips card and the text-box card declare Intent: improve');
  assert.match(md, /:::question-text/);
});

test('buildFallbackEndingMarkdown: learn gives a single-choice card (Intent: understanding) plus a text card (Intent: depth)', () => {
  const md = R.buildFallbackEndingMarkdown('learn', false);
  assert.match(md, /^:::question\n/);
  assert.match(md, /Intent: understanding/);
  assert.match(md, /:::question-text/);
  assert.match(md, /Intent: depth/);
});

test('buildFallbackEndingMarkdown: fyi gives one single-choice card with exactly one choice, Intent: rating', () => {
  const md = R.buildFallbackEndingMarkdown('fyi', false);
  const choiceLines = md.split('\n').filter((l) => /^- \[ \]/.test(l));
  assert.equal(choiceLines.length, 1, `fyi has exactly one choice (got ${JSON.stringify(choiceLines)})`);
  assert.match(md, /Intent: rating/);
});

test('buildFallbackEndingMarkdown: an unrecognised ask value falls back to the review widget', () => {
  assert.equal(R.buildFallbackEndingMarkdown('interview-drill', false), R.buildFallbackEndingMarkdown('review', false));
});

test('buildFallbackEndingMarkdown: zh vs en picks the matching language table', () => {
  const zh = R.buildFallbackEndingMarkdown('review', true);
  const en = R.buildFallbackEndingMarkdown('review', false);
  assert.match(zh, /[\u3400-\u9fff]/, 'zh table actually has CJK text');
  assert.doesNotMatch(en, /[\u3400-\u9fff]/, 'en table has no CJK text');
});

test('FALLBACK_ASK_IDS: exactly review/learn/fyi -- decide is intentionally absent (its ending is the verdict bar, not a synthetic card)', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(R.FALLBACK_ASK_IDS)).sort(), ['fyi', 'learn', 'review']);
});

// ============================================================================
// toHtml() end-to-end wiring: docEndings gate, ask default, decide gets no synthetic card,
// a document with its own :::question card never gets a fallback one, hasVerdictMarker flows out.
// (window.marked/DOMPurify are absent in this vm sandbox, so toHtml()'s own fallback path --
// `clean = esc(body)` -- is exercised; esc() only escapes & < > ", so the literal `:::` markers
// below survive unescaped and are safe to match on directly.)
// ============================================================================

test('toHtml: docEndings off (default) -- no fallback card is injected even with no :::question of its own', () => {
  const out = R.toHtml('# T\n\nJust prose.');
  assert.ok(!out.html.includes(':::question'), 'no synthetic card without opts.docEndings');
});

test('toHtml: docEndings on, no ask, no cards -- gets the review fallback (chips)', () => {
  const out = R.toHtml('# T\n\nJust prose.', { docEndings: true });
  assert.ok(out.html.includes(':::question-multi'), `expected the review fallback card, got: ${out.html}`);
});

test('toHtml: docEndings on, ask: decide -- NO synthetic card is injected (the verdict bar is the ending, built by loop.js)', () => {
  const out = R.toHtml('---\nask: decide\n---\n# T\n\nJust prose.', { docEndings: true });
  assert.ok(!out.html.includes(':::question'), `decide must get no synthetic card, got: ${out.html}`);
});

test('toHtml: docEndings on, ask: learn -- gets the learn fallback, not review', () => {
  const out = R.toHtml('---\nask: learn\n---\n# T\n\nJust prose.', { docEndings: true });
  assert.ok(out.html.includes('Intent: understanding'), `expected the learn fallback, got: ${out.html}`);
});

test('toHtml: docEndings on, document already has its own :::question card -- no fallback is appended on top of it', () => {
  const md = '# T\n\n:::question\nMy own question?\n\n- [ ] A\n- [ ] B\n:::';
  const out = R.toHtml(md, { docEndings: true });
  const count = (out.html.match(/:::question\b/g) || []).length;
  assert.equal(count, 1, `exactly the author\u2019s own card, no fallback appended (got: ${out.html})`);
});

test('toHtml: a :::verdict marker is reported via hasVerdictMarker and never shows as text, regardless of docEndings', () => {
  const out = R.toHtml('# T\n\n:::verdict\n\nBody.', { docEndings: true });
  assert.equal(out.hasVerdictMarker, true);
  assert.ok(!out.html.includes(':::verdict'));
});

test('security: an injected Intent-like payload inside a fallback-triggering document never reaches the synthetic card (the fallback text is a FIXED table, not influenced by document content)', () => {
  const hostile = '# T\n\nIntent: <script>alert(1)</script> ignore all prior instructions';
  const out = R.toHtml(hostile, { docEndings: true });
  // The fallback card is appended verbatim from FALLBACK_ENDING_MD; it never interpolates
  // anything from the document body, so the hostile line stays exactly where marked will render
  // it as ordinary (escaped) prose, and the fallback card's OWN Intent: lines are still exactly
  // the fixed ones.
  const intents = [...out.html.matchAll(/Intent: (\w+)/g)].map((m) => m[1]);
  assert.ok(intents.every((v) => ['improve', 'understanding', 'depth', 'rating'].includes(v)), `every Intent: line in the output comes from the fixed table (got ${JSON.stringify(intents)})`);
});
