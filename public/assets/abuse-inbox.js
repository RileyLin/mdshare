// The owner's Inbox "Reports" buttons (api/_lib/abuse.js renders the rows; api/auth.js answers):
//   Unpublish -> POST /api/auth?action=takedown {report_id}       hides the page at once
//   Dismiss   -> POST /api/auth?action=dismiss-report {report_id}  "this page is fine"
//   Disable author's account -> POST /api/auth?action=disable-user {user_id, disabled: true} (the existing kill switch)
// First-party, no third-party requests. Only loaded for the site owner.
(function () {
  'use strict';
  var box = document.getElementById('abuse-reports');
  if (!box) return;
  function post(action, payload) {
    return fetch('/api/auth?action=' + encodeURIComponent(action), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; }); });
  }
  box.addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-act]');
    if (!btn) return;
    var item = btn.closest('.abuse-item'), status = item.querySelector('.abuse-status');
    var act = btn.getAttribute('data-act'), report = item.getAttribute('data-report'), author = item.getAttribute('data-author');
    var ask = { takedown: 'Unpublish this page now? Its public link stops working at once.', disable: 'Disable author #' + author + '\u2019s whole account? Their pages and tokens stop working at once.' }[act];
    if (ask && !window.confirm(ask)) return;
    btn.disabled = true; status.textContent = '\u2026';
    var req = act === 'disable' ? post('disable-user', { user_id: Number(author), disabled: true })
      : post(act === 'takedown' ? 'takedown' : 'dismiss-report', { report_id: report });
    req.then(function () {
      status.textContent = act === 'takedown' ? 'Unpublished.' : act === 'disable' ? 'Account disabled.' : 'Dismissed.';
      if (act !== 'disable') { item.classList.add('done'); item.querySelectorAll('button[data-act="takedown"], button[data-act="dismiss"]').forEach(function (b) { b.disabled = true; }); }
      else btn.disabled = true;
    }).catch(function (err) { btn.disabled = false; status.textContent = 'Failed: ' + err.message; });
  });
})();
