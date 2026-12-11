// Red team 2026-12-11 (P3): every server-side function that runs regexes over DOCUMENT TEXT must stay linear at the
// production size cap (MAX_PASTE_SIZE = 100,000 chars). Before the fix `![](media:![](media:...` held lintMarkdown for
// 15 s at 6 KB and for minutes at 100 KB, and plainText (every publish's tagging + embedding, every search snippet)
// was quadratic on `![![`, `[a](`, and long whitespace runs. The create route is open to anyone with an account (and
// to anonymous callers unless MDSHARE_ANON_CREATE=off), a synchronous regex cannot be interrupted, so one request
// pinned a whole function instance until the platform killed it.
// Each function runs in a worker thread with a watchdog (the only way to cut a runaway regex). New text functions:
// add them to FUNCTIONS below; scripts/check-invariants.mjs "bounded-text-regex" bans the known bad shapes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

process.env.MDSHARE_HMAC_SECRET ||= 'test-hmac-secret'; process.env.SUPABASE_SERVICE_KEY ||= 'test-service-key';

const N = 100000; // MAX_PASTE_SIZE
const BUDGET_MS = 4000; // the worst case after the fix is ~600 ms alone (CI runs files in parallel); every quadratic shape is > 30 s at this size
const rep = (s, n = N) => s.repeat(Math.ceil(n / s.length)).slice(0, n);
const INPUTS = {
  'image open': rep('!['), 'media image': rep('![](media:'), 'data image': rep('![](data:'), 'data image url': rep('![a](data:x '), 'image url': rep('![a](b '), 'link open': rep('[a]('), 'bracket': rep('['), 'paren': rep('('),
  'star space': rep('* '), 'bold open': rep('** '), 'underscore': rep('_a '), 'backtick': rep('`a '), 'strike': rep('~~a '), 'pipe cells': rep('| a '),
  'rule lines': rep('---\n'), 'hashes': rep('# '), 'headings': rep('# h\n'), 'directive': rep(':::note\n'), 'colons': rep(':::'), 'fences': rep('```\n'),
  'comment open': rep('<!--'), 'tag open': rep('<a '), 'entity': rep('&amp'), 'spaces': `${rep(' ')}x`, 'tab newlines': rep('\t\n'), 'numbered': rep('1. a\n'),
  'quotes': rep('> '), 'tasks': rep('- [ ] '), 'frontmatter': `---\n${rep('a: b\n')}`, 'open frontmatter': `---\n${rep(' ')}`, 'media lines': rep('![](media:abc)\n'),
  'motion data': `:::motion flow\n${rep('a: [')}`, 'one long line': rep('a'), 'newlines': rep('\n'), 'gallery': `:::gallery\n${rep('![x](media:a) ')}`, 'tildes': rep('~'),
  'star newline': rep('*\n'), 'middle dots': rep('· '), 'dots and pipes': rep(' | · '), 'badge': rep(':badge['),
};

async function functions() {
  const [lint, motion, structure, topics, embeddings, search, ui, inline, activity, choose] = await Promise.all([
    import('../api/_lib/lint.js'), import('../api/_lib/motion-check.js'), import('../api/_lib/structure.js'), import('../api/_lib/topics.js'),
    import('../api/_lib/embeddings.js'), import('../api/_lib/search.js'), import('../api/_lib/ui.js'), import('../api/_lib/inline-cards.js'), import('../api/_lib/activity.js'),
  import('../api/_lib/choose.js')
  ]);
  return {
    adviseBlocks: choose.adviseBlocks, lintMarkdown: lint.lintMarkdown, motionChecks: motion.motionChecks, extractHeadings: structure.extractHeadings, plainBody: structure.plainBody,
    extractSignal: topics.extractSignal, docCoverInfo: topics.docCoverInfo, buildEmbedText: embeddings.buildEmbedText, plainText: search.plainText,
    snippetFor: (m) => search.snippetFor(m, 'zzz'), docShellHint: ui.docShellHint, buildSectionContext: (m) => inline.buildSectionContext(m, 'zzz'), detectLang: activity.detectLang,
  };
}
const NAMES = ['adviseBlocks', 'lintMarkdown', 'motionChecks', 'extractHeadings', 'plainBody', 'extractSignal', 'docCoverInfo', 'buildEmbedText', 'plainText', 'snippetFor', 'docShellHint', 'buildSectionContext', 'detectLang'];

if (!isMainThread) {
  const fns = await functions();
  const names = Object.keys(INPUTS);
  for (let i = workerData.from; i < names.length; i++) {
    parentPort.postMessage({ start: i });
    const t = performance.now();
    try { const r = fns[workerData.fname](INPUTS[names[i]]); if (r && r.then) await r; } catch { /* a rejection is fine; only time matters here */ }
    parentPort.postMessage({ done: i, ms: performance.now() - t });
  }
  parentPort.postMessage({ finished: true });
} else {
  const here = fileURLToPath(import.meta.url);
  async function slowCases(fname) {
    const names = Object.keys(INPUTS);
    const slow = [];
    let from = 0;
    while (from < names.length) {
      const w = new Worker(here, { workerData: { fname, from } });
      let current = from; let timer = null;
      const result = await new Promise((resolve) => {
        const arm = () => { clearTimeout(timer); timer = setTimeout(() => resolve({ hung: current }), BUDGET_MS * 2); timer.unref(); };
        arm();
        w.on('message', (m) => {
          if (m.start !== undefined) { current = m.start; arm(); }
          if (m.done !== undefined && m.ms > BUDGET_MS) slow.push(`${names[m.done]}: ${Math.round(m.ms)} ms`);
          if (m.finished) resolve({ finished: true });
        });
        w.on('error', (e) => { slow.push(`worker error: ${e.message}`); resolve({ finished: true }); });
      });
      clearTimeout(timer);
      await w.terminate();
      if (result.hung === undefined) break;
      slow.push(`${names[result.hung]}: still running after ${BUDGET_MS * 2} ms (killed)`);
      from = result.hung + 1;
    }
    return slow;
  }
  for (const fname of NAMES) {
    test(`redos budget: ${fname} stays under ${BUDGET_MS} ms on every pathological 100 KB input`, async () => {
      assert.deepEqual(await slowCases(fname), [], `${fname} is superlinear on attacker-chosen text; bound its regexes (see scripts/check-invariants.mjs bounded-text-regex)`);
    });
  }

  // The rewritten regexes must not change what plainText returns for ordinary text.
  test('plainText: the linear rewrite keeps its output (tables, dot runs, links, images, wrapped link text)', async () => {
    const { plainText } = await import('../api/_lib/search.js');
    assert.equal(plainText('| a | b |\n| c | d |'), '· a · b · c · d ·');
    assert.equal(plainText('a | b'), 'a · b');
    assert.equal(plainText('a | | b'), 'a · b');
    assert.equal(plainText('| a |'), '· a ·');
    assert.equal(plainText('see [the\nguide](https://x.test/g) now'), 'see the guide now');
    assert.equal(plainText('![a chart](media:abc) after'), 'a chart after');
    assert.equal(plainText('x · · · y'), 'x · y');
    assert.equal(plainText(':badge[new]{up} item'), 'new item');
  });
}
