---
ask: review
---

# 排版检查样例：长串、嵌套列表和宽表格 A very long mixed-language title，含有 English words、数字 12345 与（括号）

*这是一份合成的检查用文档，**只用来在手机宽度上验证排版**，以及**不会撑破页面**。文中的名字、网址和变量全是虚构的。*

---

## 一、读的人在哪块屏幕上

设想一位读者在手机上打开本页。页面里有一条很长的网址 https://docs.example.test/guides/migration/from-other-providers/step-by-step/with-a-very-long-path/that-keeps-going?query=value&another=value2&third=value3 ，还有一个中间没有任何空格的行内变量 `EXAMPLE_FIXTURE_SETTING_NAME=https://api.example.test/some/long/path/that/never/breaks/anywhere`。这两样东西都不应该让页面变宽。

> 引用框里同样有一个很长的变量 `quoted_token_that_is_long_and_has_no_break_opportunity_0123456789_abcdefghijklmnop`，它应当在框内换行。

> [!NOTE]
> 提示框里也有一个很长的变量 `a_long_token_inside_a_note_box_0123456789_0123456789_0123456789_0123456789`，提示框必须把它留在框内。

![一张很宽的示意图](data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20width%3D%271800%27%20height%3D%27240%27%3E%3Crect%20width%3D%271800%27%20height%3D%27240%27%20fill%3D%27%23c96%27%2F%3E%3C%2Fsvg%3E)

---

## 二、本周先做的 4 件事（大约半天）

1. **先把示例接口调通（约 1 小时）。** 注册示例平台账号并充值一小笔额度，高档模型要先有余额才会开放。
   - 把 `base_url` 设为 `https://api.example.test/v1`，模型名填 `fixture-model-3.1-pro`。
   - 用 `thinking_budget` 的 `low`、`mid`、`high` 三档各发一次请求，记下第一个字符出现的时间和输出长度。
   - 先发一个单轮请求，再发一个带工具的两轮请求，对比两次返回里的 `usage` 有什么不同。
   - **每个数字都要来自你自己发出的请求，不要引用别人的结果。**
2. **用命令行工具连上示例平台（约 30 分钟）。** 打开 `~/.config/fixture-tool/settings.json`，在 `env` 一节写入 `EXAMPLE_BASE_URL=https://api.example.test/compat`，再填密钥和模型名，随后在自己的项目里跑一个很小的真实任务，并记下卡住的地方。
3. **换一家云平台再跑一遍（约 20 分钟）。** 账号里没有余额的话，就把现象照实写下来：“第一次请求直接失败，原因是余额不足，并没有触发限流。”然后换成上一代模型跑通一次，保存完整的报错文字。
4. **整理 3 个能讲 90 秒的故事：**
   - 一位年度预算很大的客户：你负责延迟、限额和成本测算；
   - 一次分级调用的内部演示：200 次盲测里，85% 的请求由小模型完成；
   - 一张给一线同事用的对比卡片，地址是 `https://wiki.example.test/competition/cards/2026/long-path-segment-after-segment`。

---

## 三、常见问题，按提问的原样

### A. 接入和接口

**1. 迁移之后多轮对话变差了，先查什么？**
> “先看他怎么保存对话历史。示例文档要求把接口返回的整条消息完整地带回下一轮请求，而不是只保留 `content` 字段。如果走的是另一家的接口，还会遇到 `UpstreamTimeoutExceptionWithAVeryLongName` 这样的报错，所以第一个问题是：你调用的是哪个接口？”
- 追问：“同一个模型换了入口，行为为什么会不同？”

**2. 客户问：能不能把思考关掉？**
> “官方接口上关不掉，只能把 `thinking_budget` 从 `high` 调到 `low`；另一个平台的档位更多。所以我会先问清楚他用哪个入口，再按任务难度分级。”

**3. 代码里写死了 temperature=0 却不稳定**
> “这类参数在示例平台上是固定的，文档建议不要传。想让输出更稳定，把 `strict: true` 和 `json_schema` 一起打开，并且只读取 `content` 字段。”

### B. 速度和费用

:::table 速查表 EXAMPLE_TABLE_CAPTION_TOKEN_THAT_NEVER_BREAKS_0123456789_0123456789
| 症状 | 先看什么 | 常见原因 | 怎么验证 | 怎么处理 | 谁来跟进 | 多久内回复 | 备注 |
|---|---|---|---|---|---|---|---|
| 第一个字出来得很慢 | 请求里的 `thinking_budget` | 默认档位被调高了 | 对比同一请求两次的 `usage` | 简单步骤改用低档 | 一线 | 当天 | `https://status.example.test/incidents/2026/12/very-long-incident-identifier-0123456789` |
| 费用超出预算 | 命中缓存的 token 数 | 每次请求的开头都不一样 | 连续发送两次相同的长开头 | 把容易变化的内容挪到后面 | 一线加产品 | 两天 | `EXAMPLE_CACHE_PREFIX_POLICY=stable-prefix-first` |
| 总是被限流 | 限额和并发数 | 流量突然变大 | 看响应头里的剩余额度 | 排队并退避重试 | 一线 | 当天 | 无 |
:::

```bash
curl -sS https://api.example.test/v1/chat/completions -H "Authorization: Bearer $EXAMPLE_API_KEY" -H "Content-Type: application/json" -d '{"model":"fixture-model-3.1-pro","messages":[{"role":"user","content":"hello"}],"thinking_budget":"high","stream":false,"max_tokens":1024}'
```

**4. ExampleOperationName_0123456789abcd**
> “先确认这个操作的名字拼对了，再看返回的状态码和重试头，最后看是不是赶上了高峰时段。”

---

## 四、几条底线

- **不虚构经历。** 不知道的就直说，只讲判断和验证办法。
- **不越权表态**，价格、排期和合规结论都交给负责的人。
- **不空谈。** 每个回答至少带上一个参数、一个数字或者一个动作。

---

## 五、一个很长的中英混排标题 A very long mixed-language title，含有 English words、数字 12345 与（括号）和「引号」

这一节只有标题，用来在每个宽度上检查标题的换行：不能撑破页面，不能把 English 切成两半，行首不能是句号或逗号，行尾不能是开括号。

---

## 需要你决定的事

:::question
要不要先做一次模拟演练？我扮演对方，每次问你一道题，你口头回答，我按“有没有找到原因、有没有给出数字、有没有说得过头”来点评。

- [ ] 要，现在就开始，先从第 1、2、3 题练起
- [ ] 先做完上面的 4 件事
- [ ] 不用，我自己看

Recommended: 先做完上面的 4 件事
Intent: decision
:::

:::question
要不要我先起草一页排障对照表，演练时可以拿出来用？

- [ ] 先出一版给我看
- [ ] 暂时不用

Recommended: 先出一版给我看
Intent: decision
:::
