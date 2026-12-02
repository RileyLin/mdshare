// scripts/design-critic.mjs — the "design critic" loop tool (reference/lenny-ai-designer-
// 2026-12-01.md). Proven here with a FAKE fetch (no network): seeded shuffle is deterministic,
// the rank/distinct prompt builders emit the exact fixed prompt text + one image per label in
// shuffled order, extractJson handles a bare JSON reply and a markdown-fenced one, the label ->
// filename mapping round-trips (including the candidate's own rank/score), and the call-budget
// cap refuses a call once the shared log already has 60 entries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  seededShuffle, labelFor, buildRankMessages, buildDistinctMessages, extractJson,
  mapRankResult, mapDistinctResult, buildLabelMap, readLog, checkBudget, appendLog, CALL_BUDGET,
  readApiKey, rank, distinct, RANK_SYSTEM_PROMPT, RANK_USER_PROMPT, DISTINCT_SYSTEM_PROMPT, DISTINCT_USER_PROMPT,
} from '../scripts/design-critic.mjs';

const dir = mkdtempSync(join(tmpdir(), 'design-critic-test-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

// Fake 1x1 "images" — the script only base64-encodes file bytes, never decodes/validates them,
// so any bytes stand in for a PNG in a unit test.
const refA = join(dir, 'ref-a.png'); writeFileSync(refA, Buffer.from([1, 2, 3]));
const refB = join(dir, 'ref-b.png'); writeFileSync(refB, Buffer.from([4, 5, 6]));
const candidate = join(dir, 'candidate.png'); writeFileSync(candidate, Buffer.from([7, 8, 9]));
const keyPath = join(dir, 'fake-key'); writeFileSync(keyPath, 'sk-fake-not-a-real-key\n');

test('seededShuffle is deterministic for a given seed and permutes (not identity) for most seeds', () => {
  const a = seededShuffle([1, 2, 3, 4, 5], 42);
  const b = seededShuffle([1, 2, 3, 4, 5], 42);
  assert.deepEqual(a, b);
  assert.equal(a.length, 5);
  assert.deepEqual([...a].sort(), [1, 2, 3, 4, 5]);
  const c = seededShuffle([1, 2, 3, 4, 5], 7);
  assert.notDeepEqual(a, c, 'different seeds should (almost always) differ');
});

test('labelFor produces A, B, ... Z, AA, AB for any realistic image count', () => {
  assert.equal(labelFor(0), 'A');
  assert.equal(labelFor(1), 'B');
  assert.equal(labelFor(25), 'Z');
  assert.equal(labelFor(26), 'AA');
});

test('buildRankMessages: fixed system/user prompt text, one image per labeled file, in order given', () => {
  const labeled = [{ label: 'A', file: refA }, { label: 'B', file: candidate, isCandidate: true }];
  const messages = buildRankMessages(labeled);
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[0].content, RANK_SYSTEM_PROMPT);
  assert.equal(messages[1].role, 'user');
  const content = messages[1].content;
  assert.deepEqual(content[0], { type: 'text', text: RANK_USER_PROMPT });
  assert.deepEqual(content[1], { type: 'text', text: 'Image A:' });
  assert.equal(content[2].type, 'image_url');
  assert.match(content[2].image_url.url, /^data:image\/png;base64,/);
  assert.deepEqual(content[3], { type: 'text', text: 'Image B:' });
  assert.equal(content[4].type, 'image_url');
  // The labels/data URLs sent to the model never carry the candidate flag or its real filename
  // (the prompt text itself legitimately says the word "candidate" once, as an instruction not
  // to speculate about one -- that's expected and fine).
  assert.ok(!JSON.stringify(content).includes('isCandidate'));
  assert.ok(!JSON.stringify(content).includes('candidate.png'));
});

test('buildDistinctMessages: fixed prompt text, every image labeled', () => {
  const labeled = [{ label: 'A', file: refA }, { label: 'B', file: refB }];
  const messages = buildDistinctMessages(labeled);
  assert.equal(messages[0].content, DISTINCT_SYSTEM_PROMPT);
  assert.equal(messages[1].content[0].text, DISTINCT_USER_PROMPT);
});

test('extractJson: bare JSON, markdown-fenced JSON, and embedded-in-prose JSON all parse', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(extractJson('here is the answer:\n{"a":3}\nhope that helps'), { a: 3 });
  assert.throws(() => extractJson('no json here at all'));
});

test('buildLabelMap / mapRankResult: labels (in any of "Image A" / "A" / "image a" form) map back to real filenames', () => {
  const labeled = [{ label: 'A', file: refA }, { label: 'B', file: candidate, isCandidate: true }];
  const map = buildLabelMap(labeled);
  assert.equal(map.A, refA);
  assert.equal(map.B, candidate);
  const parsed = { aesthetic: 'calm minimal', ranking: ['Image A', 'image b'], scores: { 'Image A': 8, B: 5 }, gaps: ['too much whitespace in B'] };
  const mapped = mapRankResult(parsed, labeled);
  assert.deepEqual(mapped.ranking, [refA, candidate]);
  assert.deepEqual(mapped.scores, { [refA]: 8, [candidate]: 5 });
  assert.deepEqual(mapped.gaps, ['too much whitespace in B']);
});

