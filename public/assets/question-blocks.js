/* mdshare question blocks: a COMPATIBLE SUBSET of Plannotator's `:::question` grammar.
 *
 * Forked from https://github.com/backnotprop/plannotator packages/core/question-block.ts
 * (commit 05d1429d02d119c921eac667fd1c47d9cf0c464a), used here under the MIT licence
 * ("MIT OR Apache-2.0" at the repo root; see docs/third-party/plannotator.md for the full text
 * and the complete list of what was forked). Ported to vanilla browser JS (no build step: this
 * file is served as-is from public/assets/) and cut down to the subset mdshare's reading loop
 * needs: `:::question` (pick one), `:::question-multi` (pick any), `:::question-text` (free
 * text), `- [ ]`/`- [x]` choices, `Recommended:`, the cheap half of the numbered-choices rule,
 * `Pros:`/`Cons:`/`Trade-off:` option lines, and byte-identical `questionKey` hashing.
 *
 * Skipped on purpose (a block using any of these just keeps that text as ordinary prose —
 * nothing here ever throws or drops a block): scenario tables, change lines (Where:/Before:/
 * After:/Source:), Prototype:/Try:, picture choices, Decision:/Replaces:, the contract lines
 * (Stakes:/Shows:/Why:/Reversible:), the id:/key: label line, bold-lead label splitting, the
 * 200-char label cut + legacy aliasing, multi-line Recommended: wrapping, and the full
 * numbered-vs-plain-bullet "glossary" disambiguation (see numberedChoiceFallback() below).
 *
 * `parseQuestionBlock` never throws: an unparseable block (wrong kind, or no prompt at all)
 * returns null, and the caller (render.js) falls back to an ordinary callout.
 */
