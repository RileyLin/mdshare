// GET /api/render?id=xxx (/v/:id) — the document reader. GET /api/render?kind=diagram&id=xxx (/d/:id)
// is the diagram page (api/_lib/diagram-page.js), and ?kind=collection (/c, /c/:slug) the owner-only
// collection pages (api/_lib/collection-page.js), merged here to stay under the 12-function cap.
// ?kind=report (/report) is the abuse-report form and its POST (api/_lib/abuse.js), merged here for the same reason.
// Private unless the signed-in user owns it or the row has is_public: true. Anyone else (anonymous or
// another user) gets a same-URL sign-in page for a private id, never the title or content, and the
// reader view of a public one: owner controls and private versions/translations need ownership. The page embeds the
// stored Markdown as JSON and /assets/render.js renders + enhances it in the browser; nothing
// stored is rewritten. ?as=reader shows the owner what a reader sees; ?classic=1 is the old page.
// Agents: a request with Authorization: Bearer (or the owner asking for Accept: text/markdown)
// gets the stored Markdown through api/_lib/raw.js, under exactly the /raw/:id rules.
import { isVisible, viewerOwns, isKept, setPrivacyHeaders, notVisibleHtml } from './_lib/access.js';
import { readForView, withTimeout, sessionOwner } from './_lib/tenant.js';
import { head, header, docShellHint, ownerControls, readerControls, toast, dataBlock, scripts, CSP_PAGE, unavailablePage, esc } from './_lib/ui.js';
import { classicDocHtml } from './_lib/classic.js';
import { renderDiagram } from './_lib/diagram-page.js';
import { renderCollection } from './_lib/collection-page.js';
import { reportRoute, docFooterLinks } from './_lib/abuse.js';
import { versionInfo, parseOrigin } from './_lib/activity.js';
import { structureForPage } from './_lib/structure.js';
import { cardsForFamily } from './_lib/inline-cards.js';
import { resolveDocStyleForRender } from './_lib/style.js';
import { tokenNameById } from './_lib/agent-tokens.js';
import { withErrors } from './_lib/events.js';
import { wantsMarkdown, sendRawMarkdown, refusalHint } from './_lib/raw.js';

const CLASSIC_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' cdnjs.cloudflare.com fonts.googleapis.com; font-src fonts.gstatic.com; img-src * data:; connect-src 'self'";

// L1 (adversarial review 2026-12-02): how long an OPTIONAL per-page-view lookup (reading modes,
// a saved skin's tokens) may run before the page gives up on it and renders without it -- short
// enough that a hung Supabase read never becomes a hung page (see tenant.js's withTimeout()),
// long enough to be well clear of a normal round trip.
const OPTIONAL_LOOKUP_TIMEOUT_MS = 3000;

// Dock button label cap (Riley, 2026-12-04): a token's own `name` is owner-chosen free text, up
// to 100 chars at creation (api/auth.js) -- long enough to overflow the dock's single-row primary
// button. An OpenClaw-session agentLabel never needs this (AGENT_LABELS/titleCase already keep it
// short), but the token-name fallback below is capped here, once, before it ever reaches the page.
const MAX_AGENT_LABEL_CHARS = 40;

// The dock button's "发给 <agent>" name (R3 submit flow; extended 2026-12-04 for token-origin
// docs): prefer the document's own OpenClaw-session-shaped origin (parseOrigin(), the SAME
// parser the Inbox digest uses); when that names no agent (a bare/absent origin, or one that
// doesn't match the agent:<id>:<source> shape -- exactly what a non-OpenClaw MCP client like
// Claude Code/Codex writes), fall back to the NAME of the token that created the row, scoped to
// its owner (tokenNameById -- never another owner's token, never a revoked/expired one's name
// blocked, since this is read-only display text, not an auth decision). `null` when neither
// resolves to anything -- the client (loop.js) itself falls back to a plain "发送"/"Send".
// `tokenOrigin` (live feedback loop, 2026-12-07 receipts fix): true when the label came from the
// CREATING TOKEN's own name rather than an OpenClaw-session-shaped `origin` -- i.e. an MCP client
// with no agent/cron/telegram/subagent/main session behind it (Claude Code, Codex: these only
// ever pull feedback when a human starts them working, there is no background run that will see
// a submit "within 2 minutes" the way an OpenClaw cron/telegram/subagent run would). The client
// (loop.js) uses this to pick the right expectation text on the submit toast -- never a second
// origin parser, just the one flag this function already has everything it needs to set.
async function resolveAgentLabel(me, row) {
  const fromOrigin = parseOrigin(row.origin).agentLabel;
  if (fromOrigin) return { label: fromOrigin.slice(0, MAX_AGENT_LABEL_CHARS), tokenOrigin: false };
  if (row.created_by_token) {
    const name = await tokenNameById(me, row.created_by_token).catch(() => null);
    if (name) return { label: name.slice(0, MAX_AGENT_LABEL_CHARS), tokenOrigin: true };
  }
  return { label: null, tokenOrigin: false };
}

