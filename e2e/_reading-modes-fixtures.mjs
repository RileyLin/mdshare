// e2e/_reading-modes-fixtures.mjs — the 3 concept-map fixture shapes (flat / wide / deep) used
// both by the evidence-capture scripts (e2e/_capture-evidence-v3*.mjs) and by e2e/run.mjs's own
// automated assertions, so both stay in sync with exactly one definition. Extracted unchanged
// from e2e/_capture-evidence-v3.mjs during the v3b follow-up (2026-12-02) -- see that file's
// original header for the shape rationale (flat: 3 childless top concepts; wide: 6 top concepts
// x 2-3 children each, the owner-reviewed graph-wide-1280.png shape; deep: 5 top concepts with
// one lopsided 4-child fan-out, the owner-reviewed graph-deep-390-fullscreen.png shape -- both of
// those screenshots are exactly the ones that showed leaf titles clipped to "渗透…"/"竞争…"/
// "前提…", which is what this fixture set exists to keep covered going forward).

function fill(n) {
  return Array.from({ length: n }, () => '这是一段用来拉长正文的填充文字，让页面足够长以便测试滚动和高亮。').join('\n\n');
}

export const FLAT = {
  name: 'flat',
  body: `# AI 推理成本下降的驱动因素

## 硬件

专用推理芯片带来的单位算力成本下降，是最直接、最容易量化的一条曲线。显存带宽和批处理调度都在持续进步。

## 算法

量化、蒸馏、稀疏化这些技术让"同等能力所需要的计算量"本身在下降。这两条曲线都比硬件曲线更陡。

## 策略

开源模型的出现让"价格"第一次变成一个可以被公开对比的指标，这倒逼商用模型厂商把价格下调当作常规竞争手段。

${fill(16)}
`,
  concepts: [
    { label: '硬件', summary: '专用芯片让单位算力成本更便宜', relation: '', anchor: '硬件', parent: null },
    { label: '算法', summary: '量化和蒸馏降低计算量', relation: '', anchor: '算法', parent: null },
    { label: '策略', summary: '开源让价格可以被公开比较', relation: '', anchor: '策略', parent: null },
  ],
  // v3c follow-up (2026-12-02): events for the 时间线 (timeline) side of the same 3 fixture
  // shapes, keyed to the SAME headings/anchors as `concepts` above -- added so the new desktop
  // pill-overlap assertion (e2e/run.mjs) can exercise the timeline panel on every fixture, not
  // only the concept graph (every fixture previously had `events: []` -> an empty-state timeline
  // with nothing for a pill to ever overlap, which would have made that check vacuous).
  events: [
    { date: '阶段一', title: '硬件红利先行', gist: '专用芯片带来的单位算力成本下降最先显现。', anchor: '硬件' },
    { date: '阶段二', title: '算法持续追赶', gist: '量化和蒸馏让同等能力所需的计算量继续下降。', anchor: '算法' },
    { date: '阶段三', title: '价格战打响', gist: '开源模型让价格变成可以被公开比较的指标。', anchor: '策略' },
  ],
};

