// e2e/fake-openai.mjs
//
// A tiny in-memory HTTP server implementing exactly the one OpenAI endpoint the real client
// (api/_lib/skins.js callOpenAI) calls: POST /chat/completions. No real network, no real OpenAI —
// pure Node http. The app is pointed at it via OPENAI_BASE_URL (e2e/run.mjs sets this before
// startServer(), the same pattern SUPABASE_URL uses for fake-supabase.mjs).
//
// Reply selection is deterministic and keyed off markers in the request's user message (never off
// call order, so concurrent/retried requests are still reproducible): a prompt containing
// "FORCE_MODEL_FAIL" makes the first call (gpt-5.5) answer like a broken model (404) so the e2e
// suite can drive the real gpt-5.5 -> gpt-4o fallback path too, not just the unit-tested one.
// "FORCE_OFFLINE" always answers 500 (every model). Otherwise the reply is chosen by matching the
// prompt against REPLIES (checked in order), falling back to a default — and a `variation` field
// on the request body (api/_lib/skins.js sends it as part of the user message text, "variation N")
// rotates through that match's `variants` array so "再来一个" visibly changes the result.
import http from 'node:http';

// The 3 probe outputs from SPEC.md's taste pass, plus one of this agent's own design (sunrise
// terminal), each with a second variant for "再来一个". Field names match openai-schema-probe.json.
export const REPLIES = [
  {
    match: /vice|neon|sunset|gta/i,
    variants: [
      { name: 'Vice Sunset Neon', base: 'studio', dark: true, paper: '#14051f', card: '#1a0826', ink: '#f3e7ff', ink2: '#caa6e6', line: '#3a1050', accent: '#ff2fb3', accent2: '#19f6ff', headFont: 'Inter', bodyFont: 'Inter', radius: 4, backdrop: 'sunset', why: '霓虹日落，大胆的洋红与青色对撞。' },
      { name: 'Miami Grid', base: 'studio', dark: true, paper: '#120a1f', card: '#1c1030', ink: '#f2e9ff', ink2: '#c7b3e0', line: '#3d2a55', accent: '#ff5fa8', accent2: '#5df0ff', headFont: 'Inter', bodyFont: 'Inter', radius: 6, backdrop: 'grid', why: '同一种霓虹感觉，换一种排版试试。' },
    ],
  },
  {
    match: /kinfolk|安静|静物|quiet/i,
    variants: [
      { name: 'Kinfolk 静物', base: 'warm', dark: false, paper: '#f4efe6', card: '#faf6ee', ink: '#2b241c', ink2: '#5a5143', line: '#e3d9c6', accent: '#9c6b4a', accent2: '#9c6b4a', headFont: 'Instrument Serif', bodyFont: 'DM Sans', radius: 10, backdrop: 'paper-grain', why: '安静的静物摄影，米色与木纹。' },
      { name: 'Quiet Linen', base: 'editorial', dark: false, paper: '#efe9dd', card: '#f7f2e8', ink: '#2e2a22', ink2: '#5e584a', line: '#dcd3bf', accent: '#8a7355', accent2: '#8a7355', headFont: 'Fraunces', bodyFont: 'DM Sans', radius: 8, backdrop: 'none', why: '还是安静，这次更有编辑感。' },
    ],
  },
  {
    match: /macintosh|80|复古|retro/i,
    variants: [
      { name: '80s Macintosh', base: 'terminal', dark: false, paper: '#e8e8e8', card: '#f4f4f4', ink: '#1a1a1a', ink2: '#3a3a3a', line: '#b8b8b8', accent: '#0047ab', accent2: '#0047ab', headFont: 'JetBrains Mono', bodyFont: 'JetBrains Mono', radius: 0, backdrop: 'scanlines', why: '像素味儿的灰白终端，蓝色强调色。' },
      { name: 'System 7', base: 'terminal', dark: false, paper: '#ded9c8', card: '#f0ecdf', ink: '#201c14', ink2: '#4a4432', line: '#a8a08a', accent: '#8a3324', accent2: '#8a3324', headFont: 'JetBrains Mono', bodyFont: 'JetBrains Mono', radius: 0, backdrop: 'none', why: '同一个年代，换成暖灰配色。' },
    ],
  },
  {
    match: /宣纸|水墨|ink wash|rice.?paper/i,
    variants: [
      { name: '宣纸水墨', base: 'editorial', dark: false, paper: '#f3efe4', card: '#faf8f0', ink: '#1c1c1c', ink2: '#454545', line: '#d8d2c0', accent: '#2f2f2f', accent2: '#8a8a8a', headFont: 'Fraunces', bodyFont: 'Instrument Serif', radius: 2, backdrop: 'paper-grain', why: '水墨的灰阶，留白多一些。' },
      { name: '墨 II', base: 'editorial', dark: false, paper: '#ece6d8', card: '#f6f1e4', ink: '#141414', ink2: '#3c3c3c', line: '#cfc6ac', accent: '#5a1f1a', accent2: '#5a1f1a', headFont: 'Fraunces', bodyFont: 'Instrument Serif', radius: 2, backdrop: 'none', why: '同一种水墨感，加一点朱红印章色。' },
    ],
  },
  {
    match: /bloomberg|终端|terminal/i,
    variants: [
      { name: 'Bloomberg 终端', base: 'terminal', dark: true, paper: '#000000', card: '#0a0a0a', ink: '#ff8c00', ink2: '#e0a040', line: '#2a2a2a', accent: '#ff8c00', accent2: '#00d4ff', headFont: 'JetBrains Mono', bodyFont: 'JetBrains Mono', radius: 0, backdrop: 'scanlines', why: '纯黑底配经典的终端橙。' },
      { name: 'Quant Green', base: 'terminal', dark: true, paper: '#020403', card: '#0a0f0a', ink: '#39ff6a', ink2: '#1fae4a', line: '#123018', accent: '#39ff6a', accent2: '#00d4ff', headFont: 'JetBrains Mono', bodyFont: 'JetBrains Mono', radius: 0, backdrop: 'scanlines', why: '同一台终端，换成经典的磷光绿。' },
    ],
  },
];
const DEFAULT_REPLY = {
  name: 'Custom Skin', base: 'warm', dark: false, paper: '#f6f2ea', card: '#fffdf9', ink: '#201a12', ink2: '#5a5143', line: '#e3dac8', accent: '#7a5a3a', accent2: '#7a5a3a', headFont: 'DM Sans', bodyFont: 'DM Sans', radius: 10, backdrop: 'none', why: 'A calm, readable default for whatever you described.',
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export async function startFakeOpenAI({ port = 0 } = {}) {
  let calls = [];
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || !/\/chat\/completions\/?$/.test(req.url)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `fake-openai: unsupported ${req.method} ${req.url}` }));
      return;
    }
    let body;
    try {
      body = JSON.parse((await readBody(req)) || '{}');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'bad json' }));
      return;
    }
    calls.push({ model: body.model, authorization: req.headers.authorization });
    // Opt-in only (unset in the real e2e suite): a believable "generating" screenshot/recording
    // needs the staged UI to actually be visible for a moment — on localhost this server would
    // otherwise answer within a millisecond or two, too fast to ever land a screenshot in.
    const delayMs = Number(process.env.FAKE_OPENAI_DELAY_MS || 0);
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    const userMsg = (body.messages || []).find((m) => m.role === 'user');
    const prompt = (userMsg && userMsg.content) || '';
    // A marker independent of FAKE_OPENAI_DELAY_MS (which is a global, test-suite-wide knob):
    // one e2e assertion needs to actually observe the generating state mid-flight (the real
    // round trip is sub-millisecond, too fast for any waitForTimeout window to land reliably on
    // its own), without slowing down every other call in the suite.
    if (/FORCE_SLOW/.test(prompt)) await new Promise((r) => setTimeout(r, 2600));
    if (/FORCE_OFFLINE/.test(prompt)) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'simulated outage' }));
      return;
    }
    if (/FORCE_MODEL_FAIL/.test(prompt) && (body.model === 'gpt-5.5' || body.model === 'gpt-4o-mini')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'simulated model error' }));
      return;
    }
    // Reading modes (migration 021, api/_lib/structure.js): detected by the system prompt's own
    // stable marker (STRUCTURE_MARKER there), never by model name alone, so this branch can never
    // misfire on a Restyle request that happens to reuse a model name. Headings referenced by
    // index below assume the e2e fixture document's real section order (see e2e/run.mjs
    // READING_MODES_BODY): 0 = 硬件, 1 = 算法, 2 = 策略. A request whose user message asks to
    // reshape the quiz (contains "面试") answers with a shorter, differently-worded quiz so the
    // e2e assertion that a reshape actually changed something has something real to check.
    const sysMsg = (body.messages || []).find((m) => m.role === 'system');
    // Inline answer cards (migration 030, 2026-12-07, api/_lib/inline-cards.js): detected by the
    // system prompt's own stable marker (INLINE_MARKER there), never by model name alone -- same
    // posture as the reading-mode-structure branch just below. Unlike every other branch in this
    // file, the real client never JSON.stringifies this reply: it is plain markdown TEXT, so the
    // fake must answer with that text directly, not `JSON.stringify(...)` of an object. Content is
    // deterministic from the user message's own "Task:"/"Selected passage:" text so an e2e
    // assertion can check exactly what came back.
    if (sysMsg && /mdshare inline answer card/.test(sysMsg.content || '')) {
      if (/FORCE_EXPLAIN_EMPTY/.test(prompt)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '' } }] }));
        return;
      }
      const qm = /Selected passage: "([^"]*)"/.exec(prompt);
      const quote = qm ? qm[1] : '';
      const kindM = /Task: ([^\n]*)/.exec(prompt);
      const askM = /Reader's question: ([^\n]*)/.exec(prompt);
      // "再具体点" (regenerate, api/_lib/inline-cards.js regenerateCard()) asks the SAME
      // kind again but adds this exact instruction to the prompt -- answered with visibly
      // DIFFERENT deterministic text so an e2e assertion can tell a regenerate actually changed
      // the card, not just repeated the first answer.
      const isRegenerate = /Be MORE specific and concrete than this previous answer/.test(prompt);
      let answer;
      if (isRegenerate) answer = `更具体地说：“${quote}”这一步具体占用了大约 40GB/s 的带宽，比之前简单的说法更精确。`;
      else if (askM) answer = `关于“${quote}”：${askM[1]}\n\n这是针对你的问题给出的、扎根于文档本身内容的简短回答。`;
      else if (/example/i.test(kindM ? kindM[0] : '')) answer = `举个具体例子：就像“${quote}”描述的那样，编译器生成的注意力算子会先花 1.0 毫秒转置 KV cache 的内存布局，这一步本身不参与矩阵乘法，纯粹是搬数据。`;
      else if (/rephrase|plainer/i.test(kindM ? kindM[0] : '')) answer = `换句话说：“${quote}”说的其实就是用更简单的方式解释同一件事，没有引入新信息。`;
      else answer = `展开讲讲：“${quote}”背后还有一些值得补充的背景和细节，综合文档上下文来看是这样的。`;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: answer } }] }));
      return;
    }
    if (sysMsg && /mdshare reading-mode structure extractor/.test(sysMsg.content || '')) {
      const reshape = /\u9762\u8bd5|interview/i.test(prompt);
      const noEvents = /NO_TIMELINE/.test(prompt);
      // F6 (adversarial review 2026-12-02): one concept/quiz/event per heading in the
      // e2e/run.mjs F6_ANCHOR_BODY fixture (4 real h2/h3 headings: two identical "背景" h2s, an
      // h3 whose own TEXT holds a link + bold markup, then a plain "结论" h2 — with an h1 and an
      // h4 also in the document, both also literally "背景", so a dedup scheme that counts them
      // alongside h2/h3 (the browser) numbers duplicates differently than one that does not (the
      // pre-fix server) — see api/_lib/structure.js's own extractHeadings()/resolveAnchorIndex()
      // comments). `anchorIndex` 0-3 map 1:1 onto those 4 headings in document order.
      if (/F6_ANCHOR_PROBE/.test(prompt)) {
        const payload = {
          concepts: [
            { label: '重复标题一', summary: '第一个"背景"标题下的内容', relation: '', quote: '第一个背景标题下的内容', anchorIndex: 0, parentIndex: -1 },
            { label: '重复标题二', summary: '第二个"背景"标题下的内容', relation: '', quote: '第二个背景标题下的内容', anchorIndex: 1, parentIndex: -1 },
            { label: '链接粗体标题', summary: '标题本身包含链接和加粗', relation: '', quote: '这一小节的标题本身包含一个链接', anchorIndex: 2, parentIndex: -1 },
            { label: '结论概念', summary: '中文结论标题', relation: '', quote: '结论部分的内容', anchorIndex: 3, parentIndex: -1 },
          ],
          quiz: [
            { q: '第一个"背景"标题讲的是哪一节？', options: ['第一节', '第二节', '第三节', '第四节'], correct: 0, explanation: '第一个背景标题。', anchorIndex: 0 },
            { q: '第二个"背景"标题讲的是哪一节？', options: ['第二节', '第一节', '第三节', '第四节'], correct: 0, explanation: '第二个背景标题。', anchorIndex: 1 },
            { q: '哪一节的标题本身包含链接和加粗？', options: ['第三节', '第一节', '第二节', '第四节'], correct: 0, explanation: '链接粗体标题。', anchorIndex: 2 },
            { q: '结论对应文档的第几节？', options: ['第四节', '第一节', '第二节', '第三节'], correct: 0, explanation: '结论标题。', anchorIndex: 3 },
          ],
          events: [
            { date: '阶段一', title: '重复标题一事件', gist: '第一个背景标题对应的事件。', anchorIndex: 0 },
            { date: '阶段二', title: '重复标题二事件', gist: '第二个背景标题对应的事件。', anchorIndex: 1 },
            { date: '阶段三', title: '链接粗体事件', gist: '链接粗体标题对应的事件。', anchorIndex: 2 },
            { date: '阶段四', title: '结论事件', gist: '结论标题对应的事件。', anchorIndex: 3 },
          ],
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }));
        return;
      }
      const payload = reshape ? {
        concepts: [
          { label: '硬件', summary: '单位算力成本下降', relation: '', quote: '单位算力成本下降的曲线', anchorIndex: 0, parentIndex: -1 },
          { label: '算法', summary: '量化和蒸馏降低计算量', relation: '', quote: '量化和蒸馏这些技术', anchorIndex: 1, parentIndex: -1 },
        ],
        quiz: [
          { q: '面试问题：哪个因素最直接降低了推理成本？', options: ['硬件', '天气', '运气', '广告'], correct: 0, explanation: '硬件曲线最直接。', anchorIndex: 0 },
          { q: '面试问题：量化做了什么？', options: ['压缩权重精度', '增加参数', '删除数据', '改变语言'], correct: 0, explanation: '量化压缩精度。', anchorIndex: 1 },
          { q: '面试问题：策略层面的驱动因素是？', options: ['开源让价格可比', '下雨', '放假', '巧合'], correct: 0, explanation: '开源是价格的隐性天花板。', anchorIndex: 2 },
          { q: '面试问题：批处理有什么作用？', options: ['摇薄单次请求成本', '增加延迟', '减少并发', '与成本无关'], correct: 0, explanation: '批处理摇薄每次请求的成本。', anchorIndex: 0 },
          { q: '面试问题：蒸馏是什么？', options: ['小模型学习大模型输出', '大模型学习小模型', '两个模型合并', '无关概念'], correct: 0, explanation: '老师教学生。', anchorIndex: 1 },
        ],
        events: noEvents ? [] : [
          { date: '第一阶段', title: '硬件红利', gist: '专用节点让单位算力成本下降', anchorIndex: 0 },
          { date: '第二阶段', title: '面试重塑', gist: '一句话重塑测验后的新里程碑', anchorIndex: 1 },
        ],
      } : {
        concepts: [
          { label: '硬件', summary: '专用芯片让单位算力成本更便宜', relation: '', quote: '专用推理芯片带来的单位算力成本下降', anchorIndex: 0, parentIndex: -1 },
          { label: '算法', summary: '量化和蒸馏降低计算量', relation: '', quote: '量化、蒸馏、稀疏化这些技术', anchorIndex: 1, parentIndex: -1 },
          { label: '策略', summary: '开源让价格可以被公开比较', relation: '', quote: '开源模型的出现让价格第一次变成可以被公开对比的指标', anchorIndex: 2, parentIndex: -1 },
          { label: '量化', summary: '权重压缩到更低精度', relation: '是一种', quote: '量化把权重从16位浮点压缩到8位甚至4位整数', anchorIndex: 1, parentIndex: 1 },
          { label: '蒸馏', summary: '用大模型教小模型', relation: '是一种', quote: '蒸馏用大模型教小模型', anchorIndex: 1, parentIndex: 1 },
        ],
        quiz: [
          { q: '推理成本下降的主要驱动因素之一是什么？', options: ['硬件', '天气', '运气', '广告'], correct: 0, explanation: '硬件曲线最直接。', anchorIndex: 0 },
          { q: '量化做了什么？', options: ['压缩权重精度', '增加参数', '删除数据', '改变语言'], correct: 0, explanation: '量化压缩精度。', anchorIndex: 1 },
          { q: '策略层面的驱动因素是什么？', options: ['开源让价格可比', '下雨', '放假', '巧合'], correct: 0, explanation: '开源是价格的隐性天花板。', anchorIndex: 2 },
          { q: '这篇文档没有提到哪个因素？', options: ['天气', '硬件', '算法', '策略'], correct: 0, explanation: '天气与推理成本无关。', anchorIndex: -1 },
          { q: '开源权重模型带来什么影响？', options: ['让成本可被验证', '让模型更慢', '增加价格', '无影响'], correct: 0, explanation: '任何人都可以跟自己跑的成本对比。', anchorIndex: 2 },
        ],
        events: noEvents ? [] : [
          { date: '第一阶段', title: '硬件红利', gist: '专用节点让单位算力成本下降', anchorIndex: 0 },
          { date: '第二阶段', title: '算法迭代', gist: '量化和蒸馏让计算量本身下降', anchorIndex: 1 },
          { date: '第三阶段', title: '开源博弈', gist: '开源模型让价格可以被公开比较', anchorIndex: 2 },
        ],
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }));
      return;
    }
    const group = REPLIES.find((r) => r.match.test(prompt));
    const vm = /variation\s+(\d+)/i.exec(prompt);
    const variantIdx = vm ? Number(vm[1]) % (group ? group.variants.length : 1) : 0;
    const reply = group ? group.variants[variantIdx] : DEFAULT_REPLY;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const actualPort = server.address().port;
  return {
    url: `http://127.0.0.1:${actualPort}`,
    get calls() { return calls; },
    reset() { calls = []; },
    close() { return new Promise((resolve) => server.close(resolve)); },
  };
}
