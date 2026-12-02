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
 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var main = $('inbox');
  if (!main) return;
  var toast = function (m, e) { if (window.MDShareToast) window.MDShareToast(m, e); };
  var STATES = ['waiting', 'revising', 'revised', 'archived'];
  var FB_LABEL = { example: '举个例子', unclear: '没看懂', wrong: '错了', expand: '展开说说', note: '备注' };
  var KIND_LABEL = { brief: 'Brief', report: 'Report', study: 'Study', research: 'Research', answer: 'Answer' };

  var data = null, agentFilter = '', jobFilter = '';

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
    return (
      '<div class="inbox-item' + (it.isNew ? ' is-new' : '') + '" data-state="' + it.state + '" data-id="' + esc(it.id) + '" data-agent="' + esc(it.agent || '') + '" data-job="' + esc(it.job || '') + '">' +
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

  function render() {
    if (!data) return;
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

  function moveItem(id, toDone) {
    if (!data) return;
    var found = null, fromState = null;
    STATES.forEach(function (s) {
      (data.groups[s] || []).forEach(function (it) { if (it.id === id) { found = it; fromState = s; } });
    });
    if (!found) return;
    data.groups[fromState] = data.groups[fromState].filter(function (it) { return it.id !== id; });
    found.done = toDone;
    found.state = toDone ? 'archived' : (found.openFeedbackKind ? 'revising' : (found.versionNo > 1 ? 'revised' : 'waiting'));
    data.groups[found.state].push(found);
    render();
  }

  main.addEventListener('click', function (e) {
    var head = e.target.closest('.group-head');
    if (head) {
      var sec = head.closest('.inbox-group');
      var list = $(head.getAttribute('data-target'));
      var collapsed = sec.classList.toggle('collapsed');
      list.hidden = collapsed;
      head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      return;
    }
    var btn = e.target.closest('[data-act="done"], [data-act="undone"]');
    if (btn) {
      e.preventDefault();
      var id = btn.getAttribute('data-id');
      var done = btn.getAttribute('data-act') === 'done';
      btn.disabled = true;
      api('/api/doc?action=done', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id, done: done }) })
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

  load();
})();
