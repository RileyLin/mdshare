/* Home page: live preview + "Create link" (POST /api/share) + "Get started" (one-click account).
   Get started = the existing sign-up (POST /api/auth?action=signup: no email, no password, 5 an hour per
   network and a global hourly ceiling, both counted in SQL; seat cap) -> shows the private entry link once so the person can save it -> trades the secret for
   this browser's session (POST /api/auth?action=enter), exactly what /enter does. The secret is held in one
   closure variable and one read-only input: never in storage, the address bar, an href, a log or a request
   other than those two POSTs. It is wiped when the person leaves. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var md = $('md'), preview = $('preview'), t = null;
  function toast(m, e) { var el = $('toast'); el.textContent = m; el.classList.toggle('err', !!e); el.classList.add('show'); setTimeout(function () { el.classList.remove('show'); }, 2600); }
  function draw() { MDShareRender.render(md.value, preview, { motion: false, anchors: false, idPrefix: 'pv-' }); }
  md.addEventListener('input', function () { clearTimeout(t); t = setTimeout(draw, 140); $('result').classList.remove('show'); });
  md.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); share(); }
    else if (e.key === 'Tab') { e.preventDefault(); md.setRangeText('  ', md.selectionStart, md.selectionEnd, 'end'); md.dispatchEvent(new Event('input')); }
  });
  draw();
  var ex = $('api-example'); if (ex) ex.textContent = ex.textContent.replace(/https:\/\/mdshare-rileylins-projects\.vercel\.app/g, location.origin);

  // ---------- Get started ----------
  var gs = { secretUrl: '', pendingDraft: '', busy: false, saved: false, signedIn: false };
  var panel = $('gs-panel');
  function show(which) {
    panel.hidden = false;
    ['gs-intro', 'gs-working', 'gs-done'].forEach(function (id) { $(id).hidden = id !== which; });
  }
  function gsError(msg) { $('gs-error').textContent = msg || ''; }
  function leaveGuard(e) { if (gs.secretUrl && !gs.saved) { e.preventDefault(); e.returnValue = ''; } }
  window.addEventListener('beforeunload', leaveGuard);
  // Going away (or bfcache) must not leave the link in a page someone can go "back" to.
  function wipe() { gs.secretUrl = ''; var l = $('gs-link'); if (l) l.value = ''; }
  window.addEventListener('pagehide', wipe);
  function asMessage(r, d) {
    if (r.status === 429 && d && d.limit === 'global_hourly') return 'A lot of people are signing up right now. Please try again in ' + Math.max(1, Math.ceil(((d && d.retry_after) || 60) / 60)) + ' minute(s).';
    if (r.status === 429) return 'Too many sign-ups from this network just now. Try again in ' + Math.max(1, Math.ceil(((d && d.retry_after) || 60) / 60)) + ' minute(s).';
    if (r.status === 403 && d && d.error === 'beta full') return 'The beta is full right now, so no new accounts can be made. Please try again later.';
    return (d && d.error) || ('Something went wrong (HTTP ' + r.status + '). Try again.');
  }
  async function me() { // already signed in on this browser? then Get started must not swap the session
    try { var r = await fetch('/api/auth', { credentials: 'same-origin' }); var d = await r.json().catch(function () { return {}; }); return r.ok && d.ok === true; } catch (e) { return false; }
  }
  function fail(msg) { // nothing was made: say why, keep the way to try again
    show(gs.pendingDraft ? 'gs-intro' : '');
    gsError(msg);
  }
  async function getStarted() {
    if (gs.busy) return;
    gs.busy = true; gsError('');
    var btn = $('get-started'); btn.disabled = true; $('gs-go').disabled = true;
    try {
      if (await me()) { gs.signedIn = true; toast('You are already signed in. Opening your library.'); location.assign('/dashboard'); return; }
      show('gs-working'); panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      var r = await fetch('/api/auth?action=signup', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: 'web sign-up', no_token: true }) });
      var d = await r.json().catch(function () { return {}; });
      if (r.status !== 201 || !d.entry_url) { fail(asMessage(r, d)); return; }
      gs.secretUrl = d.entry_url; gs.saved = false;
      // Sign this browser in with the secret (the same call /enter makes), so closing the tab loses nothing.
      try {
        var e = await fetch('/api/auth?action=enter', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret: d.entry_url.split('#')[1] || '' }) });
        gs.signedIn = e.ok;
      } catch (x) { gs.signedIn = false; }
      $('gs-link').value = gs.secretUrl; $('gs-saved').checked = false; $('gs-open').disabled = true;
      show('gs-done'); $('gs-title').focus({ preventScroll: true }); panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      if (gs.pendingDraft && gs.signedIn) { var text = gs.pendingDraft; gs.pendingDraft = ''; await publish(text); }
    } catch (err) {
      fail('Network error. Check your connection and try again.');
    } finally { gs.busy = false; btn.disabled = false; $('gs-go').disabled = false; }
  }
  function markSaved() { gs.saved = true; $('gs-saved').checked = true; $('gs-open').disabled = false; }
  $('get-started').addEventListener('click', getStarted);
  $('gs-go').addEventListener('click', getStarted);
  $('gs-saved').addEventListener('change', function (e) { gs.saved = e.target.checked; $('gs-open').disabled = !gs.saved; });
  $('gs-copy').addEventListener('click', function () {
    var link = $('gs-link'); if (!gs.secretUrl) return;
    var done = function () { markSaved(); toast('Copied. Now paste it somewhere safe.'); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(gs.secretUrl).then(done, function () { link.select(); toast('Press Ctrl/Cmd+C to copy the selected link', true); });
    else { link.select(); toast('Press Ctrl/Cmd+C to copy the selected link', true); }
  });
  $('gs-download').addEventListener('click', function () {
    if (!gs.secretUrl) return;
    var blob = new Blob(['mdshare: your private sign-in link\r\n\r\n' + gs.secretUrl + '\r\n\r\nKeep this file to yourself. Opening the link signs you in; there is no email or password to reset.\r\n'], { type: 'text/plain' });
    var u = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = u; a.download = 'mdshare-private-link.txt'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(u); }, 1000);
    markSaved();
  });
  $('gs-open').addEventListener('click', function () {
    if (!gs.saved) return;
    var url = gs.signedIn ? '/dashboard' : gs.secretUrl; // not signed in here (rare): the entry link itself signs in
    wipe(); location.assign(url);
  });
  $('gs-agents').addEventListener('click', function (e) { if (gs.secretUrl && !gs.saved) { e.preventDefault(); toast('Save your link first, then connect your agent.', true); } });
  if (location.hash === '#get-started') { var gb = $('get-started'); gb.scrollIntoView({ block: 'center' }); gb.focus({ preventScroll: true }); }

  // ---------- Create link ----------
  async function publish(text) {
    var btn = $('share-btn');
    btn.disabled = true; btn.textContent = 'Creating…';
    try {
      var r = await fetch('/api/share', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markdown: text }) });
      var d = await r.json().catch(function () { return {}; });
      if (r.status === 401) { // no account: the same Get started path, the draft waits here
        gs.pendingDraft = text; show('gs-intro'); gsError('');
        btn.disabled = false; btn.textContent = 'Create link';
        panel.scrollIntoView({ block: 'center', behavior: 'smooth' }); $('gs-go').focus({ preventScroll: true });
        return;
      }
      if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
      var link = $('link'); link.href = d.url; link.textContent = d.url.replace(/^https?:\/\//, '');
      $('result').classList.add('show');
      $('studio-hint').textContent = d.kept ? 'Private and kept. Publish it from the page when you’re ready.' : 'Private link created. Open it to publish or keep it.';
      toast('Link created');
    } catch (e) { toast('Couldn’t create the link: ' + e.message, true); }
    btn.disabled = false; btn.textContent = 'Create link';
  }
  async function share() {
    var text = md.value.trim();
    if (!text) { toast('Write something first', true); md.focus(); return; }
    await publish(md.value);
  }
  $('share-btn').addEventListener('click', share);
  $('copy-link').addEventListener('click', function () { navigator.clipboard.writeText($('link').href).then(function () { toast('Copied'); }, function () { toast('Copy failed', true); }); });
})();
