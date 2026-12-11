// GET /api/dashboard (/dashboard) -- the owner's Library; ?view=settings (/settings) -- Settings;
// ?view=inbox (/inbox) -- the Inbox (migration 018): "what did my agents deliver, what needs me,
// what have I read", one glanceable view across every agent/job. All owner-only; without the owner
// cookie the same URL shows the sign-in card (401), which reloads in place after login. Data comes
// from /api/doc?action=inbox|done (see /assets/inbox.js), /api/pastes, /api/pin, /api/auth (see
// /assets/library.js); this handler only renders the shell.
import { checkAuthAndRefresh } from './auth.js';
import { sessionOwner, SITE_OWNER_UID } from './_lib/tenant.js';
import { head, header, libraryNav, toast, scripts, loginPage, ENTRY_LINK_HINT, CSP_PAGE, ASSET_V, esc, jsonForScript } from './_lib/ui.js';
import { withErrors } from './_lib/events.js';
import { ALLOWED_SCOPES, SCOPE_UI } from './_lib/agent-tokens.js';

function shell({ current, body, title, extraHead = '', scriptList = ['app', 'library'], pressShell = false }) {
  const right = '<a class="btn primary" href="/#new" id="btn-new">New</a>';
  return `${head({ title: `${title} — mdshare`, extraHead, shell: pressShell ? 'shelf' : '' })}
<body data-view="${current}">
${header({ nav: libraryNav(current), right })}
${body}
${toast()}
${scripts(scriptList)}
</body></html>`;
}

const INBOX = `<main class="page" id="inbox">
  <div class="page-head"><div><h1>Inbox</h1><p id="inbox-summary">What your agents delivered, what needs you, what you've read.</p></div>
    <div class="page-head-tools">
      <button type="button" class="btn sm" id="btn-select-mode" aria-pressed="false">选择</button>
      <div class="menu-wrap pop-anchor" id="tidy-menu-wrap">
        <button type="button" class="btn sm" id="btn-tidy" aria-haspopup="true" aria-expanded="false">整理 ⌄</button>
        <div class="popover" id="tidy-menu" role="menu">
          <button type="button" class="menu-item" data-rule="older7" role="menuitem">归档 7 天前的</button>
          <button type="button" class="menu-item" data-rule="older14" role="menuitem">归档 14 天前的</button>
          <button type="button" class="menu-item" data-rule="other" role="menuitem">归档所有未标来源的（其他）</button>
          <div class="menu-confirm" id="tidy-confirm" hidden>
            <p id="tidy-confirm-text"></p>
            <div class="menu-confirm-acts">
              <button type="button" class="btn sm" id="tidy-confirm-cancel">取消</button>
              <button type="button" class="btn sm primary" id="tidy-confirm-ok">归档</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
  <div class="inbox-digest" id="inbox-digest" aria-label="Per-agent summary"></div>
  <div class="inbox-filters">
    <div class="seg" id="agent-filter" role="group" aria-label="Filter by agent"><button type="button" data-v="" aria-pressed="true">All agents</button></div>
    <div class="seg" id="job-filter" role="group" aria-label="Filter by job"><button type="button" data-v="" aria-pressed="true">All jobs</button></div>
  </div>
  <section class="inbox-group" data-state="waiting">
    <div class="group-head-row">
      <button class="group-head" type="button" data-target="list-waiting" aria-expanded="true">
        <span class="dot waiting"></span><span class="g-title">等你看</span><span class="g-count" id="count-waiting"></span>
        <span class="g-chev">⌄</span>
      </button>
      <label class="sel-all" data-section="waiting" hidden><input type="checkbox" aria-label="全选本组"></label>
    </div>
    <div class="group-list" id="list-waiting"></div>
  </section>
  <section class="inbox-group" data-state="revising">
    <div class="group-head-row">
      <button class="group-head" type="button" data-target="list-revising" aria-expanded="true">
        <span class="dot revising"></span><span class="g-title">你提了意见、在改</span><span class="g-count" id="count-revising"></span>
        <span class="g-chev">⌄</span>
      </button>
      <label class="sel-all" data-section="revising" hidden><input type="checkbox" aria-label="全选本组"></label>
    </div>
    <div class="group-list" id="list-revising"></div>
  </section>
  <section class="inbox-group" data-state="revised">
    <div class="group-head-row">
      <button class="group-head" type="button" data-target="list-revised" aria-expanded="true">
        <span class="dot revised"></span><span class="g-title">已改好</span><span class="g-count" id="count-revised"></span>
        <span class="g-chev">⌄</span>
      </button>
      <label class="sel-all" data-section="revised" hidden><input type="checkbox" aria-label="全选本组"></label>
    </div>
    <div class="group-list" id="list-revised"></div>
  </section>
  <section class="inbox-group collapsed" data-state="archived">
    <div class="group-head-row">
      <button class="group-head" type="button" data-target="list-archived" aria-expanded="false">
        <span class="dot archived"></span><span class="g-title">已读 / 归档</span><span class="g-count" id="count-archived"></span>
        <span class="g-chev">⌄</span>
      </button>
      <label class="sel-all" data-section="archived" hidden><input type="checkbox" aria-label="全选本组"></label>
    </div>
    <div class="group-list" id="list-archived" hidden></div>
  </section>
  <div class="inbox-bulkbar" id="inbox-bulkbar" hidden>
    <span id="inbox-bulkbar-count"></span>
    <div class="inbox-bulkbar-acts">
      <button type="button" class="btn sm" id="btn-bulk-cancel">取消</button>
      <button type="button" class="btn sm primary" id="btn-bulk-archive">归档 0 篇</button>
    </div>
  </div>
</main>`;