const WIDE_HEADINGS = ['市场', '用户', '产品', '技术', '组织', '财务'];
export const WIDE = {
  name: 'wide',
  body: `# 一份产品决策框架

${WIDE_HEADINGS.map((h) => `## ${h}\n\n这一节讨论${h}相关的关键判断依据，内容足够长，用来确认这个小节能被正确识别为一段真实的中文正文内容。`).join('\n\n')}

${fill(16)}
`,
  concepts: [
    { label: '市场', summary: '渗透率、格局和扩张空间', relation: '', anchor: '市场', parent: null },
    { label: '用户', summary: '留存和付费转化', relation: '', anchor: '用户', parent: null },
    { label: '产品', summary: '核心功能和差异化', relation: '', anchor: '产品', parent: null },
    { label: '技术', summary: '架构和性能的取舍', relation: '', anchor: '技术', parent: null },
    { label: '组织', summary: '招聘、协作和文化', relation: '', anchor: '组织', parent: null },
    { label: '财务', summary: '现金流和毛利率', relation: '', anchor: '财务', parent: null },
    { label: '渗透率', summary: '目标市场的真实占有率', relation: '衡量', anchor: '市场', parent: '市场' },
    { label: '竞争格局', summary: '谁是真正的对手', relation: '塑造', anchor: '市场', parent: '市场' },
    { label: '区域扩张', summary: '下一个增长区域', relation: '扩展', anchor: '市场', parent: '市场' },
    { label: '留存', summary: '用户是否持续回来', relation: '度量', anchor: '用户', parent: '用户' },
    { label: '付费转化', summary: '免费到付费的比例', relation: '度量', anchor: '用户', parent: '用户' },
    { label: '核心功能', summary: '不可替代的那一个功能', relation: '支撑', anchor: '产品', parent: '产品' },
    { label: '易用性', summary: '新用户能否马上上手', relation: '影响', anchor: '产品', parent: '产品' },
    { label: '差异化', summary: '为什么选你不选别人', relation: '决定', anchor: '产品', parent: '产品' },
    { label: '架构', summary: '能不能撑住十倍增长', relation: '决定', anchor: '技术', parent: '技术' },
    { label: '性能', summary: '响应速度是否够快', relation: '影响', anchor: '技术', parent: '技术' },
    { label: '招聘', summary: '关键岗位能否招到人', relation: '制约', anchor: '组织', parent: '组织' },
    { label: '协作', summary: '团队之间如何配合', relation: '影响', anchor: '组织', parent: '组织' },
    { label: '文化', summary: '什么行为被真正鼓励', relation: '塑造', anchor: '组织', parent: '组织' },
    { label: '现金流', summary: '还能撑多少个月', relation: '决定', anchor: '财务', parent: '财务' },
    { label: '毛利率', summary: '每一单真的赚钱吗', relation: '反映', anchor: '财务', parent: '财务' },
  ],
  // v3c follow-up (2026-12-02): one event per top-level heading -- deliberately the full 6, the
  // same breadth `concepts` above stresses for the graph, so the timeline rail is tall enough to
  // reach the panel's own bottom corner on a short viewport (the exact geometry the desktop
  // pill-overlap bug needs to reproduce without the fix).
  events: WIDE_HEADINGS.map((h, i) => ({
    date: `阶段${i + 1}`,
    title: `${h}维度的关键判断`,
    gist: `这一阶段聚焦${h}相关的判断依据，内容足够长以撑满时间线卡片。`,
    anchor: h,
  })),
};

const DEEP_HEADINGS = ['假设', '数据', '模型', '验证', '结论'];
export const DEEP = {
  name: 'deep',
  body: `# 一次实验复盘

${DEEP_HEADINGS.map((h) => `## ${h}\n\n这一节记录${h}阶段的具体做法和发现，内容足够长，用来确认这个小节能被正确识别为一段真实的中文正文内容。`).join('\n\n')}

${fill(16)}
`,
  concepts: [
    { label: '假设', summary: '实验开始前的四个前提', relation: '', anchor: '假设', parent: null },
    { label: '数据', summary: '数据从哪来、怎么清洗', relation: '', anchor: '数据', parent: null },
    { label: '模型', summary: '结构和训练方式', relation: '', anchor: '模型', parent: null },
    { label: '验证', summary: '指标和对照组设计', relation: '', anchor: '验证', parent: null },
    { label: '结论', summary: '这次实验的局限性', relation: '', anchor: '结论', parent: null },
    { label: '前提一', summary: '用户行为短期内稳定', relation: '假设', anchor: '假设', parent: '假设' },
    { label: '前提二', summary: '样本能代表真实流量', relation: '假设', anchor: '假设', parent: '假设' },
    { label: '前提三', summary: '外部环境没有突变', relation: '假设', anchor: '假设', parent: '假设' },
    { label: '前提四', summary: '指标口径前后一致', relation: '假设', anchor: '假设', parent: '假设' },
    { label: '来源', summary: '数据从哪些系统采集', relation: '属于', anchor: '数据', parent: '数据' },
    { label: '清洗', summary: '怎么处理缺失和异常值', relation: '属于', anchor: '数据', parent: '数据' },
    { label: '结构', summary: '用了什么样的模型结构', relation: '属于', anchor: '模型', parent: '模型' },
    { label: '训练', summary: '训练数据和超参数', relation: '属于', anchor: '模型', parent: '模型' },
    { label: '指标', summary: '用什么指标判断成败', relation: '属于', anchor: '验证', parent: '验证' },
    { label: '对照组', summary: '对照组是怎么选的', relation: '属于', anchor: '验证', parent: '验证' },
    { label: '局限性', summary: '这次结论不能推广到哪里', relation: '属于', anchor: '结论', parent: '结论' },
  ],
  // v3c follow-up (2026-12-02): same rationale as WIDE's `events` above.
  events: DEEP_HEADINGS.map((h, i) => ({
    date: `阶段${i + 1}`,
    title: `${h}阶段纪要`,
    gist: `这一阶段记录${h}相关的具体做法和发现，内容足够长以撑满时间线卡片。`,
    anchor: h,
  })),
};

// FLATSTAR (2026-12-02, flat-layout bug fix): reproduces the real production shape Riley hit
// (doc NR3YjbN19O) -- 7 concepts, ALL top-level (parent=null), none with children: the document
// root plus 7 leaves in one column. Labels/lengths match his real ones (4-7 CJK characters,
// several sharing an anchor heading) but every string here is invented placeholder text, never
// his production content. FLAT above only ever had 3 childless top concepts -- never enough to
// hit either the breadth-axis compression (layoutGraph's SIB_GAP shrink) or the depth-column
// squeeze (maxDepth===1, no real depth-2 column at all) this shape triggers.
const FLATSTAR_HEADINGS = ['流程一', '流程二', '流程三', '流程四', '流程五', '流程六', '流程七'];
export const FLATSTAR = {
  name: 'flatstar',
  body: `# 内部工具的七个待办事项

${FLATSTAR_HEADINGS.map((h) => `## ${h}

这一节讨论${h}相关的具体安排，内容足够长，用来确认这个小节能被正确识别为一段真实的中文正文内容。`).join('\n\n')}

${fill(16)}
`,
  concepts: [
    { label: '准备阶段', summary: '确认范围和时间表', relation: '', anchor: '流程一', parent: null },
    { label: '清单整理', summary: '列出要覆盖的每一项', relation: '', anchor: '流程二', parent: null },
    { label: '权限调整', summary: '谁能看、谁能改', relation: '', anchor: '流程三', parent: null },
    { label: '实施步骤', summary: '按顺序推进每一步', relation: '', anchor: '流程四', parent: null },
    { label: '存储方式说明', summary: '放在哪里、怎么备份', relation: '', anchor: '流程五', parent: null },
    { label: '建议的管理办法', summary: '后续怎么维护更省心', relation: '', anchor: '流程六', parent: null },
    { label: '版本记录方式', summary: '每次改动留痕可追溯', relation: '', anchor: '流程七', parent: null },
  ],
  events: [],
};

// MANYFLAT (2026-12-02): stress beyond FLATSTAR's 7 -- 11 flat, childless top-level concepts, no
// events. Same bug class, more leaves than the panel's own height can show without either
// wrapping into more than one column or scrolling.
const MANYFLAT_HEADINGS = Array.from({ length: 11 }, (_, i) => `条目${i + 1}`);
export const MANYFLAT = {
  name: 'manyflat',
  body: `# 十一条独立的检查项

${MANYFLAT_HEADINGS.map((h) => `## ${h}

这一节讨论${h}相关的检查内容，内容足够长，用来确认这个小节能被正确识别为一段真实的中文正文内容。`).join('\n\n')}

${fill(16)}
`,
  concepts: MANYFLAT_HEADINGS.map((h, i) => ({ label: `检查项${i + 1}`, summary: `第${i + 1}条独立检查内容`, relation: '', anchor: h, parent: null })),
  events: [],
};

// MIXED (2026-12-02): 3 parents with 0, 1 and 5 children respectively -- an uneven tree, to
// confirm the fix for the flat/no-depth-2 case does not regress the general parent/child tidy
// tree the existing WIDE/DEEP fixtures already cover, and that a lopsided child count (0 vs 1 vs
// 5) still centres each parent over its own children without crowding its childless sibling.
const MIXED_HEADINGS = ['独立项', '单子项', '多子项'];
export const MIXED = {
  name: 'mixed',
  body: `# 一份结构不均匀的清单

${MIXED_HEADINGS.map((h) => `## ${h}

这一节讨论${h}相关的安排，内容足够长，用来确认这个小节能被正确识别为一段真实的中文正文内容。`).join('\n\n')}

${fill(16)}
`,
  concepts: [
    { label: '独立项', summary: '没有下级条目', relation: '', anchor: '独立项', parent: null },
    { label: '单子项', summary: '只有一条下级', relation: '', anchor: '单子项', parent: null },
    { label: '多子项', summary: '下面有五条细项', relation: '', anchor: '多子项', parent: null },
    { label: '唯一细项', summary: '单子项下的那一条', relation: '属于', anchor: '单子项', parent: '单子项' },
    { label: '细项一', summary: '多子项的第一条', relation: '属于', anchor: '多子项', parent: '多子项' },
    { label: '细项二', summary: '多子项的第二条', relation: '属于', anchor: '多子项', parent: '多子项' },
    { label: '细项三', summary: '多子项的第三条', relation: '属于', anchor: '多子项', parent: '多子项' },
    { label: '细项四', summary: '多子项的第四条', relation: '属于', anchor: '多子项', parent: '多子项' },
    { label: '细项五', summary: '多子项的第五条', relation: '属于', anchor: '多子项', parent: '多子项' },
  ],
  events: [],
};

export const FIXTURES = [FLAT, WIDE, DEEP, FLATSTAR, MANYFLAT, MIXED];

// Shared helper: turn a fixture's flat `concepts` list (parent referenced by label) into the
// `{id, label, summary, relation, quote, anchor, parent}` rows api/_lib/structure.js's schema v2
// expects, keyed by synthetic ids -- both capture scripts and e2e/run.mjs's own assertions need
// exactly this shape when hand-overwriting the cached mdshare_doc_structure row.
export function fixtureConceptRows(fx) {
  return fx.concepts.map((c, i) => ({
    id: `c${i}`,
    label: c.label,
    summary: c.summary,
    relation: c.relation,
    quote: '',
    anchor: c.anchor,
    parent: c.parent ? `c${fx.concepts.findIndex((p) => p.label === c.parent && !p.parent)}` : null,
  }));
}
