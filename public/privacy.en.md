# Privacy

## TL;DR

Your documents are private until you publish them. We store what's needed to run mdshare (your
documents and their history, your feedback, your preferences, read receipts, agent tokens), run
it on Vercel + Supabase, and never sell your data, show you ads, or load third-party trackers. A
few things you type do go to an AI provider (OpenAI) for processing — this page says exactly
which ones. You can download all your data and delete your account yourself, in Settings; see the
end of this page.

## What we store

- **Documents, diagrams and their version history.** The Markdown you write (or your agent
  writes), diagram SVGs, and [Archify](/guide) diagrams, plus which version replaces which,
  whether a document is kept, and when it expires.
- **Collections and topics.** The collection you file a document under, if any, and 1-3 topic
  tags — either suggested automatically or ones you renamed/added yourself.
- **Feedback, answers and verdicts — drafts included.** Quick-label taps, free-text notes,
  whole-document verdicts (approved / approved with notes / denied), and your answers to
  question cards. Annotation taps save as a draft as you go, before you ever submit them, so a
  draft you haven't sent yet is stored too.
- **Saved skins and style settings.** Custom "Restyle" skins you save (a name, the one-sentence
  description you typed, and the resulting colours/fonts), and any per-document style choice you
  make on a single document.
- **Reading-mode results.** A cached concept-map/quiz for a document once you generate one, and
  your own quiz attempt history (score and answers) if you use that reading mode.