const SHELF = `<main class="page shelf-home" id="shelf">
  <div class="shelf-hero">
    <p class="shelf-eyebrow">我的书架</p>
    <h1>Bookshelf</h1>
    <p class="shelf-sub">好读、找得回 — everything you and your agents have written, organized the way you'd actually look for it again.</p>
    <div class="shelf-search">
      <div class="shelf-search-row">
        <input class="input" id="shelf-search" type="search" placeholder="找点什么…标题、正文，中文也行 (search titles and full text)" autocomplete="off" aria-label="Search your bookshelf">
        <button type="button" class="btn sm" id="shelf-filter-toggle" aria-expanded="false" aria-controls="shelf-filters">Filters</button>
      </div>
      <div class="shelf-filters" id="shelf-filters" role="group" aria-label="Filters" hidden>
        <select class="select sm" id="shelf-filter-topic" aria-label="Topic"><option value="">All topics</option></select>
        <select class="select sm" id="shelf-filter-agent" aria-label="Source"><option value="">Any source</option></select>
        <label class="shelf-date">From<input class="input sm" id="shelf-filter-from" type="date"></label>
        <label class="shelf-date">To<input class="input sm" id="shelf-filter-to" type="date"></label>
        <button type="button" class="btn sm ghost" id="shelf-filter-clear">Clear</button>
      </div>
    </div>
    <p class="shelf-search-status" id="shelf-search-status" role="status" aria-live="polite" hidden></p>
  </div>
  <div class="shelf-results" id="shelf-results" hidden></div>
  <div class="shelf-body" id="shelf-body">
    <section class="shelf-row" id="shelf-row-continue" hidden>
      <div class="shelf-row-head"><h2>继续读 <span class="en">Continue reading</span></h2></div>
      <div class="shelf-track" id="shelf-track-continue"></div>
    </section>
    <section class="shelf-row" id="shelf-row-recent">
      <div class="shelf-row-head"><h2>最近 <span class="en">Recently added</span></h2></div>
      <div class="shelf-track" id="shelf-track-recent"></div>
    </section>
    <div class="shelf-topics" id="shelf-topics" aria-busy="true">
      <div class="shelf-row skel-row"><div class="skel" style="height:22px;width:160px;margin-bottom:12px"></div><div class="shelf-track">${'<div class="skel cover-skel"></div>'.repeat(5)}</div></div>
    </div>
  </div>
</main>`;

