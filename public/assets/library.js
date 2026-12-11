/* Library (/dashboard) and Settings (/settings). Owner-only pages; every call below is cookie-auth. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var toast = function (m, e) { if (window.MDShareToast) window.MDShareToast(m, e); };
  var store = { get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } } };
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  async function api(url, opts) {
    var res = await fetch(url, opts);
    var body = await res.json().catch(function () { return {}; });
    if (!res.ok && res.status !== 207) throw new Error(body.error || ('HTTP ' + res.status));
    return body;
  }
  function json(method, body) { return { method: method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }; }
  function ago(iso) {
    var d = new Date(iso), diff = Date.now() - d;
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
    if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
    if (diff < 604800000) return Math.floor(diff / 86400000) + 'd ago';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined });
  }
  function left(iso) {
    var h = (new Date(iso) - Date.now()) / 3600000;
    if (h <= 0) return 'expiring';
    if (h < 1) return '<1h left';
    if (h < 48) return Math.round(h) + 'h left';
    return Math.round(h / 24) + 'd left';
  }
  var HREF = { paste: '/v/', diagram: '/d/', archify: '/a/' };
  var ICON = { paste: '¶', diagram: '◈', archify: '⌗' };
  var KIND_LABEL = { paste: 'Doc', diagram: 'Diagram', archify: 'Archify' };
  var DELETE_URL = { paste: '/api/share?id=', diagram: '/api/diagram?id=', archify: '/api/archify?id=' };

  // ===================== Library =====================
  var items = [], filter = 'all', type = 'any', query = '', selected = new Map();
  // Full-text search (GET /api/doc?action=search): documents come from the server, ranked, with a
  // snippet; diagrams/archify are still matched by title here. Until the answer for the current
  // text arrives, the local title/preview filter is shown. Stale answers are dropped by `seq`.
  var server = { q: '', results: null, total: 0, error: '' }, extra = new Map(), seq = 0;
  // Collections (GET /api/doc?action=collection): chips above the list. A selected chip lists that
  // collection's table of contents from the server (newest version of each document, both
  // languages), so it is complete even beyond the first page of the library.
  var collections = [], coll = { slug: '', items: null, error: '' }, collSeq = 0;
  var LANG_TAG = { zh: '中文', en: 'EN' };
  function kept(p) { return !!p.pinned || (typeof p.expires_at === 'string' && p.expires_at >= '2099'); }
  function soon(p) { return !kept(p) && (new Date(p.expires_at) - Date.now()) < 48 * 3600000; }
  function inView(p) {
    if (type !== 'any' && p.kind !== type) return false;
    if (filter === 'kept' && !kept(p)) return false;
    if (filter === 'public' && !p.is_public) return false;
    if (filter === 'soon' && !soon(p)) return false;
    return true;
  }
  function matches(p) {
    if (!inView(p)) return false;
    if (query) { var q = query.toLowerCase(); if ((p.title || '').toLowerCase().indexOf(q) < 0 && (p.preview || '').toLowerCase().indexOf(q) < 0) return false; }
    return true;
  }
  function serverReady() { return !coll.slug && !!query && server.q === query && Array.isArray(server.results); }
  // Library rows for the selected collection: one per language link, reusing loaded rows.
  function collRows() {
    var out = [];
    (coll.items || []).forEach(function (e) {
      e.links.forEach(function (l) {
        var p = find(l.id);
        if (!p) { p = extra.get(l.id) || { id: l.id, kind: 'paste' }; extra.set(l.id, p); }
        if (!p.title) p.title = l.title || e.title;
        if (p.created_at == null) p.created_at = l.created_at;
        if (p.is_public == null) p.is_public = l.is_public;
        if (p.pinned == null) { p.pinned = l.pinned; p.expires_at = l.expires_at; }
        if (p.lang == null) p.lang = l.lang;
        if (!p.collection && l.in_collection) p.collection = coll.slug;
        out.push(p);
      });
    });
    return out;
  }
  function selectCollection(slug) {
    var my = ++collSeq;
    coll = { slug: slug, items: null, error: '' };
    try { var u = new URL(location.href); if (slug) u.searchParams.set('collection', slug); else u.searchParams.delete('collection'); history.replaceState(null, '', u.pathname + u.search); } catch (e) { /* ignore */ }
    renderChips(); render();
    if (!slug) return;
    api('/api/doc?action=collection&slug=' + encodeURIComponent(slug), {}).then(function (d) {
      if (my !== collSeq) return;
      coll = { slug: slug, items: d.items || [], error: '' }; render();
    }).catch(function (e) {
      if (my !== collSeq) return;
      coll = { slug: slug, items: [], error: e.message }; render();
    });
  }
  function renderChips() {
    var box = $('coll-chips'); if (!box) return;
    box.hidden = !collections.length;
    if (!collections.length) { box.innerHTML = ''; return; }
    box.innerHTML = '<span class="lbl">Collections</span>' + collections.map(function (c) {
      return '<button type="button" data-slug="' + esc(c.slug) + '" aria-pressed="' + (coll.slug === c.slug ? 'true' : 'false') + '">' + esc(c.slug) + '<span class="n">' + esc(c.count) + '</span></button>';
    }).join('') + (coll.slug ? '<a href="/c/' + encodeURIComponent(coll.slug) + '" id="coll-open">Open page →</a>' : '<a href="/c" id="coll-all">All →</a>');
  }
  // Server results reuse the library's own row object when it has one (so keep/publish state is
  // shared), otherwise become a row of their own (documents beyond the first page of the library).
  function fromServer(r) {
    var p = null;
    for (var i = 0; i < items.length; i++) if (items[i].id === r.id && items[i].kind === 'paste') { p = items[i]; break; }
    if (!p) { p = extra.get(r.id) || { id: r.id, kind: 'paste' }; extra.set(r.id, p); }
    if (!p.title) p.title = r.title;
    if (p.created_at == null) p.created_at = r.created_at;
    if (p.is_public == null) p.is_public = r.is_public;
    if (p.pinned == null) { p.pinned = r.kept; p.expires_at = r.expires_at; }
    return p;
  }
  function searchNow(q) {
    var my = ++seq;
    api('/api/doc?action=search&limit=50&q=' + encodeURIComponent(q), {}).then(function (d) {
      if (my !== seq) return;
      server = { q: q, results: d.results || [], total: d.total || 0, error: '' }; render();
    }).catch(function (e) {
      if (my !== seq) return;
      server = { q: q, results: null, total: 0, error: e.message }; render();
    });
  }
  // The match inside a snippet is wrapped in <mark>; everything is a text node (no innerHTML).
  function fillSnippet(el, text, q) {
    var lower = text.toLowerCase(), needle = q.toLowerCase(), at = 0, i;
    var exact = lower.length === text.length;
    while (exact && needle && (i = lower.indexOf(needle, at)) >= 0) {
      if (i > at) el.appendChild(document.createTextNode(text.slice(at, i)));
      var m = document.createElement('mark'); m.textContent = text.slice(i, i + needle.length); el.appendChild(m);
      at = i + needle.length;
    }
    if (at < text.length) el.appendChild(document.createTextNode(text.slice(at)));
    fitSnippet(el);
  }
  // The snippet is clamped to 2-3 lines; on a narrow row the match could land below the clamp.
  // Drop leading context (bounded) until the first <mark> is inside the visible lines.
  function fitSnippet(el) {
    var m = el.querySelector('mark');
    for (var k = 0; m && k < 12; k++) {
      if (m.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1) return;
      var first = el.firstChild;
      if (!first || first.nodeType !== 3) return;
      var t = first.textContent.replace(/^…/, '');
      if (t.length < 4) { el.removeChild(first); return; }
      // Drop a partial Latin word at the new edge (CJK has no spaces to snap to).
      first.textContent = '…' + t.slice(Math.max(4, Math.floor(t.length / 3))).replace(/^[A-Za-z0-9]+(?=[^A-Za-z0-9])/, '').replace(/^\s+/, '');
    }
  }
  function searchStatus() {
    var st = $('search-status'); if (!st) return;
    if (coll.slug) {
      st.hidden = false;
      st.textContent = coll.items ? (coll.error ? 'Could not load the collection (' + coll.error + ')' : 'Collection “' + coll.slug + '” · ' + coll.items.length + (coll.items.length === 1 ? ' document' : ' documents') + (collRows().length > coll.items.length ? ' (' + collRows().length + ' pages with translations)' : '') + (query ? ' · titles matching “' + query + '”' : '')) : 'Loading the collection…';
      st.setAttribute('data-state', coll.items ? (coll.error ? 'error' : 'done') : 'loading');
      return;
    }
    st.hidden = !query;
    if (!query) return;
    st.textContent = serverReady()
      ? (server.total ? server.total + (server.total === 1 ? ' document contains “' : ' documents contain “') + query + '”' + (server.total > server.results.length ? ' · showing the first ' + server.results.length : '') : 'No document contains “' + query + '”')
      : (server.error && server.q === query ? 'Full-text search is unavailable (' + server.error + '); matching titles only' : 'Searching titles and text…');
    st.setAttribute('data-state', serverReady() ? 'done' : (server.error && server.q === query ? 'error' : 'loading'));
  }
  // Server previews are a plain slice of the source; drop syntax a reader shouldn't see.
  function cleanPreview(s) {
    return String(s || '')
      .replace(/^-{2,}\s*(?:(?:accent|toc|layout):\s*[\w-]+\s*)+-{2,}\s*/, '')
      .replace(/:::\s*[a-z]*/g, ' ').replace(/\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/gi, ' ')
      .replace(/\{(up|down|accent)\}/g, '').replace(/:badge\[([^\]]*)\](\{\w+\})?/g, '$1').replace(/==([^=]+)==/g, '$1')
      .replace(/\s+/g, ' ').trim();
  }
  function row(p, snip) {
    var k = kept(p), sel = selected.has(p.id);
    var tags = (p.is_public ? '<span class="tag public">Public</span>' : '') + (k ? '<span class="tag kept">⭐ Kept</span>' : '<span class="tag' + (soon(p) ? ' soon' : '') + '">' + left(p.expires_at) + '</span>');
    var kindTag = p.kind !== 'paste' ? '<span class="tag kind">' + esc(p.kind === 'archify' && p.archifyKind ? p.archifyKind : KIND_LABEL[p.kind]) + '</span>' : '';
    if (p.lang && LANG_TAG[p.lang]) kindTag += '<span class="tag kind lang" lang="' + esc(p.lang) + '">' + LANG_TAG[p.lang] + '</span>';
    if (p.collection && p.collection !== coll.slug) kindTag += '<span class="tag coll" title="Collection ' + esc(p.collection) + '">' + esc(p.collection) + '</span>';
    return '<a class="lib-row' + (sel ? ' sel' : '') + '" href="' + HREF[p.kind] + encodeURIComponent(p.id) + '" data-id="' + esc(p.id) + '">' +
      '<span class="cb"><input type="checkbox" aria-label="Select ' + esc(p.title) + '"' + (sel ? ' checked' : '') + '></span>' +
      '<span class="kind-ic ' + p.kind + '" aria-hidden="true">' + ICON[p.kind] + '</span>' +
      '<span class="main"><span class="title"><b>' + esc(p.title || 'Untitled') + '</b>' + kindTag + '</span>' +
      (snip != null ? '<span class="preview snippet" data-snippet="' + esc(p.id) + '"></span>' : (p.preview ? '<span class="preview" style="display:block">' + esc(cleanPreview(p.preview)) + '</span>' : '')) + '</span>' +
      '<span class="side"><span class="acts">' +
        '<button class="btn sm" type="button" data-act="copy">Copy link</button>' +
        '<button class="btn sm" type="button" data-act="public">' + (p.is_public ? 'Unpublish' : 'Publish') + '</button>' +
        '<button class="btn sm" type="button" data-act="keep">' + (k ? 'Unkeep' : '⭐ Keep') + '</button>' +
      '</span>' + tags + '<span class="when">' + ago(p.created_at) + '</span></span></a>';
  }
  function render() {
    var list = $('lib-list'); if (!list) return;
    var shown, snippets = {};
    if (coll.slug) {
      shown = coll.items ? collRows().filter(matches) : [];
    } else if (serverReady()) {
      var q = query.toLowerCase();
      var docs = server.results.map(function (r) { snippets[r.id] = r.snippet || ''; return fromServer(r); });
      var others = items.filter(function (p) { return p.kind !== 'paste' && (p.title || '').toLowerCase().indexOf(q) >= 0; });
      shown = docs.concat(others).filter(inView);
    } else {
      shown = items.filter(matches);
    }
    searchStatus();
    var counts = { all: items.length, kept: items.filter(kept).length, public: items.filter(function (p) { return p.is_public; }).length, soon: items.filter(soon).length };
    Object.keys(counts).forEach(function (k) { var n = document.querySelector('[data-count="' + k + '"]'); if (n) n.textContent = counts[k] ? String(counts[k]) : ''; });
    var sum = $('lib-summary');
    if (sum) sum.textContent = items.length ? (items.length + ' item' + (items.length === 1 ? '' : 's') + ' · ' + counts.kept + ' kept · ' + counts.public + ' public') : 'Nothing here yet.';
    list.setAttribute('aria-busy', 'false');
    if (!items.length && !shown.length) { list.innerHTML = '<div class="lib-empty"><b>Your library is empty</b>Write something on the <a href="/#new">home page</a>, or let an agent publish through the API.</div>'; return; }
    if (!shown.length) { list.innerHTML = coll.slug && !coll.items ? '<div class="skel"></div>'.repeat(3) : '<div class="lib-empty"><b>No matches</b>' + (query ? 'Nothing matches “' + esc(query) + '”.' : 'Nothing in this view.') + '</div>'; return; }
    list.innerHTML = shown.map(function (p) { return row(p, Object.prototype.hasOwnProperty.call(snippets, p.id) && p.kind === 'paste' ? snippets[p.id] : null); }).join('');
    list.querySelectorAll('[data-snippet]').forEach(function (el) { fillSnippet(el, snippets[el.getAttribute('data-snippet')] || '', query); });
  }
  function syncBatch() {
    var bar = $('batch-bar'); if (!bar) return;
    $('batch-count').textContent = selected.size + ' selected';
    bar.classList.toggle('show', selected.size > 0);
    document.body.classList.toggle('selecting', selected.size > 0);
  }
  function find(id) { for (var i = 0; i < items.length; i++) if (items[i].id === id) return items[i]; return extra.get(id) || null; }
  async function setKeep(list, on) {
    var body = await api('/api/pin', json('PATCH', { items: list.map(function (p) { return { id: p.id, type: p.kind }; }), pinned: on }));
    var failed = {}; (body.failed || []).forEach(function (f) { failed[f.id] = true; });
    var expires = on ? '2099-12-31T00:00:00Z' : new Date(Date.now() + 7 * 864e5).toISOString();
    list.forEach(function (p) { if (!failed[p.id]) { p.pinned = on; p.expires_at = expires; } });
    return list.length - Object.keys(failed).length;
  }
  async function setPublic(list, on) {
    var autoKeep = store.get('mdshare-autokeep') !== 'off', ok = 0;
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      try {
        var withKeep = on && autoKeep && !kept(p);
        var b = await api('/api/pin', json('PATCH', Object.assign({ id: p.id, kind: p.kind, is_public: on }, withKeep ? { keep: true } : {})));
        p.is_public = on; if (b.kept) { p.pinned = true; p.expires_at = b.expires_at; }
        ok++;
      } catch (e) { /* counted below */ }
    }
    return ok;
  }
  async function remove(list) {
    var ok = 0;
    for (var i = 0; i < list.length; i++) {
      try {
        await api(DELETE_URL[list[i].kind] + encodeURIComponent(list[i].id), { method: 'DELETE' }); ok++;
        var gone = list[i].id;
        items = items.filter(function (x) { return x.id !== gone; }); extra.delete(gone);
        if (Array.isArray(server.results)) server.results = server.results.filter(function (r) { return r.id !== gone; });
      }
      catch (e) { /* counted below */ }
    }
    return ok;
  }
  function plural(n) { return n + ' item' + (n === 1 ? '' : 's'); }
  async function batch(kind) {
    var list = Array.from(selected.values()).map(function (s) { return find(s.id); }).filter(Boolean);
    if (!list.length) return;
    var bar = $('batch-bar'); bar.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
    try {
      var n;
      if (kind === 'keep' || kind === 'unkeep') { n = await setKeep(list, kind === 'keep'); toast((kind === 'keep' ? 'Kept ' : 'Unkept ') + plural(n)); }
      else if (kind === 'public' || kind === 'private') { n = await setPublic(list, kind === 'public'); toast((kind === 'public' ? 'Published ' : 'Made private: ') + plural(n) + (n < list.length ? ' (' + (list.length - n) + ' failed)' : ''), n < list.length); }
      else if (kind === 'delete') {
        if (!window.confirm('Delete ' + plural(list.length) + ' permanently? This cannot be undone.')) return;
        n = await remove(list); toast('Deleted ' + plural(n) + (n < list.length ? ' (' + (list.length - n) + ' failed)' : ''), n < list.length);
      }
      selected.clear();
    } catch (e) { toast('Failed: ' + e.message, true); }
    finally { bar.querySelectorAll('button').forEach(function (b) { b.disabled = false; }); render(); syncBatch(); }
  }
  async function rowAction(p, act, btn) {
    btn.disabled = true;
    try {
      if (act === 'copy') {
        await navigator.clipboard.writeText(location.origin + HREF[p.kind] + p.id);
        toast(p.is_public ? 'Link copied' : 'Link copied (private: others will see a sign-in page)');
      } else if (act === 'keep') { var on = !kept(p); await setKeep([p], on); toast(on ? 'Kept forever' : 'Unkept: expires in 7 days'); }
      else if (act === 'public') { var pub = !p.is_public; if (await setPublic([p], pub)) toast(pub ? (kept(p) ? 'Published and kept' : 'Published') : 'Made private'); else toast('Could not update sharing', true); }
    } catch (e) { toast('Failed: ' + e.message, true); }
    btn.disabled = false; render();
  }
  function initLibrary() {
    var list = $('lib-list'); if (!list) return;
    list.addEventListener('click', function (e) {
      var r = e.target.closest('.lib-row'); if (!r) return;
      var p = find(r.getAttribute('data-id')); if (!p) return;
      var act = e.target.closest('[data-act]');
      if (act) { e.preventDefault(); rowAction(p, act.getAttribute('data-act'), act); return; }
      var cb = e.target.closest('.cb');
      if (cb || selected.size > 0) {
        e.preventDefault();
        if (selected.has(p.id)) selected.delete(p.id); else selected.set(p.id, { id: p.id });
        r.classList.toggle('sel', selected.has(p.id));
        r.querySelector('.cb input').checked = selected.has(p.id);
        syncBatch();
      }
    });
    function seg(id, set) {
      var s = $(id); if (!s) return;
      s.addEventListener('click', function (e) {
        var b = e.target.closest('button[data-v]'); if (!b) return;
        s.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
        set(b.getAttribute('data-v')); render();
      });
    }
    seg('filter-seg', function (v) { filter = v; });
    seg('type-seg', function (v) { type = v; });
    var t; $('search').addEventListener('input', function (e) {
      clearTimeout(t);
      t = setTimeout(function () {
        query = e.target.value.trim();
        if (!query) { seq++; server = { q: '', results: null, total: 0, error: '' }; }
        render();
        if (query) searchNow(query);
      }, 250);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === '/' && document.activeElement === document.body) { e.preventDefault(); $('search').focus(); }
      if (e.key === 'Escape' && selected.size) { selected.clear(); render(); syncBatch(); }
    });
    [['b-keep', 'keep'], ['b-unkeep', 'unkeep'], ['b-public', 'public'], ['b-private', 'private'], ['b-delete', 'delete']].forEach(function (x) { $(x[0]).addEventListener('click', function () { batch(x[1]); }); });
    $('b-clear').addEventListener('click', function () { selected.clear(); render(); syncBatch(); });
    var chips = $('coll-chips');
    if (chips) chips.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-slug]'); if (!b) return;
      var slug = b.getAttribute('data-slug');
      selectCollection(coll.slug === slug ? '' : slug);
    });
    var wanted = ''; try { wanted = new URL(location.href).searchParams.get('collection') || ''; } catch (e) { /* ignore */ }
    api('/api/doc?action=collection', {}).then(function (d) {
      collections = d.collections || [];
      if (wanted && collections.some(function (c) { return c.slug === wanted; })) selectCollection(wanted); else renderChips();
    }).catch(function () { collections = []; renderChips(); });
    api('/api/pastes', {}).then(function (data) { items = Array.isArray(data) ? data : []; render(); }).catch(function (e) {
      list.innerHTML = '<div class="lib-empty"><b>Couldn’t load your library</b>' + esc(e.message) + '</div>';
    });
  }

  // ===================== Settings =====================
  var lastToken = '', lastAgentBlock = '';
  // Paste-ready instructions for an agent, built from the create response (shown once, with the
  // token, like the token itself). Uses the CLI's variable names so mdshare-cli picks them up too.
  function agentBlock(d) {
    var scopes = Array.isArray(d.scopes) ? d.scopes : null;
    var has = function (x) { return !!scopes && scopes.indexOf(x) >= 0; };
    var canWrite = !scopes || has('documents:write');
    var auth = 'curl -s -H "Authorization: Bearer $MDSHARE_AGENT_TOKEN"';
    var lines = [
      '# mdshare agent access: ' + d.name,
      '# scopes: ' + (!scopes ? 'legacy (create + read its own documents)' : (scopes.length ? scopes.join(', ') : 'none (reads only documents it created)')) + ' · ' + (d.expires_at ? 'expires ' + new Date(d.expires_at).toISOString().slice(0, 10) : 'never expires'),
      'export MDSHARE_BASE_URL=' + location.origin,
      'export MDSHARE_AGENT_TOKEN=' + d.token,
      '',
      '# who am I',
      auth + ' "$MDSHARE_BASE_URL/api/auth?action=whoami"',
      '# read a document as Markdown (a /v/<id> link works as-is)',
      auth + ' "$MDSHARE_BASE_URL/v/<id>"',
    ];
    if (has('documents:read')) lines.push('# full-text search (Chinese works too)', auth + ' "$MDSHARE_BASE_URL/api/doc?action=search&q=<url-encoded text>"');
    else lines.push('# search needs documents:read (this token reads only documents it created)');
    if (canWrite) lines.push('# publish (private; "keep": true never expires)', auth + ' -H "Content-Type: application/json" -d \'{"markdown": "# Title\\n\\nBody", "keep": true}\' "$MDSHARE_BASE_URL/api/share"');
    else lines.push('# publishing needs documents:write');
    lines.push('# CLI: mdshare-cli search "<text>" · mdshare-cli read <link> · guide: ' + location.origin + '/llms.txt');
    return lines.join('\n');
  }
  function tokenRow(t) {
    var scopes = !Array.isArray(t.scopes) ? '<span class="tag">legacy: create + own-read</span>'
      : (!t.scopes.length ? '<span class="tag">no scopes: own-read only</span>' : t.scopes.map(function (s) { return '<span class="tag scope">' + esc(s) + '</span>'; }).join(''));
    // A connected app (remote MCP, OAuth): its access token lasts an hour and renews on its own, so the date shown is when the connection lapses.
    var oauth = t.oauth ? '<span class="tag oauth" title="Connected through OAuth (Claude.ai, ChatGPT, ...). Revoke to disconnect the app.">connected app</span>' : '';
    return '<div class="token-row"><div class="main"><div class="name">' + esc(t.name) + oauth + '<span class="tag ' + esc(t.status) + '">' + esc(t.status) + '</span></div>' +
      '<div class="meta"><span>created ' + ago(t.created_at) + '</span><span>' + (t.expires_at ? (t.oauth ? 'connection lapses ' : 'expires ') + new Date(t.expires_at).toLocaleDateString() : 'never expires') + '</span><span>' + (t.last_used_at ? 'last used ' + ago(t.last_used_at) : 'never used') + '</span></div>' +
      '<div class="scopes">' + scopes + '</div></div>' +
      (t.status === 'active' ? '<button class="btn sm danger" type="button" data-revoke="' + esc(t.id) + '">Revoke</button>' : '') + '</div>';
  }
  async function loadTokens() {
    var list = $('tokens-list');
    try {
      var data = await api('/api/auth?action=tokens', {});
      var tokens = data.tokens || [];
      $('tokens-count').textContent = String(tokens.length);
      list.innerHTML = tokens.length ? tokens.map(tokenRow).join('') : '<div class="lib-empty">No tokens yet. Create one for an agent or script.</div>';
    } catch (e) { list.innerHTML = '<div class="lib-empty">Couldn’t load tokens: ' + esc(e.message) + '</div>'; }
  }
  // M2 (adversarial review, 2026-12-02): the scope/checkbox-id list used to be hard-coded here,
  // a second copy of api/_lib/agent-tokens.js's ALLOWED_SCOPES that was missing style:read/
  // style:write (so there was no documented way to mint a token the new style tools would
  // accept). api/dashboard.js now embeds the SAME list (ALLOWED_SCOPES + SCOPE_UI ids) as JSON;
  // this reads it once instead of keeping its own copy. Non-legacy scope ids only (document
  // id === 'scope-legacy' is handled separately, by its own checkbox, below).
  function scopeCatalog() {
    var el = $('scope-catalog');
    try { return el ? JSON.parse(el.textContent) : []; } catch (e) { return []; }
  }
  var SCOPE_CATALOG = scopeCatalog();

  function onLegacy() {
    var legacy = $('scope-legacy').checked;
    SCOPE_CATALOG.forEach(function (x) { $(x.id).disabled = legacy; });
    $('scope-row').style.opacity = legacy ? '0.45' : '1';
  }
  async function createToken() {
    var name = $('new-token-name').value.trim(), btn = $('btn-create-token');
    if (!name) { toast('Give the token a name', true); $('new-token-name').focus(); return; }
    btn.disabled = true;
    try {
      // Explicit scopes always, unless "Legacy" is checked (then the field is omitted entirely).
      var payload = { action: 'create_token', name: name };
      var days = $('new-token-days').value;
      if (days === 'never') payload.never_expires = true; else payload.expires_in_days = Number(days);
      if (!$('scope-legacy').checked) {
        payload.scopes = SCOPE_CATALOG.filter(function (x) { return $(x.id).checked; }).map(function (x) { return x.scope; });
      }
      var data = await api('/api/auth', json('POST', payload));
      lastToken = data.token;
      $('new-token-value').textContent = data.token;
      lastAgentBlock = agentBlock(Object.assign({ name: name }, data));
      $('new-token-agent').textContent = lastAgentBlock;
      $('new-token-reveal').hidden = false;
      $('new-token-name').value = '';
      $('scope-legacy').checked = false;
      SCOPE_CATALOG.forEach(function (x) { $(x.id).checked = x.scope === 'documents:read'; });
      onLegacy();
      toast('Token created. Copy it now');
      loadTokens();
    } catch (e) { toast('Failed: ' + e.message, true); }
    btn.disabled = false;
  }
  function initSettings() {
    if (!$('settings')) return;
    var ak = $('pref-autokeep');
    ak.checked = store.get('mdshare-autokeep') !== 'off';
    ak.addEventListener('change', function () { store.set('mdshare-autokeep', ak.checked ? 'on' : 'off'); toast(ak.checked ? 'Publishing will keep documents' : 'Publishing won’t change expiry'); });
    $('api-base-example').textContent = location.origin + '/api/…';
    $('scope-legacy').addEventListener('change', onLegacy);
    $('btn-create-token').addEventListener('click', createToken);
    $('new-token-name').addEventListener('keydown', function (e) { if (e.key === 'Enter') createToken(); });
    $('btn-copy-token').addEventListener('click', function () { if (lastToken) navigator.clipboard.writeText(lastToken).then(function () { toast('Copied'); }, function () { toast('Copy failed: select it manually', true); }); });
    $('btn-copy-agent').addEventListener('click', function () { if (lastAgentBlock) navigator.clipboard.writeText(lastAgentBlock).then(function () { toast('Agent instructions copied'); }, function () { toast('Copy failed: select it manually', true); }); });
    $('tokens-list').addEventListener('click', async function (e) {
      var b = e.target.closest('[data-revoke]'); if (!b) return;
      if (!window.confirm('Revoke this token? Anything using it gets 401s immediately.')) return;
      b.disabled = true; b.textContent = 'Revoking…';
      try { await api('/api/auth', json('DELETE', { action: 'revoke_token', id: b.getAttribute('data-revoke') })); toast('Token revoked'); loadTokens(); }
      catch (err) { toast('Failed: ' + err.message, true); b.disabled = false; b.textContent = 'Revoke'; }
    });
    // Users other than the owner (P3): a fresh private entry link; the old one stops working at once.
    if ($('btn-entry-link')) $('btn-entry-link').addEventListener('click', async function () {
      if (!window.confirm('Get a new entry link? Your current link stops working right away.')) return;
      var btn = $('btn-entry-link'); btn.disabled = true;
      try {
        var d = await api('/api/auth?action=entry-link', json('POST', {}));
        $('entry-link-value').textContent = d.entry_url; $('entry-link-reveal').hidden = false;
        toast('New entry link ready. The old one no longer works');
      } catch (err) { toast('Couldn’t make a new link: ' + err.message, true); }
      btn.disabled = false;
    });
    if ($('btn-copy-entry')) $('btn-copy-entry').addEventListener('click', function () { var v = $('entry-link-value').textContent; if (v) navigator.clipboard.writeText(v).then(function () { toast('Copied'); }, function () { toast('Copy failed: select it manually', true); }); });
    // Delete my account (users other than the owner): a type-to-confirm panel, then POST delete-account.
    // The download is a plain link to GET /api/auth?action=export (the browser streams it to disk).
    if ($('btn-delete-open')) {
      var panel = $('delete-panel'), typed = $('delete-confirm'), go = $('btn-delete-account'), err = $('delete-error');
      var matches = function () { return typed.value.trim().toLowerCase() === 'delete my account'; };
      var closePanel = function () { panel.hidden = true; $('btn-delete-open').setAttribute('aria-expanded', 'false'); typed.value = ''; go.disabled = true; err.hidden = true; };
      $('btn-delete-open').addEventListener('click', function () { panel.hidden = false; $('btn-delete-open').setAttribute('aria-expanded', 'true'); typed.focus(); });
      $('btn-delete-cancel').addEventListener('click', closePanel);
      typed.addEventListener('input', function () { go.disabled = !matches(); });
      typed.addEventListener('keydown', function (e) { if (e.key === 'Enter' && matches()) go.click(); });
      go.addEventListener('click', async function () {
        if (!matches()) return;
        go.disabled = true; typed.disabled = true; go.textContent = 'Deleting…'; err.hidden = true;
        try {
          await api('/api/auth?action=delete-account', json('POST', { confirm: typed.value }));
          location.href = '/?account=deleted';
        } catch (e) {
          err.textContent = 'Not deleted: ' + e.message; err.hidden = false;
          typed.disabled = false; go.disabled = !matches(); go.textContent = 'Delete everything';
        }
      });
    }
    $('btn-signout').addEventListener('click', async function () {
      try { await api('/api/auth', json('POST', { action: 'logout' })); } catch (e) { /* cookie may already be gone */ }
      location.href = '/';
    });
    loadTokens();
  }

  // ===================== Settings → Rules =====================
  // GET /api/doc?action=rules: the owner's cookie session sees every status; answering a
  // proposal's question card (api/doc.js's `feedback` action) is what actually activates/
  // retires it -- this panel's own buttons only ever retire/restore an ALREADY-DECIDED rule
  // (api/_lib/rules.js setRuleStatus() refuses a still-`proposed` row server-side too).
  var CATEGORY_LABEL = { writing: 'Writing', communication: 'Communication', process: 'Process', work: 'Work' };
  var STATUS_LABEL = { proposed: 'Proposed', active: 'Active', retired: 'Retired' };
  function ruleRow(r) {
    var syncTag = r.sync_to_agents ? '<span class="tag kept">synced to agents</span>' : '<span class="tag">Kit-only</span>';
    var actions;
    if (r.status === 'active') actions = '<button class="btn sm" type="button" data-rule-retire="' + esc(r.id) + '">Retire</button>';
    else if (r.status === 'retired') actions = '<button class="btn sm" type="button" data-rule-restore="' + esc(r.id) + '">Restore</button>';
    else actions = '<span class="tag">Answer its question card to decide</span>';
    return '<div class="token-row rule-row" data-status="' + esc(r.status) + '"><div class="main">' +
      '<div class="name">' + esc(CATEGORY_LABEL[r.category] || r.category) + ' · <span class="tag ' + esc(r.status) + '">' + esc(STATUS_LABEL[r.status] || r.status) + '</span> ' + syncTag + '</div>' +
      '<div class="preview" style="display:block">' + esc(r.text) + '</div>' +
      '<div class="meta"><span>scope: ' + esc(r.scope) + '</span><span>created ' + ago(r.created_at) + '</span>' + (r.read_count ? '<span>read ' + esc(r.read_count) + 'x</span>' : '') + '</div></div>' +
      actions + '</div>';
  }
  async function loadRules() {
    var list = $('rules-list'); if (!list) return;
    try {
      var data = await api('/api/doc?action=rules', {});
      var rules = data.rules || [];
      $('rules-count').textContent = String(rules.length);
      list.innerHTML = rules.length ? rules.map(ruleRow).join('') : '<div class="lib-empty">No rules yet. They appear here once a repeated correction is proposed.</div>';
    } catch (e) { list.innerHTML = '<div class="lib-empty">Couldn’t load rules: ' + esc(e.message) + '</div>'; }
  }
  function initRules() {
    var list = $('rules-list'); if (!list) return;
    list.addEventListener('click', async function (e) {
      var b = e.target.closest('[data-rule-retire],[data-rule-restore]'); if (!b) return;
      var retiring = b.hasAttribute('data-rule-retire');
      var id = b.getAttribute(retiring ? 'data-rule-retire' : 'data-rule-restore');
      b.disabled = true;
      try {
        await api('/api/doc?action=rules', json('POST', { id: id, setStatus: retiring ? 'retired' : 'active' }));
        toast(retiring ? 'Rule retired' : 'Rule restored');
        loadRules();
      } catch (err) { toast('Failed: ' + err.message, true); b.disabled = false; }
    });
    loadRules();
  }

  // ===================== Settings → Reading =====================
  // The Reading card that api/dashboard.js renders is rebuilt here with every reading preference, a
  // live sample and Reset. The controls carry the Aa menu's ids, so app.js binds and stores them the
  // same way (localStorage on this device) and every page follows. Static markup only; this block
  // calls no API and leaves the rest of Settings alone.
  var READING_PANEL = '<div class="set-head"><div><h2>Reading<span class="h-zh" lang="zh">阅读设置</span></h2>' +
    '<p>Applies on this device to every document you open. The Aa menu on a document changes the same settings.</p></div>' +
    '<button class="btn sm" type="button" id="reading-reset">Reset to defaults</button></div>' +
    '<div class="reading-grid"><div class="reading-controls">' +
    '<div class="set-row stack" id="style-row"><span class="lbl">Style<small>Press is the default look; Classic is the previous one. Applies on this device.</small></span><div class="seg wrap" id="style-seg" role="group" aria-label="Style"></div></div>' +
    '<div class="set-row stack"><span class="lbl">Theme</span><div class="seg" id="theme-seg" role="group" aria-label="Theme"><button type="button" data-v="light">Light</button><button type="button" data-v="paper">Paper</button><button type="button" data-v="dark">Dark</button><button type="button" data-v="system">System</button></div></div>' +
    '<div class="set-row stack"><span class="lbl">Skin<small>How the whole page looks; the words never change.</small></span><div class="seg wrap" id="skin-seg" role="group" aria-label="Skin"><button type="button" data-v="auto">Auto</button><button type="button" data-v="warm">Warm</button><button type="button" data-v="studio">Studio</button><button type="button" data-v="editorial">Editorial</button><button type="button" data-v="terminal">Terminal</button><button type="button" data-v="notion">Notion</button><button type="button" data-v="digest">Digest</button><button type="button" data-v="origin">Origin</button><button type="button" data-v="linear">Linear</button><button type="button" data-v="raft">Raft</button><button type="button" data-v="research">Research</button><button type="button" data-v="press">Press</button></div></div>' +
    '<div class="set-row stack"><span class="lbl">Text size</span><div class="aa-size"><button type="button" id="zoom-out" aria-label="Smaller text">A−</button><output id="zoom-val">100%</output><button type="button" id="zoom-in" aria-label="Larger text">A+</button><button class="btn sm ghost" type="button" id="zoom-reset">Reset</button></div></div>' +
    '<div class="set-row stack"><span class="lbl">Font</span><div class="seg" id="font-seg" role="group" aria-label="Font"><button type="button" data-v="sans">Sans</button><button type="button" data-v="serif">Serif</button></div></div>' +
    '<div class="set-row stack"><span class="lbl">Line spacing</span><div class="seg" id="leading-seg" role="group" aria-label="Line spacing"><button type="button" data-v="compact">Compact</button><button type="button" data-v="comfortable">Comfortable</button><button type="button" data-v="loose">Loose</button></div></div>' +
    '<div class="set-row stack"><span class="lbl">Width<small>Wide gives tables and diagrams more room; text keeps a readable line length.</small></span><div class="seg" id="width-seg" role="group" aria-label="Width"><button type="button" data-v="standard">Standard</button><button type="button" data-v="wide">Wide</button></div></div>' +
    '<div class="set-row stack"><span class="lbl">Tables<small>Auto picks a table or cards for each table and screen.</small></span><div class="seg" id="tables-seg" role="group" aria-label="Tables"><button type="button" data-v="auto">Auto</button><button type="button" data-v="table">Table</button><button type="button" data-v="cards">Cards</button></div></div>' +
    '<div class="set-row"><label class="lbl" for="motion-toggle">Motion<small id="motion-note">Gentle fade-ins and count-ups</small></label><label class="switch"><input type="checkbox" id="motion-toggle" checked><span></span></label></div>' +
    '<div class="set-row"><label class="lbl" for="gloss-toggle">Term hints<small>Show 术语（解释） as a dotted term with a hover hint instead of inline text.</small></label><label class="switch"><input type="checkbox" id="gloss-toggle"><span></span></label></div>' +
    '</div><figure class="reading-sample" id="reading-sample"><figcaption>Preview</figcaption>' +
    '<div class="prose" lang="en"><h3>A calm page for long answers</h3><p>Good reading type is mostly space: a comfortable size, room between the lines, and lines that are not too long. Change a setting and this text follows.</p></div>' +
    '<div class="prose cjk" lang="zh"><p>好的排版让长文更好读：字号合适，行距舒展，一行不要太长。改一项设置，这段文字马上跟着变。</p></div>' +
    '</figure></div>';
  function readingPanel() {
    var page = $('settings'); if (!page) return;
    var seg = page.querySelector('#theme-seg'), card = seg && seg.closest('.set-card');
    if (!card) {
      var list = page.querySelector('.settings'); if (!list) return;
      card = document.createElement('section'); card.className = 'set-card';
      list.insertBefore(card, list.children[1] || null);
    }
    card.id = 'reading'; card.classList.add('reading-card');
    card.innerHTML = READING_PANEL;
    $('reading-reset').addEventListener('click', function () {
      if (!window.MDSharePrefs) return;
      window.MDSharePrefs.reset();
      toast('Reading settings are back to the defaults');
    });
    if (window.MDSharePrefs) window.MDSharePrefs.bind();
  }

  initLibrary();
  readingPanel();
  initSettings();
  initRules();
})();
