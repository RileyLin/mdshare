# Third-party code: Plannotator

Two of mdshare's reading-loop features (2026-12-03) are forked in part from **Plannotator**
(github.com/backnotprop/plannotator), commit `05d1429d02d119c921eac667fd1c47d9cf0c464a`, used
under its **MIT** license option (the project is dual-licensed MIT OR Apache-2.0; we chose MIT).
The full license text is reproduced once at the bottom of this file, per its terms ("The above
copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software").

Every forked piece also carries a header comment at the copied/adapted code naming the exact
upstream path, the commit and the license, plus what we changed. This file is the index for
**both** forks below; whoever adds a third fork from Plannotator (or another project) appends a
new `## <feature> — branch <yours>` section rather than overwriting this file or duplicating the
license text.

## Quick labels + verdict bar — branch `agent/labels-r1`

| Our file / lines | Upstream path | What it is | What we changed |
| --- | --- | --- | --- |
| `api/_lib/labels.js` (whole file; the `LABELS` catalog's shape: `id`/`emoji`/`zh`+`en`/`color`/`tip`) | `packages/ui/utils/quickLabels.ts` (`QuickLabel` interface, `DEFAULT_QUICK_LABELS`, `LABEL_COLOR_MAP`) | The quick-label catalog's data shape: one emoji, display text and an instruction ("tip") sent to the agent per label | A fixed knowledge-work label set (12 ids, no custom labels, no per-user reordering — Riley's product, not a configurable tool); `color` names one of mdshare's own 5 semantic design tokens (`accent`/`ok`/`warn`/`bad`/`info`) instead of a 10-entry hex `LABEL_COLOR_MAP`; bilingual `zh`/`en` text instead of English only; `tip` is read and filled **only** server-side (`api/_lib/activity.js`'s `validateFeedback()`), never shipped to or trusted from the client |
| `api/_lib/labels.js`'s `labelShortcutDigit()` | `packages/ui/utils/quickLabels.ts`'s `quickLabelShortcutDigit()` | The "1".."9","0" desktop-shortcut-digit-for-list-position convention | Renamed; identical logic (position 0-8 → "1".."9", position 9 → "0", past that → no shortcut) |
| `scripts/build-labels-assets.mjs` + `public/assets/labels.generated.js` (generated) | — (mdshare's own generated-client-asset convention, `scripts/build-contract-assets.mjs`) | Not forked from Plannotator; listed here only because the *data* it renders (the label catalog) is | — |
| `public/assets/loop.js`'s `place()` touch-placement logic (the `COARSE` branch: place below the selection by default, flip above only when there's no room below) | `packages/ui/utils/touchToolbarPlacement.ts` + `packag…lbar.tsx` (the `touchSelectionToolbar` opt-in; see `docs/agent-guides/guides-and-shared-ui.md`, "Selection toolbar on a touch screen") | The reasoning that a touch selection toolbar should go below the selection (iOS/Android draw their own Copy/Look Up menu above a selection, which a page cannot turn off), flipping above only when there is no room below, inside the screen with a margin | mdshare's reader is touch-first by default: one `matchMedia('(pointer: coarse)')` check decides placement for every owner, with no separate host opt-in flag (Plannotator's `touchSelectionToolbar` config exists because some of its hosts, e.g. Workspaces, deliberately keep the old centered-above behavior; mdshare has one reader, so there is no second host to preserve). No `touchAnchorRect` multi-piece-selection handling, no `closeOnScrollOut`, no digit-key-while-hidden guard beyond mdshare's own `noting` class check — a deliberately smaller port of the same idea, not the full component |
| `public/assets/mdshare.css`'s `.fb-bar > button` touch target sizing precedent | `packag…lbar.tsx`'s `data-pn-touch-target`/`data-pn-touch-target-icon` markers + `theme.css`'s `var(--pn-touch-target)` sizing | The idea that every selection-toolbar button needs an explicit, tested >=44px touch target | mdshare already had this exact property for the pre-existing 5-button feedback bar (the `::before` hit-slop rule in `mdshare.css`, "Touch tap targets" section, 2026-12-01, predates this feature) — R1 only extends the same existing CSS rule to the 12 new chips + the note chip by keeping them direct children of `.fb-bar`, rather than porting Plannotator's own marker-attribute mechanism |

### What R1 deliberately did **not** fork

- Plannotator's feedback-archive file format (`packages/shared/feedback-archive.ts`,
  `~/.plannotator/feedback/{project}/index.jsonl`) — mdshare's `mdshare_feedback` table
  (migration 009 + 025) is a different, pre-existing storage engine; we did not adopt its JSONL
  shape or its `client`/`surface`/`decision` vocabulary. (mdshare's own new `client` column,
  defaulting to `'mdshare'`, is a parallel idea — "which tool wrote this row" — arrived at
  independently; it is not Plannotator's shared-archive field.)
- Custom labels, per-list reordering, or any Settings UI for the label catalog
  (`packages/ui/components/settings/QuickLabelsTab.tsx`) — mdshare's 12 labels are fixed.
- `AnnotationToolbar.tsx`'s React component itself, its Delete/Comment/Copy actions, its
  keyboard-shortcut-guard logic, or any of its test files — mdshare's `loop.js` is plain
  non-module JavaScript with no build step and no component framework.
- The `:::question` question-card syntax and its renderer — that's `agent/qcards-r2`'s fork,
  documented in the next section (R1's `validateFeedback()` contract was written to support it
  but doesn't implement it).

## Question cards (`:::question` grammar) — branch `agent/qcards-r2`

- **Upstream:** https://github.com/backnotprop/plannotator, commit
  `05d1429d02d119c921eac667fd1c47d9cf0c464a`.
- **Upstream licence:** the repo root is `"license": "MIT OR Apache-2.0"`; this fork uses the
  **MIT** grant (full text below). `packages/core/question-block.ts` itself declares
  `"license": "Apache-2.0"` in `packages/core/package.json` — permitted by the root's "MIT OR
  Apache-2.0" dual licence, which lets a downstream user pick either; we pick MIT for the whole
  repo root grant that covers the package.
- **Our files ← upstream path:**
  | Our file | Upstream path | What changed |
  |---|---|---|
  | `public/assets/question-blocks.js` | `packages/core/question-block.ts` | Rewritten from TypeScript to plain browser JS (no build step). Ported a COMPATIBLE SUBSET only: `:::question`/`:::question-multi`/`:::question-text` kinds, `- [ ]`/`- [x]` choices (settled), plain-bullet choices, `Recommended:`/arrows with exact/normalized/head/multi-part matching, a recommended marker inside a label (trailing/leading `(Recommended)`/`[Recommended]` only — not the description-only or bold-lead forms), a cheap subset of the numbered-choices rule (#4132: only when there are no task-list AND no plain-bullet choices at all — the full bullets-as-glossary disambiguation is dropped), `Pros:`/`Cons:`/`Trade-off:` option lines (always on, not gated behind `optionLines`), and byte-identical `questionKey`/`hash8`/`normalizeQuestionText`. Also ported (adapted): `QuestionAnswer` + fail-closed `parseQuestionAnswer`, `isQuestionAnswered`, `questionStatus`, and (added in the `agent/loop-r12` integration) the `other`/`note`/`skipped`/`by_reply` fields of the same `QuestionAnswer` shape. Dropped entirely: scenario tables, change lines, `Prototype:`/`Try:`, picture choices, `Decision:`/`Replaces:`, the contract lines (`Stakes:`/`Shows:`/`Why:`/`Reversible:`), the `id:`/`key:` label line, bold-lead label splitting, the 200-char label cut + legacy aliasing, multi-line `Recommended:` wrapping, `formatQuestionAnswersSection`/export formatting, WebMCP exposure. See `public/assets/question-blocks.js`'s own header comment and `memory-loop-2026-12-03/r2-qcards/PLAN.md` for the full skip list and reasoning. |
  | `public/assets/render.js` (the question-card section) | `packages/ui/components/blocks/QuestionBlock.tsx` (design reference only; no source copied) | Independent implementation of the card UI (prompt, numbered eyebrow, choice list, Recommended tag, collapsible Trade-offs, and — added in `agent/loop-r12` — an "Other…" text field and a "Skip" action) using mdshare's own design tokens and DOM-building helpers — read for structure/semantics (eyebrow "Question N of M", radiogroup/group roles, a collapsible trade-offs table), not copied code. |
  | `public/assets/question-cards.js`'s "add a note" affordance | `packages/ui/utils/questionAnswers.ts`'s `QuestionAnswer.note` field + panel row `hasNote` | The idea of a free-text note attached to an answer, independent of the pick/Other/text answer itself | Implemented as mdshare's own existing note-chip pattern (`loop.js`'s `#fb-note`), reused for cards rather than Plannotator's panel-row UI |
  | `public/llms.txt`, `public/agents.md`, `public/guide.md` (new "Question blocks"/"Asking the reviewer questions" sections) | `packages/core/question-block.ts`'s exported `QUESTION_AUTHORING_GUIDE` string | Adapted (shortened to the subset above, mdshare's own contract substituted for Plannotator's Inbox-specific instructions) and credited. |

### What R2 deliberately did **not** fork

- Scenario tables, change lines, picture choices, `Decision:`/`Replaces:`, the contract lines,
  the `id:`/`key:` label line, export formatting, WebMCP exposure — see the skip list above.
- Plannotator's annotation-list storage (`Annotation` with `questionAnswer`) — mdshare stores one
  answer per `(document, question_key)` as its own `mdshare_feedback` row (`kind: 'answer'`,
  migration 025), not a generic annotation list.

## Full MIT license text (Plannotator, `LICENSE-MIT`, retrieved at commit `05d1429`)

```
MIT License

Copyright (c) 2025 backnotprop

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

<!-- NEXT ENTRY GOES HERE: if you are adding a forked piece from Plannotator or another project,
     and this file already exists, APPEND your own "## <feature> — branch <yours>" section above
     this comment rather than overwriting the file or duplicating the license text block. If your
     fork is from a different upstream project, add a new license text block with its own heading
     instead of editing this one. -->