// Version line (owner: "v3 · Previous version · What changed") and the newer-version banner
// (owner, or a reader when the newer version is public). Outside #content, so the rendered document
// and its readable text are unchanged.
function versionHtml({ markdown, owner, version }) {
  const zh = (markdown.match(/[\u3400-\u9fff]/g) || []).length > 30;
  let out = '';
  if (version.newerId) {
    out += `<a class="version-banner" id="version-banner" href="/v/${esc(version.newerId)}">${zh ? '这篇已有新版本' : 'A newer version of this document exists'}${version.newerTitle ? `<b>${esc(version.newerTitle)}</b>` : ''}<span aria-hidden="true">→</span></a>`;
  }
  if (owner && version.parentId) {
    out += `<div class="version-line" id="version-line"><span class="tag">v${Number(version.versionNo) || 2}</span><a href="/v/${esc(version.parentId)}">${zh ? '上一版' : 'Previous version'}</a><button class="linkish" id="btn-diff" type="button">${zh ? '看改了什么' : 'What changed'}</button></div>`;
  }
  return out;
}

// 中文 / English switch (migration 012) when the document has a translation the viewer may open:
// the owner always, a reader only when the translation is public (api/_lib/activity.js versionInfo).
const LANG_LABEL = { zh: '中文', en: 'English' };
function langSwitchHtml({ owner, version }) {
  const t = version.translation;
  if (!t || !LANG_LABEL[t.lang] || !LANG_LABEL[version.lang] || t.lang === version.lang) return '';
  const items = ['zh', 'en'].map((l) => (l === version.lang
    ? `<span class="on" aria-current="true" lang="${l}">${LANG_LABEL[l]}</span>`
    : `<a href="/v/${esc(t.id)}" lang="${l}" hreflang="${l}" id="lang-other"${t.title ? ` title="${esc(t.title)}"` : ''}>${LANG_LABEL[l]}${owner && !t.isPublic ? '<i class="lock" title="Private: readers don\'t see this switch until it is public" aria-label="private">🔒</i>' : ''}</a>`)).join('');
  return `<nav class="lang-switch" id="lang-switch" aria-label="${version.lang === 'zh' ? '语言' : 'Language'}">${items}</nav>`;
}

