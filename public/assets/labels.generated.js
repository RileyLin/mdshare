// GENERATED FILE — do not hand-edit.
// Run `node scripts/build-labels-assets.mjs` and commit the result whenever
// api/_lib/labels.js's LABELS/VERDICTS/LEGACY_LABEL_IDS change.
// scripts/check-invariants.mjs's labels-generated-in-sync check fails the build if this file
// ever drifts from api/_lib/labels.js's current output.
// Source: api/_lib/labels.js.
//
// Read by public/assets/loop.js (the quick-label chip row and the verdict bar). label_tip is
// deliberately NOT included here -- it is server-filled only, never sent to or echoed by a
// client (see api/_lib/activity.js's validateFeedback()).
//
// Forked in part from Plannotator (github.com/backnotprop/plannotator, commit 05d1429,
// packages/ui/utils/quickLabels.ts), MIT License, (c) 2025 backnotprop. See
// docs/third-party/plannotator.md for the full license text and every forked piece.
window.MDShareLabels = {
  LABELS: [
  {
    "id": "ask",
    "emoji": "🙋",
    "zh": "用问的",
    "en": "Ask, don't assert",
    "color": "info"
  },
  {
    "id": "lead",
    "emoji": "🧭",
    "zh": "先说结论",
    "en": "Lead with the answer",
    "color": "accent"
  },
  {
    "id": "source",
    "emoji": "📊",
    "zh": "要有来源",
    "en": "Source this number",
    "color": "warn"
  },
  {
    "id": "example",
    "emoji": "🔬",
    "zh": "举个例子",
    "en": "Give me an example",
    "color": "info"
  },
  {
    "id": "verify",
    "emoji": "🔍",
    "zh": "核实一下",
    "en": "Verify this",
    "color": "warn"
  },
  {
    "id": "unclear",
    "emoji": "❓",
    "zh": "没看懂",
    "en": "Unclear",
    "color": "warn"
  },
  {
    "id": "wrong",
    "emoji": "❌",
    "zh": "这里不对",
    "en": "This is wrong",
    "color": "bad"
  },
  {
    "id": "expand",
    "emoji": "➕",
    "zh": "展开讲",
    "en": "Expand",
    "color": "ok"
  },
  {
    "id": "long",
    "emoji": "📏",
    "zh": "太长了",
    "en": "Too long",
    "color": "warn"
  },
  {
    "id": "offtopic",
    "emoji": "🎯",
    "zh": "跑题了",
    "en": "Off-topic",
    "color": "bad"
  },
  {
    "id": "tradeoff",
    "emoji": "⚖️",
    "zh": "说清取舍",
    "en": "Show the trade-offs",
    "color": "accent"
  },
  {
    "id": "good",
    "emoji": "👍",
    "zh": "这个好",
    "en": "Looks good",
    "color": "ok"
  }
],
  VERDICTS: [
  {
    "id": "approved",
    "zh": "可以",
    "en": "Approved"
  },
  {
    "id": "approved-with-notes",
    "zh": "可以但…",
    "en": "Approved, with notes"
  },
  {
    "id": "denied",
    "zh": "不行",
    "en": "Denied"
  }
],
  LEGACY_LABEL_IDS: ["example","unclear","wrong","expand"],
};
