/* Punch staff screens on a computer: moves the page into an iPhone frame.
   Only runs in a window at least 900px wide; on a phone the page is left exactly as it is.
   Nothing on the page is removed or replaced, only moved inside the frame. */
(function () {
  function build() {
    if (!window.matchMedia('(min-width:900px)').matches) return;
    if (document.documentElement.classList.contains('t-phoneview')) return;
    var body = document.body;
    var device = document.createElement('div');
    device.className = 't-device';
    device.innerHTML = '<div class="t-island" aria-hidden="true"></div>';
    var screen = document.createElement('div');
    screen.className = 't-screen';
    // Move every element except scripts into the phone screen.
    Array.prototype.slice.call(body.childNodes).forEach(function (n) {
      if (n.nodeType === 1 && n.tagName === 'SCRIPT') return;
      screen.appendChild(n);
    });
    device.appendChild(screen);
    body.insertBefore(device, body.firstChild);
    var pill = document.createElement('a');
    pill.className = 't-brandpill';
    pill.href = '/';
    pill.innerHTML = '<i role="img" aria-label="MISE"></i><b>PUNCH</b><span>Staff app · best on your phone</span>';
    body.insertBefore(pill, body.firstChild);
    document.documentElement.classList.add('t-phoneview');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();
})();
