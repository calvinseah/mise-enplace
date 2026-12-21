/* MISE Think shell for the Punch manager pages.
   Adds the glass top bar and the module bar, and labels the rail icons.
   It only adds to the page: every link, button and script already on the page keeps working. */
(function () {
  function build() {
    var side = document.querySelector('aside.sidebar');
    if (!side || document.body.classList.contains('t-think')) return;
    document.body.classList.add('t-think');

    // Rail labels: each link keeps its text for screen readers; the tooltip reads it.
    side.querySelectorAll('.sb-nav a').forEach(function (a) {
      var label = (a.textContent || '').replace(/\s+/g, ' ').trim();
      if (label) { a.setAttribute('data-label', label); if (!a.getAttribute('aria-label')) a.setAttribute('aria-label', label); }
      if (a.classList.contains('active')) a.setAttribute('aria-current', 'page');
    });

    // Top bar, with copies of the sidebar's own buttons (the originals stay in the phone drawer).
    var top = document.createElement('header');
    top.className = 't-top t-glass';
    top.innerHTML = '<a class="t-brand" href="/dashboard"><i role="img" aria-label="MISE"></i><b>PUNCH</b></a><div class="t-right"></div>';
    var right = top.querySelector('.t-right');
    side.querySelectorAll('.sb-footer button').forEach(function (b) {
      var c = b.cloneNode(true);
      c.removeAttribute('id');
      right.appendChild(c);
    });
    document.body.insertBefore(top, document.body.firstChild);

    // Module bar.
    var bar = document.createElement('div');
    bar.className = 't-mods t-glass';
    bar.setAttribute('role', 'navigation');
    bar.setAttribute('aria-label', 'MISE modules');
    bar.innerHTML =
      '<span title="MISE Think overview: coming soon">Overview</span>' +
      '<span title="Order (POS): coming soon">Order</span>' +
      '<span title="Reward (CRM): coming soon">Reward</span>' +
      '<span title="Cook (recipes): coming soon">Cook</span>' +
      '<a href="/dashboard" class="on" aria-current="page">Punch</a>' +
      '<a href="https://mise-procure.up.railway.app">Procure</a>' +
      '<a href="https://settle-payables.up.railway.app">Settle</a>' +
      '<a href="/roster" class="t-plus" aria-label="Roster" title="Roster"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></a>';
    document.body.appendChild(bar);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();
})();