const TOPIC = `<main class="page topic-page" id="topic" data-slug="">
  <div class="page-head topic-head">
    <div><p class="coll-eyebrow"><a href="/shelf">← 书架 Bookshelf</a></p><h1 id="topic-title">Topic</h1><p id="topic-summary">Loading…</p></div>
    <div class="topic-tools">
      <div class="menu-wrap pop-anchor" id="topic-menu-wrap">
        <button type="button" class="btn sm" id="btn-topic-menu" aria-haspopup="true" aria-expanded="false">整理 ⌄</button>
        <div class="popover" id="topic-menu" role="menu">
          <div class="menu-item-form"><label>重命名 Rename<input class="input sm" id="topic-rename-input" type="text" maxlength="24"></label><button type="button" class="btn sm" id="topic-rename-go">保存</button></div>
          <div class="menu-item-form"><label>合并到 Merge into<select class="select sm" id="topic-merge-select"></select></label><button type="button" class="btn sm danger" id="topic-merge-go">合并</button></div>
        </div>
      </div>
    </div>
  </div>
  <div class="topic-layout">
    <ol class="topic-timeline" id="topic-timeline" aria-busy="true"><li class="skel" style="height:84px"></li><li class="skel" style="height:84px"></li></ol>
    <aside class="topic-memory" id="topic-memory" aria-label="Agent memory">
      <div class="memory-slot-card">
        <p class="memory-slot-badge">以后会有 · COMING SOON</p>
        <h3>这个主题下，agent 记得什么</h3>
        <p>What agents remember about this topic will show up here in a later version. This slot is reserved, not built — v0 only shows the timeline on the left.</p>
      </div>
    </aside>
  </div>
</main>`;

const LIBRARY = `<main class="page" id="library">
  <div class="page-head"><div><h1>Library</h1><p id="lib-summary">Everything you and your agents have published.</p></div></div>
  <div class="lib-tools">
    <div class="search"><input class="input" id="search" type="search" placeholder="Search titles and full text (中文 too)" autocomplete="off" aria-label="Search"></div>
    <div class="seg" id="filter-seg" role="group" aria-label="Filter">
      <button type="button" data-v="all" aria-pressed="true">All<span class="n" data-count="all"></span></button>
      <button type="button" data-v="kept" aria-pressed="false">⭐ Kept<span class="n" data-count="kept"></span></button>
      <button type="button" data-v="public" aria-pressed="false">Public<span class="n" data-count="public"></span></button>
      <button type="button" data-v="soon" aria-pressed="false">Expiring soon<span class="n" data-count="soon"></span></button>
    </div>
    <div class="seg" id="type-seg" role="group" aria-label="Type">
      <button type="button" data-v="any" aria-pressed="true">All types</button>
      <button type="button" data-v="paste" aria-pressed="false">Docs</button>
      <button type="button" data-v="diagram" aria-pressed="false">Diagrams</button>
      <button type="button" data-v="archify" aria-pressed="false">Archify</button>
    </div>
  </div>
  <div class="coll-chips" id="coll-chips" role="group" aria-label="Collections" hidden></div>
  <p class="lib-search-status" id="search-status" role="status" aria-live="polite" hidden></p>
  <div class="lib-list" id="lib-list" aria-busy="true">${'<div class="skel"></div>'.repeat(6)}</div>
</main>
<div class="batch-bar" id="batch-bar" role="toolbar" aria-label="Selected items">
  <span class="count" id="batch-count">0 selected</span>
  <button class="btn sm" type="button" id="b-keep">⭐ Keep</button>
  <button class="btn sm" type="button" id="b-unkeep">Unkeep</button>
  <button class="btn sm" type="button" id="b-public">Make public</button>
  <button class="btn sm" type="button" id="b-private">Make private</button>
  <button class="btn sm danger" type="button" id="b-delete">Delete</button>
  <button class="btn sm" type="button" id="b-clear" aria-label="Clear selection">✕</button>
</div>`;

