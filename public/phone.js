/* Punch staff screens on a computer: shows the page inside an iPhone, in a phone-sized window,
   so it lays out exactly as it does on a real phone.
   On a phone (or any window under 900px wide), and inside the frame itself, it does nothing. */
(function () {
  if (window.top !== window) return;                                   // already inside the phone
  if (!window.matchMedia || !window.matchMedia('(min-width:900px)').matches) return;

  var src = location.href, title = document.title;
  // Stop this copy of the page here, before its own scripts run: the phone loads the real one.
  try { window.stop(); } catch (e) {}

  var STAFF = ['/', '/index', '/clock', '/clock-in', '/leave', '/my-shifts', '/join', '/maise', '/maise-page'];
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };

  document.documentElement.innerHTML =
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + esc(title) + '</title>' +
    '<link rel="icon" href="/favicon.ico"><link rel="stylesheet" href="/mise-theme.css"><link rel="stylesheet" href="/phone.css"></head>' +
    '<body class="t-phonehost">' +
    '<a class="t-brandpill" href="/"><i role="img" aria-label="MISE"></i><b>PUNCH</b><span>Staff app · best on your phone</span></a>' +
    '<div class="t-device"><div class="t-screen">' +
    '<div class="t-status" aria-hidden="true"><span class="t-time"></span><span class="t-island"></span><span class="t-icons"><i></i><i></i><i></i></span></div>' +
    '<iframe title="Punch staff app" src="' + esc(src) + '"></iframe>' +
    '</div></div></body>';
  if (window.MiseTheme) window.MiseTheme.reattach(); // light/dark mode for the frame around the phone

  var clock = function () {
    var t = document.querySelector('.t-time');
    if (t) t.textContent = new Date().toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: false });
  };
  clock(); setInterval(clock, 30000);

  var device = document.querySelector('.t-device');
  var fit = function () { device.style.transform = 'translate(-50%,-50%) scale(' + Math.min(1, Math.max(0.5, (window.innerHeight - 48) / 874)) + ')'; };
  fit(); window.addEventListener('resize', fit);

  var frame = document.querySelector('.t-device iframe');
  frame.addEventListener('load', function () {
    try {
      var l = frame.contentWindow.location, p = l.pathname.replace(/\.html$/, '').replace(/\/+$/, '') || '/';
      if (STAFF.indexOf(p) < 0) { location.href = l.href; return; }   // manager pages open full size
      if (l.href !== location.href) history.replaceState(null, '', l.href);
      document.title = frame.contentDocument.title || title;
    } catch (e) {}
  });
})();