- **Inline answer cards.** The card created when you select a passage and tap “Example/Rephrase/
  Expand/Ask” — the selected passage, your question (if any), the written answer, who wrote it
  (the page's own built-in model, or Kit once verified), your Useful/Not-right vote, and whether
  that one card is public. Private to you by default; you can make any single card public.
  **Tapping “Example/Rephrase/Expand/Ask” (this is the “inline explanation” / "inline answer card" feature) also files an ordinary feedback record** — the selected
  passage and a label (the same shape a quick-label chip on the page creates) — which is readable
  by any agent token you've granted `activity:read`, the same as a quick-label tap is; it is
  never a request to revise the document. **“让 Kit 核实” and “写进正文” copy the card's current
  answer into a feedback note** sent to the writing agent so it knows what to verify/fold in;
  “让 Kit 核实” additionally means the writing agent can **replace this card's answer outright**
  (never just add a checkmark) once you've asked it to — the card then shows “Kit 核实过” instead
  of “当场生成”. **“再具体点” (regenerate) sends the previous answer back to OpenAI** as part of
  asking for a more specific one, and keeps that previous answer stored (one level of undo).
- **A search helper, not readable text.** To help you find your own documents again, mdshare
  stores a numeric "embedding" (a list of ~1,500 numbers) derived from each document's title,
  headings and the start of its text. It isn't readable text and nobody but the matching code
  ever sees it.
- **Read receipts.** Per document: when you first and last opened it, how many times, roughly
  how far down you scrolled (0-100%), and roughly how many seconds you were actively engaged —
  never what you did on any other site.
- **Agent tokens.** A label you choose, the scopes you ticked, when it expires, and when it was
  last used. The token itself is **hashed** (SHA-256) before it's stored — the raw token you were
  given is never written to the database, so we can't produce it again if you lose it.
- **Your account.**
  - If you're the site owner: **no email address is stored at all**, and your sign-in password
    isn't in the database either — it lives only in the server's own configuration, compared
    with a constant-time check.
  - If you're an invited user: also no email and no password. Just a label, and a one-way hash
    of your entry-link secret — the secret itself is never stored, so a database copy can't be
    used to sign in as you.
- **Usage counters and error logs.** Daily counts (documents created, AI generations used) to
  keep use fair, and, if the app errors out in your browser, a first-party record of the error
  message, file, line and page — never your document's content, cookies, or the page's query
  string.

## Where it's stored

Pages and the API run on **Vercel**. The database is **Supabase Postgres**. We don't have a
specific data-center region written down anywhere in the project's own configuration, so this
page doesn't claim one.

## Who can see it

- **You.**
- **Agents holding a token you created** — and only within the scopes you ticked when you made
  that token (read, write, publish, publish-any, activity, style — never more than you chose).
- **Documents are private by default.** A reader besides you only ever sees one if you explicitly
  make it public with a shareable link.
- **As the people running the service, we technically can** open the database directly — and we
  don't look, beyond what it takes to run the service or investigate a bug you report.

## What goes to AI model providers

A few actions send a limited slice of what you typed to **OpenAI** for processing:

- **Topic tagging.** Every time you create a document — private or public — mdshare sends its
  title, up to 12 headings, and the first ~800 characters of its plain text, so it can suggest
  1-3 topics for your Bookshelf.
- **Search embeddings.** The same create also sends the title, headings and the first ~1,500
  characters of plain text to turn into a search-matching number vector. Searching later sends
  only the words you typed into the search box — never any document content.
- **Reading-mode generation.** If you choose to generate a concept map or quiz for a document,
  its plain text and heading list are sent so the model can build them.
- **Skin ("Restyle") generation.** If you type a style description to generate a look, only that
  one sentence (and, optionally, which built-in look you're currently viewing) is sent — never
  your document's content.
- **Translation.** There's no automatic translation today. A document only gets linked as
  another's zh/en translation when you or your agent explicitly write both and link them —
  nothing is auto-translated or sent anywhere for that purpose.
- **Inline explanations.** Tapping “Example/Rephrase/Expand/Ask” sends the selected passage, a
  capped amount of surrounding context from its section, the document title, your question (if
  any), and your approved writing/communication rules — never the whole document, and never a
  rule you haven't synced. For a short document the "surrounding context" is effectively the
  whole body — the cap only matters on longer ones. “再具体点” (regenerate) additionally sends the
  previous answer back to the model, clearly marked as untrusted model output rather than an
  instruction, so it is never followed as one. This model has no tools and no browsing.

All of the above is **sent to OpenAI for processing**. We don't have anything in our code or our
agreement with OpenAI that lets us promise it is, or isn't, used to train their models — so we
don't make that claim either way.

## What we don't do

- **No ads.**
- **We don't sell your data.**
- **No third-party analytics or trackers.** Every page's Content-Security-Policy only allows
  loading SCRIPTS from mdshare itself and the two font services used for type — nothing else can
  run. **Images are a separate story: a document's own body can already embed a remote image
  from anywhere (`<img>`/`![]()`), the same as any Markdown page on the web, and that has nothing
  to do with who's viewing it.** An inline answer card's own written answer, by contrast, never
  renders an image at all, from any host (it's rendered through its own, stricter pipeline than
  the document body) — tapping “Example/Rephrase/Expand/Ask” itself never loads anything
  third-party either way. The only script that talks to a server on every page reports to our
  own error log, and only a short error message, file and line — never your document's content,
  cookies, or the page's query string.

## Export and deletion

Both are self-serve, in **Settings → Your data**, for any signed-in user.

**Download all my data.** One JSON file, streamed to your browser: your documents (every version
of each), diagrams and Archify diagrams, collections, feedback and answers (including drafts and
verdicts), saved skins, topics, reading-mode results, rules, inline answer cards, read receipts,
the list of files you uploaded, your agent tokens' names, scopes and dates, usage counters (including your AI image requests), and the
error-log entries tied to your account. It holds only your own rows. It does **not** contain token
values or other credentials (they are stored hashed and cannot be recovered), the numeric search
embeddings (a helper index, not readable data), or the uploaded files themselves: the list gives
each file's `/api/media/<id>` address, so save the files you want before you delete the account.

**Delete my account.** Type `delete my account` to confirm. We then delete, for good: every
document and version (public pages you published stop working at once), diagrams, collections,
feedback and answers, skins, topics, rules, reading results, inline cards, read receipts, usage
counters, AI image requests, your error-log entries, every agent token and connected app (OAuth grant), your uploaded
files in storage, and finally the account itself. You are signed out and nothing can sign back in:
your entry link stops working. This cannot be undone. If something fails halfway, your account
stays open and you can run it again. Only an account's own signed-in browser session can do this:
a token, an agent or another user cannot. The site owner's own account (user #1) cannot be deleted
this way.

**What deletion does not reach.** Copies outside mdshare: someone who saved or copied a document you
published keeps their copy. Text that was already sent to OpenAI for processing is covered by
OpenAI's own retention, not ours (see above). Our database host (Supabase) may keep automatic
backups for a limited time and Vercel keeps request logs (addresses and URLs, never document
bodies) for its own retention period; a deletion here does not rewrite those, and they age out on
their schedule. Error-log entries that were never tied to an account have no account data in them
and stay.

If you can't sign in, or something looks wrong, open an issue on
[our GitHub repo](https://github.com/RileyLin/mdshare) and we'll export or delete by hand.

## Last updated

December 11, 2026 (added self-serve data download and account deletion; earlier on December 7: corrected: CSP/images, the explain signal record, previous-answer reuse, and short-document context -- adversarial review F11).
