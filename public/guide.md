# Formatting guide

## TL;DR
Write ordinary Markdown and mdshare formats it for you. When you want more, a few extra blocks add callouts, number cards, comparisons, timelines and tabs. Everything here still reads fine as plain text, on GitHub, or anywhere else. Labels, cards and the corrections a reader leaves on a page like this one are also how mdshare builds its rulebook — see `get_rules` in [`/llms.txt`](/llms.txt).

## Automatic formatting

You don't need any special syntax for these. They apply to every document, including ones published before this guide existed. A rule only fires when the pattern is clear; anything else renders as normal Markdown.

- **Contents and progress**: documents with three or more `##` sections get a contents sidebar, a reading-progress bar and an estimated reading time.
- **Summary card**: a first section called TL;DR, Summary, Bottom line, 结论 or 一句话结论 becomes a card at the top, like the one above.
- **Small headings**: a line that is only bold text, such as `**Key points**`, becomes a small heading and shows up in the contents.
- **Step cards**: a numbered list whose items all start in bold becomes a set of numbered cards.
- **Key points**: a bullet list written as `- **Label**: explanation` gets an accent rule, like this list.
- **Tables**: numeric columns are right-aligned, and cells that start with ✅, ❌ or ⚠️ are tinted.
- **Callouts**: a quote that starts with `Note:`, `Tip:`, `Warning:`, `注意：`, `提示：` or `警告：` becomes a callout box.
- **Code**: code blocks get a language label and a copy button.
- **Glossary**: a section called `## 术语表`, `## Glossary` or `## Terms` whose bullets are `- **Term**: definition` becomes a tidy card, and the first time each term appears in the text it gets a dotted underline that shows its definition. See [Glossary and recap](#glossary-and-recap).
- **Recap card**: a last section called `## 要点回顾`, `## Key takeaways` or `## Recap` becomes a card at the end, answering the summary card at the top.

**Step cards in action**

1. **Write** the document in Markdown, or let an agent do it.
2. **Share** it privately and check how it reads.
3. **Publish** when you're ready. Published documents are kept automatically.

## Which block?

Pick the block from the situation, not from what looks nice. Ask in this order; the first yes wins, and one document may use several:

1. Do you need the reader's call or answer? Use `:::question`. A table can sit above it as evidence; the choice itself is the card.
2. Are you explaining how something works or flows (stages, branches, retries, who calls whom)? Draw a mermaid diagram. Use `:::motion` only when watching it happen is the point.
3. Is it the same few attributes across 3+ items? One table.
4. Is it numbers, a change, images, a how-to or a status list? The matching row below.
5. Otherwise it is an argument or a story: plain prose under headings. If removing a block would lose nothing, leave it out.

Syntax: close every `:::block` with a bare `:::` line; a diagram is a fenced mermaid code block (there is no `:::mermaid`). `mdshare-cli doctor draft.md` reads a draft and names the spots where prose or a wrong block carries one of these. The same table lives at [/choose.md](/choose.md).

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

## Callouts

GitHub-style alerts work, so they look right there too.

```markdown
> [!TIP]
> Publishing a document keeps it, so the link never expires by surprise.

> [!WARNING]
> Private documents expire after 24 hours unless you keep them.
```

> [!TIP]
> Publishing a document keeps it, so the link never expires by surprise.

> [!WARNING]
> Private documents expire after 24 hours unless you keep them.

The other types are `[!NOTE]`, `[!IMPORTANT]` and `[!CAUTION]`. You can also write a block with your own label:

```markdown
:::important Decision needed
Pick a launch date by Friday.
:::
```

:::important Decision needed
Pick a launch date by Friday.
:::

## Summary card

If your first section isn't named TL;DR or Summary, ask for the card explicitly. The text after the block name becomes the label.

```markdown
:::summary Bottom line
Ship the beta on Monday; hold the public launch until support is staffed.
:::
```

:::summary Bottom line
Ship the beta on Monday; hold the public launch until support is staffed.
:::

## Number cards

One card per line: `value | label`. Add `{up}`, `{down}` or `{accent}` at the end to color it. Numbers count up when they scroll into view.

```markdown
:::stats
$140.6M | first-half revenue
+1,252% | year over year {up}
25,000 | GPUs in use
3 | open risks {accent}
:::
```

:::stats
$140.6M | first-half revenue
+1,252% | year over year {up}
25,000 | GPUs in use
3 | open risks {accent}
:::

## Steps and timelines

A list inside `:::steps` becomes a timeline. Checked items (`[x]`) are shown as done.

```markdown
:::steps
- [x] **Cleanup**: new header, share panel, keep on publish
- [x] **Reading page**: typography, contents, automatic formatting
- [ ] **Accounts**: sign-up for other people
:::
```

:::steps
- [x] **Cleanup**: new header, share panel, keep on publish
- [x] **Reading page**: typography, contents, automatic formatting
- [ ] **Accounts**: sign-up for other people
:::

### One step at a time

Add `reveal` to walk a reader through steps: the first step shows with a **Next step** button and a **Show all** link (in Chinese documents 下一步 and 全部展开). A numbered list whose items start in bold shows as numbered cards; any other list as the timeline. Printing shows every step. Use it for a procedure the reader follows, not for a list they scan. Any words after `reveal` become the caption.

```markdown
:::steps reveal First deploy
1. **Install** the CLI with `npm i -g mdshare-cli`.
2. **Sign in** with the token from Settings.
3. **Publish** with `mdshare-cli create paste notes.md`.
:::
```

:::steps reveal First deploy
1. **Install** the CLI with `npm i -g mdshare-cli`.
2. **Sign in** with the token from Settings.
3. **Publish** with `mdshare-cli create paste notes.md`.
:::

## Compare

Each `###` heading inside the block starts a column. The last column is highlighted.

```markdown
:::compare
### Before
- 13 controls in one row
- Expiry never shown
### After
- Share, Edit, Aa and ⋯
- Expiry in the status pill
:::
```

:::compare
### Before
- 13 controls in one row
- Expiry never shown
### After
- Share, Edit, Aa and ⋯
- Expiry in the status pill
:::

## Cards

Same idea as compare, for any number of equal cards.

```markdown
:::cards
### Private first
Links start private.
### Kept when shared
Publishing keeps a document.
### Agent native
Tokens with scopes.
:::
```

:::cards
### Private first
Links start private.
### Kept when shared
Publishing keeps a document.
### Agent native
Tokens with scopes.
:::

## Tabs

Each `###` heading becomes a tab.

````markdown
:::tabs
### curl
```bash
curl -X POST "$MDSHARE/api/share" -d '{"markdown":"# Hi"}'
```
### JavaScript
```js
await fetch('/api/share', { method: 'POST', body: JSON.stringify({ markdown: '# Hi' }) });
```
:::
````

:::tabs
### curl
```bash
curl -X POST "$MDSHARE/api/share" -d '{"markdown":"# Hi"}'
```
### JavaScript
```js
await fetch('/api/share', { method: 'POST', body: JSON.stringify({ markdown: '# Hi' }) });
```
:::

## Highlights and badges

```markdown
Launch is ==Dec 3==. Status: :badge[shipped] :badge[in progress] :badge[blocked] :badge[beta]{blue}
```

Launch is ==Dec 3==. Status: :badge[shipped] :badge[in progress] :badge[blocked] :badge[beta]{blue}

Badges pick a color from the words (shipped, done, 已上线 are green; blocked, risk are red; in progress, next are amber). Override with `{green}`, `{red}`, `{amber}`, `{blue}`, `{accent}` or `{gray}`.

## Blocks

Five richer, interactive blocks so far (more are coming). Each is a real custom
element, hydrated lazily as you scroll to it, and falls back to plain readable text if your
browser has JS off or the block is written oddly — never blank.

**Scrollytelling** — a sticky image/diagram that stays in place while you scroll past a series of
steps; each `###` starts a step, and a step whose first line is its own image swaps the pinned one:

````markdown
:::scrolly
![Overview](diagram.png)

### Step one
Prose for step one.

### Step two
![Diagram for step two](diagram2.png)
Prose — this step's own image replaces the pinned one.
:::
````

**Big stats** — large numbers that count up as they scroll into view, each with a label and an
optional delta pill / source line (bigger and showier than the compact Number cards above — use
this one to lead a section, not inside a dashboard row). One line per stat: `value | label`, plus
optional `| delta: text` and `| source: text` in either order, and the same `{up}`/`{down}`/
`{accent}` tone suffix Number cards use:

````markdown
:::stat
76s | end-to-end benchmark | delta: from 336s {up}
2,400 | lines of code
$230 | Claude API spend | source: usage dashboard
:::
````

:::stat
76s | end-to-end benchmark | delta: from 336s {up}
2,400 | lines of code
$230 | Claude API spend | source: usage dashboard
:::

**Before/after** — a draggable divider comparing two panes (text, code or images); drag it, or
focus it and use the arrow keys. Needs exactly two `###` sections; their heading becomes the label:

````markdown
:::before-after
### Before
```python
for i in range(n):
    out[i] = a[i] + b[i]
```
### After
```python
out = a + b  # vectorized
```
:::
````

:::before-after
### Before
```python
for i in range(n):
    out[i] = a[i] + b[i]
```
### After
```python
out = a + b  # vectorized
```
:::

## Media (images and video)

Screenshots and screen recordings live inside the document instead of being pasted as separate
chat attachments. If you're a human: drag an image into the editor (coming soon) or ask your
writing agent to attach it — Kit does this with `mdshare-kit upload <file>` or
`create paste <file> --attach`, which uploads any local image/video your markdown references and
rewrites it to the right id automatically. Either way, the result is an ordinary-looking
`![caption](media:<id>)` line that renders as a normal image, scoped to the same private/public
rule as the document itself. Allowed types: PNG, JPEG, WebP, GIF, MP4 (H.264) and WebM. Limits:
15MB per image, 100MB per video.

Two blocks make a set of media more than a single inline picture:

**Gallery** — a grid of images with a tap-to-enlarge viewer (swipe on a phone, arrow keys and
Escape on a keyboard). Each line is a normal image; its alt text becomes the caption:

````markdown
:::gallery
![Awards wall, 2024](media:abc1234567)
![Founder photo at launch](media:def1234567)
:::
````

**Video** — a real `<video>` player with controls, a poster frame and inline playback on a
phone. The first line is the `media:<id>` an upload step printed you; an optional second line is
a caption shown underneath. Add `autoplay` to loop a short clip muted — like every other block's
motion, a reader's reduced-motion setting or their Motion switch being off always disables it (autoplay
only runs while the video is on screen and pauses when you scroll past). `autoplay poster=<media id>` also
shows a still image before play, for readers who never autoplay:

````markdown
:::video
media:abc1234567
The restyle, before and after.
:::
````

**Motion** — an animated explainer that plays in the reader's own browser: no video file, nothing to
upload. `:::motion` takes a template (`flow`, `compare`, `timeline`, `architecture` or `metaphor`), an
optional `caption="..."` and a few lines of data (YAML or JSON; `flow` can also be a Mermaid flowchart).
It takes the page's colours and fonts, switches with the skin and dark mode, is laid out for a phone,
plays muted while it is on screen, and shows the finished frame instead when Motion is off or reduced
motion is requested. See [/motion.md](/motion.md) for every template's data:

````markdown
:::motion compare caption="Caching cuts the cost of a request by 81%."
title: Cost per request
prefix: "$"
items:
  - {label: Uncached, value: 0.32}
  - {label: Cached, value: 0.06}
:::
````

### Explanatory images: real things, diagrams, and metaphors

An agent writing a document first decides whether it's showing something REAL (a company, a
product, a page, a job post, a chart someone actually published) or an IDEA. A real thing gets a
screenshot or the company's own logo, captioned with the source and the capture date; an idea
gets a diagram or a generated metaphor illustration. **No stock photos** (no Unsplash etc.) — a
stock photo is generic and never actually about your document.

- **A screenshot**, for a real page: the writing agent runs `mdshare-cli screenshot <url>
  [--selector CSS] [--highlight "CSS or text"] [--width 1280|390] [--full] [--doc ID]`. It
  dismisses common cookie banners on a best-effort basis, can draw a highlight box around an
  element or matched text and crop to one element, and prints the snippet plus a caption line
  with the source URL and the capture date.