function docPage({ id, title, markdown, owner, viewerOwner, row, version, structure, docStyle, agentLabel, agentTokenOrigin, cards }) {
  const crumbs = owner
    ? `<a href="/dashboard">Library</a><span class="sep">›</span><b id="crumb-title">${esc(title)}</b>`
    : `<b id="crumb-title">${esc(title)}</b>`;
  const right = owner
    ? `<div class="view-actions">${ownerControls({ kind: 'paste', id, editable: true })}</div>
       <div class="edit-actions"><span class="lbl">Editing · ⌘S to save</span><button class="btn" id="btn-cancel" type="button">Cancel</button><button class="btn primary" id="btn-save-edit" type="button">Save</button></div>`
    : `<div class="view-actions">${readerControls()}</div>`;
  const data = {
    view: 'doc', kind: 'paste', id, title, authed: owner,
    isPublic: row.is_public === true, kept: isKept(row), expiresAt: row.expires_at || null, createdAt: row.created_at || null,
    content: markdown,
    // Versions (api/_lib/activity.js versionInfo): the owner sees the whole chain; a reader only
    // learns about a newer version when that newer version is itself public.
    parentId: owner ? version.parentId : null, versionNo: owner ? version.versionNo : null,
    newerId: version.newerId, newerTitle: version.newerTitle,
    lang: version.lang || null, translationId: version.translation ? version.translation.id : null,
    // Reading modes (migration 021, api/_lib/structure.js): 概念图 (概念图/考考我) data is
    // embedded here, computed once per page render, for ANY visible viewer (owner or public
    // reader) — structureForPage() already scopes the read to the DOCUMENT's owner, not the
    // viewer, so a public reader gets the same cached structure the owner generated, never a
    // separate fetch. `canGenerateModes` mirrors `owner` exactly (the same "owner viewing as
    // reader" flag that hides every other owner-only control) so the client never renders a
    // generate affordance a non-owner viewer could not actually use.
    structure: structure || null, canGenerateModes: owner,
    // Inline answer cards (migration 030, api/_lib/inline-cards.js): the owner sees every card
    // for this version family (`active` anchored to the CURRENT content, `old` -- 旧卡片 -- a
    // card whose passage no longer appears); a public reader of a public document sees only the
    // `active`, `is_public: true` ones -- cardsForFamily() itself enforces this split (never a
    // client-side-only filter), the same posture structureForPage()'s owner/public split has.
    // `canExplain` mirrors `owner` exactly, same as `canGenerateModes` above.
    cards: cards || { active: [], old: [] }, canExplain: owner,
    // C2b (contract/PLAN.md Section 2): per-document style metadata, re-validated on the way out
    // (api/_lib/style.js's resolveDocStyleForRender(), which itself calls sanitizeStyleMeta() --
    // the only validator) for ANY visible viewer, owner or a public reader including signed out --
    // this never depends on who is asking, only on the row. `style` carries only titleVariant/
    // summaryVariant/skin keys that are still valid; a `skin` naming a built-in base is applied by
    // the client's own existing skin-name lookup (public/assets/app.js resolveSkin()), exactly like
    // a frontmatter `skin:` key always has. `styleSkin` is non-null ONLY when `style.skin` names a
    // SAVED skin (not a built-in base) -- the one resolved {id, base, backdrop, css} object a
    // signed-out reader has no other way to reach, loaded through skins.js's own getSkin() scoped
    // to the DOCUMENT's owner, never the viewer, never a list, never any other skin.
    style: docStyle ? docStyle.style : {}, styleSkin: docStyle ? docStyle.skin : null,
    // R3 (2026-12-03, submit flow; extended 2026-12-04 for token-origin docs): the dock button's
    // label, "发给 <agent>" -- owner-only (the button itself only ever renders for the owner,
    // loop.js); resolveAgentLabel() computes this above, server-side, length-capped.
    agentLabel,
    // Live feedback loop receipts (2026-12-07): true only when `agentLabel` came from a created
    // TOKEN's own name, not an OpenClaw-session origin -- loop.js uses this to say "等 <agent> 下
    // 次开工时处理" instead of "一般 2 分钟内开始处理" on the submit toast, since a token-only
    // client (Claude Code/Codex) has no background run that will pick this up within minutes.
    agentTokenOrigin: !!agentTokenOrigin,
  };
  // Only reached after isVisible(): the viewer may read /raw/:id, so advertising it leaks nothing.
  return `${head({ title: `${title} — mdshare`, alternate: `/raw/${encodeURIComponent(id)}`, shell: `doc:${docShellHint(markdown, docStyle && docStyle.style && docStyle.style.skin)}` })}
<body>
<div class="progress" aria-hidden="true"><i id="progress"></i></div>
${header({ crumbs, right })}
<div class="doc-layout">
  <aside class="toc" id="toc" hidden aria-label="Contents"></aside>
  <article>
    ${langSwitchHtml({ owner, version })}
    ${versionHtml({ id, markdown, owner, version })}
    <details class="toc-mobile" id="toc-mobile" hidden><summary>Contents</summary><nav></nav></details>
    <div class="doc-meta" id="doc-meta"></div>
    <div class="prose" id="content"><noscript><pre style="white-space:pre-wrap">${esc(markdown)}</pre></noscript></div>
    <footer class="doc-footer"><span>Published with <a href="/">mdshare</a></span><span class="doc-footer-links"><a href="/guide">Formatting guide</a>${docFooterLinks({ kind: 'paste', id, isPublic: row.is_public === true, owner: viewerOwner })}</span></footer>
  </article>
</div>
${owner ? `<div class="editor" id="editor"><div class="editor-pane"><div class="pane-label">Markdown</div><textarea id="md-editor" spellcheck="false" aria-label="Markdown source"></textarea></div><div class="editor-pane"><div class="pane-label">Preview</div><div class="preview"><div class="prose" id="preview-content"></div></div></div></div>` : ''}
<button class="btn icon to-top" id="to-top" type="button" aria-label="Back to top">↑</button>
${toast()}
${dataBlock(data)}
${scripts(owner ? ['marked', 'purify', 'hljs', 'contract', 'qblocks', 'render', 'app', 'skins', 'press', 'restyle', 'modes', 'labels', 'loop', 'qcards', 'cards', 'blocks', 'wow'] : ['marked', 'purify', 'hljs', 'contract', 'qblocks', 'render', 'app', 'skins', 'press', 'restyle', 'modes', 'cards', 'blocks', 'wow'])}
${scripts(['pressShell'])}
</body></html>`;
}

