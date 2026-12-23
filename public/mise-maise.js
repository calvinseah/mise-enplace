/* MISE · Ask MAIse bar, the same in every MISE back office (as in Think).
 *
 *   <script src="/mise-maise.js" defer
 *     data-endpoint="/api/maise"           where questions go (POST)
 *     data-style="think|punch"             think: {q, history} -> {answer, sources}; punch: {message, history} -> {reply}
 *     data-host=".t-top" data-before=".t-right"   where the bar sits (it comes back if the page redraws its header)
 *     data-hint="How much do we owe Overfoods?"   the example in the bar
 *     data-tries="question one|question two"      starting suggestions in the panel
 *     data-scope="the group's supplier bills"     shown in the panel
 *     data-header="X-Procure: 1"></script>         an extra header some apps need
 *
 * Nothing is stored. Answers come only from the app's own figures.
 */
(function () {
  'use strict';
  if (window.MiseMaise) return;
  var me = document.currentScript;
  var cfg = {
    endpoint: me.getAttribute('data-endpoint') || '/api/maise',
    style: me.getAttribute('data-style') || 'think',
    host: me.getAttribute('data-host') || '',
    before: me.getAttribute('data-before') || '',
    hint: me.getAttribute('data-hint') || 'Ask anything',
    tries: (me.getAttribute('data-tries') || '').split('|').filter(Boolean),
    scope: me.getAttribute('data-scope') || '',
    header: me.getAttribute('data-header') || '',
  };
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };

  var CSS = [
    '.mm-ask{flex:0 1 520px;min-width:0;height:40px;border-radius:999px;border:1px solid rgba(255,255,255,.7);background:rgba(255,255,255,.38);display:flex;align-items:center;gap:10px;padding:0 6px 0 5px;cursor:pointer;font:inherit;color:#5E4B3C;margin:0 12px;-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);text-align:left}',
    '.mm-ask:hover{background:rgba(255,255,255,.55)}',
    '.mm-orb{width:30px;height:30px;flex:none;border-radius:50%;background:radial-gradient(circle at 35% 30%,#FFE6C4,#D6A877 45%,#5E4B3C 85%);box-shadow:0 0 14px rgba(214,168,119,.45)}',
    '.mm-ask .mm-t{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13.5px}',
    '.mm-ask kbd{font:inherit;font-size:11px;font-weight:700;color:#5E4B3C;padding:3px 7px;border-radius:6px;background:rgba(255,255,255,.6);flex:none}',
    '.mm-back{position:fixed;inset:0;z-index:9000;background:rgba(62,54,46,.12)}',
    '.mm-p{position:absolute;top:84px;left:50%;transform:translateX(-50%);width:min(640px,calc(100vw - 24px));max-height:calc(100svh - 110px);box-sizing:border-box;border-radius:28px;padding:18px 18px 14px;display:flex;flex-direction:column;gap:12px;color:#3E362E;' +
      'background:rgba(250,246,240,.9);-webkit-backdrop-filter:blur(30px) saturate(150%);backdrop-filter:blur(30px) saturate(150%);border:1px solid rgba(255,255,255,.75);box-shadow:inset 0 1px 0 rgba(255,255,255,.8),0 30px 80px rgba(62,54,46,.28);font-family:"Plus Jakarta Sans",system-ui,sans-serif}',
    '.mm-h{display:flex;align-items:center;gap:10px}',
    '.mm-h b{font-size:16px}',
    '.mm-h small{display:block;font-size:12px;color:#8A7764;font-weight:500}',
    '.mm-x{margin-left:auto;width:34px;height:34px;border-radius:999px;border:0;background:rgba(62,54,46,.08);color:#3E362E;display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:18px;line-height:1}',
    '.mm-thread{display:flex;flex-direction:column;gap:10px;overflow:auto;min-height:0;flex:1}',
    '.mm-q{align-self:flex-end;max-width:80%;padding:10px 14px;border-radius:18px 18px 6px 18px;background:#3E362E;color:#F4EEE6;font-size:14px}',
    '.mm-a{align-self:flex-start;max-width:92%;padding:12px 14px;border-radius:18px 18px 18px 6px;font-size:14px;line-height:1.55;background:rgba(255,255,255,.7);border:1px solid rgba(255,255,255,.85);white-space:pre-wrap}',
    '.mm-a.busy{color:#8A7764}',
    '.mm-tries{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:8px}',
    '.mm-tries button{text-align:left;padding:10px 12px;border-radius:14px;border:1px solid rgba(255,255,255,.85);background:rgba(255,255,255,.55);font:inherit;font-size:13px;color:#3E362E;cursor:pointer}',
    '.mm-tries button:hover{background:#fff}',
    '.mm-in{display:flex;align-items:center;gap:8px;height:46px;padding:0 6px 0 16px;border-radius:999px;background:rgba(255,255,255,.75);border:1px solid rgba(255,255,255,.9);margin:0}',
    '.mm-in input{flex:1;min-width:0;border:0;background:transparent;color:#3E362E;font:inherit;font-size:14px;outline:none}',
    '.mm-in button{width:36px;height:36px;border-radius:999px;border:0;background:#3E362E;color:#F4EEE6;display:flex;align-items:center;justify-content:center;cursor:pointer}',
    '.mm-in button:disabled{opacity:.5}',
    '.mm-in svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}',
    '@media (max-width:820px){.mm-ask{flex:0 0 40px;width:40px;padding:0 4px;margin:0 6px}.mm-ask .mm-t,.mm-ask kbd{display:none}.mm-p{top:auto;bottom:calc(10px + env(safe-area-inset-bottom));max-height:calc(100svh - 80px)}.mm-tries{grid-template-columns:1fr}}',
  ].join('\n');
  var st = document.createElement('style'); st.id = 'mise-maise-css'; st.textContent = CSS; document.head.appendChild(st);

  var M = { open: false, busy: false, chat: [] };
  var panel = document.createElement('div');

  function bar() {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'mm-ask';
    b.setAttribute('aria-label', 'Ask MAIse');
    var mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
    b.innerHTML = '<span class="mm-orb" aria-hidden="true"></span><span class="mm-t">Ask MAIse: “' + esc(cfg.hint) + '”</span><kbd>' + (mac ? '⌘K' : 'Ctrl K') + '</kbd>';
    b.addEventListener('click', function (e) { e.preventDefault(); open(); });
    return b;
  }
  // Put the bar in the header, and back again whenever the app redraws it.
  function place() {
    if (!cfg.host) return;
    var hosts = document.querySelectorAll(cfg.host);
    for (var i = 0; i < hosts.length; i++) {
      var h = hosts[i];
      if (h.querySelector('.mm-ask')) continue;
      var ref = cfg.before ? h.querySelector(':scope > ' + cfg.before) : null;
      h.insertBefore(bar(), ref || null);
    }
  }

  function render() {
    if (!M.open) { panel.innerHTML = ''; return; }
    var thread = M.chat.map(function (m) {
      return m.role === 'user' ? '<div class="mm-q">' + esc(m.text) + '</div>' : '<div class="mm-a' + (m.busy ? ' busy' : '') + '">' + esc(m.text) + '</div>';
    }).join('');
    var tries = !M.chat.length && cfg.tries.length ? '<div class="mm-tries">' + cfg.tries.map(function (t) { return '<button type="button" data-try="' + esc(t) + '">' + esc(t) + '</button>'; }).join('') + '</div>' : '';
    panel.innerHTML = '<div class="mm-back" data-mm="close"><div class="mm-p" role="dialog" aria-label="Ask MAIse" aria-modal="true">' +
      '<div class="mm-h"><span class="mm-orb" aria-hidden="true"></span><div><b>MAIse</b>' + (cfg.scope ? '<small>Answers from ' + esc(cfg.scope) + '</small>' : '') + '</div><button type="button" class="mm-x" data-mm="close" aria-label="Close">×</button></div>' +
      (thread ? '<div class="mm-thread">' + thread + '</div>' : '') + tries +
      '<form class="mm-in"><input aria-label="Ask MAIse anything" placeholder="Ask anything…" autocomplete="off"' + (M.busy ? ' disabled' : '') + '><button aria-label="Ask"' + (M.busy ? ' disabled' : '') + '><svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button></form>' +
      '</div></div>';
    var t = panel.querySelector('.mm-thread'); if (t) t.scrollTop = t.scrollHeight;
    var q = panel.querySelector('input'); if (q && !M.busy) q.focus();
  }
  function open() { M.open = true; render(); }
  function close() { M.open = false; render(); }

  async function send(text) {
    var q = String(text || '').trim(); if (!q || M.busy) return;
    var history = M.chat.filter(function (m) { return !m.busy; }).slice(-6);
    M.chat.push({ role: 'user', text: q }); M.chat.push({ role: 'assistant', text: 'Thinking…', busy: true }); M.busy = true; render();
    var answer;
    try {
      var headers = { 'Content-Type': 'application/json' };
      if (cfg.header) { var i = cfg.header.indexOf(':'); headers[cfg.header.slice(0, i).trim()] = cfg.header.slice(i + 1).trim(); }
      var body = cfg.style === 'punch'
        ? { message: q, history: history.map(function (m) { return { role: m.role, content: m.text }; }) }
        : { q: q, history: history.map(function (m) { return { role: m.role, text: m.text }; }) };
      var r = await fetch(cfg.endpoint, { method: 'POST', credentials: 'same-origin', headers: headers, body: JSON.stringify(body) });
      var j = {}; try { j = await r.json(); } catch (e) { j = { error: r.status === 401 || r.redirected ? 'Please sign in again.' : 'MAIse sent back something unexpected.' }; }
      answer = j.answer || j.reply || j.error || 'No answer came back.';
      answer = String(answer).replace(/^UNANSWERED:\s*/, '');
    } catch (e) { answer = 'MAIse can’t be reached right now. Try again in a minute.'; }
    M.chat.pop(); M.chat.push({ role: 'assistant', text: answer }); M.busy = false; render();
  }

  panel.addEventListener('click', function (e) {
    var t = e.target;
    if (t.closest('[data-try]')) { send(t.closest('[data-try]').getAttribute('data-try')); return; }
    if (t.classList.contains('mm-back') || t.closest('.mm-x')) close(); // the dimmed backdrop or the × only
  });
  panel.addEventListener('submit', function (e) { e.preventDefault(); var q = panel.querySelector('input'); send(q && q.value); });
  document.addEventListener('keydown', function (e) {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && document.querySelector('.mm-ask')) { e.preventDefault(); M.open ? close() : open(); }
    else if (e.key === 'Escape' && M.open) close();
  });

  function start() {
    document.body.appendChild(panel);
    place();
    if (window.MutationObserver) new MutationObserver(function () { if (cfg.host && !document.querySelector('.mm-ask') && document.querySelector(cfg.host)) place(); })
      .observe(document.body, { childList: true, subtree: true });
  }
  window.MiseMaise = { open: open, close: close, ask: function (q) { open(); send(q); } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
