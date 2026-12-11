# Which block?

Pick the block from the situation, not from what looks nice. Ask in this order; the first yes wins, and one document may use several:

1. Do you need the reader's call or answer? Use `:::question`. A table can sit above it as evidence; the choice itself is the card.
2. Are you explaining how something works or flows (stages, branches, retries, who calls whom)? Draw a mermaid diagram. Use `:::motion` only when watching it happen is the point.
3. Is it the same few attributes across 3+ items? One table.
4. Is it numbers, a change, images, a how-to or a status list? The matching row below.
5. Otherwise it is an argument or a story: plain prose under headings. If removing a block would lose nothing, leave it out.

Syntax: close every `:::block` with a bare `:::` line; a diagram is a fenced mermaid code block (there is no `:::mermaid`). `mdshare-cli doctor draft.md` reads a draft and names the spots where prose or a wrong block carries one of these.

| Situation | Use | Why | Not when |
| --- | --- | --- | --- |
| You have a conclusion or a recommendation | `## TL;DR` section | It renders as a summary card at the top; a skimmer gets the answer in ten seconds. | The whole document is a few lines. |
| You want the reader's call: pick one or several of 2+ options, approve something, answer a question only they can | `:::question` (`:::question-multi` for any number, `:::question-text` for free text) | A tap is recorded and you read it back; "which do you prefer?" in prose is lost in chat. Add `Recommended:` and `Intent: decision`. | You can find the answer yourself, or it is rhetorical. A table may sit above as evidence; the choice itself is the card. One card per decision. |
| Asked to compare 3+ options on named criteria (price, speed, support...) | One Markdown table: options by criteria | Rows scan, numbers align, a phone gets cards. Keep the first column a short label. | Two criteria (use a list), or cells that are paragraphs (use `:::compare` or `:::cards`). Do not split one comparison into a section per criterion. |
| 2-3 alternatives, each explained in a few lines | `:::compare` (or `:::cards`) | Side-by-side columns; the last one is highlighted as the pick. | Many criteria must line up (use a table). |
| Showing what changed: old vs new UI, code, config or image | `:::before-after` | A draggable divider shows exactly what moved. Exactly two `###` sections. | More than two states (use `:::tabs`) or nothing to see side by side. |
| A how-to the reader follows themselves, one step at a time | `:::steps reveal` | Shows one step with "Next step"; printing shows all. | The steps explain how a system works rather than what to do (use a diagram). |
| A status update or plan: some items done, some open | `:::steps` with `[x]` and `[ ]` lines | A timeline with done marks. A table of statuses hides the order. | Dates and durations matter (use a mermaid `timeline` or `gantt`). |
| Asked to explain how a process or system works: stages, branches, retries, how parts connect | Mermaid `flowchart` (a fenced mermaid block) | A picture says it faster and takes the page's skin. Put it next to the paragraph it explains. | Two or three linear steps (one sentence) or more than about 12 nodes (split it). A prose list of stages is not a substitute. |
| Who calls whom, in what order (login flows, API handshakes) | Mermaid `sequenceDiagram` | Order and handoffs are the point. | One actor, or no order. |
| The reader should WATCH it happen: a request moving through a system, data flowing | `:::motion` (with a caption) | The reader's browser plays it; no file to install or host. The caption is real text. | The structure is static (use a diagram), it is decoration, or it is the 3rd one in the doc. For an MP4 file: `mdshare-cli video`. |
| 3-5 headline numbers; or one number that leads a section | `:::stats` (row of cards); `:::stat` (big count-up number) | Numbers scan; `{up}`/`{down}` tint the change. | One number inside a sentence, or numbers that need context (use a table). |
| A trend, a share of a whole, a 2x2 | Mermaid `xychart-beta`, `pie` or `quadrantChart` | Drawn in the page colours and readable on a phone. | The reader needs the exact values (use a table). |
| 2+ screenshots or photos; a recording | `:::gallery`; `:::video` | Grid with tap-to-enlarge (alt text is the caption); a player that plays muted in view. Upload first, use `media:ID`. | One image (a plain `![alt](media:ID)`), or something `:::motion` can draw. |
| Walk through a picture or screen in stages as the reader scrolls | `:::scrolly` | A sticky picture with steps that scroll past. | Fewer than two steps. |
| One thing the reader must not miss | `> [!WARNING]` or `> [!IMPORTANT]` callout | A callout stops the eye. | Ordinary asides, or more than about three per document. |
| The same thing in several flavours (curl or JS, macOS or Linux) | `:::tabs` | The reader sees only theirs. | The reader must compare them side by side. |
| Commands or code | Fenced code with a language | Highlighting and a copy button. | The whole document in one fence, or prose inside a fence. |
| Jargon; something to keep | `## Glossary`; a last `## Key takeaways` | Definitions on first use; a recap card. | No new terms; fewer than two takeaways. |
| A picture to set the tone (not data) | A cover image (`generate_image`) | One per document gives it a face. | It would carry a number or a structure (use a chart or a diagram). |
| An argument, reasoning, a story, a short answer, a single fact | Plain prose under `##` headings | Reasoning needs sentences; blocks are for structure a scanner needs. | Anything that is really a list, comparison, sequence or number set. If removing the block loses nothing, do not add it. |

## What `mdshare-cli doctor` flags

Offline, no token: `npx -y -p mdshare mdshare-cli doctor draft.md [--json] [--strict]` runs the publish checks (the same as `lint`) and then lists suggestions, each with the line, what it found, the block to use and why. Suggestions never block a publish; they are advice. It flags:

- A decision asked in prose, or "Option A / Option B" lines: use `:::question`.
- "Step 1 / First / Then / Finally" lines: use `:::steps reveal`, or a flowchart for 4+ stages.
- An arrow chain `A -> B -> C -> D` on one line: use a flowchart.
- Three bullets that each start with a figure: use `:::stats`.
- "Before" and "After" (or Old and New) as plain lines or headings: use `:::before-after` or `:::compare`.
- Four or more numbered stage headings ("### 1. Ingest") and no diagram: use a flowchart, or `:::steps reveal` for a how-to.
- Three or more dated lines: use `:::steps` with `[x]` / `[ ]`, or a mermaid timeline.
- `$ command` lines outside a code fence; three images in a row; a bare "Warning:" paragraph; a long document with no TL;DR; one very long paragraph.
- `:::mermaid` (a diagram is a fenced mermaid block, not a block).
- A block used where another fits: `:::gallery` with one image, `:::stats` with one number, `:::tabs` with one tab, `:::compare` holding before/after images or code, a flowchart of two steps or of 18+ edges, four or more callouts.

## See also

- [/guide](/guide): every block with a live example. [/motion.md](/motion.md): `:::motion` data shapes. [/llms.txt](/llms.txt): the full contract.