// Users other than the owner sign in with a private entry link (P3); the owner uses the password.
const ENTRY_LINK = `<section class="set-card" id="entry-link">
      <h2>Private entry link</h2>
      <p>Your link into this library, from sign-up. Only the newest link works: getting a new one turns the old one off at once. Keep it private. Your agent can also send you a fresh one.</p>
      <div class="set-row"><span class="lbl">New entry link<small>Use it if the old link leaked or got lost.</small></span><button class="btn" type="button" id="btn-entry-link">Get a new link</button></div>
      <div class="token-reveal" id="entry-link-reveal" hidden><div class="h">Your new link. The old one no longer works.</div><div class="row"><code id="entry-link-value"></code><button class="btn sm" type="button" id="btn-copy-entry">Copy</button></div></div>
    </section>`;

// M2 (adversarial review, 2026-12-02): the Settings -> API tokens scope checkboxes, and the
// scope catalog embedded for public/assets/library.js's createToken() to read, are both
// generated from ALLOWED_SCOPES/SCOPE_UI (api/_lib/agent-tokens.js) -- the ONE place a scope and
// its checkbox id are declared. Previously library.js held its own hard-coded copy of this list
// (missing style:read/style:write entirely, so there was no documented way to mint a token the
// new style tools would accept); that duplicate is gone now, replaced by SCOPE_CATALOG below.
// P5 B5: "recommended for an agent" preset (same four scopes public/agents.md names), ticked by default so a
// token made with the defaults can publish and read feedback. Untick to narrow; "Legacy" is untouched.
const RECOMMENDED_SCOPES = ['documents:read', 'documents:write', 'activity:read', 'activity:write'];
function scopeCheckbox(scope) {
  const meta = SCOPE_UI[scope];
  const checkedAttr = RECOMMENDED_SCOPES.includes(scope) ? ' checked' : '';
  const titleAttr = meta.hint ? ` title="${esc(meta.hint)}"` : '';
  const style = meta.danger ? ' style="color:var(--bad)"' : '';
  return `<label class="check"${style}${titleAttr}><input type="checkbox" id="${esc(meta.id)}"${checkedAttr}> <span><code class="inline">${esc(scope)}</code> ${esc(meta.label)}</span></label>`;
}
// Non-legacy scope ids, in ALLOWED_SCOPES order -- library.js reads this instead of keeping its
// own copy, so onLegacy()'s disable-list and createToken()'s payload builder can't drift from
// the real scope set either.
const SCOPE_CATALOG = ALLOWED_SCOPES.map((s) => ({ scope: s, id: SCOPE_UI[s].id, rec: RECOMMENDED_SCOPES.includes(s) }));