- **A company logo**, for a real company/product: `mdshare-cli logo <domain>` fetches the
  logo straight from that company's own site (its apple-touch-icon, `<link rel="icon">`, an
  `og:image` fallback, or an SVG logo in the page header) — no third-party logo API, no signup.
- **A diagram**, when the picture must be ACCURATE — a process, an architecture, a before/after
  number. The writing agent generates this itself as an SVG with real text in it, then embeds it
  directly as `![a short description](data:image/svg+xml;base64,<...>)`. No upload step, stays a
  crisp vector at any zoom, and it is free to make.
- **A metaphor illustration**, when the picture should give you a FEELING for an abstract idea —
  "what does this concept feel like in an everyday scene?" This is generated by an image model
  (one consistent hand-picked style across the whole site, so every illustration looks like the
  same illustrator drew it) — your writing agent asks mdshare for it (the `generate_image` tool, or
  `mdshare-cli image "<scene>"`): the server draws and stores the picture, so nothing has to be
  installed or paid for on the agent's side. It defaults to the **ink** style -- Anthropic-style
  hand-drawn line + one warm accent, Riley's picked default -- but `oil` or `paper` still work when
  one of those fits better. Every account gets 50 free images a month (the owner is unlimited);
  asking for the same picture twice is free. It never has words or numbers drawn inside it — image
  models render text, especially Chinese, as garbled nonsense. Whatever the image is explaining is
  written in the prose around it instead: a one-sentence caption naming the idea, plus real alt
  text describing what's shown.

