# Question cards 测试文档

这是一篇用来测试问题卡片（question cards）的示例文档。下面是三种问题块。

:::question
Where should losing conflict versions be kept?

When two devices edit one note offline, the later save wins and the other is lost. Local storage keeps it with no server work.

- [ ] Nowhere — silent loss, as today
- [ ] Local only, purged after 30 days — cheap
- [ ] Server-side per user — survives reinstall, needs a retention policy

Recommended: Local only, purged after 30 days
:::

## 第二个问题（多选）

:::question-multi
Which integrations should ship first?

- [ ] Pagefind — static, no server
  Pros: fast; no hosting cost
  Cons: no fuzzy search
- [ ] Algolia — hosted, paid
  Pros: great relevance
  Cons: monthly cost
- [ ] Custom index — most control

Recommended: Pagefind and Algolia
:::

## 第三个问题（简答）

:::question-text
What should the free plan include?

Open-ended — no wrong answer.
:::

## 一个格式不对的块（应当退化为普通 callout）

:::question

:::

这行之后的内容应该照常显示。
