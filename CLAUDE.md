# CLAUDE.md — mdshare app

Vercel app: Node ESM functions in `api/` (one function per file) + Supabase Postgres via PostgREST `fetch`. Static files in `public/`. Prod: `mdshare-rileylins-projects.vercel.app`, from GitHub `main`.

## North star
Every feature and all messaging points at `../NORTH-STAR.md`: a rulebook built from the user's corrections, approved by them, usable everywhere, proven to help. Before building ask: which loop link (capture→group→propose after 3→owner approves→deliver+measure) does it strengthen? If none, it waits. Does it keep the user in control (visible, approved, revocable)? Does it work across tools, not one vendor? Can we measure it helped?

## Definition of done — run before saying "done"
```
npm ci --include=dev   # this container sets NODE_ENV=production; --include=dev is required
npm run verify         # invariants + lint + unit tests (seconds)
npm run e2e            # real Chromium against a local stack + fake Supabase -> e2e/proof/
```
Put verify/e2e output in your completion message (+ `e2e/proof/*.png` for UI). One page: `node e2e/drive.mjs open <path> --as owner|anon --screenshot out.png`.

## How changes ship
1. Work on a branch `agent/<task>` and push it. `main` is protected: only commits that passed verify + e2e land.
2. CI runs verify + e2e, labels risk (`scripts/risk-tier.mjs`; sensitive = auth/visibility/keep/tokens, sandbox, routes, deps, migrations, pipeline/checks, removed test lines), merges on green. Waits for Riley's approval only if asked: `Owner-Approval: required` or `agent/review-<task>`. Sensitive changes get an adversarial review (proven findings only) before pushing.
3. CI records a PR, fast-forwards `main`; `release` waits for prod to serve the commit (`/api/health`) and runs `e2e/release-check.mjs` (pages, gates, a private create, fuzzing, clicks, new server errors). Failure rolls prod back (`scripts/vercel-release.mjs`) and opens `prod-alert:release`.
4. `.github/workflows/monitor.yml` re-runs the check every 30 min + the error log (`mdshare_events` via `/api/health?events=1`). Failing opens `prod-alert:monitor`; recovery closes it.
5. CI fails → fix forward. Never `vercel --prod` from a local tree.

`git config core.hooksPath .githooks` once per clone runs `npm run verify` before every push.
Migrations: additive only (checked); may apply via the Supabase management API (say so in the commit); anything else goes to the owner.

## Where things are
- `api/_lib/tenant.js` — `ownerOf`; every user-table query scoped by `owner_id` (013); quotas; kill-switch gates. `api/_lib/session.js` — cookies (v3 has uid).
- `api/_lib/access.js` — `isVisible` (a private row is its owner's only), privacy/sandbox headers, gates.
- `api/_lib/agent-tokens.js`, `api/_lib/catalog.js` — bearer tokens, scopes, agent catalog.
- `api/auth.js` — password login (user #1), sign-up, entry links (`/enter` = `public/enter.html`), kill switch, tokens.
- `api/health.js` + `api/_lib/events.js` — liveness, client errors, `withErrors()`.
- `api/pin.js` — keep/unkeep and the only `is_public` toggle.
- `api/doc.js` + `api/_lib/activity.js` — reading loop: receipts, feedback, versions, zh/en switch (`versionInfo`); `action=search`/`stats`.
- `api/_lib/collections.js` — collections + `patchMeta` (lang/translation_of/collection only); `/c[/:slug]` → `api/_lib/collection-page.js` (`render.js?kind=collection`).
- `api/_lib/raw.js` — raw-Markdown path (`/raw/:id`, `/v/:id` + Bearer), agent 401 hints. `api/_lib/lint.js` — `POST /api/share` checks. `/d/:id` → `api/_lib/diagram-page.js` (`render.js?kind=diagram`).
- `node e2e/preview.mjs <file.md>` — render a document as a reader will (390 + 1280 px).
- `api/_lib/ui.js` — page chrome (head, header, sign-in, 404s). `classic.js`: `?classic=1`.
- `public/assets/render.js` — the Markdown renderer: marked → DOMPurify → enhancement. `app.js` page behaviour, `library.js` Library/Settings, `mdshare.css` design system; libs in `public/vendor/`.
- Rendering rule: stored Markdown is never rewritten; formatting happens at view time, only on clear patterns (e2e: must-not-trigger, text-equivalence). Run `node e2e/compare-docs.mjs --dir <private docs>` before changing a rule.
- `e2e/features.json` — feature map: each feature, how to reach it, what proves it works. Add an entry per new or changed feature. `node e2e/shots.mjs` captures every page in both themes.
- `docs/history/` — past plans. `docs/ARCHITECTURE.md` — shell/reader split.

## Enforced by checks — read the error message, don't re-explain here
`npm run check` (`scripts/check-invariants.mjs`) fails on: >12 API functions; broken/dup rewrites; destructive migration SQL; anon/authenticated grants; creation routes taking visibility from the request; content routes missing `isVisible`/`setPrivacyHeaders`; unencoded PostgREST filter ids; `allow-same-origin` in an iframe sandbox; timers without `.unref()`; credential-like strings; stray root Markdown; CLAUDE.md over 90 lines/7000 chars; `api/doc.js` actions without auth (GETs rate-limited); activity writes outside `activityWrite`; versions without `canUseParent`; translations without `canLinkTranslation`; collection pages for non-users; the loop script on non-owner pages; a create response without `checks`; search text in a PostgREST filter; Markdown served outside `sendRawMarkdown`; agent 401s without `authHint`; user-table queries outside `tenant.js`; `owner_id` set outside `insertOwned`; search without `p_owner`; sign-up without rate limit/seat cap; entry secrets stored/logged/outside the fragment; user #1 limited/disabled; admin actions for others; disabled users past gates; unsandboxed raw content or unsanitised SVG; creates without IP limit/size cap; client IPs outside `clientIp()`. `tests/invariants.test.mjs` proves each fires.

## When you correct a mistake
Don't add a paragraph here. In order of preference:
1. Change the code or API so the mistake can't be written.
2. Add a check to `scripts/check-invariants.mjs` or an `eslint.config.js` rule whose message says how to fix the root cause.
3. Add a test.
4. Only then, one line here.

No quick fixes that hide a cause (zero-delay timers, blind retries, broad try/catch).

## Still judgment calls
- Content: `mdshare_pastes` (`/v/:id`), `mdshare_diagrams` (`/d/:id`), `mdshare_archify` (`/a/:id`); private by default, `pinned`/`expires_at` TTL.
- Auth: users (`mdshare_users`); password = user #1, others use entry links. Missing/not-yours answer the same. Tokens act for their user; `scopes === null` = legacy. Scoped tokens: `documents:read|write|publish|publish:any`; `publish` = own rows only.
- Archify HTML is attacker-controlled: sandboxed iframe only (`api/archify-render.js`). `MDSHARE_ANON_CREATE=off` refuses anon creates.
- Render/raw output depends on session + `is_public`: never cacheable.
- Every page works on a phone (e2e checks it).
- Authoring syntax for agents lives in `public/llms.txt` (models) and `public/guide.md` (humans); change both with the renderer.
