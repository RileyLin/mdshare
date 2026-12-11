# Motion block fixture

An intro paragraph so the page has real text before the first animation. The animations below are written as Markdown only; the reader's browser plays them.

:::motion flow caption="A cache hit skips the model call and returns at once."
flowchart LR
  A[Request] --> B{Cache hit?}
  B -->|yes| C[Return cached answer]
  B -->|no| D[Call the model] --> C
:::

Between the first and the second block there is a paragraph of ordinary prose, to keep the blocks apart on the page.

:::motion compare caption="Caching cuts the cost of a request by 81%."
title: Cost per request
prefix: "$"
items:
  - {label: Uncached, value: 0.32}
  - {label: Cached, value: 0.06}
:::

More prose between the blocks, so each one can be scrolled to separately.

:::motion timeline caption="Three releases in six weeks."
title: Release history
events:
  - {when: Oct 3, title: Beta opens, detail: Beta opens to ten teams}
  - {when: Nov 1, title: Skins land, detail: Skins and dark mode ship}
  - {when: Dec 9, title: Press shell, detail: The press shell becomes the default}
:::

A paragraph in Chinese keeps the CJK fonts in play: 缓存命中时，请求跳过模型调用，直接返回结果。

:::motion architecture caption="The request reaches the database only on a cache miss."
title: Request path
nodes:
  - {id: app, label: App}
  - {id: api, label: API}
  - {id: db, label: Database, kind: db}
flows:
  - {from: app, to: api, label: GET}
  - {from: api, to: db, label: query}
  - {from: db, to: api, label: rows, reply: true}
  - {from: api, to: app, label: 200, reply: true}
:::

:::motion metaphor caption="Compaction feels like packing a suitcase."
image: media:imgMOT0001
captions:
  - Everything you own is on the bed.
  - You keep only what you will use.
:::

:::motion compare caption="Bad data shows this note instead of a blank box."
items: nope
:::

The end.
