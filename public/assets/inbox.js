/* mdshare Inbox (/inbox, migration 018). Owner-only page: "what did my agents deliver, what needs
 * me, what have I read" in one glanceable view. Data: GET /api/doc?action=inbox (one head per
 * version family, grouped waiting/revising/revised/archived + a per-agent digest). Quick actions:
 * "open" (a plain link to /v/:id) and "mark done" (POST /api/doc?action=done), which this script
 * applies optimistically and re-syncs from the server response.
 *
 * State rule (api/_lib/activity.js buildInbox(), same code the server runs):
 *   1. open feedback on the head itself  -> revising (你提了意见、在改)
 *   2. explicitly marked done            -> archived (an explicit "完成" always shows as done)
 *   3. a newer, unopened version exists  -> revised  (已改好)
 *   4. never opened, or <80% scrolled    -> waiting  (等你看)
 *   5. opened, >=80%, no open feedback   -> archived (已读 / 归档, inferred)
 *
 * Batch clean (owner request, 2026-12-01): a "选择" toggle turns on a checkbox per row and a
 * per-section "select all"; a sticky bottom bar offers "归档 N 篇" / "取消"; a "整理" menu runs a
 * server-side rule (api/_lib/activity.js archiveByRule, POST /api/doc?action=done {rule:
 * 'older_than', days, agent?, job?}) after a dry-run count preview. Every bulk archive (explicit
 * selection or a rule) ends in a toast with a working "撤销" that re-calls the same bulk endpoint
 * with done:false on exactly the ids that changed. Keyboard (desktop): x selects the focused row
 * (entering select mode if needed), e archives the current selection, Esc exits select mode.
 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var main = $('inbox');
  if (!main) return;
  var toast = function (m, e, action) { if (window.MDShareToast) window.MDShareToast(m, e, action); };
  var STATES = ['waiting', 'revising', 'revised', 'archived'];
  // M4 review fix (2026-12-03): the Inbox's open-feedback tag is now the LABEL id for kind
  // 'label' or the VERDICT id for kind 'verdict' (api/_lib/activity.js feedbackTag()), not the
  // bare kind string -- showing the literal word "verdict" (the review's exact finding) is never
  // useful. Only tags feedbackIntent() ever classifies 'revise' can appear here at all: 'good'
  // (a label) and 'approved' (a verdict) are 'inform', so they never reach the Inbox as open
  // feedback; 'answer' is 'inform' too. Any id not in this map still shows as its raw string
  // rather than disappearing, so a new label added later is visible (if unstyled) immediately.
  var FB_LABEL = {
    example: '举个例子', unclear: '没看懂', wrong: '错了', expand: '展开说说', note: '备注',
    ask: '用问的', lead: '先说结论', source: '要有来源', verify: '核实一下',
    long: '太长了', offtopic: '跑题了', tradeoff: '说清取舍',
    'approved-with-notes': '可以但…', denied: '不行',
  };
  var KIND_LABEL = { brief: 'Brief', report: 'Report', study: 'Study', research: 'Research', answer: 'Answer' };
  var RULES = {
    older7: { days: 7, agent: null, label: function (n) { return '归档 ' + n + ' 篇 7 天前还等着看的文档？'; } },
    older14: { days: 14, agent: null, label: function (n) { return '归档 ' + n + ' 篇 14 天前还等着看的文档？'; } },
    other: { days: 0, agent: 'other', label: function (n) { return '归档所有 ' + n + ' 篇未标来源的文档？'; } },
  };

  var data = null, agentFilter = '', jobFilter = '';
  var selectMode = false, selected = {}; // id -> true, so "has" / delete / count are plain object ops
  var pendingRule = null; // the rule key waiting on the confirm step in the 整理 menu

  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function ago(iso) {
    var diff = Date.now() - new Date(iso).getTime();
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
    if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
    if (diff < 604800000) return Math.floor(diff / 86400000) + 'd ago';
    return new Date(iso).toLocaleDateString();
  }
  async function api(url, opts) {
    var res = await fetch(url, opts);
    var body = res.status === 204 ? {} : await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(body.error || ('HTTP ' + res.status));
    return body;
  }
  function postDone(body) {
    return api('/api/doc?action=done', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }

  function matchesFilter(it) {
    if (agentFilter && it.agent !== agentFilter) return false;
    if (jobFilter && it.job !== jobFilter) return false;
    return true;
  }

  function originBadge(it) {
    var label = it.agentLabel || 'Other';
    var ic = label.slice(0, 1).toUpperCase();
    var sub = it.jobLabel || (it.originRaw ? esc(it.originRaw) : 'no origin');
    return '<span class="origin"><span class="ic">' + esc(ic) + '</span>' + esc(label) + ' · ' + esc(sub) + '</span>';
  }

  function itemHtml(it) {
    var bits = [originBadge(it)];
    if (it.versionNo > 1) bits.push('<span class="badge-v">v' + it.versionNo + '</span>');
    if (it.kind && KIND_LABEL[it.kind]) bits.push('<span class="badge-kind">' + esc(KIND_LABEL[it.kind]) + '</span>');
    if (it.state === 'revising' && it.openFeedbackKind) bits.push('<span class="sep">·</span><span class="fb-kind">你说：' + esc(FB_LABEL[it.openFeedbackKind] || it.openFeedbackKind) + '</span>');
    var progress = '';
    if (it.state === 'waiting' && !it.isNew && it.openCount > 0) {
      progress = '<div class="progress-mini"><div class="bar"><i style="width:' + Math.max(0, Math.min(100, it.maxScroll)) + '%"></i></div><span class="pct">读到 ' + it.maxScroll + '%</span></div>';
    }
    var acts = '<a class="btn sm" href="/v/' + encodeURIComponent(it.id) + '" data-act="open">查看</a>';
    if (it.state !== 'archived') acts += '<button type="button" class="done" data-act="done" data-id="' + esc(it.id) + '">✓ 完成</button>';
    else if (it.done) acts += '<button type="button" data-act="undone" data-id="' + esc(it.id) + '">撤销完成</button>';
    var isSel = !!selected[it.id];
    return (
      '<div class="inbox-item' + (it.isNew ? ' is-new' : '') + (isSel ? ' is-selected' : '') + '" data-state="' + it.state + '" data-id="' + esc(it.id) + '" data-agent="' + esc(it.agent || '') + '" data-job="' + esc(it.job || '') + '" tabindex="0">' +
      '<input type="checkbox" class="item-check" aria-label="选择这一项" data-id="' + esc(it.id) + '"' + (isSel ? ' checked' : '') + '>' +
      '<span class="rail"></span>' +
      '<span class="main"><span class="title-row">' + (it.isNew ? '<span class="badge-new">新</span>' : '') + '<a class="title" href="/v/' + encodeURIComponent(it.id) + '">' + esc(it.title) + '</a></span>' +
      '<span class="meta">' + bits.join('') + '</span>' + progress + '</span>' +
      '<span class="side"><span class="when">' + ago(it.createdAt) + '</span><span class="acts">' + acts + '</span></span>' +
      '</div>'
    );
  }

  function renderFilterSeg(id, values, current, allLabel) {
    var seg = $(id); if (!seg) return;
    var btns = ['<button type="button" data-v="" aria-pressed="' + (current === '' ? 'true' : 'false') + '">' + esc(allLabel) + '</button>'].concat(
      values.map(function (v) {
        var label = id === 'agent-filter' ? (labelForAgent(v)) : (labelForJob(v));
        return '<button type="button" data-v="' + esc(v) + '" aria-pressed="' + (current === v ? 'true' : 'false') + '">' + esc(label) + '</button>';
      })
    );
    seg.innerHTML = btns.join('');
  }
  function labelForAgent(agent) {
    var hit = allItems().find(function (it) { return it.agent === agent; });
    return (hit && hit.agentLabel) || agent;
  }
  function labelForJob(job) {
    var hit = allItems().find(function (it) { return it.job === job; });
    return (hit && hit.jobLabel) || job;
  }
  function allItems() {
    if (!data) return [];
    return STATES.reduce(function (acc, s) { return acc.concat(data.groups[s] || []); }, []);
  }
  function visibleItems(section) {
    return (data && data.groups[section] || []).filter(matchesFilter);
  }
  function selectedCount() { return Object.keys(selected).length; }

  function renderDigest() {
    var box = $('inbox-digest'); if (!box) return;
    if (!data || !data.digest.length) { box.innerHTML = ''; box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = data.digest.map(function (d) {
      var total = d.waiting + d.revising + d.revised;
      return '<button type="button" class="digest-chip" data-agent="' + esc(d.agent || '') + '">' +
        '<b>' + esc(d.agentLabel) + '</b><span class="n">' + total + '</span>' +
        (d.revising ? '<span class="dot revising" title="' + d.revising + ' 在改"></span>' : '') +
        (d.revised ? '<span class="dot revised" title="' + d.revised + ' 已改好"></span>' : '') +
        '</button>';
    }).join('');
  }

  // Per-section "select all" checkbox: checked when every currently-visible item in that
  // section is selected, indeterminate when only some are, hidden outside select mode.
  function renderSelectAll() {
    STATES.forEach(function (s) {
      var label = main.querySelector('.sel-all[data-section="' + s + '"]');
      if (!label) return;
      var box = label.querySelector('input');
      label.hidden = !selectMode;
      var items = visibleItems(s);
      var selCount = items.filter(function (it) { return selected[it.id]; }).length;
      box.checked = items.length > 0 && selCount === items.length;
      box.indeterminate = selCount > 0 && selCount < items.length;
      box.disabled = items.length === 0;
    });
  }

  function renderBulkBar() {
    var bar = $('inbox-bulkbar'); if (!bar) return;
    var n = selectedCount();
    bar.hidden = n === 0;
    if (n === 0) return;
    $('inbox-bulkbar-count').textContent = '已选 ' + n + ' 篇';
    $('btn-bulk-archive').textContent = '归档 ' + n + ' 篇';
  }

  function render() {
    if (!data) return;
    main.classList.toggle('select-mode', selectMode);
    if (selectBtn) selectBtn.setAttribute('aria-pressed', String(selectMode));
    STATES.forEach(function (s) {
      var items = (data.groups[s] || []).filter(matchesFilter);
      var list = $('list-' + s);
      if (!list) return;
      list.innerHTML = items.length ? items.map(itemHtml).join('') : '<div class="empty-note">这里暂时没有需要处理的文档。</div>';
      var countEl = $('count-' + s);
      if (countEl) countEl.textContent = String(items.length);
    });
    var waitingAll = (data.groups.waiting || []).filter(matchesFilter);
    var revisingAll = (data.groups.revising || []).filter(matchesFilter);
    var revisedAll = (data.groups.revised || []).filter(matchesFilter);
    var waitingNew = waitingAll.filter(function (i) { return i.isNew; }).length;
    var sum = $('inbox-summary');
    if (sum) {
      sum.innerHTML = '<b>' + waitingAll.length + '</b> 等你看' + (waitingNew ? ' · <span class="sum-new">' + waitingNew + ' 条新到</span>' : '') +
        ' &nbsp;·&nbsp; <b>' + revisingAll.length + '</b> 在改 &nbsp;·&nbsp; <b>' + revisedAll.length + '</b> 已改好待复核';
    }
    renderFilterSeg('agent-filter', data.agents, agentFilter, 'All agents');
    renderFilterSeg('job-filter', data.jobs, jobFilter, 'All jobs');
    renderDigest();
    renderSelectAll();
    renderBulkBar();
  }

  async function load() {
    try {
      data = await api('/api/doc?action=inbox', {});
      render();
    } catch (e) {
      var w = $('list-waiting');
      if (w) w.innerHTML = '<div class="empty-note">Couldn\u2019t load the inbox: ' + esc(e.message) + '</div>';
    }
  }

  // Moves every id in `ids` between groups after a done/un-done write (single or bulk): the same
  // state-reconstruction moveItem() always did, just over a list. Ids this client doesn't know
  // about (a stale view) are skipped rather than throwing.
  function moveMany(ids, toDone) {
    if (!data || !ids || !ids.length) return;
    var want = {}; ids.forEach(function (id) { want[id] = true; });
    var moved = [];
    STATES.forEach(function (fromState) {
      var keep = [];
      (data.groups[fromState] || []).forEach(function (it) { if (want[it.id]) moved.push(it); else keep.push(it); });
      data.groups[fromState] = keep;
    });
    moved.forEach(function (it) {
      it.done = toDone;
      it.state = toDone ? 'archived' : (it.openFeedbackKind ? 'revising' : (it.versionNo > 1 ? 'revised' : 'waiting'));
      data.groups[it.state].push(it);
    });
  }
  function moveItem(id, toDone) { moveMany([id], toDone); }

  // The undo action attached to every bulk-archive toast: restores exactly the ids that changed.
  // The dot-separated "· 撤销" look is the toast component's own .has-action layout (an underlined
  // button next to the message, mdshare.css); the message itself never repeats the button's label.
  function offerUndo(label, ids) {
    if (!ids || !ids.length) { toast(label); return; }
    toast(label, false, {
      label: '撤销',
      onClick: function () {
        postDone({ ids: ids, done: false })
          .then(function (r) { moveMany(r.ids && r.ids.length ? r.ids : ids, false); render(); toast('已撤销'); })
          .catch(function (err) { toast('撤销失败：' + err.message, true); });
      },
    });
  }

  function clearSelection() { selected = {}; }
  function exitSelectMode() { selectMode = false; clearSelection(); render(); }
  var selectBtn = $('btn-select-mode');

  function archiveSelection() {
    var ids = Object.keys(selected);
    if (!ids.length) return;
    var btn = $('btn-bulk-archive'); if (btn) btn.disabled = true;
    postDone({ ids: ids, done: true })
      .then(function (r) {
        moveMany(r.ids, true);
        clearSelection();
        render();
        offerUndo('已归档 ' + r.done + ' 篇', r.ids);
      })
      .catch(function (err) { toast('归档失败：' + err.message, true); })
      .finally(function () { if (btn) btn.disabled = false; });
  }

  // 整理 menu: dry-run the rule for a count, show it inline, archive for real only on confirm.
  function tidyRuleBody(key, dryRun) {
    var r = RULES[key];
    return { rule: 'older_than', days: r.days, agent: r.agent || (agentFilter || undefined), job: jobFilter || undefined, dryRun: dryRun };
  }
  function openTidyConfirm(key) {
    pendingRule = key;
    var confirm = $('tidy-confirm'), text = $('tidy-confirm-text');
    tidyMenu.querySelectorAll('.menu-item[data-rule]').forEach(function (b) { b.hidden = true; });
    text.textContent = '计算中…';
    confirm.hidden = false;
    postDone(tidyRuleBody(key, true))
      .then(function (r) { if (pendingRule === key) text.textContent = RULES[key].label(r.count); })
      .catch(function (err) { if (pendingRule === key) text.textContent = '失败：' + err.message; });
  }
  function closeTidyConfirm() {
    pendingRule = null;
    var confirm = $('tidy-confirm'); if (confirm) confirm.hidden = true;
    tidyMenu.querySelectorAll('.menu-item[data-rule]').forEach(function (b) { b.hidden = false; });
  }
  function applyTidyRule() {
    if (!pendingRule) return;
    var key = pendingRule;
    var btn = $('tidy-confirm-ok'); if (btn) btn.disabled = true;
    postDone(tidyRuleBody(key, false))
      .then(function (r) {
        moveMany(r.ids, true);
        closeTidyConfirm();
        if (window.MDSharePop) window.MDSharePop.close();
        render();
        if (r.ids && r.ids.length) offerUndo('已归档 ' + r.done + ' 篇', r.ids);
        else toast('没有符合条件的文档');
      })
      .catch(function (err) { toast('归档失败：' + err.message, true); })
      .finally(function () { if (btn) btn.disabled = false; });
  }

  main.addEventListener('click', function (e) {
    var toggle = e.target.closest('.group-head');
    if (toggle) {
      var sec = toggle.closest('.inbox-group');
      var list = $(toggle.getAttribute('data-target'));
      var collapsed = sec.classList.toggle('collapsed');
      list.hidden = collapsed;
      toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      return;
    }
    var check = e.target.closest('.item-check');
    if (check) {
      var cid = check.getAttribute('data-id');
      if (check.checked) selected[cid] = true; else delete selected[cid];
      check.closest('.inbox-item').classList.toggle('is-selected', check.checked);
      renderSelectAll();
      renderBulkBar();
      return;
    }
    var selAllBox = e.target.closest('.sel-all input');
    if (selAllBox) {
      var section = e.target.closest('.sel-all').getAttribute('data-section');
      var want = selAllBox.checked;
      visibleItems(section).forEach(function (it) { if (want) selected[it.id] = true; else delete selected[it.id]; });
      render();
      return;
    }
    var btn = e.target.closest('[data-act="done"], [data-act="undone"]');
    if (btn) {
      e.preventDefault();
      var id = btn.getAttribute('data-id');
      var done = btn.getAttribute('data-act') === 'done';
      btn.disabled = true;
      postDone({ id: id, done: done })
        .then(function () { moveItem(id, done); toast(done ? '已标记完成' : '已撤销完成'); })
        .catch(function (err) { toast('失败：' + err.message, true); })
        .finally(function () { btn.disabled = false; });
      return;
    }
    var chip = e.target.closest('.digest-chip');
    if (chip) {
      var a = chip.getAttribute('data-agent');
      agentFilter = agentFilter === a ? '' : a;
      render();
      return;
    }
  });
  function seg(id, apply) {
    var s = $(id); if (!s) return;
    s.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-v]'); if (!b) return;
      apply(b.getAttribute('data-v'));
      render();
    });
  }
  seg('agent-filter', function (v) { agentFilter = v; });
  seg('job-filter', function (v) { jobFilter = v; });

  // ---------- Select mode toggle, 整理 menu, sticky bar ----------
  if (selectBtn) selectBtn.addEventListener('click', function () {
    selectMode = !selectMode;
    if (!selectMode) clearSelection();
    render();
  });
  var bulkCancel = $('btn-bulk-cancel');
  if (bulkCancel) bulkCancel.addEventListener('click', function () { clearSelection(); render(); });
  var bulkArchive = $('btn-bulk-archive');
  if (bulkArchive) bulkArchive.addEventListener('click', archiveSelection);

  var tidyMenu = $('tidy-menu');
  var tidyBtn = $('btn-tidy');
  if (tidyBtn) tidyBtn.addEventListener('click', function () { closeTidyConfirm(); });
  if (tidyMenu) {
    if (window.MDSharePop) window.MDSharePop.bind('btn-tidy', 'tidy-menu');
    tidyMenu.addEventListener('click', function (e) {
      var item = e.target.closest('.menu-item[data-rule]');
      if (item) { openTidyConfirm(item.getAttribute('data-rule')); return; }
      if (e.target.closest('#tidy-confirm-cancel')) { closeTidyConfirm(); return; }
      if (e.target.closest('#tidy-confirm-ok')) { applyTidyRule(); return; }
    });
  }

  // Keyboard (desktop): x selects the focused row (entering select mode if needed), e archives
  // the current selection, Esc exits select mode. Never hijacks typing in a field.
  document.addEventListener('keydown', function (e) {
    if (!main.isConnected || e.ctrlKey || e.metaKey || e.altKey) return;
    var a = document.activeElement;
    if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) return;
    if (e.key === 'x' || e.key === 'X') {
      var row = a && a.closest && a.closest('.inbox-item');
      if (!row) return;
      e.preventDefault();
      if (!selectMode) { selectMode = true; }
      var id = row.getAttribute('data-id');
      if (selected[id]) delete selected[id]; else selected[id] = true;
      render();
      var again = main.querySelector('.inbox-item[data-id="' + id.replace(/"/g, '') + '"]');
      if (again) again.focus();
    } else if (e.key === 'e' || e.key === 'E') {
      if (!selectedCount()) return;
      e.preventDefault();
      archiveSelection();
    } else if (e.key === 'Escape' && selectMode) {
      exitSelectMode();
    }
  });

  load();
})();
