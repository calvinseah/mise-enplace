/* MISE Think shell for the Punch manager pages.
   Adds the glass top bar and labels the rail icons. (The MISE module bar lives in Think only.)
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

  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();
})();
