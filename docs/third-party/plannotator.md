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

**2026-12-04 licence-split note:** mdshare's own licence changed (root `LICENSE`, forward-only,
FSL-1.1-MIT for everything outside `mcp/`) on this date. That change does not touch any of the
code indexed in this file: every piece forked from Plannotator stays under the original licence
it was forked under (MIT or Apache-2.0, as named per-row below), regardless of which licence
covers the rest of mdshare at any given time.

## Quick labels + verdict bar — branch `agent/labels-r1`

| Our file / lines | Upstream path | What it is | What we changed |
| --- | --- | --- | --- |
| `api/_lib/labels.js` (whole file; the `LABELS` catalog's shape: `id`/`emoji`/`zh`+`en`/`color`/`tip`) | `packages/ui/utils/quickLabels.ts` (`QuickLabel` interface, `DEFAULT_QUICK_LABELS`, `LABEL_COLOR_MAP`) | The quick-label catalog's data shape: one emoji, display text and an instruction ("tip") sent to the agent per label | A fixed knowledge-work label set (12 ids, no custom labels, no per-user reordering — Riley's product, not a configurable tool); `color` names one of mdshare's own 5 semantic design tokens (`accent`/`ok`/`warn`/`bad`/`info`) instead of a 10-entry hex `LABEL_COLOR_MAP`; bilingual `zh`/`en` text instead of English only; `tip` is read and filled **only** server-side (`api/_lib/activity.js`'s `validateFeedback()`), never shipped to or trusted from the client |
| `api/_lib/labels.js`'s `labelShortcutDigit()` | `packages/ui/utils/quickLabels.ts`'s `quickLabelShortcutDigit()` | The "1".."9","0" desktop-shortcut-digit-for-list-position convention | Renamed; identical logic (position 0-8 → "1".."9", position 9 → "0", past that → no shortcut) |
| `scripts/build-labels-assets.mjs` + `public/assets/labels.generated.js` (generated) | — (mdshare's own generated-client-asset convention, `scripts/build-contract-assets.mjs`) | Not forked from Plannotator; listed here only because the *data* it renders (the label catalog) is | — |
| `public/assets/loop.js`'s `place()` touch-placement logic (the `COARSE` branch: place below the selection by default, flip above only when there's no room below) | `packages/ui/utils/touchToolbarPlacement.ts` + `packages/ui/components/AnnotationToolbar.tsx` (the `touchSelectionToolbar` opt-in; see `docs/agent-guides/guides-and-shared-ui.md`, "Selection toolbar on a touch screen") | The reasoning that a touch selection toolbar should go below the selection (iOS/Android draw their own Copy/Look Up menu above a selection, which a page cannot turn off), flipping above only when there is no room below, inside the screen with a margin | mdshare's reader is touch-first by default: one `matchMedia('(pointer: coarse)')` check decides placement for every owner, with no separate host opt-in flag (Plannotator's `touchSelectionToolbar` config exists because some of its hosts, e.g. Workspaces, deliberately keep the old centered-above behavior; mdshare has one reader, so there is no second host to preserve). No `touchAnchorRect` multi-piece-selection handling, no `closeOnScrollOut`, no digit-key-while-hidden guard beyond mdshare's own `noting` class check — a deliberately smaller port of the same idea, not the full component |
| `public/assets/mdshare.css`'s `.fb-bar > button` touch target sizing precedent | `packages/ui/components/AnnotationToolbar.tsx`'s `data-pn-touch-target`/`data-pn-touch-target-icon` markers + `theme.css`'s `var(--pn-touch-target)` sizing | The idea that every selection-toolbar button needs an explicit, tested >=44px touch target | mdshare already had this exact property for the pre-existing 5-button feedback bar (the `::before` hit-slop rule in `mdshare.css`, "Touch tap targets" section, 2026-12-01, predates this feature) — R1 only extends the same existing CSS rule to the 12 new chips + the note chip by keeping them direct children of `.fb-bar`, rather than porting Plannotator's own marker-attribute mechanism |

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
- **L6 (adversarial review fix, 2026-12-03):** `packages/core/` and `packages/ui/` -- the two
  packages BOTH forks above actually copy from (`question-block.ts`, `quickLabels.ts`,
  `touchToolbarPlacement.ts`, `AnnotationToolbar.tsx`) -- each ship their OWN package-level
  `LICENSE` file, which is **Apache License 2.0 only** (not a dual MIT-or-Apache choice), plus
  `"license": "Apache-2.0"` in their own `package.json`. Only the repo ROOT's package.json says
  "MIT OR Apache-2.0"; a package's own LICENSE/package.json narrows that choice for code that
  lives inside it. To stay correct under EITHER reading of how the root's dual grant interacts
  with a package's own narrower one, this file complies with Apache-2.0 for everything forked
  from these two packages, not just MIT: the full Apache-2.0 text is reproduced below (alongside
  the MIT text, since the repo root's own LICENSE-MIT file is real and other parts of this file
  still rely on it), every header comment at the forked code already names the upstream path,
  version and licence and states what changed (Apache-2.0 §4's own requirement), and neither
  `packages/core/` nor `packages/ui/` ships a separate `NOTICE` file at commit `05d1429` (checked:
  `find packages/core packages/ui -iname 'NOTICE*'` finds nothing), so there is no NOTICE text to
  carry forward.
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

## E2E fixture credit (L6 review fix, 2026-12-03)

`e2e/fixtures/question-cards.md`'s first `:::question` block (the sync-conflict question --
"Where should losing conflict versions be kept?" and its three choices) is copied verbatim from
Plannotator's own `QUESTION_AUTHORING_GUIDE` worked example (`packages/core/question-block.ts`),
the same upstream source `public/llms.txt`'s "Question blocks" section already credits. The
fixture file itself had no header and was not listed here -- fixed with a one-line credit comment
at the top of the fixture and this index entry. MIT OR Apache-2.0, per the root licence (the
example text itself is documentation/comments, not code from `packages/core`'s own Apache-2.0-
only grant, so the dual choice applies here).

## Full Apache License 2.0 text (Plannotator, `packages/core/LICENSE` and `packages/ui/LICENSE`,
## retrieved at commit `05d1429`; required for `packages/core/question-block.ts`,
## `packages/ui/utils/quickLabels.ts`, `packages/ui/utils/touchToolbarPlacement.ts` and
## `packages/ui/components/AnnotationToolbar.tsx` -- see the L6 note above)

```
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to the Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by the Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding any notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   Copyright 2025 backnotprop

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```

## Submit flow + Annotations panel + "Accept recommended" — branch `agent/loop-r3`

- **Upstream:** https://github.com/backnotprop/plannotator, commit
  `05d1429d02d119c921eac667fd1c47d9cf0c464a` (cloned at `/home/node/scratch/plannotator`).
- **Upstream licence:** MIT for the pieces below that live in the repo root's own grant;
  `packages/ui/components/blocks/QuestionBlock.tsx` is inside `packages/ui/`, which ships its OWN
  Apache-2.0-only `LICENSE` (the same L6 narrowing noted in the Question cards section above) --
  the full Apache-2.0 text is already reproduced above, once, for exactly this reason.

| Our file / piece | Upstream path | What it is | What we changed |
| --- | --- | --- | --- |
| `api/_lib/activity.js`'s `draft`/`submit` status model (migration 026, `status: 'draft'` -> `'open'` on an explicit submit) | `packages/shared/annotate-draft.ts` (the draft-storage module) + `packages/server/annotate.ts`'s `"Send Annotations"` button/review-gate | The core idea that an interactive annotation session saves every tap as a draft so nothing is lost, and a correction only becomes real "feedback the agent sees" once the reviewer explicitly sends it | Upstream's draft system is file-path-keyed, multi-session, multi-document, with a generation counter and tombstones (its own module's header comment describes dual content/path keys, per-document copies, a documents index) -- mdshare has one document, one owner, one draft row per feedback item, so this is a single `status` enum column with a scoped PATCH on submit, not a port of that machinery; nothing from `annotate-draft.ts` is copied verbatim |
| `public/assets/question-cards.js`'s `acceptRecommended()` / `acceptAllRecommended()`; `public/assets/render.js`'s `.mq-accept-rec` footer button | `packages/ui/components/blocks/QuestionBlock.tsx`'s `acceptRecommended()` (around line 686) and its footer's "Accept recommended" button (around line 1401) | The interaction idea: one button answers the card with its own recommended choice (or fills the suggested free text) in a single tap, as an alternative to picking a radio/checkbox by hand | Upstream's version also handles a kept-"Other" value, an `onAccepted` callback that can later restore the prior answer (its own review-gate undo), and focus management across a multi-file session; mdshare's port is the single-document case only -- pick the recommended choice (or fill the suggestion), persist as a draft, done. The document-level "全部接受推荐" ("Accept all recommended") button -- doing this for every still-unanswered card with a recommendation in one tap -- has no direct upstream equivalent; it is original to mdshare, added because Riley answered 14 recommended choices by hand in 60 seconds and asked for the one-tap version |
| `public/assets/render.js`'s `.mq-other-toggle` (a quiet "+ 其他…" ghost link below the real choices, not a filled radio row) | `packages/ui/components/blocks/QuestionBlock.tsx`'s own "Other…" row treatment (visually a distinct, lighter-weight affordance below the listed choices, per the Plannotator UI reference screenshots in `memory-loop-2026-12-03/plannotator-ui/`) | The visual idea that "Other…" reads as a secondary, quieter escape hatch, not a fourth equally-weighted choice | CSS-only (`mq-other-toggle`'s dashed border/transparent background in `mdshare.css`); the underlying DOM (a real radio/checkbox input inside a `<label>`) is unchanged from R2/R12's own markup, so no JS behavior changed, only its resting appearance |
| `public/assets/loop.js`'s Annotations panel (`#fb-panel`, now a fixed head + scrollable body, a right-side column >=1100px / a bottom sheet on a phone) | `packages/ui/components/AnnotationPanel.tsx` (the dedicated side panel listing every comment/annotation, with its own responsive column/sheet shapes -- see the reference screenshots) | The panel shape itself: a persistent, titled list of this document's annotations, not a small anchored dropdown | mdshare's version is the EXISTING R1 `#fb-pill`/`#fb-panel` (quick labels + verdict + notes), restyled with three responsive shapes instead of rebuilt as a new component; no threading/replies/mentions/per-file sections (upstream's panel spans a whole review session's files) -- this is annotations for ONE document, listed flat, newest activity first, exactly as R1 already sorted them |

### What R3 deliberately did **not** fork

- Plannotator's generation counters, tombstones, and per-document draft index (`annotate-draft.ts`) --
  mdshare's single-document, single-owner model needs none of that; one `status` column and a
  scoped `PATCH ... WHERE status='draft'` already give the same user-facing guarantee (nothing
  lost before submit, nothing seen by an agent before submit) with far less code.
- Plannotator's review-gate "Approve" button alongside "Close/Send Annotations" -- mdshare
  already has a separate, pre-existing whole-document verdict (R1's 可以/可以但…/不行 bar); adding
  a second approval affordance next to the submit bar would duplicate that, not extend it.
- `AnnotationPanel`'s threading/mentions/section-reference features (`AnnotationPanel.inReplyTo`,
  `.sectionRefs`, `.editMentions` -- its own test file names) -- mdshare's feedback rows are flat,
  single-author (the one reader), with no reply/mention model to port.

<!-- NEXT ENTRY GOES HERE: if you are adding a forked piece from Plannotator or another project,
     and this file already exists, APPEND your own "## <feature> — branch <yours>" section above
     this comment rather than overwriting the file or duplicating the license text block. If your
     fork is from a different upstream project, add a new license text block with its own heading
     instead of editing this one. -->
