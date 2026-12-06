---
ask: decide
---
<!-- `ask: decide` (dynamic document endings, 2026-12-06): this fixture's own verdict-bar
     assertions (submit-flow, dock-layout) need the bar, which is opt-in now; it ALSO keeps its
     own 3 :::question cards below, which is itself a real-world proof that `ask: decide` can
     coexist with an agent's own cards (the bar is independent of whether cards exist). -->
# Submit flow 测试文档

这是一篇用来测试提交流程（submit flow）的示例文档。SUBMITMARK 这一段话用来测试快速标签草稿。

下面这几段只是用来把文档撑高一些，这样页面在桌面视口下也会自然滚动，固定在屏幕角落的小圆点（反馈、全部接受推荐、提交栏）就不会和问题卡片的按钮重叠在一起。这是一份示例性的说明文字，没有特别的内容，纯粹是用来填充空间、让文档的高度超过一屏。继续往下读，很快就会看到真正的问题卡片。

再来一段同样的填充文字：这篇文档的目的是验证提交（submit）流程本身，包括草稿状态、接受推荐、全部接受推荐，以及标注面板的编辑、删除和点击跳转。为了让这些固定定位的控件不互相遮挡，这里再加一些文字把文档撑得更高一点。

第三段填充文字，继续增加文档高度：标注面板会在桌面宽屏上变成右侧的一整栏，在手机宽度上变成从底部弹出的半屏表单，在中间宽度上还是原来的小悬浮框。每一种形态都应该能正常打开、编辑、删除和关闭。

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

## 第三个问题（简答，无推荐）

:::question-text
What should the free plan include?

Open-ended — no wrong answer, and no Recommended: line either.
:::

这行之后的内容应该照常显示。再加几段填充文字，确保页面高度在所有宽度下都明显超过一屏，滚动到底部时验证栏的三个按钮不会被任何悬浮控件遮住。

第四段填充文字：继续撑高文档。第五段填充文字：继续撑高文档。第六段填充文字：继续撑高文档。第七段填充文字：继续撑高文档。

第八段填充文字：继续撑高文档。第九段填充文字：继续撑高文档。第十段填充文字：继续撑高文档。第十一段填充文字：继续撑高文档。
