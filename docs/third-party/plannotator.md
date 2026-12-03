# Third-party code: Plannotator

Some of mdshare's R1 "quick labels + verdict bar" feature (2026-12-03) is forked from
**Plannotator** (github.com/backnotprop/plannotator), commit `05d1429d02d119c921eac667fd1c47d9cf0c464a`,
used under its **MIT** license option (the project is dual-licensed MIT OR Apache-2.0; we chose
MIT). The full license text is reproduced at the bottom of this file, per its terms ("The above
copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software").

Every forked piece also carries a header comment at the copied/adapted code naming the exact
upstream path, the commit and the license, plus what we changed. This file is the index.

## Forked pieces

| Our file / lines | Upstream path | What it is | What we changed |
| --- | --- | --- | --- |
| `api/_lib/labels.js` (whole file; the `LABELS` catalog's shape: `id`/`emoji`/`zh`+`en`/`color`/`tip`) | `packages/ui/utils/quickLabels.ts` (`QuickLabel` interface, `DEFAULT_QUICK_LABELS`, `LABEL_COLOR_MAP`) | The quick-label catalog's data shape: one emoji, display text and an instruction ("tip") sent to the agent per label | A fixed knowledge-work label set (12 ids, no custom labels, no per-user reordering — Riley's product, not a configurable tool); `color` names one of mdshare's own 5 semantic design tokens (`accent`/`ok`/`warn`/`bad`/`info`) instead of a 10-entry hex `LABEL_COLOR_MAP`; bilingual `zh`/`en` text instead of English only; `tip` is read and filled **only** server-side (`api/_lib/activity.js`'s `validateFeedback()`), never shipped to or trusted from the client |
| `api/_lib/labels.js`'s `labelShortcutDigit()` | `packages/ui/utils/quickLabels.ts`'s `quickLabelShortcutDigit()` | The "1".."9","0" desktop-shortcut-digit-for-list-position convention | Renamed; identical logic (position 0-8 → "1".."9", position 9 → "0", past that → no shortcut) |
| `scripts/build-labels-assets.mjs` + `public/assets/labels.generated.js` (generated) | — (mdshare's own generated-client-asset convention, `scripts/build-contract-assets.mjs`) | Not forked from Plannotator; listed here only because the *data* it renders (the label catalog) is | — |
| `public/assets/loop.js`'s `place()` touch-placement logic (the `COARSE` branch: place below the selection by default, flip above only when there's no room below) | `packages/ui/utils/touchToolbarPlacement.ts` + `packages/ui/components/AnnotationToolbar.tsx` (the `touchSelectionToolbar` opt-in; see `docs/agent-guides/guides-and-shared-ui.md`, "Selection toolbar on a touch screen") | The reasoning that a touch selection toolbar should go below the selection (iOS/Android draw their own Copy/Look Up menu above a selection, which a page cannot turn off), flipping above only when there is no room below, inside the screen with a margin | mdshare's reader is touch-first by default: one `matchMedia('(pointer: coarse)')` check decides placement for every owner, with no separate host opt-in flag (Plannotator's `touchSelectionToolbar` config exists because some of its hosts, e.g. Workspaces, deliberately keep the old centered-above behavior; mdshare has one reader, so there is no second host to preserve). No `touchAnchorRect` multi-piece-selection handling, no `closeOnScrollOut`, no digit-key-while-hidden guard beyond mdshare's own `noting` class check — a deliberately smaller port of the same idea, not the full component |
| `public/assets/mdshare.css`'s `.fb-bar > button` touch target sizing precedent | `packages/ui/components/AnnotationToolbar.tsx`'s `data-pn-touch-target`/`data-pn-touch-target-icon` markers + `theme.css`'s `var(--pn-touch-target)` sizing | The idea that every selection-toolbar button needs an explicit, tested >=44px touch target | mdshare already had this exact property for the pre-existing 5-button feedback bar (the `::before` hit-slop rule in `mdshare.css`, "Touch tap targets" section, 2026-12-01, predates this feature) — R1 only extends the same existing CSS rule to the 12 new chips + the note chip by keeping them direct children of `.fb-bar`, rather than porting Plannotator's own marker-attribute mechanism |

## What we deliberately did **not** fork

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
- The `:::question` question-card syntax and its renderer — out of scope for this task (R2, a
  parallel agent's own work, which this task's `validateFeedback()` contract was written to
  support but does not implement).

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
