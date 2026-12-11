# 动画排版检查

用来检查每个动画块：文字不重叠、不被截断，连线不穿过方框，缺图时给出平静的说明。

:::motion flow caption="命中缓存时，请求跳过模型调用，直接返回结果。"
%% title: 缓存怎样跳过重新计算
flowchart LR
  A[用户请求] --> B{命中缓存?}
  B -->|是| C[直接返回]
  B -->|否| D[调用模型] --> E[(写入缓存)] --> C
:::

:::motion compare caption="缓存命中把单次请求成本从 $0.32 降到 $0.06（−81%）。"
title: 一次请求的成本 · Cost per request
prefix: "$"
items:
  - {label: 没命中缓存 Uncached, value: 0.32}
  - {label: 命中缓存 Cached, value: 0.06}
:::

:::motion timeline caption="从发现账单问题到成本降到六分钱，一共三周。"
title: 缓存功能上线之路
events:
  - {when: 11月3日, title: 发现账单飙升, detail: 每次调用都重新计算，账单一周翻了三倍。}
  - {when: 11月10日, title: 加提示词缓存, detail: 把不变的前缀缓存起来。}
  - {when: 11月18日, title: 命中率 78%, detail: 上线一周后，七成请求命中缓存。}
  - {when: 12月2日, title: 成本降到 $0.06, detail: 单次请求成本从 $0.32 降到 $0.06。}
:::

:::motion architecture caption="请求先查缓存；没命中才去调用模型，再把答案带回浏览器。"
title: A request, end to end
nodes:
  - {id: u, label: Browser}
  - {id: api, label: API 网关}
  - {id: cache, label: Cache}
  - {id: llm, label: Model}
flows:
  - {from: u, to: api, label: POST /ask}
  - {from: api, to: cache, label: lookup}
  - {from: cache, to: api, label: miss, reply: true}
  - {from: api, to: llm, label: prompt}
  - {from: llm, to: api, label: answer, reply: true}
  - {from: api, to: u, label: "200", reply: true}
:::

:::motion flow caption="评审流程里有一条回退的线，还有一条跳过一层的线。"
flowchart TD
  A[起草文档] --> B[同行评审]
  B -->|需要修改| A
  B -->|通过| C[发布]
  A -->|紧急，直接发布| C
:::

:::motion timeline caption="八个事件，标题很长，要在卡片里完整换行。"
title: Eight events with some rather long titles that need to wrap
events:
  - {when: 2026年11月3日, title: 发现账单飙升并且开始调查原因，怀疑是重复计算}
  - {when: Nov 10, title: Add prompt caching for the shared prefix of every request in production}
  - {when: Nov 12, title: Short}
  - {when: Nov 14, title: 命中率达到 78%}
  - {when: Nov 18, title: Another medium length event title}
  - {when: Nov 20, title: 上线灰度}
  - {when: Nov 25, title: 全量}
  - {when: Dec 2, title: 成本降到 $0.06，比之前便宜了百分之八十一}
:::

:::motion compare caption="五个条形，标签有长有短。"
title: Five bars, long labels
items:
  - {label: 第一个很长很长的标签 First long label, value: 12, note: 备注：这是一个很长的备注文字}
  - {label: Second, value: 30}
  - {label: 第三, value: 7}
  - {label: Fourth label that is quite long indeed, value: 22}
  - {label: 第五, value: 3}
:::

:::motion metaphor caption="图片缺失时，只给一段平静的说明和文字。"
title: 一张不存在的图
image: media:imgMISSING1
captions:
  - 这张图片不存在。
  - 文字仍然可以阅读。
:::