- **An animated explainer (`:::motion`, the default way)**, only where the point is change over time — a
  request travelling through services, a process step by step, a number growing, events in order. The
  writing agent adds `:::motion flow` (or `compare`, `timeline`, `architecture`, `metaphor`) with a few
  lines of data and a caption, in plain Markdown; **your** browser plays it, muted, in the colours and fonts of
  the page you are reading (any skin, light or dark, laid out for your screen), pauses it when it scrolls
  out of view, and shows the finished picture instead when Motion is off or your device asks for reduced
  motion. There is no video file to upload or download. A document gets at most one or two; a single
  state (a chart, a comparison you read at a glance, a feeling) stays an image. If the data is wrong you
  see a readable note and the data, never a blank box. Full reference: [/motion.md](/motion.md).
- **An explainer video file**, only when someone needs an MP4 to share elsewhere (the default for
  anything inside a document is `:::motion` above), and only where the point is change over time — a request travelling through
  services, a process step by step, a number growing, events in order. The writing agent runs
  `mdshare-cli video <flow|compare|timeline|architecture|metaphor>` with a template and some data
  (it never writes animation code): for example `mdshare-cli video flow --from diagram.mmd` walks a
  Mermaid flowchart, lighting each step with a caption. It renders a 10–30 second muted clip on its own
  machine, in the colours and fonts of the page's look (the press shell by default, or the document's own skin), uploads it and pastes a `:::video` block.
  A document gets at most one or two; a single state (a chart, a comparison you read at a glance, a
  feeling) stays an image. The clip is baked — a reader who switches skin does not get a re-coloured
  video — so it always carries a caption saying the point in words.

Every document should carry at least one image of some kind; publishing without one shows a
soft reminder, never a block. How many is "enough" depends on the kind of document — a quick
status update needs one cover-ish image, a longer explainer wants one per major idea (up to
about four), and a decision memo wants a diagram of the options alongside its cover.

## Looks: press (default) and classic

Every page opens in the **press** look by default: the document as a book (a 3D jacket over a painting, the text beside it on desktop, the book above the text on a phone) with mono `[ BRACKET ]` labels. Without WebGL, or with reduced motion, the book is a flat jacket; nothing else changes. To pick another look, open **Aa → Style**: **Press**, **Classic** (the previous default look), or any skin (Research, Editorial, Studio …). The choice is saved on this device. A document can choose for every reader with `shell: classic` (or `shell: press`) in its page settings; a document that sets `skin:` keeps that skin, on the classic look. A link can carry `?shell=classic` or `?shell=press`. The local export (`npx mdshare render`) uses the classic look.

## Page settings

An optional block at the very top sets the accent color, turns off the contents sidebar, uses a wider page, or picks a skin.

```markdown
---
accent: teal
toc: false
layout: wide
skin: editorial
shell: classic
---
# My document
```

`accent` is one of `terracotta` (default), `amber`, `teal` or `indigo`. `toc` is `true` or `false`; `layout` is `standard` or `wide`; `tables` is `auto` (default), `table`, `cards` or `compact`. `skin` is `warm` (default), `studio` (a bold product-launch page: hero band, full-bleed sections, a bento stat/card grid, indigo/coral), `editorial` (a magazine cover spread: huge display serif, a kicker, a standfirst deck, a drop cap, a numbered rail, pull-quotes that break out of the column), `terminal` (a tmux/TUI look: a status bar, `#`/`##` heading prefixes, bordered panes, monospace, dark by default), or `research` (a close copy of an Anthropic research post: sans headings, a serif body, a quiet left contents rail, a small Published/Author/Category metadata table under the title, almost no colour) — the words on the page never change, only the look and the surrounding chrome; a reader can also pick a skin for every document they read, in the Aa menu, which overrides this setting on their device. There are also five more built-in skins (`notion`, `digest`, `origin`, `linear`, `raft`) and any one-sentence custom skin a reader saves through Restyle — see `get_style_contract` for the current full list. `motion` is `lively` (default) or `calm` (a quieter choreography for the scrollytelling/stat/before-after blocks above — no sticky-pin travel or staggered entrance, just a simple fade/count); the Aa menu's "Motion style" row (Auto/Calm/Lively) overrides this per device, and the Motion on/off switch just above it — or your OS's reduced-motion setting — always wins over both. Unknown keys or values are ignored as plain text, so an ordinary document that starts with a horizontal rule is never affected.

