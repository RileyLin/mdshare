// public/assets/shelf.js — Bookshelf v0 (2026-12-01). Two pages: the Shelf home (#shelf) and a
// topic page (#topic). Both owner-only (dashboard.js gates the page itself); every call below is
// cookie-auth against api/doc.js's topics/topic/shelf/search/topicedit actions.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var toast = function (m, e) { if (window.MDShareToast) window.MDShareToast(m, e); };
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  async function api(url, opts) {
    var res = await fetch(url, opts);
    var body = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(body.error || ('HTTP ' + res.status));
    return body;
  }
  function json(method, body) { return { method: method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }; }
  var HREF = { paste: '/v/' };

  // ---------- Covers: typographic book covers, generated from the doc's title/topic/skin --
  // never an image (v0.1 redesign, 2026-12-01 fix round: the old cover was a giant first-letter
  // monogram with a tiny title -- the title IS the cover now: large, well-set, dominant). Tone is
  // keyed by TOPIC slug when known (so a whole shelf reads as one consistent colour family at a
  // glance -- the brief's "shelves read as distinct"), falling back to the doc id for untagged/
  // recent/continue-reading rows where no single topic applies.
  function hash(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); }
  // Same "agent:<id>:<source>[:detail]" origin convention as api/_lib/activity.js's parseOrigin()
  // (public/llms.txt), reimplemented minimally here for the filter chips and the agent select --
  // this page never needs the full inbox grouping, only a friendly label and the raw job key.
  var ORIGIN_RE = /^agent:([A-Za-z0-9_-]+):(cron|telegram|subagent|main)(?::(.+))?$/;
  function parseOriginJob(origin) {
    var m = origin && ORIGIN_RE.exec(origin);
    if (!m) return { job: origin ? 'other' : null, label: origin ? origin : 'No source' };
    var source = m[2], detail = m[3];
    var job = source + (detail ? ':' + detail : '');
    var label = source === 'cron' ? ('Cron · ' + (detail || '')) : source === 'telegram' ? 'Telegram' : source === 'subagent' ? ('Subagent · ' + (detail || '')) : 'Main chat';
    return { job: job, label: label };
  }
  function ago(iso) {
    if (!iso) return '';
    var d = new Date(iso), diff = Date.now() - d;
    if (diff < 86400000) return 'today';
    if (diff < 172800000) return 'yesterday';
    if (diff < 2592000000) return Math.floor(diff / 86400000) + 'd ago';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  function coverHtml(doc, opts) {
    opts = opts || {};
    var toneKey = opts.topicSlug || doc.id;
    var tone = hash(toneKey) % 6;
    var lang = doc.lang === 'zh' ? '中' : doc.lang === 'en' ? 'EN' : '';
    var progress = opts.maxScroll != null ? '<div class="cover-progress"><i style="width:' + Math.max(2, Math.min(100, opts.maxScroll)) + '%"></i></div>' : '';
    var topicLine = opts.topicLabel ? esc(opts.topicLabel) : (opts.untagged ? '未分类' : '');
    return '<a class="cover" href="' + HREF.paste + encodeURIComponent(doc.id) + '" data-id="' + esc(doc.id) + '">' +
      '<div class="cover-face" data-tone="' + tone + '">' +
        '<span class="cover-spine" aria-hidden="true"></span>' +
        '<div class="cover-head">' +
          '<span class="cover-topic">' + topicLine + '</span>' +
          (lang ? '<span class="cover-lang" lang="' + doc.lang + '">' + esc(lang) + '</span>' : '') +
        '</div>' +
        '<span class="cover-title"' + (doc.lang ? ' lang="' + doc.lang + '"' : '') + '>' + esc(doc.title || 'Untitled') + '</span>' +
        '<span class="cover-date">' + esc(ago(doc.created_at)) + '</span>' +
        progress +
      '</div>' +
    '</a>';
  }
  function track(docs, opts) { return docs.length ? docs.map(function (d) { return coverHtml(d, opts); }).join('') : ''; }

  // ================= Shelf home =================
  function initShelf() {
    var root = $('shelf'); if (!root) return;
    var query = '', seq = 0;

    function renderBody(data) {
      var contRow = $('shelf-row-continue'), contTrack = $('shelf-track-continue');
      if (data.continueReading && data.continueReading.length) {
        contRow.hidden = false;
        contTrack.innerHTML = track(data.continueReading, { maxScroll: null }).length
          ? data.continueReading.map(function (d) { return coverHtml(d, { maxScroll: d.maxScroll }); }).join('')
          : '';
      } else contRow.hidden = true;

      $('shelf-track-recent').innerHTML = data.recent && data.recent.length
        ? track(data.recent)
        : '<p class="shelf-empty-row">Nothing published yet.</p>';

      var box = $('shelf-topics');
      box.setAttribute('aria-busy', 'false');
      var rows = (data.shelves || []).map(function (s) {
        return '<section class="shelf-row"><div class="shelf-row-head"><h2>' + esc(s.label) + '<span class="en">' + s.count + '</span></h2>' +
          '<a class="shelf-open" href="/topic/' + encodeURIComponent(s.slug) + '">Open shelf →</a></div>' +
          '<div class="shelf-track">' + track(s.docs, { topicSlug: s.slug, topicLabel: s.label }) + '</div></section>';
      });
      if (data.untaggedCount > 0) {
        rows.push('<section class="shelf-row"><div class="shelf-row-head"><h2>未分类<span class="en">' + data.untaggedCount + ' not yet tagged</span></h2></div>' +
          '<p class="shelf-empty-row">New documents are tagged automatically; older ones catch up via the backfill script.</p></section>');
      }
      box.innerHTML = rows.length ? rows.join('') : '<p class="shelf-empty-row">No topics yet — publish a few documents and they will sort themselves onto shelves.</p>';
    }

    function populateFilters(topics, recentDocs) {
      var tsel = $('shelf-filter-topic');
      tsel.innerHTML = '<option value="">All topics</option>' + topics.map(function (t) { return '<option value="' + esc(t.slug) + '">' + esc(t.label) + ' (' + t.count + ')</option>'; }).join('');
      var seen = {}, jobs = [];
      (recentDocs || []).forEach(function (d) {
        var j = parseOriginJob(d.origin);
        if (j.job && !seen[j.job]) { seen[j.job] = true; jobs.push(j); }
      });
      var asel = $('shelf-filter-agent');
      asel.innerHTML = '<option value="">Any source</option>' + jobs.map(function (j) { return '<option value="' + esc(j.job) + '">' + esc(j.label) + '</option>'; }).join('');
    }

    function renderResults(data) {
      var box = $('shelf-results'), status = $('shelf-search-status');
      $('shelf-body').hidden = true;
      box.hidden = false;
      status.hidden = false;
      var n = data.results.length;
      var semN = data.results.filter(function (r) { return r.semantic; }).length;
      var exactN = n - semN;
      // v0.1: exact phrase hits always come first (unchanged); when the page had room, semantic
      // neighbours fill the rest -- said here so it reads as a deliberate second tier, not a
      // vague "results" count (bookshelf-2026-12-01-v01/REPORT.md: this is the fix for the
      // benchmark's "0/3 vague queries found anything" gap).
      status.textContent = n
        ? (exactN ? (exactN + (exactN === 1 ? ' result' : ' results')) : '0 exact matches') + (semN ? ', ' + semN + ' more by meaning' : '') + (data.filtered ? ' (filtered)' : '')
        : 'No matches for “' + query + '”' + (data.filtered ? ' with these filters' : '');
      status.setAttribute('data-state', n ? 'done' : 'empty');
      box.innerHTML = data.results.map(function (r) {
        return '<a class="shelf-result" href="/v/' + encodeURIComponent(r.id) + '">' +
          '<p class="title">' + esc(r.title) + (r.semantic ? '<span class="tag sem">by meaning</span>' : '') + '</p>' +
          '<p class="snippet" data-snip="' + esc(r.id) + '"></p>' +
          '<p class="meta"><span class="tag">' + esc(ago(r.created_at)) + '</span></p>' +
        '</a>';
      }).join('');
      box.querySelectorAll('[data-snip]').forEach(function (el, i) { fillSnippet(el, data.results[i].snippet || '', query); });
    }
    function fillSnippet(el, text, q) {
      var lower = text.toLowerCase(), needle = q.toLowerCase(), at = 0, i;
      while (needle && (i = lower.indexOf(needle, at)) >= 0) {
        if (i > at) el.appendChild(document.createTextNode(text.slice(at, i)));
        var m = document.createElement('mark'); m.textContent = text.slice(i, i + needle.length); el.appendChild(m);
        at = i + needle.length;
      }
      if (at < text.length) el.appendChild(document.createTextNode(text.slice(at)));
    }

    function currentFilters() {
      return { topic: $('shelf-filter-topic').value, agent: $('shelf-filter-agent').value, date_from: $('shelf-filter-from').value, date_to: $('shelf-filter-to').value };
    }
    function runSearch() {
      var my = ++seq;
      var f = currentFilters();
      var qs = 'q=' + encodeURIComponent(query) + '&limit=30';
      if (f.topic) qs += '&topic=' + encodeURIComponent(f.topic);
      if (f.agent) qs += '&agent=' + encodeURIComponent(f.agent);
      if (f.date_from) qs += '&date_from=' + encodeURIComponent(f.date_from);
      if (f.date_to) qs += '&date_to=' + encodeURIComponent(f.date_to);
      api('/api/doc?action=search&' + qs, {}).then(function (d) { if (my === seq) renderResults(d); })
        .catch(function (e) { if (my !== seq) return; $('shelf-search-status').hidden = false; $('shelf-search-status').setAttribute('data-state', 'error'); $('shelf-search-status').textContent = 'Search failed: ' + e.message; });
    }
    function showShelves() { $('shelf-results').hidden = true; $('shelf-body').hidden = false; $('shelf-search-status').hidden = true; }

    var t;
    $('shelf-search').addEventListener('input', function (e) {
      clearTimeout(t);
      t = setTimeout(function () {
        query = e.target.value.trim();
        if (!query) { seq++; showShelves(); return; }
        runSearch();
      }, 250);
    });
    ['shelf-filter-topic', 'shelf-filter-agent', 'shelf-filter-from', 'shelf-filter-to'].forEach(function (id) {
      $(id).addEventListener('change', function () { if (query) runSearch(); });
    });
    $('shelf-filter-toggle').addEventListener('click', function () {
      var box = $('shelf-filters'), open = box.hidden;
      box.hidden = !open;
      this.setAttribute('aria-expanded', String(open));
    });
    $('shelf-filter-clear').addEventListener('click', function () {
      $('shelf-filter-topic').value = ''; $('shelf-filter-agent').value = ''; $('shelf-filter-from').value = ''; $('shelf-filter-to').value = '';
      if (query) runSearch();
    });

    Promise.all([api('/api/doc?action=shelf', {}), api('/api/doc?action=topics', {})]).then(function (r) {
      renderBody(r[0]);
      populateFilters(r[1].topics || [], (r[0].recent || []).concat(r[0].continueReading || []));
    }).catch(function (e) {
      $('shelf-topics').innerHTML = '<p class="shelf-empty-row">Couldn\u2019t load your bookshelf: ' + esc(e.message) + '</p>';
    });
  }

  // ================= Topic page =================
  function initTopic() {
    var root = $('topic'); if (!root) return;
    var slug = root.getAttribute('data-slug') || '';
    if (!slug) { $('topic-summary').textContent = 'No topic given.'; return; }

    function itemHtml(f) {
      var versions = f.versionCount > 1 ? '<span class="tag">v' + f.versionCount + '</span>' : '';
      var lang = f.lang === 'zh' ? '<span class="tag" lang="zh">中文</span>' : f.lang === 'en' ? '<span class="tag">EN</span>' : '';
      var job = parseOriginJob(f.origin);
      var src = job.job ? '<span class="tag">' + esc(job.label) + '</span>' : '';
      return '<li class="topic-item"><a class="topic-link" href="/v/' + encodeURIComponent(f.headId) + '">' +
        '<p class="t-title">' + esc(f.title) + '</p>' +
        '<p class="t-meta"><span class="t-date">' + esc(ago(f.createdAt)) + '</span>' + versions + lang + src + '</p>' +
      '</a></li>';
    }

    function renderMenu(allTopics) {
      var sel = $('topic-merge-select');
      sel.innerHTML = allTopics.filter(function (t) { return t.slug !== slug; }).map(function (t) { return '<option value="' + esc(t.slug) + '">' + esc(t.label) + '</option>'; }).join('');
    }

    function load() {
      Promise.all([api('/api/doc?action=topic&slug=' + encodeURIComponent(slug), {}), api('/api/doc?action=topics', {})]).then(function (r) {
        var data = r[0];
        document.title = data.label + ' \u00b7 Bookshelf \u2014 mdshare';
        $('topic-title').textContent = data.label;
        $('topic-summary').textContent = data.total + (data.total === 1 ? ' document' : ' documents') + ' \u00b7 newest first';
        $('topic-rename-input').value = data.label;
        renderMenu(r[1].topics || []);
        var list = $('topic-timeline');
        list.setAttribute('aria-busy', 'false');
        list.innerHTML = data.families.length ? data.families.map(itemHtml).join('') : '<li class="shelf-empty-row" style="list-style:none">Nothing tagged here yet.</li>';
      }).catch(function (e) {
        $('topic-summary').textContent = 'Couldn\u2019t load this topic: ' + e.message;
      });
    }

    var menuWrap = $('topic-menu-wrap'), menuBtn = $('btn-topic-menu'), menu = $('topic-menu');
    menuBtn.addEventListener('click', function () {
      var open = menu.classList.toggle('open');
      menuBtn.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', function (e) { if (!menuWrap.contains(e.target)) { menu.classList.remove('open'); menuBtn.setAttribute('aria-expanded', 'false'); } });

    $('topic-rename-go').addEventListener('click', async function () {
      var label = $('topic-rename-input').value.trim();
      if (!label) { toast('Give the topic a name', true); return; }
      try { await api('/api/doc', json('POST', { action: 'topicedit', slug: slug, label: label })); toast('Renamed'); load(); }
      catch (e) { toast('Failed: ' + e.message, true); }
    });
    $('topic-merge-go').addEventListener('click', async function () {
      var into = $('topic-merge-select').value;
      if (!into) { toast('Pick a topic to merge into', true); return; }
      if (!window.confirm('Merge "' + slug + '" into "' + into + '"? This cannot be undone.')) return;
      try { await api('/api/doc', json('POST', { action: 'topicedit', slug: slug, mergeInto: into })); toast('Merged'); location.href = '/topic/' + encodeURIComponent(into); }
      catch (e) { toast('Failed: ' + e.message, true); }
    });

    load();
  }

  initShelf();
  initTopic();
})();