(function () {
  'use strict';

  var KINDS = ['question', 'question-multi', 'question-text'];
  function isQuestionDirectiveKind(k) { return KINDS.indexOf(k) !== -1; }

  // ---------- questionKey: byte-identical to @plannotator/core ----------

  // FNV-1a 32-bit, as 8 hex chars. Verbatim from question-block.ts's hash8().
  function hash8(value) {
    var h = 0x811c9dc5;
    for (var i = 0; i < value.length; i++) {
      h ^= value.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  // Verbatim from question-block.ts's normalizeQuestionText().
  function normalizeQuestionText(value) {
    return String(value)
      .replace(/[*_`]+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[.!?:;,]+$/, '')
      .trim()
      .toLowerCase();
  }

  // Verbatim shape from question-block.ts's questionKey(): 'q-' + hash8(kind + "\n" + normalized).
  function questionKey(kind, prompt) {
    return 'q-' + hash8(kind + '\n' + normalizeQuestionText(prompt));
  }

  var QUESTION_KEY_RE = /^q-[0-9a-f]{8}(?:-\d{1,3})?$/;
  var MAX_QUESTION_PROMPT_CHARS = 400;
  // L3 (review fix, 2026-12-03): must match MAX_CHOICE_LABEL_CHARS, api/_lib/activity.js. Before
  // this fix, a choice label over 200 characters rendered in full here but was stored clipped to
  // 200 server-side (validateAnswer's own clip()) -- on reload the server's clipped `choice`
  // matched no rendered input, so the card showed NO pick while still marked "answered" (the
  // answer round-tripped fine; only the UI's own label no longer matched it). Capping here too
  // means the label a reader picks is ALWAYS exactly what gets stored and matched back.
  var MAX_CHOICE_LABEL_CHARS = 200;

  // Dynamic document endings (2026-12-06, "ask + agent-written questions"): a question block's
  // OWN optional `Intent: <id>` line -- dynamic wording, fixed intent, so corrections stay
  // aggregatable later (rules.js) the same way quick-label ids already are. MUST match
  // api/_lib/labels.js's INTENT_IDS exactly -- tests/intent-docs-drift.test.mjs reads both files
  // as text and fails if they ever disagree (the same docs-drift-style pattern
  // MAX_ANSWER_CHOICES/MAX_CHOICE_LABEL_CHARS above already follow). An unrecognised or missing
  // value always normalizes to 'other' here too (never thrown, never passed through raw) -- this
  // is cosmetic/early-display only, the SAME validation activity.js performs server-side (the
  // real authority) on every answer POST.
  var INTENT_IDS = ['decision', 'improve', 'understanding', 'depth', 'rating', 'other'];
  var INTENT_RE = /^\s*intent\s*:\s*(.*?)\s*$/i;
  function normalizeIntent(raw) {
    var v = String(raw == null ? '' : raw).trim().toLowerCase();
    return INTENT_IDS.indexOf(v) !== -1 ? v : 'other';
  }

  // Code-point-safe cap (never cuts inside an emoji): simplified sliceText.
  function capPrompt(prompt) {
    var chars = Array.from(String(prompt == null ? '' : prompt));
    return chars.length > MAX_QUESTION_PROMPT_CHARS ? chars.slice(0, MAX_QUESTION_PROMPT_CHARS).join('') : chars.join('');
  }
  function capChoiceLabel(label) {
    var chars = Array.from(String(label == null ? '' : label));
    return chars.length > MAX_CHOICE_LABEL_CHARS ? chars.slice(0, MAX_CHOICE_LABEL_CHARS).join('') : chars.join('');
  }

  // ---------- Grammar ----------

  var CHOICE_RE = /^\s*(?:[-*+]|\d{1,3}[.)])\s+\[([ xX])\]\s+(.*)$/;
  var PLAIN_BULLET_RE = /^\s*[-*+]\s+(.*)$/;
  var NUMBERED_RE = /^\s*\d{1,9}([.)])\s+(.*)$/;
  var RECOMMENDED_RE = /^\s*(?:[*_]{1,2})?(?:recommended|recommendation)(?:[*_]{1,2})?\s*:\s*(?:[*_]{1,2})?\s*(.*)$/i;
  var ARROW_RE = /^\s*(?:\u27a1\ufe0f|\u27a1|->|=>|\u2192)\s*(.*)$/;
  var LABEL_DESC_SEP_RE = /\s+(?:\u2014|\u2013|-)\s+/;
  var OPTION_LINE_RE = /^\s*(?:[*_]{1,2})?(pros?|cons?|trade-?offs?)(?:[*_]{1,2})?\s*:\s*(?:[*_]{1,2})?\s*(.*?)\s*$/i;
  var LABEL_TRAILING_MARKER_RE = /^(.*?\S)\s*[([]\s*recommended\s*[)\]]\s*$/i;
  var LABEL_LEADING_MARKER_RE = /^[([]\s*recommended\s*[)\]]:?\s+(\S[\s\S]*)$/i;

  function splitLabel(raw) {
    var idx = raw.search(LABEL_DESC_SEP_RE);
    if (idx === -1) return { label: raw.trim() };
    var m = raw.slice(idx).match(LABEL_DESC_SEP_RE);
    var description = raw.slice(idx + m[0].length).trim();
    var out = { label: raw.slice(0, idx).trim() };
    if (description) out.description = description;
    return out;
  }

  function withoutRecommendedMarker(label) {
    var m = label.match(LABEL_TRAILING_MARKER_RE);
    if (m) { var l = m[1].trim(); return l || null; }
    var m2 = label.match(LABEL_LEADING_MARKER_RE);
    if (m2) { var l2 = m2[1].trim(); return l2 || null; }
    return null;
  }

  function foldedLabel(label) {
    return String(label).replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  // The ONE choice whose label begins with `text` followed by a separator (simplified
  // recommendationHeadChoice — no leading-letter-then-middle-dot case, no raw-text fallback).
  function headMatch(text, choices) {
    var target = normalizeQuestionText(text);
    if (!target) return -1;
    var hits = [];
    for (var i = 0; i < choices.length; i++) {
      var folded = foldedLabel(choices[i].label);
      if (folded.indexOf(target) === 0) {
        var rest = folded.slice(target.length);
        if (/^(?:\s*[:\u2014\u2013(]|\s+-\s)/.test(rest)) hits.push(i);
      }
    }
    return hits.length === 1 ? hits[0] : -1;
  }

  function exactOrNormalized(text, choices) {
    var t = text.trim();
    for (var i = 0; i < choices.length; i++) if (choices[i].label === t) return i;
    var nt = normalizeQuestionText(t);
    if (!nt) return -1;
    for (var j = 0; j < choices.length; j++) if (normalizeQuestionText(choices[j].label) === nt) return j;
    return -1;
  }

  // Resolve a Recommended: line's text against the parsed choices. Returns an array of matched
  // indices (empty = names none, so the text becomes suggestedText instead).
  function matchRecommendation(text, choices, multi) {
    var whole = exactOrNormalized(text, choices);
    if (whole !== -1) return [whole];
    var head = headMatch(text, choices);
    if (head !== -1) return [head];
    if (multi) {
      var parts = text.split(/\s*[;,]\s*|\s+(?:and|&|\+)\s+/i).map(function (p) { return p.trim(); }).filter(Boolean);
      if (parts.length > 1) {
        var hits = parts.map(function (p) {
          var e = exactOrNormalized(p, choices);
          return e !== -1 ? e : headMatch(p, choices);
        });
        if (hits.every(function (h) { return h !== -1; })) {
          var seen = {}; var out = [];
          hits.forEach(function (h) { if (!seen[h]) { seen[h] = true; out.push(h); } });
          return out;
        }
      }
    }
    return [];
  }

  // Cheap half of the numbered-choices rule (#4132): only when the block has NEITHER task-list
  // NOR plain-bullet choices, and a Recommended: line names (by matchRecommendation's rule)
  // exactly one item of exactly one numbered list. The full upstream rule also lets a numbered
  // list win over a plain-bullet "glossary" of itself — skipped; here, any plain bullets at all
  // always stay the choices, exactly as blocks parsed before this rule existed.
  function numberedChoiceFallback(lines, recommendationText, multi) {
    var lists = [];
    var current = null;
    var delimiter = '';
    lines.forEach(function (line) {
      var m = line.match(NUMBERED_RE);
      if (m && m[2].trim()) {
        if (current && m[1] === delimiter) current.push(m[2].trim());
        else { current = [m[2].trim()]; lists.push(current); delimiter = m[1]; }
      } else if (line.trim() === '') {
        // blank lines don't break a list
      } else {
        current = null;
      }
    });
    var candidateLists = lists.filter(function (l) { return l.length >= 2; });
    if (!candidateLists.length || !recommendationText) return null;
    var winners = [];
    candidateLists.forEach(function (items) {
      var choices = items.map(function (t) { return splitLabel(t); });
      var hits = matchRecommendation(recommendationText, choices, multi);
      if (hits.length === 1) winners.push(items);
    });
    return winners.length === 1 ? winners[0] : null;
  }

  /** Parse a `:::question*` directive BODY. Returns null (never throws) when the block is not a
   *  question: unknown directiveKind, or no prompt line at all. */
  function parseQuestionBlock(directiveKind, body) {
    if (!isQuestionDirectiveKind(directiveKind)) return null;
    if (typeof body !== 'string') return null;
    var lines = body.replace(/\r\n?/g, '\n').split('\n');

    var prompt = ''; var promptLine = -1;
    var contextEntries = []; // { text, origin: 'line'|'bullet'|'numbered' }
    var choices = []; // { label, description?, settled, recommended, pros?, cons? }
    var plainBullets = []; // raw bullet text, in order
    var lastChoiceIndex = -1;
    var recommendation = null;
    var recommendationLine = false;
    var intentRaw = null; // dynamic document endings: the raw text of an `Intent: <id>` line, if any

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line.trim() === '') {
        lastChoiceIndex = -1;
        if (contextEntries.length && contextEntries[contextEntries.length - 1].text !== '') {
          contextEntries.push({ text: '', origin: 'line' });
        }
        continue;
      }
      var choiceMatch = directiveKind === 'question-text' ? null : line.match(CHOICE_RE);
      if (choiceMatch) {
        var csplit = splitLabel(choiceMatch[2].trim());
        if (!csplit.label) continue;
        var c = { label: csplit.label, settled: /^x$/i.test(choiceMatch[1]), recommended: false };
        if (csplit.description) c.description = csplit.description;
        choices.push(c);
        lastChoiceIndex = choices.length - 1;
        continue;
      }
      var intentMatch = line.match(INTENT_RE);
      if (intentMatch) {
        intentRaw = intentMatch[1];
        lastChoiceIndex = -1;
        continue;
      }
      var recMatch = line.match(RECOMMENDED_RE) || line.match(ARROW_RE);
      if (recMatch) {
        recommendationLine = true;
        var rtext = recMatch[1].replace(/[*_]{1,2}$/, '').trim();
        if (rtext) recommendation = rtext;
        lastChoiceIndex = -1;
        continue;
      }
      // An option line (Pros:/Cons:/Trade-off:) indented under the last choice.
      if (lastChoiceIndex !== -1 && /^\s+\S/.test(line)) {
        var opt = line.trim().match(OPTION_LINE_RE);
        if (opt) {
          var field = opt[1].toLowerCase().indexOf('pro') === 0 ? 'pros' : 'cons';
          var choice = choices[lastChoiceIndex];
          if (choice[field] === undefined) {
            var items = opt[2].replace(/[*_]{1,2}$/, '').split(';').map(function (s) { return s.trim(); }).filter(Boolean);
            if (items.length) choice[field] = items;
          }
          continue;
        }
        // Any other indented continuation line: fold into the choice's description (the default
        // parse's own behaviour), never into context.
        var extra = line.trim();
        var cc = choices[lastChoiceIndex];
        cc.description = cc.description ? (cc.description + ' ' + extra) : extra;
        continue;
      }
      lastChoiceIndex = -1;
      var bulletMatch = line.match(PLAIN_BULLET_RE);
      if (bulletMatch && bulletMatch[1].trim() && directiveKind !== 'question-text') {
        plainBullets.push(bulletMatch[1].trim());
        contextEntries.push({ text: line.replace(/\s+$/, ''), origin: 'bullet' });
        continue;
      }
      if (!prompt) {
        prompt = line.trim().replace(/^#{1,6}\s+/, '');
        promptLine = i;
        continue;
      }
      var origin = line.match(NUMBERED_RE) ? 'numbered' : 'line';
      contextEntries.push({ text: line.replace(/\s+$/, ''), origin: origin });
    }
    if (!prompt) return null;

    // Plain bullets become the choices when there are no task-list choices at all.
    var usedBulletChoices = false;
    if (choices.length === 0 && directiveKind !== 'question-text' && plainBullets.length > 0) {
      var labelSeen = {};
      plainBullets.forEach(function (raw) {
        var split = splitLabel(raw);
        if (!split.label) return;
        var key = normalizeQuestionText(split.label);
        // Two bullets that fold to the same label: keep the whole raw line as the label (a cheap
        // stand-in for upstream's "same text before the dash" rule), so a pick can tell them apart.
        var out = labelSeen[key] ? { label: raw.trim(), settled: false, recommended: false } : (function () {
          var o = { label: split.label, settled: false, recommended: false };
          if (split.description) o.description = split.description;
          return o;
        })();
        labelSeen[key] = true;
        choices.push(out);
      });
      usedBulletChoices = choices.length > 0;
    }

    // Numbered-choices rule (cheap subset): only when NEITHER task-list nor plain-bullet choices
    // were found at all.
    if (!usedBulletChoices && choices.length === 0 && directiveKind !== 'question-text' && recommendation) {
      var items2 = numberedChoiceFallback(lines, recommendation, directiveKind === 'question-multi');
      if (items2) {
        items2.forEach(function (raw) {
          var split = splitLabel(raw);
          if (split.label) {
            var o = { label: split.label, settled: false, recommended: false };
            if (split.description) o.description = split.description;
            choices.push(o);
          }
        });
        contextEntries = contextEntries.filter(function (e) { return e.origin !== 'numbered'; });
      }
    }

    var kind = choices.length === 0 || directiveKind === 'question-text' ? 'text'
      : (directiveKind === 'question-multi' ? 'multi' : 'single');

    var result = {
      kind: kind,
      directiveKind: directiveKind,
      prompt: prompt,
      promptLine: promptLine,
      choices: kind === 'text' ? [] : choices,
      // Dynamic document endings (2026-12-06): always set, defaulting to 'other' when the block
      // has no `Intent:` line at all or an unrecognised value -- see INTENT_IDS/normalizeIntent
      // above. The server (api/_lib/activity.js's validateAnswer()) re-derives this itself from
      // the SAME line on every answer POST; this is only for immediate client-side display
      // (e.g. a future "group by intent" UI) before that round-trip.
      intent: normalizeIntent(intentRaw),
    };

    // Recommendation resolution.
    var suggestedText;
    var recommendedMarker;
    if (kind !== 'text' && recommendation) {
      var hits = matchRecommendation(recommendation, choices, kind === 'multi');
      if (hits.length > 0) {
        hits.forEach(function (idx) { choices[idx].recommended = true; });
      } else {
        suggestedText = recommendation;
      }
    } else if (kind === 'text' && recommendation) {
      suggestedText = recommendation;
    }
    // A marker inside a label (e.g. "Foo (Recommended)"), read only when there was no
    // Recommended: line at all.
    if (!recommendationLine && kind !== 'text') {
      var markedAt = [];
      var strippedLabels = choices.map(function (c) {
        var stripped = withoutRecommendedMarker(c.label);
        return stripped;
      });
      strippedLabels.forEach(function (s, idx) { if (s !== null) markedAt.push(idx); });
      if (markedAt.length === 1 || (kind === 'multi' && markedAt.length > 0)) {
        markedAt.forEach(function (idx) {
          choices[idx].label = strippedLabels[idx];
          choices[idx].recommended = true;
        });
        recommendedMarker = true;
      }
    }
    if (recommendation) result.recommendation = recommendation;
    if (suggestedText) result.suggestedText = suggestedText;
    if (recommendedMarker) result.recommendedMarker = true;

    // Context: every prose line, minus blank-line runs collapsed, minus leading/trailing blanks.
    var contextLines = contextEntries.map(function (e) { return e.text; });
    var context = contextLines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').replace(/\n+$/, '');
    result.context = context;
    result.key = questionKey(kind, prompt);
    // L3: cap every choice label AFTER recommendation matching/marker-stripping above (which
    // reads the full, uncapped label), so a long label still matches its own Recommended: line
    // but never renders or stores longer than the server will ever accept it.
    if (result.choices && result.choices.length) {
      result.choices.forEach(function (c) { c.label = capChoiceLabel(c.label); });
    }
    return result;
  }

  // ---------- Answers ----------

  function parseQuestionAnswer(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (value.v !== 1) return null;
    if (typeof value.key !== 'string' || !QUESTION_KEY_RE.test(value.key)) return null;
    if (value.kind !== 'single' && value.kind !== 'multi' && value.kind !== 'text') return null;
    if (typeof value.prompt !== 'string') return null;
    if (!Array.isArray(value.selected) || !value.selected.every(function (s) { return typeof s === 'string'; })) return null;
    var fields = ['other', 'text', 'note'];
    for (var i = 0; i < fields.length; i++) {
      if (value[fields[i]] !== undefined && typeof value[fields[i]] !== 'string') return null;
    }
    if (value.skipped !== undefined && typeof value.skipped !== 'boolean') return null;
    if (value.sourceLine !== undefined && !(Number.isInteger(value.sourceLine) && value.sourceLine > 0)) return null;
    var seen = {}; var selected = [];
    value.selected.forEach(function (s) { var t = s.trim(); if (t && !seen[t]) { seen[t] = true; selected.push(t); } });
    var out = { v: 1, key: value.key, kind: value.kind, prompt: capPrompt(value.prompt), selected: selected };
    if (typeof value.other === 'string' && value.other.trim()) out.other = value.other;
    if (typeof value.text === 'string' && value.text.trim()) out.text = value.text;
    if (typeof value.note === 'string' && value.note.trim()) out.note = value.note;
    if (value.skipped === true) out.skipped = true;
    if (typeof value.sourceLine === 'number') out.sourceLine = value.sourceLine;
    return out;
  }

  function isQuestionAnswered(answer) {
    return !!answer && (answer.selected.length > 0 || !!(answer.other && answer.other.trim()) || !!(answer.text && answer.text.trim()));
  }

  function questionStatus(question, answer) {
    if (answer && isQuestionAnswered(answer)) return 'answered';
    if (answer && answer.skipped) return 'skipped';
    if (question.choices.some(function (c) { return c.settled; })) return 'settled';
    return 'open';
  }

  function emptyQuestionAnswer(question) {
    return { v: 1, key: question.key, kind: question.kind, prompt: capPrompt(question.prompt), selected: [] };
  }

  var AUTHORING_GUIDE_URL = '/llms.txt';

  var api = {
    KINDS: KINDS,
    INTENT_IDS: INTENT_IDS,
    normalizeIntent: normalizeIntent,
    isQuestionDirectiveKind: isQuestionDirectiveKind,
    normalizeQuestionText: normalizeQuestionText,
    questionKey: questionKey,
    QUESTION_KEY_RE: QUESTION_KEY_RE,
    parseQuestionBlock: parseQuestionBlock,
    parseQuestionAnswer: parseQuestionAnswer,
    isQuestionAnswered: isQuestionAnswered,
    questionStatus: questionStatus,
    emptyQuestionAnswer: emptyQuestionAnswer,
    AUTHORING_GUIDE_URL: AUTHORING_GUIDE_URL,
  };

  // Browser: a global. Node (tests/question-blocks.test.mjs, imported via createRequire): CommonJS.
  if (typeof window !== 'undefined') window.MDShareQuestionBlocks = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
}());
