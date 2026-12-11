# `:::motion`: animated explainers written as Markdown

The reader's browser plays them. No video file, nothing to install, upload or render on your machine. `mdshare-cli video` (a local MP4) stays available only for the case where you need a real MP4 to share somewhere else.

## When to use it

Only where the point is **change over time**: a request travelling through services, a process step by step, a number growing, events in order. A single state (a chart, a comparison you read at a glance, a feeling) stays an image or a diagram. At most 1-2 per document, usually right after the paragraph that introduces the flow, never as the cover. Always give a caption that states the point in words; it is real text under the player and the block's accessible name, and it is what a reader sees when the animation cannot run.

## Syntax

```
:::motion <flow|compare|timeline|architecture|metaphor> caption="the point in one sentence"
<data: YAML or JSON, or a Mermaid flowchart for flow>
:::
```

- The caption can also be the text after a final line that is only `---` (inline Markdown works there).
- The data uses the same shapes as `mdshare-cli video --data`. YAML is a small subset: `key: value`, nested maps, `- ` lists, one-line `[a, b]` / `{a: 1}`, `|` blocks, `#` comment lines. A body that starts with `{` or `[` is read as JSON.
- Limits: 8,000 characters of data; flow up to 24 nodes, compare 2-6 items, timeline 2-8 events, architecture up to 12 nodes and 16 flows, metaphor 1-6 captions. A graph with too many or too wide nodes to stay readable on a phone shows the fallback (split it).
- Close the block with a line that is only `:::`.

## The five templates

**flow**: a Mermaid flowchart walked node by node, one caption per step. Write the flowchart as the body, or reuse the document's own diagram with `:::motion flow from=mermaid` (the first ```mermaid block; `from=mermaid:2` is the second) and an empty body. Mermaid hints: `%% title: Cache flow`, `%% caption: B = A cache hit skips the model`.

```
:::motion flow caption="A cache hit skips the model call."
flowchart LR
  A[Request] --> B{Cache hit?}
  B -->|yes| C[Return cached answer]
  B -->|no| D[Call the model] --> C
:::
```

Or as data: `nodes: [{id, label, shape?, caption?}]`, `edges: [{from, to, label?, dotted?}]`, optional `title`, `direction`, `captions: {nodeId: text}`, `outro`.

**compare**: bars grow with a count-up number; two items also get a delta pill.

```
:::motion compare caption="Caching cuts the cost of a request by 81%."
title: Cost per request
prefix: "$"
items:
  - {label: Uncached, value: 0.32}
  - {label: Cached, value: 0.06, highlight: true}
:::
```

Keys: `items: [{label, value, note?, highlight?}]`, `prefix`, `suffix`, `decimals`, `title`, `source`, `better: higher|lower`, `delta: false`.

**timeline**: events appear one after another along a line.

```
:::motion timeline caption="Three releases in six weeks."
events:
  - {when: Oct 3, title: Beta opens, detail: Beta opens to ten teams}
  - {when: Nov 1, title: Skins land}
  - {when: Dec 9, title: Press shell}
:::
```

**architecture**: request and reply packets move between service boxes.

```
:::motion architecture caption="The request reaches the database only on a cache miss."
nodes:
  - {id: app, label: App}
  - {id: api, label: API}
  - {id: db, label: Database, kind: db}
flows:
  - {from: app, to: api, label: GET}
  - {from: api, to: db, label: query}
  - {from: db, to: api, label: rows, reply: true}
:::
```

Keys: `nodes: [{id, label, kind?: db}]`, `flows: [{from, to, label?, caption?, reply?}]`, `title`, `direction`.

**metaphor**: a slow zoom over an image you already uploaded (for example from `mdshare-cli image`), with captions fading in one after another. Only `media:<id>` images work here, never a file path or a URL.

```
:::motion metaphor caption="Compaction feels like packing a suitcase."
image: media:abc1234567
captions:
  - Everything you own is on the bed.
  - You keep only what you will use.
:::
```

## What the reader gets

- The page's own colours, fonts and corner radius (the press shell by default, any classic skin, light and dark); it restyles when the reader switches skin or theme. Chinese text uses the site's self-hosted CJK fonts.
- A layout built for the reader's real screen width: real-size text on a phone, not a shrunken 16:9 frame.
- Plays muted once when it is at least a third visible, pauses when scrolled away, and a **Play / Replay** button (or a tap on the animation) plays it again. The buttons work from the keyboard.
- Reduced motion (the OS setting), the reader's Motion switch off, or `motion: off` in the document: the finished frame, nothing animating.
- Without JavaScript (and in a very old browser): the caption and the data as readable text.
- Bad data: a note saying what is wrong plus the data, under the caption, and a warning in the publish receipt (`checks`, rule `motion-data`). It never renders as a blank box.

## Offline export

`npx mdshare render` includes the player only for a document that contains a `:::motion` block (about 200 KB gzipped, inlined like Mermaid); a document without one is unchanged. An exported `metaphor` block needs the uploaded image, which is only reachable on mdshare itself.

## Licence note

The player is Remotion's (`@remotion/player`), free for individuals and companies up to three people. See `projects/mdshare/motion-block-2026-12-10/REPORT.md` before the company grows.