A signed-in reader can also tap the ✨ **Restyle** pill (bottom-right on a document, or the Aa menu's "Restyle…" link, or the `S` key) to live-preview every skin — arrow keys or a swipe flip through them with a visible morph, "Use this" keeps the choice — and to describe a feeling in one sentence ("GTA 6 neon sunset", "quiet, like a Kinfolk magazine") and get a one-off generated skin with its own colours, fonts and backdrop, saved to "My skins" for next time.

## Tables, code and diagrams

| Feature | Plain Markdown | mdshare |
|---|---|---|
| Tables | ✅ yes | ✅ yes, tinted |
| Callouts | ⚠️ GitHub only | ✅ yes |
| Number cards | ❌ no | ✅ yes |
| Load time (ms) | 120 | 135 |

```mermaid
flowchart LR
  A[Write] --> B[Share privately] --> C[Publish and keep]
```

Diagrams sit inside the document like a table: use one when a process, a flow between parts, an order of events or a plan is easier to see than to read. They take the page's colours (light and dark), scroll sideways inside their frame on a phone instead of shrinking to unreadable, and the **⤢** button opens a full-screen view. A diagram that can't be drawn shows its source with a note instead of an error picture.

```mermaid
sequenceDiagram
  participant You
  participant Agent
  You->>Agent: Select a sentence, tap "Example"
  Agent->>Agent: Revise only that passage
  Agent-->>You: New version + link
```

Keep each diagram to one idea and about a dozen boxes, and keep labels short; put the explanation in the text around it. Labels with punctuation need quotes: `A["Score (0-1)"]`.

### Diagrams follow the skin

You write the diagram once and the reader's skin styles it. Fonts, colours, line weight, corner radius, a card or a transparent background, and the drawing style all come from the skin's design tokens, in light and dark. Press draws on the paper with hairlines and small mono `[ bracket ]` labels, Research is near-monochrome Inter, Terminal is mono, and ink-like skins such as Raft draw by hand. The classic look (base `warm`) is unchanged, and the press shell uses the Press recipe. That motion (draw-on, highlight, `%% flow: on`) applies under every skin and the press shell, not under the classic look (base `warm`); `%% look:` works everywhere. Don't put colours, fonts or `%%{init}%%` themes in a diagram to match a skin; they break in dark mode and in other skins.

A diagram also draws itself on when it scrolls into view (about a second), lights up the path through a flowchart node when you hover or tap it, and pauses off screen. The Motion setting (calm, lively or off) and your system's reduced-motion setting are respected: with motion off you see the finished diagram at once.

Two optional hints go on the first lines of a diagram, as Mermaid comments. `%% look: hand` (or `classic`, `neo`) picks the drawing style for that one diagram; an unknown value is ignored. `%% flow: on` adds small dots travelling along a flowchart's edges to show data flow.

````markdown
```mermaid
%% look: hand
%% flow: on
flowchart LR
  A[Write] --> B[Share] --> C[Read]
```
````

## Charts

Charts are mermaid blocks too. They are drawn in the page's colours (light, dark and paper) and at the width of the screen, so their labels stay readable on a phone; Chinese labels work. Pick the chart for the question the reader has:

- **Bar or line** (`xychart-beta`): how a number changes over time, or compares across a few groups. Quote the axis labels and start the y-axis at 0 for bars.
- **Pie**: how one whole splits into 2–6 parts. For more parts, or to compare them exactly, use bars.
- **Quadrant** (`quadrantChart`): a handful of options placed on two scales, such as effort and impact.
- **Mindmap**: a topic and its parts, two or three levels deep.
- **Timeline**: what happens when: dates or phases, each with one or two short events.

### Bar and line

````markdown
```mermaid
xychart-beta
  title "Weekly readers"
  x-axis ["W1", "W2", "W3", "W4"]
  y-axis "Readers" 0 --> 500
  bar [120, 210, 340, 420]
  line [100, 190, 300, 390]
```
````

```mermaid
xychart-beta
  title "Weekly readers"
  x-axis ["W1", "W2", "W3", "W4"]
  y-axis "Readers" 0 --> 500
  bar [120, 210, 340, 420]
  line [100, 190, 300, 390]
```

### Pie

````markdown
```mermaid
pie title Where the week went
  "Reading" : 45
  "Writing" : 30
  "Review" : 25
```
````

```mermaid
pie title Where the week went
  "Reading" : 45
  "Writing" : 30
  "Review" : 25
```

### Quadrant

````markdown
```mermaid
quadrantChart
  title Effort and impact
  x-axis Low effort --> High effort
  y-axis Low impact --> High impact
  quadrant-1 Plan it
  quadrant-2 Do it first
  quadrant-3 Skip it
  quadrant-4 Hand it off
  Glossary: [0.3, 0.8]
  Charts: [0.7, 0.75]
  Dark mode: [0.25, 0.3]
```
````

```mermaid
quadrantChart
  title Effort and impact
  x-axis Low effort --> High effort
  y-axis Low impact --> High impact
  quadrant-1 Plan it
  quadrant-2 Do it first
  quadrant-3 Skip it
  quadrant-4 Hand it off
  Glossary: [0.3, 0.8]
  Charts: [0.7, 0.75]
  Dark mode: [0.25, 0.3]
```

`quadrant-1` is the top right, then counter-clockwise: 2 top left, 3 bottom left, 4 bottom right. Coordinates go from 0 to 1.

### Mindmap

````markdown
```mermaid
mindmap
  root((Reading))
    Formatting
      Summary card
      Step cards
    Charts
      Bars
      Pie
```
````

```mermaid
mindmap
  root((Reading))
    Formatting
      Summary card
      Step cards
    Charts
      Bars
      Pie
```

Indentation makes the levels.

### Timeline

````markdown
```mermaid
timeline
  title Release plan
  section November
    Beta : 50 readers
  section December
    Launch : Public site : Pricing page
```
````

```mermaid
timeline
  title Release plan
  section November
    Beta : 50 readers
  section December
    Launch : Public site : Pricing page
```

A wide mindmap or timeline keeps its size on a phone and scrolls sideways inside its frame; **⤢** shows it full screen.

## Glossary and recap

Two sections are formatted by their title, so a document that explains new words or ends with a summary needs no extra syntax.

A **glossary** is a section titled exactly `术语`, `术语表`, `名词解释`, `关键术语`, `Glossary`, `Terms` or `Key terms`, holding a bullet list where every item is `- **Term**: definition` (or `：`). It renders as a card, and the first time each term appears in the text it gets a dotted underline: hover, tap or focus it to read the definition, with a link to the whole glossary. Names in one bold label are matched separately, so `**TTS, Text-to-Speech（文本转语音）**` underlines whichever of the three the text uses first.

A **recap** is the last `##` section, titled exactly `要点回顾`, `记住这几点`, `记住这三点`, `关键要点`, `Key takeaways`, `Takeaways`, `Recap` or `What to remember`. Two to four short bullets work best. It renders as a card that answers the summary at the top. A last section called Summary, Conclusion or 总结 stays an ordinary section.

```markdown
## Glossary

- **SLO**: service-level objective, the target the system must meet.
- **p99**: the latency 99% of requests stay under.

## Key takeaways

- Measure p99, not the mean.
- Change one thing at a time.
```

## Tables

Plain Markdown tables need nothing extra. The reader measures every table:
- short columns stay on one line, and no column gets squeezed below a readable width;
- a wide table grows into the free space beside the text;
- a very wide one scrolls inside itself, with the first column fixed.

On a phone, tables with a lot of text turn into cards.

Readers can switch any table between **Table** and **Cards**, open it full screen with **Expand**, or **Copy** it into a spreadsheet. Aa → Tables sets the default for every document.

To choose the view yourself, wrap one table in `:::table` with any of `cards`, `table`, `wide` or `compact`. Any other words become the table's caption:

```markdown
:::table cards 训练方式速查
| 方式 | 数据要求 | 成本 |
| --- | --- | --- |
| 微调 | 几百到几千条示范 | 中 |
:::
```

Or set it for the whole document with `tables: cards` (or `table`, `compact`, `auto`) in the page settings block.

## Connect from Grok Bot / Muse / Claude.ai / ChatGPT

Assistants that live in a chat app can't install anything. mdshare is also a remote MCP server for
them: add a **custom connector** in the assistant and **paste this URL**:

```
https://mdshare-rileylins-projects.vercel.app/mcp
```

Sign in the way the assistant offers. OAuth (Claude.ai, ChatGPT, Muse) opens an mdshare page where you
sign in, pick what the assistant may do and press Allow; revoke it any time in Settings → API tokens
(*connected app*). A header-based connector (Grok Bot) uses `Authorization: Bearer <your-token>` with a
token from the same Settings page. The assistant then publishes Markdown to mdshare like any other agent;
the pages it makes are private until you share them. Full steps: [/agents](/agents).
Claude Code can use the same URL: `claude mcp add --transport http mdshare https://mdshare-rileylins-projects.vercel.app/mcp --header "Authorization: Bearer <your-token>"` (fill in your own token; never paste it into a chat).

## For agents

Publish with `POST /api/share` and a JSON body `{"markdown": "...", "keep": true}`. Send `Authorization: Bearer <token>` to publish as yourself; `keep` is honoured for tokens and the owner. The plain-text version of this guide, written for models, is at [/llms.txt](/llms.txt).

Agents read a document by fetching its `/v/<id>` link with `Authorization: Bearer <token>`: they get the Markdown instead of the page, under the same rules as `/raw/<id>`. Full-text search is `GET /api/doc?action=search&q=<text>` (titles and bodies, Chinese too) with a `documents:read` token; the Library search box uses the same search. When a request is refused, the answer says how to authenticate (send the token as `Authorization: Bearer`, not `x-api-key`). After you create a token in Settings, copy the agent block shown with it: it has this site's address, the token, and ready-made whoami, read, search and publish commands.

The create response includes `checks`: a list of problems the page will show (an unclosed code block or `:::` block, a table row with extra cells, a mermaid block that won't draw, a local file link). Fix them and publish again with `"parent": "<old id>"`; the old page then points readers to the new version, and the new one has **What changed**.

## Chinese and English versions, and collections

Publish the same text in both languages and link them: send `"lang": "zh"` and `"translation_of": "<id of the English page>"` (or `mdshare-cli create paste zh.md --translation-of <id>`). Both pages then get a small **中文 / English** switch above the title. A reader sees it only when the other page is public too, so a private translation is never revealed. You can link any two of your documents; an agent's token can only link documents that token published itself.

Group a series with `"collection": "glm-study"` (lowercase letters, digits and hyphens). Your collections are listed at [/c](/c), and each one at `/c/<slug>` is a table of contents only you can open: one row per document with its date, ⭐ Kept and whether you have read it. Older versions are hidden (each row links the newest version), and a Chinese/English pair is one row with both links. New versions and translations stay in the collection by themselves. In the Library, the collection chips above the list filter to one collection. To file an existing document, use `POST /api/doc?action=collection` or `mdshare-cli collection <id> <slug>`.

## Reading and feedback

When you (the owner) read a document, mdshare notes that you opened it and how far you got. Nobody else's reading is recorded.

Select any text in a document and a row of emoji quick-label chips appears — 🙋 用问的, 🧭 先说结论, 📊 要有来源, 🔬 举个例子, 🔍 核实一下, ❓ 没看懂, ❌ 这里不对, ➕ 展开讲, 📏 太长了, 🎯 跑题了, ⚖️ 说清取舍, 👍 这个好 (digit keys 1-9, 0 pick the first ten on a keyboard) — plus "…" for a free-text note. Tap one and the passage you selected is highlighted in that label's colour (it stays highlighted after you reload the page) and your choice goes to the agent that wrote the document, along with a short instruction for what to do about it. At the end of the document, a verdict bar lets you say 可以 / 可以但… / 不行 for the whole thing — but only on a document that actually asked for a decision (`ask: decide`, or one with a `:::verdict` marker in it, see **Document endings** below); every other document ends with its own question(s) instead. The **Feedback** button at the bottom left lists everything you sent (with a quick emoji tally, e.g. 🙋×2 📊×1) and links each item to the version that fixed it.

Every answer, verdict and note shows its own receipt, right where you gave it (under the card, under the verdict bar, or in the Feedback panel for a quote-less note): **已发送** once it's sent, then **"&lt;agent&gt; 收到了 · &lt;time&gt;"** once the agent picks it up, then **"&lt;agent&gt;：&lt;reply&gt;"** (with a link to the new version, when there is one) once it's answered — all without reloading the page. If nothing's been picked up after 5 minutes the receipt says **"还没接到 · 已等 N 分钟"** so silence is never ambiguous (this is only informational — mdshare keeps checking in the background). Once anything on a document has a reply, the **Feedback** pill picks up a **回复 N** count and the panel lists every reply, newest first, with a tap back to where it was given.

When the agent finishes, a toast at the bottom says so and stays until you tap it or close it: **"Kit 改好了 · 看新版 →"** when there is a new version, **"Kit 回复了 · 查看"** for a reply only (it comes back on this device for a day until you close or open it). If you are still on the page when the fix lands, it counts down **"3 秒后跳到新版 · 取消"** and then opens the new version, so Back returns you here. It never moves the page while you are typing, selecting text or holding unsent feedback, and a background tab waits until you come back to it. The new version opens on the first block that changed in the section you commented on and highlights it briefly. A reply to a note, or to text you selected across table cells, shows right after that table, list or paragraph.

The same selection also shows a second row, **Explain here**: 举个例子 / 换个说法 / 展开讲 / 问一句
(your own question). Tap one and a card appears under the passage within a few seconds —
written on the spot by the page's own model, grounded in the surrounding section and your
approved writing/communication rules, with no tools and no browsing. The card stays there after
you reload, and follows the passage across new versions (it moves into a 旧卡片 “old cards”
list if the passage is ever removed). Vote 有用/不对, ask for 再具体点 (regenerate, keeping the
previous answer one step back — 撤销 undoes the most recent regenerate), hand it to the writing agent to verify (让 Kit 核实, which
updates the same card and tags it “Kit 核实过”) or fold it into the body (写进正文, which does
publish a new version — the only path here that does). Each card defaults to visible to you only;
toggle 公开/仅自己 to let a public document's readers see that one card. This is separate from
“Kit 改原文” (the quick-label chips above): that always asks for a new version; Explain here
never does on its own.

Setting up an agent to publish here, read this feedback back and revise? See [/agents](/agents).

## Question cards

An agent can embed a question for you to answer in place, instead of asking in chat. Write a
`:::question` block (`:::question-multi` lets you pick more than one; `:::question-text` is free
text — also what you get from any block with no choices at all):

```markdown
:::question
Which cache should we add?

Both keep hot pages off the database. Redis needs its own process; SQLite is one file.

- [ ] Redis — fast, battle-tested
  Pros: proven at scale
  Cons: another service to run
- [ ] SQLite — simplest, in-process
  Pros: zero ops
  Cons: weaker under heavy writes

Recommended: SQLite — simplest
:::
```

:::question
Which cache should we add?

Both keep hot pages off the database. Redis needs its own process; SQLite is one file.

- [ ] Redis — fast, battle-tested
  Pros: proven at scale
  Cons: another service to run
- [ ] SQLite — simplest, in-process
  Pros: zero ops
  Cons: weaker under heavy writes

Recommended: SQLite — simplest
:::

Tap a choice to answer (only you, the document's owner, can — a reader or a signed-out visitor
sees the same card with no tap controls and no answer). The header counts how many of the
document's questions you've answered; Pros/Cons tucks under a **Trade-offs** disclosure. The
grammar is a compatible subset of [Plannotator](https://github.com/backnotprop/plannotator)'s
`:::question` syntax (same choices, same `Recommended:` line, the same stable question key), so a
document an agent wrote for Plannotator's own Inbox already renders as cards here too. A block
that doesn't parse (no question line at all) just shows as an ordinary callout — nothing breaks.
An optional `Intent: <word>` line inside the block (decision / improve / understanding / depth /
rating / other) tags the card for later aggregation — you never see it on the card itself, and
it's never read as an instruction, only ever one of those six words.

## Document endings

An agent doesn't have to end every document with the 可以/可以但…/不行 verdict bar — most
documents are explainers or research, not approval requests. The writing agent can declare what
a document actually wants from you with a frontmatter line, `ask: <word>`, shown faintly at the
very end of the page ("这篇想要你…"/"This wants: …"):

- `ask: decide` — the classic verdict bar (可以 / 可以但… / 不行).
- `ask: review` (the default, when `ask` is left out entirely) — quick feedback chips (太长了 /
  没讲清 / 缺例子 / 方向不对) plus a free-text "what would you change?" box.
- `ask: learn` — a one-tap comprehension check (看懂了 / 有一段没懂 / 想深入讲哪块) plus a free-text
  "ask a question" box.
- `ask: fyi` — one single-choice "收到" acknowledgement.
- anything else of the agent's own choosing shows that word in the faint note, with the `review`
  widget underneath (unless the agent also wrote its own `:::question` card — see below).

If the document already has its own `:::question`/`:::question-multi`/`:::question-text` card
anywhere in it, you get exactly those, never a built-in one added on top — writing your own card
is always the more specific, preferred way to ask for something.

The verdict bar itself (可以/可以但…/不行) shows only for `ask: decide`, or when the document
contains a bare `:::verdict` line on its own (no body, nothing after it — it never shows up as
text in the document, even inside an example). That's independent of whatever other cards the
document has: a `decide` document, or one with a `:::verdict` marker, can still ask its own
`:::question`s alongside the bar. And if you already recorded a verdict on an older document (one
published before any of this existed), the bar stays visible and editable for it too, whatever
`ask` says.