async function handler(req, res) {
  if (req.query.kind === 'diagram') return renderDiagram(req, res);
  if (req.query.kind === 'collection') return renderCollection(req, res);
  if (req.query.kind === 'report') return reportRoute(req, res);
  const { id } = req.query;
  if (!id) return res.status(400).send('Missing id');
  if (wantsMarkdown(req, res)) return sendRawMarkdown(req, res, { contentType: 'text/markdown; charset=utf-8' });

  setPrivacyHeaders(res);
  res.setHeader('Vary', 'Accept, Authorization, Cookie');
  const { row, dbError } = await readForView('mdshare_pastes', id, 'content,expires_at,is_public,pinned,created_at,parent_id,root_id,version_no,lang,translation_of,style_meta,origin,created_by_token');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');

  if (dbError) return res.status(503).send(unavailablePage());
  const authed = viewerOwns(row, req, res);
  // Missing, expired and someone else's private document: one answer (access.js notVisibleHtml).
  if (!isVisible(row, req, res)) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="mdshare"');
    // A token sent as x-api-key / ?key= adds one sentence to the gate; nothing else changes.
    const [status, html] = notVisibleHtml(req, res, { what: 'document', hint: refusalHint(req) });
    return res.status(status).send(html);
  }

  const markdown = row.content;
  const titleMatch = markdown.match(/^#\s+(.+)$/m);
  const title = titleMatch ? titleMatch[1].trim() : 'Untitled';

  if (req.query.classic === '1') {
    res.setHeader('Content-Security-Policy', CLASSIC_CSP);
    return res.send(classicDocHtml(markdown, title, id, authed, row.is_public === true));
  }
  res.setHeader('Content-Security-Policy', CSP_PAGE);
  // L1 (adversarial review 2026-12-02): versionInfo/structureForPage/resolveDocStyleForRender all
  // take only `row`/`id` -- nothing here depends on another's result -- but they used to run one
  // after another, so a slow saved-skin lookup added its FULL latency on top of everything else,
  // every time, even on the common case where structure/style turn out empty. Promise.all() runs
  // all three concurrently instead; a page now costs the SLOWEST of the three, not their sum.
  // structureForPage()/resolveDocStyleForRender() are also each OPTIONAL extras (F2, C2b) that
  // already degrade a REJECTED promise to "no modes"/"no style" rather than a 500 -- withTimeout()
  // (tenant.js) now bounds a HUNG one the same way, so a stalled mdshare_doc_structure or
  // mdshare_skins read can no longer keep the page itself from responding (L1's own repro:
  // "no response after 3000ms" with the fix applied). versionInfo() is NOT wrapped: it has no
  // optional-degrade fallback today (a version-chain error is a real 500, unchanged by this fix).
  const owner = authed && req.query.as !== 'reader';
  const rootId = row.root_id || id;
  const [version, structure, docStyle, agentLabel, cards] = await Promise.all([
    versionInfo(id, row, { owner }),
    withTimeout(structureForPage(row, id, { owner }).catch(() => null), OPTIONAL_LOOKUP_TIMEOUT_MS, null),
    withTimeout(resolveDocStyleForRender(row).catch(() => ({ style: {}, skin: null })), OPTIONAL_LOOKUP_TIMEOUT_MS, { style: {}, skin: null }),
    owner ? resolveAgentLabel(sessionOwner(req, res), row) : null,
    withTimeout(cardsForFamily(row, rootId, { ownerView: owner }).catch(() => ({ active: [], old: [] })), OPTIONAL_LOOKUP_TIMEOUT_MS, { active: [], old: [] }),
  ]);
  // `agentLabel` above is the whole resolveAgentLabel() result ({label, tokenOrigin} | null) --
  // kept as ONE destructured slot (not two) so this Promise.all block's own text stays identical
  // to what tests/style-render.test.mjs's L1 mutation proof matches literally; unpacked into the
  // two page-data fields docPage() actually needs right where it's used, one line down.
  return res.status(200).send(docPage({ id, title, markdown, owner, viewerOwner: authed, row, version, structure, docStyle, agentLabel: agentLabel ? agentLabel.label : null, agentTokenOrigin: agentLabel ? agentLabel.tokenOrigin : false, cards }));
}

export default withErrors('render', handler);