test('mapDistinctResult: pair filenames map back correctly', () => {
  const labeled = [{ label: 'A', file: refA }, { label: 'B', file: refB }];
  const parsed = { lookAlikePairs: [{ images: ['Image A', 'Image B'], reason: 'same dark palette and layout' }], notes: 'close at thumbnail size' };
  const mapped = mapDistinctResult(parsed, labeled);
  assert.deepEqual(mapped.lookAlikePairs, [{ images: [refA, refB], reason: 'same dark palette and layout' }]);
  assert.equal(mapped.notes, 'close at thumbnail size');
});

test('readApiKey reads and trims the key file without ever being asked to print it', () => {
  assert.equal(readApiKey(keyPath), 'sk-fake-not-a-real-key');
});

test('call budget: refuses once the shared log already has CALL_BUDGET entries, before calling fetch', async () => {
  const logPath = join(dir, 'full-log.json');
  const entries = Array.from({ length: CALL_BUDGET }, (_, i) => ({ ts: i }));
  writeFileSync(logPath, JSON.stringify(entries));
  assert.equal(readLog(logPath).length, CALL_BUDGET);
  assert.throws(() => checkBudget(logPath), /call budget reached/);
  let fetchCalled = false;
  await assert.rejects(
    rank({ refs: [refA], candidate, seed: 1, logPath, apiKeyPath: keyPath, fetchImpl: async () => { fetchCalled = true; } }),
    /call budget reached/,
  );
  assert.equal(fetchCalled, false, 'must not call fetch once the budget is exhausted');
});

test('rank(): fake fetch, full round trip — logs one entry, maps candidate score/rank, never logs the key', async () => {
  const logPath = join(dir, 'rank-log.json');
  const fakeFetch = async (url, opts) => {
    assert.match(String(url), /\/chat\/completions$/);
    assert.equal(opts.headers.Authorization, 'Bearer sk-fake-not-a-real-key');
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ aesthetic: 'quiet minimal', ranking: ['Image A', 'Image C', 'Image B'], scores: { 'Image A': 9, 'Image B': 4, 'Image C': 7 }, gaps: ['Image B leans on a generic soft gradient instead of a real colour decision'] }) } }],
        usage: { prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280 },
      }),
    };
  };
  const result = await rank({ refs: [refA, refB], candidate, seed: 123, logPath, apiKeyPath: keyPath, fetchImpl: fakeFetch });
  assert.equal(typeof result.candidate.score, 'number');
  assert.equal(typeof result.candidate.rank, 'number');
  assert.ok(result.ranking.includes(candidate));
  const log = readLog(logPath);
  assert.equal(log.length, 1);
  assert.equal(log[0].mode, 'rank');
  assert.equal(log[0].model, 'gpt-5.5');
  assert.deepEqual(log[0].usage, { prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280 });
  const raw = readFileSync(logPath, 'utf8');
  assert.ok(!raw.includes('sk-fake-not-a-real-key'), 'the API key must never be written to the log file');
});

test('rank(): gpt-5.5 model-shaped error falls back to gpt-4o once, then succeeds', async () => {
  const logPath = join(dir, 'fallback-log.json');
  let calls = 0;
  const fakeFetch = async (url, opts) => {
    calls += 1;
    const body = JSON.parse(opts.body);
    if (body.model === 'gpt-5.5') return { ok: false, status: 404, text: async () => 'model not found' };
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ aesthetic: 'x', ranking: ['Image A', 'Image B'], scores: { 'Image A': 6, 'Image B': 6 }, gaps: [] }) } }], usage: null }) };
  };
  const result = await rank({ refs: [refA], candidate, seed: 1, logPath, apiKeyPath: keyPath, fetchImpl: fakeFetch });
  assert.equal(calls, 2);
  const log = readLog(logPath);
  assert.equal(log[0].model, 'gpt-4o');
  assert.ok(result.ranking.length === 2);
});

test('distinct(): fake fetch round trip logs mode distinct and maps pairs back to filenames', async () => {
  const logPath = join(dir, 'distinct-log.json');
  const fakeFetch = async () => ({
    ok: true,
    json: async () => ({ choices: [{ message: { content: JSON.stringify({ lookAlikePairs: [{ images: ['Image A', 'Image B'], reason: 'identical dark palette and font' }], notes: 'two of these could be confused' }) } }], usage: { total_tokens: 900 } }),
  });
  const result = await distinct({ images: [refA, refB], seed: 9, logPath, apiKeyPath: keyPath, fetchImpl: fakeFetch });
  assert.deepEqual(result.lookAlikePairs[0].images.sort(), [refA, refB].sort());
  const log = readLog(logPath);
  assert.equal(log.length, 1);
  assert.equal(log[0].mode, 'distinct');
});

test('appendLog accumulates across calls (used by checkBudget to enforce the whole-task cap)', () => {
  const logPath = join(dir, 'accum-log.json');
  appendLog(logPath, { a: 1 });
  appendLog(logPath, { a: 2 });
  assert.equal(readLog(logPath).length, 2);
});