// Self-serve account data (launch P1): download everything, or delete the account. The owner (user #1) can
// download but never delete here (the server refuses it too; this only says so instead of showing a button).
const YOUR_DATA = (owner) => `<section class="set-card" id="your-data">
      <h2>Your data</h2>
      <p>You own what you write here. Download all of it, or delete your account and everything in it.</p>
      <div class="set-row"><span class="lbl">Download all my data<small>One JSON file: your documents and every version, feedback and answers, collections, skins, rules, media list, token names and usage. Token values are never included.</small></span><a class="btn" id="btn-export" href="/api/auth?action=export" download>Download</a></div>
      ${owner
    ? `<div class="set-row"><span class="lbl">Delete my account<small>This is the owner account (user #1). It cannot be deleted from here.</small></span></div>`
    : `<div class="set-row" id="delete-row"><span class="lbl">Delete my account<small>Permanently deletes your account, every document and version, feedback, collections, skins, uploaded files and API tokens, and signs you out. This cannot be undone.</small></span><button class="btn danger" type="button" id="btn-delete-open" aria-expanded="false" aria-controls="delete-panel">Delete my account…</button></div>
      <div class="delete-panel" id="delete-panel" hidden>
        <p><b>This cannot be undone.</b> Download your data first if you want a copy. Everything below is deleted for good:</p>
        <ul><li>all your documents, diagrams and every version</li><li>your feedback, answers and read history</li><li>collections, skins, rules and reading results</li><li>uploaded images and videos</li><li>every API token and connected app</li></ul>
        <label for="delete-confirm">Type <code>delete my account</code> to confirm</label>
        <div class="row"><input class="input" id="delete-confirm" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="delete my account"><button class="btn danger" type="button" id="btn-delete-account" disabled>Delete everything</button><button class="btn" type="button" id="btn-delete-cancel">Cancel</button></div>
        <p class="delete-error" id="delete-error" role="alert" hidden></p>
      </div>`}
    </section>`;

const SETTINGS = (owner) => `<main class="page" id="settings">
  <div class="page-head"><div><h1>Settings</h1><p>Publishing defaults, reading preferences and API access.</p></div></div>
  <div class="settings">
    <section class="set-card">
      <h2>Publishing</h2>
      <p>New documents are private. Documents that aren't kept expire automatically (24 hours by default, up to 7 days).</p>
      <div class="set-row"><span class="lbl">Keep documents when I publish them<small>Making something public also marks it ⭐ Kept, so a shared link never expires by surprise.</small></span><label class="switch"><input type="checkbox" id="pref-autokeep"><span></span></label></div>
    </section>
    <section class="set-card">
      <h2>Reading</h2>
      <p>Applies on this device to every document you open.</p>
      <div class="set-row"><span class="lbl">Theme</span><div class="seg" id="theme-seg"><button type="button" data-v="light">Light</button><button type="button" data-v="dark">Dark</button><button type="button" data-v="system">System</button></div></div>
      <div class="set-row"><span class="lbl">Term hints<small>Show 术语（解释） as a dotted term with a hover hint instead of inline text.</small></span><label class="switch"><input type="checkbox" id="gloss-toggle"><span></span></label></div>
    </section>
    <section class="set-card" id="tokens">
      <h2>API tokens <span class="tag" id="tokens-count">0</span></h2>
      <p>Bearer tokens let agents and scripts publish and read through the API. A token can only do what its ticked scopes allow. Apps you connected from Claude.ai, ChatGPT or similar (a pasted <code>/mcp</code> link) are listed here too, tagged <i>connected app</i>; Revoke disconnects them.</p>
      <div class="token-form">
        <div class="row">
          <input class="input" id="new-token-name" type="text" placeholder="Token name, e.g. &quot;Kit&quot;" maxlength="100" style="flex:1;min-width:180px">
          <select class="select" id="new-token-days" aria-label="Expiry">
            <option value="30" selected>Expires in 30 days</option><option value="90">Expires in 90 days</option><option value="180">Expires in 180 days</option><option value="365">Expires in 365 days</option><option value="never">Never expires</option>
          </select>
          <button class="btn primary" type="button" id="btn-create-token">Create token</button>
        </div>
        <p class="fine" id="scope-preset" style="margin:0 0 6px;font-size:12.5px;color:var(--ink-3)">Preselected: the scopes we recommend for an agent (read, publish, see and resolve feedback). Untick any you don't want it to have.</p>
        <div class="scopes" id="scope-row">${['documents:read', ...ALLOWED_SCOPES.filter((s) => !SCOPE_UI[s].advanced && s !== 'documents:read')].map(scopeCheckbox).join('')}</div>
        <details><summary>Advanced</summary>
          <div class="scopes" style="margin-top:10px">${ALLOWED_SCOPES.filter((s) => SCOPE_UI[s].advanced).map(scopeCheckbox).join('')}
            <label class="check" title="Omits the scopes field entirely: the old pre-scopes contract (create + read back only its own rows)."><input type="checkbox" id="scope-legacy"> <span>Legacy token (no scopes field)</span></label>
          </div>
        </details>
      </div>
      <script type="application/json" id="scope-catalog">${jsonForScript(SCOPE_CATALOG)}</script>
      <div class="token-reveal" id="new-token-reveal" hidden><div class="h">Copy this now. It won't be shown again.</div><div class="row"><code id="new-token-value"></code><button class="btn sm" type="button" id="btn-copy-token">Copy</button></div>
        <div class="agent-block"><div class="agent-head"><span>For an agent: paste this block (whoami, read, search, publish)</span><button class="btn sm" type="button" id="btn-copy-agent">Copy block</button></div><pre id="new-token-agent"></pre></div></div>
      <div class="token-list" id="tokens-list"><div class="lib-empty">Loading…</div></div>
      <p class="usage">Use it as <code>Authorization: Bearer &lt;token&gt;</code> against <code id="api-base-example">/api/…</code>. Agents: see <a href="/llms.txt">/llms.txt</a>.</p>
    </section>
    <section class="set-card" id="rules">
      <h2>Rules <span class="tag" id="rules-count">0</span></h2>
      <p>Repeated corrections you've approved as standing instructions. Active writing/communication rules are read by your agents (MCP's <code class="inline">get_rules</code>); process rules stay here only. Answer a proposal's question card to activate or decline it.</p>
      <div class="rules-list" id="rules-list"><div class="lib-empty">Loading…</div></div>
    </section>
    ${owner ? '' : ENTRY_LINK}
    ${YOUR_DATA(owner)}
    <section class="set-card">
      <h2>Session</h2>
      <div class="set-row"><span class="lbl">Signed in${owner ? ' as the owner' : ''}<small>Signing out only affects this browser.</small></span><button class="btn" type="button" id="btn-signout">Sign out</button></div>
      <p class="usage"><a href="/privacy">Privacy — what we store, where, and who can see it</a></p>
    </section>
  </div>
</main>`;

async function handler(req, res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (!checkAuthAndRefresh(req, res)) {
    return res.status(401).send(loginPage({ title: 'Sign in', heading: 'Welcome back', sub: 'Sign in to open your library.', fine: ENTRY_LINK_HINT }));
  }
  res.setHeader('Content-Security-Policy', CSP_PAGE);
  const view = req.query && req.query.view;
  const me = sessionOwner(req, res);
  if (view === 'inbox') {
    return res.status(200).send(shell({ current: 'inbox', title: 'Inbox', body: INBOX, scriptList: ['app', 'inbox'], extraHead: `<link rel="stylesheet" href="/assets/inbox.css?v=${ASSET_V}">` }));
  }
  if (view === 'shelf') {
    return res.status(200).send(shell({ current: 'shelf', title: 'Bookshelf', body: SHELF, pressShell: true, scriptList: ['app', 'shelf', 'pressShell'], extraHead: `<link rel="stylesheet" href="/assets/shelf.css?v=${ASSET_V}">` }));
  }
  if (view === 'topic') {
    const slug = typeof req.query.slug === 'string' ? req.query.slug.trim().toLowerCase() : '';
    const body = TOPIC.replace('id="topic" data-slug=""', `id="topic" data-slug="${esc(slug)}"`);
    return res.status(200).send(shell({ current: 'shelf', title: 'Topic', body, scriptList: ['app', 'shelf'], extraHead: `<link rel="stylesheet" href="/assets/shelf.css?v=${ASSET_V}">` }));
  }
  return res.status(200).send(view === 'settings'
    ? shell({ current: 'settings', title: 'Settings', body: SETTINGS(!!me && me.uid === SITE_OWNER_UID) })
    : shell({ current: 'library', title: 'Library', body: LIBRARY }));
}

export default withErrors('dashboard', handler);
